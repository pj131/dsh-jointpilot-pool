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
- **Sidebar popover**: click the pool icon at the sidebar foot (next to Settings) for the live popover — aggregate balance, per-token rows, and a refresh button.
- **Composer area**: the balance chip below the input box (active conversations) and in the New Session row shows the **selected token's** balance, or the aggregate in auto mode. It refreshes every 90 seconds.

### 3. Pick the current token

In the sidebar popover, click any token row to make it the **current token** (checkmark), or click **Auto (round-robin)** to let the pool rotate. The current token leads every model call; when auto-switch is enabled and the current token fails (auth, quota, rate limit, or no available channel), the call transparently falls through to the next token.

### 4. Chat with pooled models (model selector)

The plugin registers a **JointPilot** provider in the model directory (Settings → Models and the composer menu). Pick any JointPilot model there and chat normally: requests stream through the token pool, the **current token** serves first, and a failure (auth, quota, rate limit, no available channel) transparently falls through to the next token when auto-switch is on. Switching the current token in the sidebar popover takes effect on the next message.

### 5. Call models from agents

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
| `requestTimeoutMs` | `60000` | Timeout for balance and model requests. |
| `refreshMinIntervalMs` | `30000` | Per-token balance refresh throttle. |

## How tokens are stored

Token secrets live in the DSH credential store (one `api-key` record per token, scope `jointpilot-pool`), never in `cordis.patch.yml`. Pool order, labels, and the selected token live in one owner-defined grant record. Uninstalling the bundle deletes every record the plugin owns; disabling it does not.

## Balance semantics

- API keys (`sk-…`): `GET /v1/dashboard/billing/subscription` (hard limit) minus `GET /v1/dashboard/billing/usage` (cents) → remaining USD.
- User access tokens: `GET /api/user/self` → `quota / 500000` USD.
- A token shown as "Error" failed its last balance or model call; model calls skip it automatically when auto-switch is on.

## Limitations

- The JointPilot route is **text-only**; image input is rejected with a clear error.
- `jointpilot_chat` (the agent tool) is non-streaming; the composer route streams normally.
- The browser UI talks to the Host over owner-only `/api/jointpilot-pool/*` routes; other peers are rejected by the connection layer.

## License

[MIT](./LICENSE)
