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

import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'

const DEFAULT_BASE_URL = 'https://new-api.jointpilot.com/v1'
const POOL_SCOPE = 'jointpilot-pool'
const META_RECORD_ID = 'pool-meta'
/** Credential record ids must be lowercase hyphenated identifiers (`/^[a-z][a-z0-9-]*$/`). */
const metaKey = `${POOL_SCOPE}/${META_RECORD_ID}`
const tokenKey = id => `${POOL_SCOPE}/${id}`

/** New API reports quota in units where 500000 == $1 (one-api convention). */
const QUOTA_PER_USD = 500000

/** Failure texts that mean "this token cannot serve this request" — switch to the next one. */
const RETRYABLE_MESSAGE = /quota|insufficient|balance|rate\s*limit|额度|限流|余额不足|model_not_found|no available channel/i

/** Volatile configuration: editable in place from the settings UI, defaults need no patch row. */
export const Config = z.object({
  baseUrl: z.string().default(DEFAULT_BASE_URL).volatile(),
  autoSwitch: z.boolean().default(true).volatile(),
  requestTimeoutMs: z.number().default(60000).volatile(),
  refreshMinIntervalMs: z.number().default(30000).volatile(),
})

export const inject = ['connection', 'credentials', 'tools']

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
  await ctx.credentials.modifyRecord(metaKey, async () => ({ kind: 'grant', payload: meta }))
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
      tokens.push({ ...entry, id, label: labels.get(id) ?? '' })
    }
    const anyChecked = tokens.some(entry => entry.checkedAt !== null && entry.checkedAt !== undefined)
    const latest = tokens.reduce((max, entry) => Math.max(max, entry.checkedAt ?? 0), 0)
    return {
      config: { baseUrl: baseUrlOf(config), autoSwitch: config.autoSwitch.get() === true },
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
  async function fetchBalance(token) {
    const base = baseUrlOf(config)
    const origin = apiOriginOf(base)
    const started = Date.now()
    const timeout = Math.max(5000, config.requestTimeoutMs.get())

    const userSelfSnapshot = async () => {
      try {
        const response = await fetch(`${origin}/api/user/self`, {
          headers: { authorization: `Bearer ${token.key}` },
          signal: AbortSignal.timeout(timeout),
        })
        const body = await response.json().catch(() => null)
        if (body !== null && typeof body === 'object' && body.success === false) return null
        const data = body !== null && typeof body === 'object' && typeof body.data === 'object' && body.data !== null ? body.data : null
        if (data === null) return null
        const quota = typeof data.quota === 'number' ? data.quota : (typeof data.quota === 'string' ? Number(data.quota) : NaN)
        const used = typeof data.used_quota === 'number' ? data.used_quota : (typeof data.used_quota === 'string' ? Number(data.used_quota) : null)
        return {
          status: 'ok',
          balance: Number.isFinite(quota) ? quota : null,
          balanceUsd: Number.isFinite(quota) ? roundUsd(quota) : null,
          used: Number.isFinite(used) ? used : null,
          group: typeof data.group === 'string' ? data.group : null,
          username: typeof data.username === 'string' ? data.username : (typeof data.display_name === 'string' ? data.display_name : null),
          error: null,
        }
      } catch {
        return null
      }
    }

    const billingSnapshot = async () => {
      try {
        const subscription = await fetch(`${base}/dashboard/billing/subscription`, {
          headers: { authorization: `Bearer ${token.key}` },
          signal: AbortSignal.timeout(timeout),
        })
        const subscriptionBody = await subscription.json().catch(() => null)
        const hardLimit = typeof subscriptionBody?.hard_limit_usd === 'number' ? subscriptionBody.hard_limit_usd : NaN
        if (!subscription.ok || !Number.isFinite(hardLimit)) return null
        const usage = await fetch(`${base}/dashboard/billing/usage`, {
          headers: { authorization: `Bearer ${token.key}` },
          signal: AbortSignal.timeout(timeout),
        })
        const usageBody = await usage.json().catch(() => null)
        const totalUsage = typeof usageBody?.total_usage === 'number' ? usageBody.total_usage : (typeof usageBody?.total_usage === 'string' ? Number(usageBody.total_usage) : 0)
        const usedUsd = Number.isFinite(totalUsage) ? totalUsage / 100 : 0
        const balanceUsd = Math.round((hardLimit - usedUsd) * 10000) / 10000
        return {
          status: 'ok',
          balance: Math.round(balanceUsd * QUOTA_PER_USD),
          balanceUsd,
          used: Math.round(usedUsd * QUOTA_PER_USD),
          group: null,
          username: null,
          error: null,
        }
      } catch {
        return null
      }
    }

    const strategies = typeof token.key === 'string' && token.key.startsWith('sk-')
      ? [billingSnapshot, userSelfSnapshot]
      : [userSelfSnapshot, billingSnapshot]
    for (const strategy of strategies) {
      const snapshot = await strategy()
      if (snapshot !== null) return { id: token.id, checkedAt: started, ...snapshot }
    }
    return { id: token.id, status: 'error', balance: null, balanceUsd: null, used: null, group: null, username: null, error: 'invalid token or no balance API available for this credential type', checkedAt: started }
  }

  async function refreshBalances(force = false) {
    if (refreshInFlight !== undefined) return refreshInFlight
    refreshInFlight = (async () => {
      const pool = await readPool(ctx)
      const minInterval = Math.max(0, config.refreshMinIntervalMs.get())
      for (const token of pool.tokens) {
        const previous = cache.get(token.id)
        if (!force && previous?.checkedAt !== undefined && previous.checkedAt !== null && Date.now() - previous.checkedAt < minInterval) continue
        const entry = await fetchBalance(token)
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
   * @returns `{ status, body, token }` of the first successful attempt.
   */
  async function callPool(path, init = {}, preferredTokenId) {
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
    const summary = failures.map(failure => `${maskToken(pool.find(t => t.id === failure.id)?.key ?? '')} (${failure.id}): ${failure.message}`).join('; ')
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
            ...(typeof body.temperature === 'number' ? { temperature: body.temperature } : {}),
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
        const result = await callPool('/models')
        const models = Array.isArray(result.body?.data) ? result.body.data.map(entry => (typeof entry?.id === 'string' ? entry.id : String(entry?.id ?? ''))).filter(Boolean) : []
        return { models }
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
            ...(typeof args.temperature === 'number' ? { temperature: args.temperature } : {}),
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
