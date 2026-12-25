/**
 * Host half of the JointPilot token pool bundle.
 *
 * Pools New API compatible access tokens (https://new-api.jointpilot.com/v1 by
 * default), uses them round-robin for model calls with automatic switching on
 * auth/quota/rate failures, queries per-token balances, and serves an
 * owner-only JSON API under /api/jointpilot-pool/* for the browser half.
 *
 * Secrets live in the credential store (one `api-key` record per token plus
 * one owner-defined `grant` record for pool metadata); balances live in an
 * in-memory cache with per-token throttling.
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LlmAdapter, LlmError, attributionHeaders } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'

const DEFAULT_BASE_URL = 'https://new-api.jointpilot.com/v1'
const POOL_SCOPE = 'jointpilot-pool'
const META_RECORD_ID = 'pool-meta'
/** LLM provider route this adapter owns; composer and agents select it by this id. */
const PROVIDER_ID = 'jointpilot'
/** Credential record ids must be lowercase hyphenated identifiers (`/^[a-z][a-z0-9-]*$/`). */
const metaKey = `${POOL_SCOPE}/${META_RECORD_ID}`
const tokenKey = id => `${POOL_SCOPE}/${id}`

/** New API reports quota in units where 500000 == $1 (one-api convention). */
const QUOTA_PER_USD = 500000

/** Failure texts that mean "this token cannot serve this request" — switch to the next one. */
const RETRYABLE_MESSAGE = /quota|insufficient|balance|rate\s*limit|额度|限流|余额不足|model_not_found|no available channel/i

/**
 * Official Kimi K3 `reasoning_effort` tiers (platform.kimi.com/docs/api/models-overview).
 * Single source of truth for both the client's dropdown and DSH's declared
 * reasoning.efforts, so the two can never disagree. Upstream default is `max`.
 */
const OFFICIAL_REASONING_EFFORTS = {
  'kimi-k3.2-flash': ['low', 'medium', 'high', 'xhigh', 'max'],
  'kimi-k3': ['low', 'high', 'max'],
  'kimi-k3.1-pro': ['low', 'high', 'max'],
}
const officialEffortsOf = id => OFFICIAL_REASONING_EFFORTS[id]

/**
 * Models whose upstream fixes `temperature` at 1.0 and rejects any other
 * value. Third-party callers (e.g. prompt optimizers) often pass 0.3/0.7
 * unconditionally, so omitting the field — letting the upstream default apply
 * — is the only way such calls succeed.
 */
const FIXED_TEMPERATURE_MODELS = new Set(['kimi-k3.2-flash', 'kimi-k3', 'kimi-k3.1-pro'])
const omitsTemperature = id => FIXED_TEMPERATURE_MODELS.has(id)

/** Volatile configuration: editable in place from the settings UI, defaults need no patch row. */
export const Config = z.object({
  baseUrl: z.string().default(DEFAULT_BASE_URL).volatile(),
  autoSwitch: z.boolean().default(true).volatile(),
  requestTimeoutMs: z.number().default(60000).volatile(),
  refreshMinIntervalMs: z.number().default(30000).volatile(),
  /**
   * Balance-query attempts before a token is reported as failed. The first
   * refresh after a cold start races the upstream's connection setup, so a
   * transient network error would otherwise mark a healthy token as broken
   * for a whole refresh interval.
   */
  balanceRetries: z.number().step(1).min(1).max(10).default(3).volatile(),
  /** Delay between balance attempts; grows linearly per attempt (ms). */
  balanceRetryDelayMs: z.number().step(1).min(0).default(400).volatile(),
  /**
   * Per-attempt timeout for balance probes. Deliberately shorter than
   * `requestTimeoutMs`: a retried probe must not turn the first settings load
   * into a minute-long wait.
   */
  balanceTimeoutMs: z.number().step(1).min(1000).default(15000).volatile(),
  /**
   * Total wall-clock budget for one token's balance attempts. Bounds the first
   * settings load: without it, a dead endpoint could stall every following
   * token for retries x probes x timeout.
   */
  balanceRetryBudgetMs: z.number().step(1).min(1000).default(20000).volatile(),
  /** Context window reported to DSH for compaction/pressure accounting (tokens). */
  contextWindow: z.number().step(1).min(1000).default(128000).volatile(),
  /**
   * Model ids to hide from the catalog (`*` wildcards and exact ids).
   * Defaults to the retired Kimi K2 family that the upstream still advertises;
   * override with `excludeModels: []` in the profile config to show them again.
   * Excluded models are hidden, not deleted: an in-flight session using one
   * still resolves its per-model settings normally.
   */
  excludeModels: z.array(z.string()).default(['kimi-k2.*', 'kimi-k2']).volatile(),
})

export const inject = ['connection', 'credentials', 'tools', 'llm']

/** Root URL of the New API deployment (chat completions stay under the configured /v1 base). */
function apiOriginOf(baseUrl) {
  return baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '')
}

function baseUrlOf(config) {
  const value = config.baseUrl.get()
  return typeof value === 'string' && value.trim().length > 0 ? value.trim().replace(/\/+$/, '') : DEFAULT_BASE_URL
}

function maskToken(token) {
  if (typeof token !== 'string' || token.length < 10) return token === undefined || token === null ? '' : '••••'
  return `${token.slice(0, 6)}…${token.slice(-4)}`
}

function roundUsd(quota) {
  return typeof quota === 'number' && Number.isFinite(quota) ? Math.round((quota / QUOTA_PER_USD) * 10000) / 10000 : null
}

/**
 * @param ctx - plugin context carrying `credentials`.
 * @returns Pool metadata (ordered token descriptors, never secret values).
 */
async function readPoolMeta(ctx) {
  const record = await ctx.credentials.readRecord(metaKey)
  if (record === undefined || record.kind !== 'grant') return { tokens: [], selectedTokenId: undefined }
  const payload = record.payload
  if (typeof payload !== 'object' || payload === null || !Array.isArray(payload.tokens)) return { tokens: [], selectedTokenId: undefined }
  const tokens = payload.tokens
    .filter(entry => typeof entry === 'object' && entry !== null && typeof entry.id === 'string')
    .map(entry => ({ id: entry.id, label: typeof entry.label === 'string' ? entry.label : '', createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : 0 }))
  const selectedTokenId = typeof payload.selectedTokenId === 'string' && payload.selectedTokenId !== '' ? payload.selectedTokenId : undefined
  return { tokens, selectedTokenId }
}

async function writePoolMeta(ctx, meta) {
  // The credential store rejects payloads with values JSON cannot represent
  // (an absent selection is `undefined` in memory), so never persist it.
  const payload = { tokens: meta.tokens }
  if (typeof meta.selectedTokenId === 'string' && meta.selectedTokenId !== '') payload.selectedTokenId = meta.selectedTokenId
  await ctx.credentials.modifyRecord(metaKey, async () => ({ kind: 'grant', payload }))
}

async function readTokenValue(ctx, id) {
  const record = await ctx.credentials.readRecord(tokenKey(id))
  if (record === undefined || record.kind !== 'api-key' || typeof record.key !== 'string' || record.key.length === 0) return undefined
  return record.key
}

