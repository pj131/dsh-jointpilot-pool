# dsh-jointpilot-pool

**English | [中文](./README.md)**

Pool JointPilot (New API) access tokens so DeepSeek Harness (DSH) can call models through them in bulk, automatically switching to the next token on auth, quota, or rate-limit failures — with batch import, per-token balances, a click-to-select "current token", and a live balance readout near the composer. The plugin registers a **JointPilot** provider in the model directory and supplies official context, output-cap, and reasoning-effort settings for Kimi K3 models.

## Install

**From GitHub** (recommended):

In the DSH GUI: **Plugins → Add plugin** → paste `https://github.com/pj131/dsh-jointpilot-pool` → install → enable the bundle.

A Gitee mirror is also available: `https://gitee.com/pjie131/dsh-jointpilot-pool.git`.

**Local directory** (development):

```bash
dsh plugin --profile web add /path/to/dsh-jointpilot-pool
```

Requires a DSH web profile (the plugin contributes browser UI). Token secrets are stored in the DSH credential store, never in configuration.

## Usage

### 1. Add tokens

Open **Settings → JointPilot token pool** (sidebar entry) and paste a token (`sk-…`) into the add row, optionally with a label. Each token is validated against the configured New API deployment before it is stored; invalid tokens are rejected with the upstream message.

- Supports two credential kinds on the upstream: API keys (`sk-…`, balance via the OpenAI-compatible billing endpoints) and user access tokens (balance via `/api/user/self`).
- The same upstream token can only be added once.
- **Batch import**: expand "Batch import" in the token card, one token per line. Accepts `Label A: sk-…`, `Label A:` followed by a token on the next line, or bare tokens. Each entry is validated individually and a success/failure report is shown without aborting the rest.
- **Labels and removal**: click a token's label to edit it (saved on blur or Enter); each row has a remove button; the summary card's Refresh button forces a balance recheck for all tokens.

### 2. Read balances

All balance views refresh every **90 seconds** and are shown **only when the current model belongs to the JointPilot provider** (hidden on other providers to avoid a misleading signal):

- **Settings page**: the summary card shows the aggregate balance, healthy token count, last-updated time, and the token that served the most recent call; each token row shows its balance (USD), quota used, group, and status or last-checked time.
- **Composer tool row**: a balance chip beside the model selector shows the **selected token's** balance, or the aggregate in auto mode. Click it for the live pool popover — aggregate balance, healthy count, current token, per-token rows, and a refresh button.
- **Ambient readout**: a compact readout on the New Session options row and below the active-session composer shows either `balance · label` (selected token) or `total · healthy/count` (auto mode).

### 3. Pick the current token

In the composer pool popover, click any token row to make it the **current token** (checkmark), or click **Auto (round-robin)** to let the pool rotate. The current token leads every model call; when auto-switch is enabled and the current token fails (auth, quota, rate limit, or no available channel), the call transparently falls through to the next token. The popover also shows the token that served the most recent call, which may differ from the manually selected one.

### 4. Chat with pooled models (model selector)

The plugin registers a **JointPilot** provider in the model directory (Settings → Models and the composer menu). Pick any JointPilot model there and chat normally: requests stream through the token pool, the **current token** serves first, and a failure (auth, quota, rate limit, no available channel) transparently falls through to the next token when auto-switch is on. Switching the current token in the pool popover takes effect on the next message. Per-model settings (context window, default max output, default effort) apply automatically to that model's conversations.

### 5. Manage the model list

Settings → JointPilot token pool → **Models** lists the deployment's `/v1/models` output together with models you add by hand (useful when the deployment hides a model from that endpoint).

- **Refresh list** bypasses the 60-second upstream cache and reports what the deployment currently advertises.
- **Add** registers a model id manually; hand-added models are listed first and can be removed again.
- **Vision** marks a model as image-capable. Flagged models advertise `image` in their input modalities and receive images as OpenAI `image_url` parts; unflagged models reject images with a message pointing at this toggle.
- **Settings** (per model) opens an inline editor for parameter overrides; models with overrides show a "configured" badge:
  - **Context window**: select-only dropdown with `200k` / `500k` / `1m` (1,048,576, the official K3 window); defaults to the top tier.
  - **Default max output**: select-only dropdown with `32k` / `64k` / `128k` (131,072, the official Kimi K3 default); defaults to the top tier.
  - **Default effort**: a dropdown of the model's official `reasoning_effort` tiers (`low` / `high` / `max` for `kimi-k3` and `kimi-k3.1-pro`; `low` / `medium` / `high` / `xhigh` / `max` for `kimi-k3.2-flash`), sent upstream verbatim. Upstream default is `max`; "None" leaves the parameter unset. Temperature is fixed at `1.0` upstream and is not editable.
- If `/v1/models` is unreachable, the list keeps the last good result plus your manual entries instead of going empty.
- Models hidden via `excludeModels` (e.g. retiring model families) do not appear in the settings list or in `jointpilot_models`; hiding does not interrupt in-flight sessions.

