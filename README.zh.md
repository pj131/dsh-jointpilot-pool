# dsh-jointpilot-pool

**[English](./README.md) | 中文**

聚合 JointPilot（New API）访问令牌，让 DeepSeek Harness（DSH）批量用令牌调用模型：某个令牌鉴权失败、额度不足或被限流时自动切换到下一个令牌；支持按令牌显示余额、点选"当前令牌"，并在输入框附近实时显示余额。

## 安装

**从 GitHub 安装**（推荐）：

DSH 界面：**插件 → 添加插件** → 粘贴 `https://github.com/pj131/dsh-jointpilot-pool` → 安装后启用该 bundle。

**本地目录安装**（开发用）：

```bash
dsh plugin --profile web add /path/to/dsh-jointpilot-pool
```

需要 DSH Web 配置文件（插件带有浏览器界面）。令牌密钥存放在 DSH 凭据库中，绝不写入配置文件。

## 使用说明

### 1. 添加令牌

打开 **设置 → JointPilot 令牌池**，把令牌（`sk-…`）粘贴在添加行，备注可选。每个令牌都会先向所配置的 New API 站点校验，通过后才入库；无效令牌会带上游报错被拒绝。

- 上游两类凭据都支持：API key（`sk-…`，余额走 OpenAI 兼容账单端点）和用户访问令牌（余额走 `/api/user/self`）。
- 同一个上游令牌只能添加一次。

### 2. 查看余额

- **设置页**：每个令牌的余额（美元）、已用额度、分组、最近查询时间，以及汇总卡。
- **输入框工具行**：模型选择器旁的余额条（与完全权限、优化同一排）显示**选中令牌**的余额，自动模式显示池总额；点击弹出实时面板——池总余额、每个令牌的行项目、刷新按钮。每 90 秒自动刷新。空白会话页顶部行也显示同款余额条。
- **输入框附近**：进行中会话输入框下方、以及新会话页顶部行内的余额条，显示**选中令牌**的余额；自动模式下显示池总额。每 90 秒自动刷新。

### 3. 点选当前令牌

在输入框的池弹层中点击任意令牌行，将其设为**当前令牌**（打勾）；点击**自动（轮询）**恢复轮转。当前令牌优先承担每次模型调用；开启自动切换时，若当前令牌失败（鉴权、额度、限流、无可用渠道），调用会透明地顺延到下一个令牌。

### 4. 用池内模型对话（模型选择器）

插件在模型目录中注册了 **JointPilot** 提供方（设置 → 模型与输入框的模型菜单中可见）。选中任意 JointPilot 模型即可正常对话：请求流经令牌池，**当前令牌**优先承担；开启自动切换时，当前令牌失败（鉴权、额度、限流、无可用渠道）会透明顺延到下一个令牌。在池弹层中切换当前令牌后，下一条消息即生效。

### 5. 在智能体中调用模型

注册了三个智能体工具：

| 工具 | 用途 |
| --- | --- |
| `jointpilot_balance` | 刷新/查询池余额（美元）。 |
| `jointpilot_models` | 列出池可达的模型。 |
| `jointpilot_chat` | OpenAI 风格一次性对话补全（参数 `model`、`messages`，可选 `temperature` / `maxTokens` / `tokenId`）。 |

典型流程：先调 `jointpilot_models` 发现模型 id，再调 `jointpilot_chat`，如 `{"model": "kimi-k2.8-preview", "messages": [{"role": "user", "content": "hi"}]}`。非流式，返回完整回复、用量和实际承担调用的池令牌。

## 配置

所有配置都有可用默认值；需要时在插件行配置中覆盖：

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `baseUrl` | `https://new-api.jointpilot.com/v1` | New API 兼容的基础地址。 |
| `autoSwitch` | `true` | 调用失败时用池中下一个令牌重试。 |
| `requestTimeoutMs` | `60000` | 余额与模型请求超时。 |
| `refreshMinIntervalMs` | `30000` | 每令牌余额刷新节流。 |

## 令牌存储方式

令牌密钥存于 DSH 凭据库（每令牌一条 `api-key` 记录，scope `jointpilot-pool`），绝不写入 `cordis.patch.yml`。池顺序、备注和当前令牌选择保存在一条插件自定义的 grant 记录中。**卸载**插件会删除其全部凭据记录；仅禁用则保留。

## 余额语义

- API key（`sk-…`）：`GET /v1/dashboard/billing/subscription`（硬上限）减 `GET /v1/dashboard/billing/usage`（单位美分）→ 剩余美元。
- 用户访问令牌：`GET /api/user/self` → `quota / 500000` 美元。
- 显示为"异常"的令牌是最近一次余额查询或模型调用失败；开启自动切换时模型调用会自动跳过它。

## 限制

- JointPilot 模型路由仅支持**文本**；图片输入会收到明确报错。
- `jointpilot_chat`（智能体工具）为非流式；模型选择器路径正常流式输出。
- 浏览器界面通过仅属主（owner）可访问的 `/api/jointpilot-pool/*` 路由与 Host 通信，其他 peer 会被连接层拒绝。

## 许可证

[MIT](./LICENSE)
