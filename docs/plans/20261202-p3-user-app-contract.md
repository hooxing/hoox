# P3 用户端联调契约

状态：进行中。本文供后台、用户端和会话交接实现联调；交付后将稳定行为迁入当前 API 说明。

## 用户端设置

- `GET /v1/admin/control/user-app`：返回标准 v1 成功信封，`data` 为 `{ enabled, agentDefinitionId, generation, agent? }`。`agent` 是绑定 Agent 的公开资料。一条绑定在关闭期间可以指向已停用的 Agent，此时 `agent` 省略。
- `PUT /v1/admin/control/user-app`：请求 `{ enabled, agentDefinitionId, expectedGeneration, requestId }`，返回同一结构。`requestId` 为 8–128 个字母、数字、下划线或连字符；重试用同一 ID 和原请求，后续修改使用新 ID。启用或更改绑定必须指向已发布 Agent；关闭并保留原绑定可以不换 Agent。过期代数或重复使用 ID 提交不同请求返回 409。
- 首次部署开启并绑定 `agent_default`。已开启时停用绑定 Agent 或撤销其当前 Revision 返回 409 `AGENT_BOUND_TO_USER_APP`，应提示先改绑或关闭用户端；撤销非当前历史 Revision 不受限制。
- `GET /v1/public/user-app`：免登录；开启时 `data` 为 `{ enabled: true, agent }`，`agent` 包含 `id`、`displayName`、`description`、`suggestedQuestions` 和可选的 `avatarRef`、`welcomeMessage`。关闭返回 404；`/` 和 `/app` 页面路由返回真实 HTTP 404，后台和 API Key 不受影响。不要在前端硬编码绑定 ID 或以 `/v1/agents` 实现用户端选择。

## 创建会话、Run 与交接

用户端会话创建 Thread 时由服务端选当前绑定的 Agent；旧客户端的 `agentDefinitionId` 不参与选择。API Key 请求仍可指定任一已发布 Agent，省略时保留内置默认值。Thread 原始 `agentDefinitionId` 保留用于历史展示，API Key Run 使用该字段，用户端新 Run 或新输入的候选 Run 的快照则取受理时当前绑定的 Agent 和最新已发布 Revision。不要用 Thread 字段判定新 Run 实际 Agent：使用 `run_agent_snapshots.definition_id`。`run_agent_snapshots.user_app=true`（`RunAgentSnapshot.userApp === true`）标记用户端发起的 Run 及候选；沿用 `runs.origin=normal`。升级前快照无该标记，不能由此证明旧快照不是用户端历史；旧快照不会被覆盖。

会话交接实现负责检测绑定变化后接续旧对话：保留持久历史、使旧挂起运行状态作废、旧工具记录只作为普通文字进入模型上下文、必要时压缩，且不提示用户换了助手。改绑设置接口本身不改写旧 Thread 或旧 Run。

## Agent 可用范围

后台 Agent CRUD 不再接收或返回 `availability`，删除 `/availability` 设置路由。`GET /v1/agents` 不再按空间限制已发布目录。旧 YAML 的导入规则见 [Agent 配置文件参考](../reference/agent-configuration.md#管理接口)。

## 自定义身份源

管理员通过现有 `GET / PUT /v1/admin/control/identity` 读写可选 `customOidc`。写入包含 `enabled`、`displayName`、`protocol`（`oidc` / `oauth2`）、`issuerUrl`（OIDC）、`authorizationUrl` / `tokenUrl` / `userInfoUrl`（OAuth 2.0）、可选的 `tokenEndpointAuth`（`client_secret_basic` / `client_secret_post`）、`clientId`、`scopes`、`disableBuiltinLogin` 和可选 `clientSecret`。读取只带 `secretConfigured`，不返回密钥；身份源和客户端保持不变时，省略密钥保留原密钥；更换身份源或客户端后必须提供新密钥。省略整个 `customOidc` 保持原设置；要停用应提交 `enabled: false`。身份源由部署管理员信任和配置；网络出口应限制到所用身份提供方。

`GET /v1/auth/config` 只发布登录所需资料：可选 `customOidc: { providerId, displayName }`；固定 `providerId` 为 `custom`。通过 Better Auth 的 `/api/auth/sign-in/social`（`provider: "custom"`）开始登录，回调为 `/api/auth/callback/custom`（部署代理可有外层路径前缀，以 Better Auth 对外基址为准）。全局关闭注册时，自定义身份源只允许现有账号登录。关闭内置方式时后端禁用内置登录入口，管理员安装登录仍独立可用。OIDC 通过发现文档验证 ID Token；OAuth 2.0 用户资料端点应返回稳定 `id`。