/** @returns Pool tokens with their secret values resolved, plus the selected token id (if any). */
async function readPool(ctx) {
  const meta = await readPoolMeta(ctx)
  const tokens = []
  for (const entry of meta.tokens) {
    const key = await readTokenValue(ctx, entry.id)
    if (key !== undefined) tokens.push({ ...entry, key })
  }
  return { tokens, selectedTokenId: meta.selectedTokenId }
}

/** Credential key of the model registry record (per-model capability flags and parameters). */
const modelsKey = `${POOL_SCOPE}/models`

const isPositiveInt = value => Number.isSafeInteger(value) && value > 0

/**
 * Coerce one model's optional parameter overlay from an untrusted source.
 * Unknown or malformed fields are dropped rather than failing the whole entry.
 * @returns `{ contextWindow?, maxTokens?, temperature?, reasoningEfforts?, defaultEffort? }`
 *   or undefined when nothing valid was present.
 */
function normalizeModelSettings(raw, modelId) {
  if (typeof raw !== 'object' || raw === null) return undefined
  const out = {}
  if (isPositiveInt(raw.contextWindow)) out.contextWindow = raw.contextWindow
  if (isPositiveInt(raw.maxTokens)) out.maxTokens = raw.maxTokens
  if (typeof raw.temperature === 'number' && Number.isFinite(raw.temperature) && raw.temperature >= 0 && raw.temperature <= 2) {
    out.temperature = raw.temperature
  }
  // Official models get their effort tiers from OFFICIAL_REASONING_EFFORTS,
  // so only `defaultEffort` needs persisting; other models keep their own list.
  const official = officialEffortsOf(modelId)
  const declared = official ?? (Array.isArray(raw.reasoningEfforts)
    ? [...new Set(raw.reasoningEfforts
        .filter(effort => typeof effort === 'string' && effort.trim() !== '')
        .map(effort => effort.trim()))]
    : [])
  if (official === undefined && declared.length > 0) out.reasoningEfforts = declared
  if (typeof raw.defaultEffort === 'string' && declared.includes(raw.defaultEffort)) out.defaultEffort = raw.defaultEffort
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * Apply one settings patch from the settings UI onto the stored overlay.
 * Every present key sets (`value`) or clears (`null`) one field; absent keys
 * are left untouched. Throws on malformed values so the route can 400.
 * @param current - existing normalized settings, possibly undefined.
 * @param raw - `{ contextWindow?, maxTokens?, temperature?, reasoningEfforts?, defaultEffort? }`
 *   with `null` meaning "clear this override".
 * @returns the merged settings object, or undefined when nothing remains.
 */
function applySettingsPatch(current, raw, modelId) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('Settings patch must be an object.')
  const next = { ...(current ?? {}) }
  if (raw.contextWindow !== undefined) {
    if (raw.contextWindow === null) delete next.contextWindow
    else if (isPositiveInt(raw.contextWindow)) next.contextWindow = raw.contextWindow
    else throw new Error('contextWindow must be a positive integer or null.')
  }
  if (raw.maxTokens !== undefined) {
    if (raw.maxTokens === null) delete next.maxTokens
    else if (isPositiveInt(raw.maxTokens)) next.maxTokens = raw.maxTokens
    else throw new Error('maxTokens must be a positive integer or null.')
  }
  if (raw.temperature !== undefined) {
    if (raw.temperature === null) delete next.temperature
    else if (typeof raw.temperature === 'number' && Number.isFinite(raw.temperature) && raw.temperature >= 0 && raw.temperature <= 2) next.temperature = raw.temperature
    else throw new Error('temperature must be a number between 0 and 2, or null.')
  }
  if (raw.reasoningEfforts !== undefined) {
    if (raw.reasoningEfforts === null) delete next.reasoningEfforts
    else if (Array.isArray(raw.reasoningEfforts)) {
      const efforts = [...new Set(raw.reasoningEfforts
        .filter(effort => typeof effort === 'string' && effort.trim() !== '')
        .map(effort => effort.trim()))]
      if (efforts.length === 0) throw new Error('reasoningEfforts must be a non-empty string array or null.')
      next.reasoningEfforts = efforts
    } else {
      throw new Error('reasoningEfforts must be an array of effort ids or null.')
    }
  }
  if (raw.defaultEffort !== undefined) {
    if (raw.defaultEffort === null) delete next.defaultEffort
    else if (typeof raw.defaultEffort === 'string' && raw.defaultEffort.trim() !== '') next.defaultEffort = raw.defaultEffort.trim()
    else throw new Error('defaultEffort must be an effort id or null.')
  }
  // A default effort must be one of the model's declared tiers (official
  // table for Kimi K3, otherwise the operator-declared reasoningEfforts).
  const declared = officialEffortsOf(modelId) ?? (Array.isArray(next.reasoningEfforts) ? next.reasoningEfforts : [])
  if (next.defaultEffort !== undefined && !declared.includes(next.defaultEffort)) {
    delete next.defaultEffort
  }
  return Object.keys(next).length > 0 ? next : undefined
}

/**
 * Read the persisted model registry.
 *
 * Holds operator-owned per-model settings that must survive restarts — the
 * `vision` image flag plus an optional parameter overlay (`settings`) with
 * context window, default output cap, default temperature, and the reasoning
 * efforts the model accepts.
 * @returns Ordered model entries; an empty list when nothing was saved yet.
 */
async function readModelRegistry(ctx) {
  const record = await ctx.credentials.readRecord(modelsKey)
  if (record === undefined || record.kind !== 'grant') return []
  const payload = record.payload
  if (typeof payload !== 'object' || payload === null || !Array.isArray(payload.models)) return []
  return payload.models
    .filter(entry => typeof entry === 'object' && entry !== null && typeof entry.id === 'string' && entry.id !== '')
    .map(entry => {
      const out = { id: entry.id, vision: entry.vision === true, manual: entry.manual === true }
      const settings = normalizeModelSettings(entry.settings, entry.id)
      if (settings !== undefined) out.settings = settings
      return out
    })
}

async function writeModelRegistry(ctx, models) {
  // Same credential-store contract as the pool: strictly JSON-representable.
  const payload = {
    models: models.map(entry => {
      const out = { id: String(entry.id) }
      if (entry.vision === true) out.vision = true
      if (entry.manual === true) out.manual = true
      const settings = normalizeModelSettings(entry.settings, entry.id)
      if (settings !== undefined) out.settings = settings
      return out
    }),
  }
  await ctx.credentials.modifyRecord(modelsKey, async () => ({ kind: 'grant', payload }))
}