Model flags and parameter overrides are stored in the credential store (`jointpilot-pool/models`), so they survive restarts and are removed together with the token pool on uninstall.

### 6. Call models from agents

Three tools are registered for the agent:

| Tool | Purpose |
| --- | --- |
| `jointpilot_balance` | Refresh/report pool balances in USD; pass `{"refresh": true}` to force a refresh. |
| `jointpilot_models` | List models reachable through the pool (with `excludeModels` applied). |
| `jointpilot_chat` | OpenAI-style one-shot chat completion (`model`, `messages`, optional `temperature` / `maxTokens` / `tokenId`). |

Example flow: call `jointpilot_models` to discover model ids, then `jointpilot_chat` with `{"model": "kimi-k3.2-flash", "messages": [{"role": "user", "content": "hi"}]}`. Non-streaming; returns the complete reply plus usage and the pool token that served it. For Kimi K3 models `jointpilot_chat` automatically ignores any `temperature` argument (fixed at `1.0` upstream); `tokenId` pins a specific pool token for the call.

## Configuration

All settings have working defaults; override in the plugin row config if needed:

| Field | Default | Meaning |
| --- | --- | --- |
| `baseUrl` | `https://new-api.jointpilot.com/v1` | New API compatible base URL. |
| `autoSwitch` | `true` | Retry a failed model call with the next pool token. |
| `contextWindow` | `128000` | Global context-window fallback; applies only to models without a per-model override. |
| `requestTimeoutMs` | `60000` | Timeout for model requests. |
| `refreshMinIntervalMs` | `30000` | Per-token balance refresh throttle. |
| `balanceRetries` | `3` | Attempts per token before a balance failure is reported. |
| `balanceRetryDelayMs` | `400` | Delay between attempts, growing linearly (attempt × value). |
| `balanceTimeoutMs` | `15000` | Per-attempt timeout for balance probes. |
| `balanceRetryBudgetMs` | `20000` | Total wall-clock budget for one token's attempts. |
| `excludeModels` | `["kimi-k2.*", "kimi-k2"]` | Model ids to hide from the catalog (`*` wildcards supported). Defaults to the retired Kimi K2 family that the upstream still advertises; set to `[]` to show them again. |

Transient balance failures (connection errors, timeouts, `408`/`425`/`429`/`5xx`) are retried up to `balanceRetries` times, so a cold-start hiccup no longer marks a healthy token as broken. A credential the upstream actively rejects is reported immediately without retrying, since repeating it would fail identically.

## How tokens are stored

Token secrets live in the DSH credential store (one `api-key` record per token, scope `jointpilot-pool`), never in `cordis.patch.yml`. Pool order, labels, and the selected token live in one owner-defined grant record. Uninstalling the bundle deletes every record the plugin owns; disabling it does not.

## Balance semantics

- API keys (`sk-…`): `GET /v1/dashboard/billing/subscription` (hard limit) minus `GET /v1/dashboard/billing/usage` (cents) → remaining USD.
- User access tokens: `GET /api/user/self` → `quota / 500000` USD.
- A token shown as "Error" failed its last balance or model call; model calls skip it automatically when auto-switch is on.

## Limitations

- Image input is supported only for models you mark as **Vision**; it is rejected with a clear error for every other model.
- Kimi K3 models fix `temperature = 1.0` upstream: no temperature setting is exposed, and the plugin omits `temperature` entirely for these models so the upstream default applies. Callers such as prompt optimizers passing a custom temperature therefore do not fail.
- Thinking intensity is sent via OpenAI-compatible `reasoning_effort`, with dropdown tiers taken from the official model parameter table. Selecting "None" omits the parameter and lets the upstream default apply (K3 official default is `max`). If your New API deployment does not support that field, choose "None".
- `jointpilot_chat` (the agent tool) is non-streaming; the composer route streams normally.
- The browser UI talks to the Host over owner-only `/api/jointpilot-pool/*` routes; other peers are rejected by the connection layer.

## Releasing and updating (maintainers)

Two zero-dependency Node scripts are included; both use the official npm registry (`https://registry.npmjs.org/`):

- **Release**: `node scripts/release.mjs [patch|minor|major|x.y.z]`
  - Verifies a clean tree and npm identity, bumps the version, syntax-checks `index.js`/`client.js`, commits and tags `vX.Y.Z`, pushes to `origin` and `gitee`, runs `npm publish`, and polls until the new version is live on npm.
  - On headless machines, export `NPM_TOKEN` first; add `NPM_OTP` if the account requires a 2FA code to publish.
  - `--dry-run` previews the steps; `--skip-push` skips git pushes.
- **Update local install**: `node scripts/update.mjs [--profile web]`
  - Compares the npm latest version with the installed one and runs `dsh plugin --profile <name> update dsh-jointpilot-pool` when newer. Requires an npm-package-name installation.

## License

[MIT](./LICENSE)
