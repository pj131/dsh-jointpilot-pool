# dsh-jointpilot-pool

**English | [中文](./README.zh.md)**

Pool JointPilot (New API) access tokens so DeepSeek Harness (DSH) can call models through them in bulk, automatically switching to the next token on auth, quota, or rate-limit failures — with per-token balances, a click-to-select "current token", and a live balance readout near the composer.

## Install

**From GitHub** (recommended):

In the DSH GUI: **Plugins → Add plugin** → paste `https://github.com/pj131/dsh-jointpilot-pool` → install → enable the bundle.

**Local directory** (development):

```bash
dsh plugin --profile web add /path/to/dsh-jointpilot-pool
```

Requires a DSH web profile (the plugin contributes browser UI). Token secrets are stored in the DSH credential store, never in configuration.

## Usage

### 1. Add tokens

Open **Settings → JointPilot 令牌池** and paste a token (`sk-…`) into the add row, optionally with a label. Each token is validated against the configured New API deployment before it is stored; invalid tokens are rejected with the upstream message.

- Supports two credential kinds on the upstream: API keys (`sk-…`, balance via the OpenAI-compatible billing endpoints) and user access tokens (balance via `/api/user/self`).
- The same upstream token can only be added once.

### 2. Read balances

- **Settings page**: per-token balance (USD), quota used, group, and last-checked time, plus the aggregate card.
- **Composer tool row**: a balance chip beside the model selector (the row with permission / plan / model) shows the **selected token's** balance, or the aggregate in auto mode; click it for the live pool popover — aggregate balance, per-token rows, and a refresh button. It refreshes every 90 seconds. The New Session row shows the same chip on blank sessions.

### 3. Pick the current token

In the composer pool popover, click any token row to make it the **current token** (checkmark), or click **Auto (round-robin)** to let the pool rotate. The current token leads every model call; when auto-switch is enabled and the current token fails (auth, quota, rate limit, or no available channel), the call transparently falls through to the next token.

### 4. Chat with pooled models (model selector)

The plugin registers a **JointPilot** provider in the model directory (Settings → Models and the composer menu). Pick any JointPilot model there and chat normally: requests stream through the token pool, the **current token** serves first, and a failure (auth, quota, rate limit, no available channel) transparently falls through to the next token when auto-switch is on. Switching the current token in the pool popover takes effect on the next message.

### 5. Manage the model list

Settings → JointPilot token pool → **Models** lists the deployment's `/v1/models` output together with models you add by hand (useful when the deployment hides a model from that endpoint).

- **Refresh list** bypasses the 60-second upstream cache and reports what the deployment currently advertises.
- **Add** registers a model id manually; hand-added models are listed first and can be removed again.
- **Vision** marks a model as image-capable. Flagged models advertise `image` in their input modalities and receive images as OpenAI `image_url` parts; unflagged models reject images with a message pointing at this toggle.
- **Settings** (per model) opens an inline editor for parameter overrides; models with overrides show a "configured" badge:
  - **Context window**: select-only dropdown with `200k` / `500k` / `1m` (1,048,576, the official K3 window); defaults to the top tier.
  - **Default max output**: select-only dropdown with `32k` / `64k` / `128k` (131,072, the official Kimi K3 default); defaults to the top tier.
  - **Default temperature**: used when the request sets none; a request-level temperature always wins.
  - **Reasoning efforts**: all tiers are selectable by default; picking a default effort automatically enables that tier. Checked efforts are declared to the harness and sent upstream verbatim as `reasoning_effort`. Official Kimi K3 tiers are `low` / `high` / `max` (plus `medium` / `xhigh` for `kimi-k3.2-flash`), with upstream default `max`. Uncheck all when the model has no thinking intensity — unconfigured models never send the parameter.
- If `/v1/models` is unreachable, the list keeps the last good result plus your manual entries instead of going empty.

Model flags and parameter overrides are stored in the credential store (`jointpilot-pool/models`), so they survive restarts and are removed together with the token pool on uninstall.

### 6. Call models from agents

Three tools are registered for the agent:

| Tool | Purpose |
| --- | --- |
| `jointpilot_balance` | Refresh/report pool balances in USD. |
| `jointpilot_models` | List models reachable through the pool. |
| `jointpilot_chat` | OpenAI-style one-shot chat completion (`model`, `messages`, optional `temperature` / `maxTokens` / `tokenId`). |

Example flow: call `jointpilot_models` to discover model ids, then `jointpilot_chat` with `{"model": "kimi-k2.8-preview", "messages": [{"role": "user", "content": "hi"}]}`. Non-streaming; returns the complete reply plus usage and the pool token that served it.

## Configuration

All settings have working defaults; override in the plugin row config if needed:

| Field | Default | Meaning |
| --- | --- | --- |
| `baseUrl` | `https://new-api.jointpilot.com/v1` | New API compatible base URL. |
| `autoSwitch` | `true` | Retry a failed model call with the next pool token. |
| `requestTimeoutMs` | `60000` | Timeout for model requests. |
| `refreshMinIntervalMs` | `30000` | Per-token balance refresh throttle. |
| `balanceRetries` | `3` | Attempts per token before a balance failure is reported. |
| `balanceRetryDelayMs` | `400` | Delay between attempts, growing linearly (attempt × value). |
| `balanceTimeoutMs` | `15000` | Per-attempt timeout for balance probes. |
| `balanceRetryBudgetMs` | `20000` | Total wall-clock budget for one token's attempts. |
| `excludeModels` | `[]` | Model ids to hide from the catalog (`*` wildcards supported, e.g. `kimi-k2.*` to retire a family the upstream still advertises). |

Transient balance failures (connection errors, timeouts, `408`/`425`/`429`/`5xx`) are retried up to `balanceRetries` times, so a cold-start hiccup no longer marks a healthy token as broken. A credential the upstream actively rejects is reported immediately without retrying, since repeating it would fail identically.

## How tokens are stored

Token secrets live in the DSH credential store (one `api-key` record per token, scope `jointpilot-pool`), never in `cordis.patch.yml`. Pool order, labels, and the selected token live in one owner-defined grant record. Uninstalling the bundle deletes every record the plugin owns; disabling it does not.

## Balance semantics

- API keys (`sk-…`): `GET /v1/dashboard/billing/subscription` (hard limit) minus `GET /v1/dashboard/billing/usage` (cents) → remaining USD.
- User access tokens: `GET /api/user/self` → `quota / 500000` USD.
- A token shown as "Error" failed its last balance or model call; model calls skip it automatically when auto-switch is on.

## Limitations

- Image input is supported only for models you mark as **Vision**; it is rejected with a clear error for every other model.
- Thinking intensity works only when the upstream accepts OpenAI-style `reasoning_effort`; enabling efforts for a model that does not support it yields upstream errors. Models without declared efforts are unaffected.
- `jointpilot_chat` (the agent tool) is non-streaming; the composer route streams normally.
- The browser UI talks to the Host over owner-only `/api/jointpilot-pool/*` routes; other peers are rejected by the connection layer.

## License

[MIT](./LICENSE)