export function apply(ctx, config) {
  /** In-memory balance/status cache: token id -> snapshot. Never persists secrets. */
  const cache = new Map()
  /** Round-robin cursor so consecutive calls spread over the pool. */
  let cursor = 0
  /** Token id used by the most recent successful model call. */
  let activeTokenId
  let refreshInFlight

  const snapshotOf = id => cache.get(id)

  async function publicState() {
    const meta = await readPoolMeta(ctx)
    const labels = new Map(meta.tokens.map(entry => [entry.id, entry.label]))
    const tokens = []
    let aggregateUsd = 0
    let okCount = 0
    for (const [id, entry] of cache) {
      if (entry.status === 'ok' && typeof entry.balanceUsd === 'number') aggregateUsd += entry.balanceUsd
      if (entry.status === 'ok') okCount += 1
      // `transient` is internal retry bookkeeping, not part of the wire state.
      const { transient, ...visible } = entry
      tokens.push({ ...visible, id, label: labels.get(id) ?? '' })
    }
    const anyChecked = tokens.some(entry => entry.checkedAt !== null && entry.checkedAt !== undefined)
    const latest = tokens.reduce((max, entry) => Math.max(max, entry.checkedAt ?? 0), 0)
    return {
      config: {
        baseUrl: baseUrlOf(config),
        autoSwitch: config.autoSwitch.get() === true,
        contextWindow: Math.trunc(config.contextWindow.get()),
      },
      tokens: tokens.sort((a, b) => String(a.id).localeCompare(String(b.id))),
      aggregate: {
        count: tokens.length,
        ok: okCount,
        balanceUsd: Math.round(aggregateUsd * 10000) / 10000,
        updatedAt: anyChecked ? latest : null,
      },
      activeTokenId: activeTokenId ?? null,
      selectedTokenId: meta.selectedTokenId ?? null,
    }
  }

  /**
   * Query one token's balance from New API.
   *
   * New API deployments expose balances through two unrelated surfaces:
   * user access tokens (JWT) reach `/api/user/self`, while API keys (`sk-…`)
   * are refused there but reach the OpenAI-compatible billing endpoints
   * (`/v1/dashboard/billing/subscription` + `/usage`, the latter in cents).
   * The shape-matching strategy runs first, the other is the fallback.
   * @returns One cache-entry snapshot.
   */
  /**
   * Query one token's balance from New API.
   *
   * New API deployments expose balances through two unrelated surfaces:
   * user access tokens (JWT) reach `/api/user/self`, while API keys (`sk-…`)
   * are refused there but reach the OpenAI-compatible billing endpoints
   * (`/v1/dashboard/billing/subscription` + `usage`, the latter in cents).
   * The shape-matching strategy runs first, the other is the fallback.
   *
   * A probe distinguishes three outcomes: `ok` (a balance), `rejected` (the
   * upstream understood the request and refused the credential — permanent,
   * do not retry) and `unreachable` (network error, timeout, 429/5xx — worth
   * retrying). Collapsing these into one `null` is what made the first
   * settings load flag a healthy token as broken after a cold-start hiccup.
   * @returns One cache-entry snapshot.
   */
  async function fetchBalance(token) {
    const base = baseUrlOf(config)
    const origin = apiOriginOf(base)
    const started = Date.now()
    const timeout = Math.max(1000, config.balanceTimeoutMs.get())

    /** 429/5xx and transport failures are transient; other 4xx mean "no". */
    const transientStatus = status => status === 408 || status === 425 || status === 429 || status >= 500

    const userSelfSnapshot = async () => {
      let response
      try {
        response = await fetch(`${origin}/api/user/self`, {
          headers: { authorization: `Bearer ${token.key}` },
          signal: AbortSignal.timeout(timeout),
        })
      } catch {
        return { kind: 'unreachable' }
      }
      if (transientStatus(response.status)) return { kind: 'unreachable' }
      const body = await response.json().catch(() => null)
      if (body !== null && typeof body === 'object' && body.success === false) return { kind: 'rejected' }
      const data = body !== null && typeof body === 'object' && typeof body.data === 'object' && body.data !== null ? body.data : null
      if (data === null) return { kind: 'rejected' }
      const quota = typeof data.quota === 'number' ? data.quota : (typeof data.quota === 'string' ? Number(data.quota) : NaN)
      // A response without a usable quota is NOT a success: reporting it as one
      // pins a green dot with an empty balance and stops the caller from trying
      // the billing channel. `blank` keeps that distinction explicit.
      if (!Number.isFinite(quota)) return { kind: 'blank' }
      const used = typeof data.used_quota === 'number' ? data.used_quota : (typeof data.used_quota === 'string' ? Number(data.used_quota) : null)
      return {
        kind: 'ok',
        snapshot: {
          status: 'ok',
          balance: quota,
          balanceUsd: roundUsd(quota),
          used: Number.isFinite(used) ? used : null,
          group: typeof data.group === 'string' ? data.group : null,
          username: typeof data.username === 'string' ? data.username : (typeof data.display_name === 'string' ? data.display_name : null),
          error: null,
        },
      }
    }

    const billingSnapshot = async () => {
      let subscription
      try {
        subscription = await fetch(`${base}/dashboard/billing/subscription`, {
          headers: { authorization: `Bearer ${token.key}` },
          signal: AbortSignal.timeout(timeout),
        })
      } catch {
        return { kind: 'unreachable' }
      }
      if (transientStatus(subscription.status)) return { kind: 'unreachable' }
      const subscriptionBody = await subscription.json().catch(() => null)
      const hardLimit = typeof subscriptionBody?.hard_limit_usd === 'number' ? subscriptionBody.hard_limit_usd : NaN
      if (!subscription.ok || !Number.isFinite(hardLimit)) return { kind: 'rejected' }
      let usage
      try {
        usage = await fetch(`${base}/dashboard/billing/usage`, {
          headers: { authorization: `Bearer ${token.key}` },
          signal: AbortSignal.timeout(timeout),
        })
      } catch {
        return { kind: 'unreachable' }
      }
      if (transientStatus(usage.status)) return { kind: 'unreachable' }
      // Without a usable usage figure the balance would silently equal the hard
      // limit — a wrong number is worse than an honest "no balance".
      if (!usage.ok) return { kind: 'blank' }
      const usageBody = await usage.json().catch(() => null)
      const totalUsage = typeof usageBody?.total_usage === 'number' ? usageBody.total_usage : (typeof usageBody?.total_usage === 'string' ? Number(usageBody.total_usage) : NaN)
      if (!Number.isFinite(totalUsage)) return { kind: 'blank' }
      const usedUsd = totalUsage / 100
      const balanceUsd = Math.round((hardLimit - usedUsd) * 10000) / 10000
      return {
        kind: 'ok',
        snapshot: {
          status: 'ok',
          balance: Math.round(balanceUsd * QUOTA_PER_USD),
          balanceUsd,
          used: Math.round(usedUsd * QUOTA_PER_USD),
          group: null,
          username: null,
          error: null,
        },
      }
    }

    const strategies = typeof token.key === 'string' && token.key.startsWith('sk-')
      ? [billingSnapshot, userSelfSnapshot]
      : [userSelfSnapshot, billingSnapshot]
    let sawUnreachable = false
    let sawBlank = false
    for (const strategy of strategies) {
      const outcome = await strategy()
      if (outcome.kind === 'ok') return { id: token.id, checkedAt: started, ...outcome.snapshot }
      if (outcome.kind === 'unreachable') sawUnreachable = true
      if (outcome.kind === 'blank') sawBlank = true
    }
    // Transient failures are reported as such so the caller can retry instead
    // of pinning a permanent "error" on a token that is actually fine. A blank
    // answer (reachable, but no usable number) is retried too: it clears up as
    // soon as the upstream's balance surfaces finish warming up.
    return {
      id: token.id,
      status: 'error',
      balance: null,
      balanceUsd: null,
      used: null,
      group: null,
      username: null,
      error: sawUnreachable
        ? 'balance API unreachable (network error, timeout, or upstream 429/5xx)'
        : sawBlank
          ? 'balance API responded without a usable balance (still warming up)'
          : 'invalid token or no balance API available for this credential type',
      transient: sawUnreachable || sawBlank,
      checkedAt: started,
    }
  }

  const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms) })

  /**
   * Fetch one token's balance, retrying transient failures.
   *
   * Only `transient` snapshots are retried: a rejected credential fails
   * identically on every attempt and would just delay the honest error.
   * A wall-clock budget bounds the whole token, so one dead endpoint cannot
   * stall the first settings load while every following token waits its turn.
   * @param token - pool token with its resolved secret.
   * @returns The last snapshot (success, permanent failure, or final transient).
   */
  async function fetchBalanceWithRetry(token) {
    const attempts = Math.max(1, Math.trunc(config.balanceRetries.get()))
    const baseDelay = Math.max(0, config.balanceRetryDelayMs.get())
    const budget = Math.max(1000, config.balanceRetryBudgetMs.get())
    const deadline = Date.now() + budget
    let entry = await fetchBalance(token)
    for (let attempt = 1; attempt < attempts && entry.transient === true; attempt += 1) {
      const wait = baseDelay * attempt
      if (Date.now() + wait >= deadline) break
      if (wait > 0) await sleep(wait)
      if (Date.now() >= deadline) break
      entry = await fetchBalance(token)
    }
    return entry
  }

  async function refreshBalances(force = false) {
    if (refreshInFlight !== undefined) return refreshInFlight
    refreshInFlight = (async () => {
      const pool = await readPool(ctx)
      const minInterval = Math.max(0, config.refreshMinIntervalMs.get())
      for (const token of pool.tokens) {
        const previous = cache.get(token.id)
        if (!force && previous?.checkedAt !== undefined && previous.checkedAt !== null && Date.now() - previous.checkedAt < minInterval) continue
        const entry = await fetchBalanceWithRetry(token)
        cache.set(token.id, entry)
      }
    })()
    try {
      await refreshInFlight
    } finally {
      refreshInFlight = undefined
    }
  }

  /** Classify one failed model call; @returns true when the next pool token should be tried. */
  function retryableFailure(status, body) {
    const message = typeof body === 'object' && body !== null && typeof body.error === 'object' && body.error !== null && typeof body.error.message === 'string'
      ? body.error.message
      : (typeof body?.message === 'string' ? body.message : '')
    if (RETRYABLE_MESSAGE.test(message)) return true
    if (status === 400) return false
    return status === 401 || status === 402 || status === 403 || status === 408 || status === 425 || status === 429 || status >= 500
  }

  /**
   * Run one model call through the token pool.
   * @param path - `/chat/completions` or `/models` style endpoint under the configured base URL.
   * @param init - fetch init; the Authorization header is owned by the pool.
   * @param preferredTokenId - optional token id the caller pinned.
   * @param streaming - when true, a successful attempt resolves with the raw
   *   `Response` (body stream unconsumed) instead of a parsed JSON body.
   * @returns `{ status, body, token, response? }` of the first successful attempt.
   */
  async function callPool(path, init = {}, preferredTokenId, streaming = false) {
    const pool = await readPool(ctx)
    if (pool.tokens.length === 0) throw new Error('JointPilot token pool is empty. Add a token in Settings → JointPilot token pool.')
    const tokens = pool.tokens
    let ordered = tokens
    if (preferredTokenId !== undefined && preferredTokenId !== null && preferredTokenId !== '') {
      const pinned = tokens.find(token => token.id === preferredTokenId)
      if (pinned === undefined) throw new Error(`Token "${preferredTokenId}" is not in the pool.`)
      ordered = [pinned]
    } else {
      // The selected token (set in the sidebar popover) leads; the rest follow in round-robin order.
      const selected = pool.selectedTokenId !== undefined ? tokens.find(token => token.id === pool.selectedTokenId) : undefined
      const rotated = config.autoSwitch.get() === true && tokens.length > 1
        ? tokens.map((_, index) => tokens[(cursor + index) % tokens.length])
        : tokens
      ordered = selected !== undefined ? [selected, ...rotated.filter(token => token.id !== selected.id)] : rotated
      if (config.autoSwitch.get() !== true && selected === undefined) ordered = [tokens[0]]
    }
    const attempts = config.autoSwitch.get() === true ? ordered.length : 1
    const failures = []
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const token = ordered[attempt]
      const started = Date.now()
      try {
        const response = await fetch(`${baseUrlOf(config)}${path}`, {
          ...init,
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token.key}`, ...(init.headers ?? {}) },
          signal: init.signal ?? AbortSignal.timeout(Math.max(5000, config.requestTimeoutMs.get())),
        })
        if (response.ok && streaming === true) {
          cursor = (tokens.findIndex(entry => entry.id === token.id) + 1) % Math.max(1, tokens.length)
          activeTokenId = token.id
          cache.set(token.id, { ...(cache.get(token.id) ?? { id: token.id, balance: null, balanceUsd: null, used: null, group: null, username: null }), status: 'ok', error: null, checkedAt: started })
          return { status: response.status, body: null, token, response }
        }
        const text = await response.text()
        let body = null
        try {
          body = JSON.parse(text)
        } catch {
          body = { raw: text.slice(0, 2000) }
        }
        if (response.ok) {
          cursor = (tokens.findIndex(entry => entry.id === token.id) + 1) % Math.max(1, tokens.length)
          activeTokenId = token.id
          cache.set(token.id, { ...(cache.get(token.id) ?? { id: token.id, balance: null, balanceUsd: null, used: null, group: null, username: null }), status: 'ok', error: null, checkedAt: started })
          return { status: response.status, body, token }
        }
        const message = typeof body === 'object' && body !== null && typeof body.error === 'object' && body.error !== null && typeof body.error.message === 'string' ? body.error.message : `HTTP ${response.status}`
        failures.push({ id: token.id, status: response.status, message })
        const unauthorized = response.status === 401 || response.status === 402 || response.status === 403
        cache.set(token.id, { ...(cache.get(token.id) ?? { id: token.id, balance: null, balanceUsd: null, used: null, group: null, username: null }), status: unauthorized ? 'error' : (cache.get(token.id)?.status ?? 'error'), error: message, checkedAt: started })
        if (!retryableFailure(response.status, body)) break
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        failures.push({ id: token.id, status: 0, message })
        cache.set(token.id, { ...(cache.get(token.id) ?? { id: token.id, balance: null, balanceUsd: null, used: null, group: null, username: null }), status: 'error', error: message, checkedAt: started })
      }
    }
    const summary = failures.map(failure => `${maskToken(tokens.find(t => t.id === failure.id)?.key ?? '')} (${failure.id}): ${failure.message}`).join('; ')
    throw new Error(`All JointPilot pool attempts failed. ${summary}`)
  }

  async function addToken(rawToken, label) {
    const token = typeof rawToken === 'string' ? rawToken.trim() : ''
    if (token.length === 0) throw new Error('Token must not be empty.')
    const meta = await readPoolMeta(ctx)
    const existing = await readPool(ctx)
    if (existing.tokens.some(entry => entry.key === token)) throw new Error('This token is already in the pool.')
    const id = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const probe = await fetchBalance({ id, key: token })
    if (probe.status !== 'ok') throw new Error(`Token validation failed: ${probe.error ?? 'unknown error'}`)
    await ctx.credentials.modifyRecord(tokenKey(id), async () => ({ kind: 'api-key', key: token }))
    meta.tokens.push({ id, label: typeof label === 'string' ? label.trim().slice(0, 60) : '', createdAt: Date.now() })
    await writePoolMeta(ctx, meta)
    cache.set(id, probe)
    return { id, snapshot: probe }
  }

  async function removeToken(id) {
    const meta = await readPoolMeta(ctx)
    if (!meta.tokens.some(entry => entry.id === id)) throw new Error(`Token "${id}" is not in the pool.`)
    meta.tokens = meta.tokens.filter(entry => entry.id !== id)
    if (meta.selectedTokenId === id) meta.selectedTokenId = undefined
    await writePoolMeta(ctx, meta)
    await ctx.credentials.deleteRecord(tokenKey(id))
    cache.delete(id)
    if (activeTokenId === id) activeTokenId = undefined
  }

  /** Remove every credential record this plugin owns (token secrets, pool metadata, orphans). */
  async function deletePoolData() {
    for (const entry of await ctx.credentials.listRecords()) {
      if (entry.key.startsWith(`${POOL_SCOPE}/`)) await ctx.credentials.deleteRecord(entry.key)
    }
    cache.clear()
  }

  /** Pin one token as the pool's current token; an empty id restores round-robin. */
  async function selectToken(id) {
    const meta = await readPoolMeta(ctx)
    if (id === '') {
      meta.selectedTokenId = undefined
    } else {
      if (!meta.tokens.some(entry => entry.id === id)) throw new Error(`Token "${id}" is not in the pool.`)
      meta.selectedTokenId = id
    }
    await writePoolMeta(ctx, meta)
  }

  /**
   * Parse batch-import text. Accepts `label: token` or `label：token` on one
   * line (half- or full-width colon), a label-only line followed by the token
   * on the next non-blank line, blank-line separated blocks, and bare token
   * lines without a label.
   * @returns Ordered `{ label, token }` entries.
   */
  function parseBatchImport(text) {
    const entries = []
    let pendingLabel = null
    for (const raw of String(text ?? '').split(/\r?\n/)) {
      const line = raw.trim()
      if (line === '') continue
      const sameLine = line.match(/^([^:：]+)[:：]\s*(\S.*)$/)
      if (sameLine !== null) {
        entries.push({ label: sameLine[1].trim(), token: sameLine[2].trim() })
        pendingLabel = null
        continue
      }
      const labelOnly = line.match(/^([^:：]+)[:：]$/)
      if (labelOnly !== null) {
        pendingLabel = labelOnly[1].trim()
        continue
      }
      entries.push({ label: pendingLabel ?? '', token: line })
      pendingLabel = null
    }
    return entries.filter(entry => entry.token.length > 0)
  }

  /** Validate and add every parsed entry; per-entry failures are collected, not fatal. */
  async function importTokens(text) {
    const entries = parseBatchImport(text)
    const results = []
    for (const entry of entries) {
      try {
        await addToken(entry.token, entry.label)
        results.push({ label: entry.label, ok: true, message: '' })
      } catch (error) {
        results.push({ label: entry.label, ok: false, message: error instanceof Error ? error.message : String(error) })
      }
    }
    await refreshBalances(true)
    return { results, added: results.filter(result => result.ok).length, failed: results.filter(result => !result.ok).length }
  }

  async function setTokenLabel(id, label) {
    const meta = await readPoolMeta(ctx)
    const entry = meta.tokens.find(token => token.id === id)
    if (entry === undefined) throw new Error(`Token "${id}" is not in the pool.`)
    entry.label = String(label).trim().slice(0, 60)
    await writePoolMeta(ctx, meta)
  }

  /** Persist volatile configuration edits through the profile config editor. */
  async function saveConfig(patch) {
    const editor = ctx.get('configEditor')
    const entry = ctx.fiber?.entry
    if (editor === undefined || entry === undefined) throw new Error('Configuration cannot be saved in this profile.')
    await editor.edit(entry, current => {
      const next = { ...current }
      if (typeof patch.baseUrl === 'string' && patch.baseUrl.trim().length > 0) next.baseUrl = patch.baseUrl.trim().replace(/\/+$/, '')
      if (typeof patch.autoSwitch === 'boolean') next.autoSwitch = patch.autoSwitch
      return next
    })
  }

  const json = (value, status = 200) => Response.json(value, { status })
  const readBody = async request => {
    try {
      return await request.json()
    } catch {
      return {}
    }
  }

  // ---------- LLM adapter: route `jointpilot` streams chat through the token pool ----------

  const textOf = content => content.filter(block => block.type === 'text').map(block => block.text).join('').trim()

  /**
   * Project DSH request messages onto the OpenAI chat format (reasoning
   * preserved when the model accepts it; images only for vision-marked models).
   * @param options - harness GenerateOptions for this request.
   * @param vision - whether the selected model is marked image-capable.
   */
  async function toOpenAIMessages(options, vision) {
    const out = []
    const attachments = vision ? ctx.get('attachments') : undefined
    if (typeof options.system === 'string' && options.system.trim().length > 0) out.push({ role: 'system', content: options.system })
    for (const message of options.messages) {
      if (message.role === 'system') {
        const text = textOf(message.content)
        if (text.length > 0) out.push({ role: 'system', content: text })
      } else if (message.role === 'developer') {
        // No toolUpdate support: the loop declares complete tool lists every request, so nothing projects here.
      } else if (message.role === 'user') {
        // OpenAI-compatible multimodal content: a string for text-only turns,
        // an ordered part list once any image appears. Images are base64 data
        // URLs read from the attachment store — the upstream never sees a path.
        const parts = []
        let images = 0
        for (const block of message.content) {
          if (block.type === 'text') {
            parts.push({ type: 'text', text: block.text })
          } else if (block.type === 'image') {
            if (block.offloaded === true) {
              // Offloaded images carry no bytes on this route; a placeholder keeps
              // the turn coherent instead of silently dropping the reference.
              parts.push({ type: 'text', text: `[image omitted: ${block.attachment.name ?? block.attachment.attachmentId}]` })
              continue
            }
            if (!vision) {
              throw new LlmError(`Model "${options.model}" is not marked as image-capable. Enable "Vision" for it in Settings → JointPilot token pool → Models.`, 'UNSUPPORTED_CONTENT')
            }
            if (attachments === undefined) throw new LlmError('Image input is unavailable: this profile has no attachment service.', 'UNSUPPORTED_CONTENT')
            const stored = await attachments.readImage(block.attachment, options.signal)
            images += 1
            parts.push({ type: 'image_url', image_url: { url: `data:${block.attachment.mediaType};base64,${Buffer.from(stored.data).toString('base64')}` } })
          }
        }
        const userContent = images === 0
          ? parts.map(part => part.text).filter(text => typeof text === 'string').join('\n')
          : parts
        out.push({ role: 'user', content: userContent })
      } else if (message.role === 'assistant') {

        const text = textOf(message.content)
        const reasoning = message.content.filter(block => block.type === 'reasoning').map(block => block.text).join('')
        const toolCalls = message.content
          .filter(block => block.type === 'tool-call')
          .map(block => ({ id: block.id, type: 'function', function: { name: block.name, arguments: block.arguments } }))
        const mapped = { role: 'assistant', content: text }
        if (reasoning.length > 0) mapped.reasoning_content = reasoning
        if (toolCalls.length > 0) mapped.tool_calls = toolCalls
        out.push(mapped)
      } else if (message.role === 'tool') {
        out.push({ role: 'tool', tool_call_id: message.toolCallId, content: textOf(message.content) })
      }
    }
    return out
  }

  /** Parse one OpenAI-compatible SSE body into harness StreamChunks. */
  async function* parseSSE(response) {
    if (response.body === null) throw new Error('JointPilot upstream returned an empty stream.')
    const reader = response.body.getReader()
    const decode = new TextDecoder()
    let pending = ''
    let buffer = ''
    const reasoning = { index: 0, open: false, text: '' }
    const text = { index: 1, open: false, text: '' }
    const toolBlocks = []
    let usage = null
    let finishReason = 'stop'
    const openBlock = state => {
      if (state.open) return undefined
      state.open = true
      return { type: 'block-start', index: state.index, blockType: state === reasoning ? 'reasoning' : 'text' }
    }
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decode.decode(value, { stream: true })
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          newline = buffer.indexOf('\n')
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (data === '' || data === '[DONE]') continue
          let chunk
          try {
            chunk = JSON.parse(data)
          } catch {
            continue
          }
          const choice = Array.isArray(chunk.choices) && chunk.choices.length > 0 ? chunk.choices[0] : undefined
          const delta = choice?.delta
          if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
            const start = openBlock(reasoning)
            if (start !== undefined) yield start
            reasoning.text += delta.reasoning_content
            yield { type: 'reasoning-delta', index: reasoning.index, text: delta.reasoning_content }
          }
          if (typeof delta?.content === 'string' && delta.content.length > 0) {
            const start = openBlock(text)
            if (start !== undefined) yield start
            text.text += delta.content
            yield { type: 'text-delta', index: text.index, text: delta.content }
          }
          if (Array.isArray(delta?.tool_calls)) {
            for (const call of delta.tool_calls) {
              const at = typeof call.index === 'number' ? call.index : 0
              let block = toolBlocks[at]
              if (block === undefined) {
                block = { index: 2 + at, open: false, id: '', name: '', arguments: '' }
                toolBlocks[at] = block
              }
              if (!block.open) {
                block.open = true
                yield { type: 'block-start', index: block.index, blockType: 'tool-call' }
              }
              if (typeof call.id === 'string' && call.id !== '') block.id = call.id
              if (typeof call.function?.name === 'string' && call.function.name !== '') block.name = call.function.name
              if (typeof call.function?.arguments === 'string' && call.function.arguments !== '') {
                block.arguments += call.function.arguments
                yield { type: 'tool-call-delta', index: block.index, id: block.id, name: block.name, argumentsDelta: call.function.arguments }
              }
            }
          }
          if (typeof choice?.finish_reason === 'string' && choice.finish_reason !== '') finishReason = choice.finish_reason
          if (chunk.usage !== undefined && chunk.usage !== null) {
            // TokenUsage optional fields must be ABSENT, not `undefined`:
            // the harness snapshots every StreamChunk with snapshotJsonValue,
            // which rejects any object holding an undefined-valued key.
            usage = {
              inputTokens: chunk.usage.prompt_tokens ?? 0,
              outputTokens: chunk.usage.completion_tokens ?? 0,
            }
            if (Number.isFinite(chunk.usage.total_tokens)) usage.totalTokens = chunk.usage.total_tokens
            if (Number.isFinite(chunk.usage.prompt_cache_hit_tokens)) usage.cacheReadTokens = chunk.usage.prompt_cache_hit_tokens
            if (Number.isFinite(chunk.usage.prompt_cache_miss_tokens)) usage.cacheWriteTokens = chunk.usage.prompt_cache_miss_tokens
            if (Number.isFinite(chunk.usage.completion_tokens_details?.reasoning_tokens)) usage.reasoningTokens = chunk.usage.completion_tokens_details.reasoning_tokens
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
    if (reasoning.open) yield { type: 'block-end', index: reasoning.index, block: { type: 'reasoning', text: reasoning.text } }
    if (text.open) yield { type: 'block-end', index: text.index, block: { type: 'text', text: text.text } }
    for (const block of toolBlocks) {
      if (block?.open === true) yield { type: 'block-end', index: block.index, block: { type: 'tool-call', id: block.id, name: block.name, arguments: block.arguments } }
    }
    if (usage !== null) yield { type: 'usage', usage }
    yield { type: 'finish', reason: finishReason === 'length' ? { kind: 'max-tokens' } : finishReason === 'tool_calls' ? { kind: 'tool-calls' } : { kind: 'stop' } }
  }

  /** Pool-backed adapter: the composer model `jointpilot/*` streams through the pool with token failover. */
  class JointPilotAdapter extends LlmAdapter {
    providerInfo() {
      return { id: PROVIDER_ID, name: 'JointPilot' }
    }

    async listModels() {
      const catalog = await modelCatalog(false)
      return catalog.map(entry => ({
        provider: PROVIDER_ID,
        id: entry.id,
        name: entry.id,
        inputModalities: entry.vision ? ['text', 'image'] : ['text'],
      }))
    }

    resolveModel(provider, model) {
      const perModel = modelSettings.get(model) ?? {}
      const global = Math.trunc(config.contextWindow.get())
      // Per-model override wins; the global config value remains the fallback.
      const window = isPositiveInt(perModel.contextWindow) ? perModel.contextWindow : (Number.isFinite(global) && global > 0 ? global : 128000)
      // `inputModalities` gates DSH's request assembly: declaring 'image'
      // without the vision flag would let an image reach a text-only route.
      const vision = perModel.vision === true
      // Official tiers govern Kimi K3 models; other models keep their
      // operator-declared list (if any). DSH validates any request effort
      // against this metadata before dispatch.
      const efforts = officialEffortsOf(model) ?? (Array.isArray(perModel.reasoningEfforts) ? perModel.reasoningEfforts : [])
      const reasoning = efforts.length > 0
        ? {
            efforts: efforts.map(id => ({ id, name: id.charAt(0).toUpperCase() + id.slice(1) })),
            ...(typeof perModel.defaultEffort === 'string' && efforts.includes(perModel.defaultEffort)
              ? { defaultEffort: perModel.defaultEffort } : {}),
          }
        : undefined
      return Promise.resolve({
        provider, id: model, name: model, inputModalities: vision ? ['text', 'image'] : ['text'],
        context: { contextWindow: window },
        ...(isPositiveInt(perModel.maxTokens) ? { defaultMaxTokens: perModel.maxTokens } : {}),
        ...(reasoning !== undefined ? { reasoning } : {}),
      })
    }

    async *stream(options) {
      // Ensure the per-model settings are loaded before deciding the wire shape.
      await modelCatalog(false)
      const perModel = modelSettings.get(options.model) ?? {}
      const vision = perModel.vision === true
      const body = {
        model: options.model,
        messages: await toOpenAIMessages(options, vision),
        stream: true,
        stream_options: { include_usage: true },
        ...(options.tools !== undefined && options.tools.length > 0
          ? { tools: options.tools.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } })) }
          : {}),
        // K3 models fix temperature at 1.0 upstream and reject other values,
        // so omit the field for them even if a caller passes a custom one.
        ...(omitsTemperature(options.model) || options.temperature === undefined
          ? {}
          : { temperature: options.temperature }),
        ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
        // DSH has already validated the effort against the model's declared
        // list; relay it as the OpenAI-compatible `reasoning_effort` field.
        ...(options.reasoningEffort !== undefined ? { reasoning_effort: options.reasoningEffort } : {}),
        ...(options.stop !== undefined && options.stop.length > 0 ? { stop: options.stop } : {}),
      }
      const result = await callPool('/chat/completions', {
        method: 'POST',
        headers: attributionHeaders(),
        body: JSON.stringify(body),
        signal: options.signal,
      }, undefined, true)
      yield* parseSSE(result.response)
    }
  }

  /**
   * Live model catalog: upstream ids merged with the operator's registry.
   *
   * The registry is authoritative for two things the upstream cannot report —
   * per-model image capability (`vision`) and models added by hand because the
   * deployment hides them from `/models`. Upstream lookup failures degrade to
   * the last good list so a network hiccup never empties the model picker.
   */
  let modelsCache = { at: 0, models: [] }
  /** Fast synchronous per-model settings lookup for resolveModel/stream. Filled by modelCatalog(). */
  const modelSettings = new Map()

  /** Build a case-insensitive glob matcher (`kimi-k2.*`, `*-preview`, exact ids). */
  function excludedModelMatcher() {
    const patterns = (config.excludeModels.get() ?? [])
      .filter(value => typeof value === 'string' && value.trim() !== '')
      .map(value => value.trim().toLowerCase())
    return id => {
      const lower = id.toLowerCase()
      return patterns.some(pattern => {
        if (!pattern.includes('*')) return lower === pattern
        const escaped = pattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')
        return new RegExp(`^${escaped}$`).test(lower)
      })
    }
  }

  /**
   * @param force - bypass the 60s upstream cache (used by the refresh action).
   * @returns `{ id, vision, manual, upstream, settings? }` entries, manual ones first.
   */
  async function modelCatalog(force) {
    const now = Date.now()
    const registry = await readModelRegistry(ctx)
    // Keep settings for every registry entry so an in-flight session on a
    // hidden model still resolves normally; only the visible catalog filters.
    modelSettings.clear()
    for (const entry of registry) modelSettings.set(entry.id, { vision: entry.vision === true, ...(entry.settings ?? {}) })
    const isExcluded = excludedModelMatcher()
    let upstream = modelsCache.models
    if (force === true || now - modelsCache.at >= 60000) {
      try {
        const result = await callPool('/models', { headers: attributionHeaders() })
        const fetched = (Array.isArray(result.body?.data) ? result.body.data : [])
          .filter(entry => typeof entry?.id === 'string' && entry.id !== '')
          .map(entry => entry.id)
        modelsCache = { at: now, models: fetched }
        upstream = fetched
      } catch {
        // Keep the previous list; the caller still sees registry-only models.
      }
    }
    const registered = new Map(registry.map(entry => [entry.id, entry]))
    const seen = new Set()
    const catalog = []
    for (const entry of registry) {
      if (entry.manual !== true) continue
      if (isExcluded(entry.id)) continue
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      const efforts = officialEffortsOf(entry.id)
      catalog.push({
        id: entry.id, vision: entry.vision === true, manual: true, upstream: upstream.includes(entry.id),
        ...(efforts !== undefined ? { efforts } : {}),
        ...(entry.settings !== undefined ? { settings: entry.settings } : {}),
      })
    }
    for (const id of upstream) {
      if (isExcluded(id)) continue
      if (seen.has(id)) continue
      seen.add(id)
      const registryEntry = registered.get(id)
      const efforts = officialEffortsOf(id)
      catalog.push({
        id, vision: registryEntry?.vision === true, manual: false, upstream: true,
        ...(efforts !== undefined ? { efforts } : {}),
        ...(registryEntry?.settings !== undefined ? { settings: registryEntry.settings } : {}),
      })
    }
    return catalog
  }

  // Warm the settings lookup once at startup so an early resolveModel (e.g. a
  // compaction right after boot) already sees per-model overrides; failures
  // are harmless since every later call re-fills the map through modelCatalog.
  void modelCatalog(false).catch(() => {})

  // The adapter registration handle is owned by the llm service's fiber, not
  // ours: a plain plugin reload would otherwise leave the old route behind and
  // make the next registerAdapter throw DUPLICATE_ADAPTER. Track handles
  // process-wide and dispose the previous one before registering afresh.
  // Direct ctx.llm access (like dsh-llm-pi-ai): registration failure then
  // fails this fiber loudly instead of vanishing in a derived context.
  {
    const registrations = globalThis.__dshJointpilotAdapterRegistrations ??= new Map()
    const previous = registrations.get(PROVIDER_ID)
    if (previous !== undefined) {
      registrations.delete(PROVIDER_ID)
      try { previous() } catch { /* already released */ }
    }
    const handle = ctx.llm.registerAdapter([PROVIDER_ID], new JointPilotAdapter())
    registrations.set(PROVIDER_ID, handle)
    ctx.effect(() => () => {
      registrations.delete(PROVIDER_ID)
      handle()
    }, 'jointpilot-pool: llm adapter route')
  }

  // Uninstall cleanup: disabling keeps the bundle row in the profile patch,
  // remove_bundle deletes it. Check after the profile write has landed, and
  // only then delete the token data — a disable must not lose the pool.
  ctx.effect(() => () => {
    setTimeout(() => { void cleanupIfUninstalled() }, 1500)
  }, 'jointpilot-pool: uninstall data cleanup')

  async function cleanupIfUninstalled() {
    const dir = process.env.DSH_PROFILE_DIR
    if (typeof dir !== 'string' || dir === '') return
    try {
      const patch = await readFile(join(dir, 'cordis.patch.yml'), 'utf8')
      if (patch.includes('dsh-jointpilot-pool')) return
      await deletePoolData()
    } catch {
      // Unreadable profile: keep the data rather than risk a wrong delete.
    }
  }

  // Owner-only JSON API for the browser half (the connection layer rejects non-owner peers).
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/jointpilot-pool/state',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      await refreshBalances(false)
      return json(await publicState())
    },
  }), 'jointpilot-pool: state route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/jointpilot-pool/tokens',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      const body = await readBody(request)
      try {
        await addToken(body.token, body.label)
        await refreshBalances(true)
        return json(await publicState())
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  }), 'jointpilot-pool: add token route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/jointpilot-pool/tokens/remove',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      const body = await readBody(request)
      try {
        await removeToken(String(body.id ?? ''))
        return json(await publicState())
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  }), 'jointpilot-pool: remove token route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/jointpilot-pool/tokens/label',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      const body = await readBody(request)
      try {
        await setTokenLabel(String(body.id ?? ''), body.label)
        return json(await publicState())
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  }), 'jointpilot-pool: label token route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/jointpilot-pool/tokens/select',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      const body = await readBody(request)
      try {
        await selectToken(String(body.id ?? ''))
        return json(await publicState())
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  }), 'jointpilot-pool: select token route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/jointpilot-pool/tokens/import',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      const body = await readBody(request)
      try {
        const outcome = await importTokens(body.text)
        return json({ ...outcome, state: await publicState() })
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  }), 'jointpilot-pool: batch import route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/jointpilot-pool/tokens/refresh',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async () => {
      await refreshBalances(true)
      return json(await publicState())
    },
  }), 'jointpilot-pool: refresh route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/jointpilot-pool/config',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      const body = await readBody(request)
      try {
        await saveConfig(body)
        return json(await publicState())
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  }), 'jointpilot-pool: config route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/jointpilot-pool/models',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      try {
        return json({ models: await modelCatalog(false) })
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  }), 'jointpilot-pool: models route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/jointpilot-pool/models/refresh',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async () => {
      try {
        // Force past the 60s cache so the button always reflects upstream.
        const models = await modelCatalog(true)
        ctx.emit('llm/models-updated', PROVIDER_ID)
        return json({ models })
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  }), 'jointpilot-pool: refresh models route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/jointpilot-pool/models/add',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      const body = await readBody(request)
      try {
        const id = String(body.id ?? '').trim()
        if (id === '') throw new Error('Model id is required.')
        if (/\s/.test(id)) throw new Error('Model id cannot contain whitespace.')
        const registry = await readModelRegistry(ctx)
        const existing = registry.find(entry => entry.id === id)
        if (existing !== undefined) {
          existing.manual = true
          if (typeof body.vision === 'boolean') existing.vision = body.vision
        } else {
          registry.push({ id, vision: body.vision === true, manual: true })
        }
        await writeModelRegistry(ctx, registry)
        ctx.emit('llm/models-updated', PROVIDER_ID)
        return json({ models: await modelCatalog(false) })
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  }), 'jointpilot-pool: add model route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/jointpilot-pool/models/update',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      const body = await readBody(request)
      try {
        const id = String(body.id ?? '').trim()
        if (id === '') throw new Error('Model id is required.')
        const registry = await readModelRegistry(ctx)
        let entry = registry.find(item => item.id === id)
        if (entry === undefined) {
          entry = { id, vision: false, manual: false }
          registry.push(entry)
        }
        if (typeof body.vision === 'boolean') entry.vision = body.vision
        if (body.settings !== undefined) entry.settings = applySettingsPatch(entry.settings, body.settings, id)
        await writeModelRegistry(ctx, registry)
        ctx.emit('llm/models-updated', PROVIDER_ID)
        return json({ models: await modelCatalog(false) })
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  }), 'jointpilot-pool: update model route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/jointpilot-pool/models/remove',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      const body = await readBody(request)
      try {
        const id = String(body.id ?? '').trim()
        if (id === '') throw new Error('Model id is required.')
        const registry = await readModelRegistry(ctx)
        // Dropping a manual model removes it entirely; an upstream model can
        // only lose its overrides, since the deployment still advertises it.
        const kept = registry.filter(entry => entry.id !== id)
        await writeModelRegistry(ctx, kept)
        ctx.emit('llm/models-updated', PROVIDER_ID)
        return json({ models: await modelCatalog(false) })
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  }), 'jointpilot-pool: remove model route')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/jointpilot-pool/chat',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async request => {
      const body = await readBody(request)
      try {
        const result = await callPool('/chat/completions', {
          method: 'POST',
          body: JSON.stringify({
            model: String(body.model ?? ''),
            messages: Array.isArray(body.messages) ? body.messages : [],
            ...(typeof body.temperature === 'number' && !omitsTemperature(String(body.model ?? ''))
              ? { temperature: body.temperature } : {}),
            ...(typeof body.maxTokens === 'number' ? { max_tokens: Math.trunc(body.maxTokens) } : {}),
            stream: false,
          }),
        }, body.tokenId)
        const choice = Array.isArray(result.body?.choices) && result.body.choices.length > 0 ? result.body.choices[0] : null
        return json({
          content: choice?.message?.content ?? '',
          model: result.body?.model ?? body.model,
          usage: result.body?.usage ?? null,
          tokenId: result.token.id,
        })
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 400)
      }
    },
  }), 'jointpilot-pool: chat route')

  const renderValue = (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
  const errorValue = message => ({ error: message })

  ctx.tools.register(defineTool({
    name: 'jointpilot_balance',
    description: 'Refresh and report JointPilot (New API) token pool balances: one entry per configured token plus an aggregate, in USD. Use to check which tokens still have quota before or after model calls.',
    parameters: {
      refresh: { type: 'boolean', description: 'true to force a fresh balance query for every token; omitted or false respects the per-token refresh throttle.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          tokens: { type: 'array' },
          aggregate: { type: 'object', additionalProperties: true },
        },
      },
      render: renderValue,
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      await refreshBalances(args?.refresh === true)
      const state = await publicState()
      return { tokens: state.tokens, aggregate: state.aggregate }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'jointpilot_models',
    description: 'List models available through the JointPilot (New API) token pool (GET /v1/models), using pool tokens with automatic switching on token failures.',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true, properties: { models: { type: 'array' } } },
      render: renderValue,
    },
    isConcurrencySafe: () => true,
    async execute() {
      try {
        const catalog = await modelCatalog(false)
        return { models: catalog.map(entry => entry.id) }
      } catch (error) {
        return errorValue(error instanceof Error ? error.message : String(error))
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'jointpilot_chat',
    description: 'Chat with a model through the JointPilot (New API) token pool. Sends the request to one pool token; when the token fails with an auth, quota, or rate-limit error, the pool automatically switches to the next token (disable with autoSwitch in Settings → JointPilot token pool). Use jointpilot_models to discover model ids.',
    parameters: {
      model: { type: 'string', required: true, description: 'Model id, e.g. "deepseek-chat". List ids with jointpilot_models.' },
      messages: { type: 'array', required: true, description: 'OpenAI-style chat messages, e.g. [{ "role": "user", "content": "Hello" }].', items: { type: 'object', additionalProperties: true } },
      temperature: { type: 'number', description: 'Optional sampling temperature.' },
      maxTokens: { type: 'integer', description: 'Optional max tokens for the reply.' },
      tokenId: { type: 'string', description: 'Optional pool token id to force for this call; omitted uses round-robin over the pool.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          content: { type: 'string' },
          model: { type: 'string' },
          usage: { type: 'object', additionalProperties: true },
          tokenId: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: renderValue,
    },
    async execute(args) {
      try {
        if (typeof args?.model !== 'string' || args.model.length === 0) throw new Error('model must be a non-empty string.')
        if (!Array.isArray(args.messages) || args.messages.length === 0) throw new Error('messages must be a non-empty array.')
        const result = await callPool('/chat/completions', {
          method: 'POST',
          body: JSON.stringify({
            model: args.model,
            messages: args.messages,
            ...(typeof args.temperature === 'number' && !omitsTemperature(args.model)
              ? { temperature: args.temperature } : {}),
            ...(typeof args.maxTokens === 'number' ? { max_tokens: Math.trunc(args.maxTokens) } : {}),
            stream: false,
          }),
        }, args.tokenId)
        const choice = Array.isArray(result.body?.choices) && result.body.choices.length > 0 ? result.body.choices[0] : null
        const content = typeof choice?.message?.content === 'string' ? choice.message.content : ''
        return { content, model: typeof result.body?.model === 'string' ? result.body.model : args.model, usage: result.body?.usage ?? null, tokenId: result.token.id }
      } catch (error) {
        return errorValue(error instanceof Error ? error.message : String(error))
      }
    },
  }))
}
