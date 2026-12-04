# 用户端功能与团队 API 契约

**状态：已确认的联调契约。** 面向用户端、管理后台和 API 实现者。本契约的后台设置、公开开关投影、团队管理和邀请接口已接入。后台设置写入须等旧进程排空后才可放行；邮箱邀请发起还需有效的发信配置。现行团队机制见[团队协作](../architecture/team-collaboration.md)。请求和响应的字段以 [`@hoox/protocol`](../../runtime-ts/packages/protocol/src/index.ts) 为准，成功和失败均使用 `v1` 信封。客户端不得把新路由的 `404` 当作团队启用或升级成功。

## 功能与团队策略

| 方法和路径 | 请求 → 成功响应 data |
| --- | --- |
| `GET /v1/admin/control/user-app/features` | 无 → `AdminUserAppFeatureSettings` (`200`) |
| `PUT /v1/admin/control/user-app/features` | `SaveUserAppFeatureSettingsRequest` → `AdminUserAppFeatureSettings` (`200`) |
| `GET /v1/admin/control/user-app/features/team-creators` | 可选 `query`（搜索姓名、邮箱或 ID）、`limit`（1–200）→ `TeamCreatorSearchSuccessEnvelopeSchema` 的 data：`{ items: { userId, displayName, email }[] }` (`200`) |
| `GET /v1/public/user-app/features` | 无 → `UserAppFeatures` (`200`) |
| `GET /v1/me/team-capabilities` | 无 → `TeamCapabilities` (`200`) |

功能配置 schema 见 [`user-app.ts`](../../runtime-ts/packages/protocol/src/user-app.ts)，独立于 Agent 绑定的代数。后台仅由活跃 `admin` / `operator` 读写；PUT 是完整替换，匹配 `expectedGeneration` 才能保存，同操作者以同一 `requestId` 重试相同内容不重复修改。名单只允许选入活跃 Hoox 登录账号；`all` 保留名单但不校验创建者是否在名单中，`allowlist` 的空名单不允许创建。五项默认开启；默认每人可创建 3 个未解散团队（即使之后离队），成员数默认不限（`null`），有限额时包含所有活跃成员，包括负责人和团队 API Key 的集成主体。降低上限不删除现有团队或成员。

已有部署升级时，品牌 `hiddenModules` 中的 `team_spaces`、`history_files`、`skills`、`automations` 分别转为关闭团队、云盘、技能中心、定时任务。只移除这四个旧条目，其他品牌数据与个性化设置保持不变；迁移后的旧客户端继续从公开品牌响应获得相同的入口显隐。

后台创建者选择器使用专用 `team-creators` 路由；只返回可选的活跃登录账号，活跃 `admin` / `operator` 均可查询。现有 `GET /v1/admin/control/users` 仅管理员可用，而且包含禁用账号和 API 映射身份，不是选择器的数据源。

公开投影无缓存，只包含有效开关，不返回设置代数、策略、账号、邮件或 Agent 数据。团队能力按当前登录个人账号解析，不因 `X-Tenant-ID` 改变，不公开名单。`emailInvitesAvailable` 只决定是否可发起邮件邀请；已有有效邀请不因 SMTP 配置移除而失效。后台的 `mail.configured` 表示发件配置和可信邀请链接来源齐备，不表示健康检测通过，不依赖邮箱验证码开关，不返回 SMTP 参数。生产环境后台与 API 应配置相同的 `API_PUBLIC_ORIGIN`，演示环境使用 `DEMO_PUBLIC_ORIGIN`；缺少可信 HTTPS 来源时返回 `false`。公开开关同时受本部署装配约束：未装配 Team Coordinator 或历史文件入口时，即使保存值开启，对应的用户端开关也返回 `false`。

品牌配置的 `hiddenModules` 只接受交付物开关作为持久设置。为兼容旧客户端，公开品牌响应中的团队、云盘、技能和定时任务入口显隐从有效功能开关派生；存量隐项仅在升级时转为初始功能策略；之后修改品牌设置不会改变功能授权。

### 关闭后的作用范围

关闭会同时隐藏入口并停用服务端能力，不删除既有数据；恢复不改变原有团队、配置或安装状态。

| 开关 | 关闭后的效果 |
| --- | --- |
| `teams` | 不显示或访问团队、团队对话与邀请，拒绝创建、加入和团队业务；Worker 不接手新的团队工作。在途工作到达安全边界后停下受限动作。个人空间继续可用。 |
| `personalization` | 拒绝用户/团队偏好的读写，不将这些偏好带入对话；不影响开发者配置的 Agent 指令。 |
| `cloudDrive` | 禁止跨对话历史文件浏览、导入和 Agent 历史读取；当前对话附件、交付物和 `/workspace` 照常；已发送图片使用[当前对话附件预览接口](../reference/history-files.md#用户入口)。 |
| `scheduledTasks` | 已有定时任务暂停。尚未被 Worker 领取的定时 Run 让出对话执行位，手动输入按受理顺序继续；恢复时该定时 Run 使用新取得执行位时的对话和 Workspace 状态。在途 Attempt 在安全边界停止新外部动作，只有能证明可安全重试时才保留原 Run 和对话顺序回队。错过的循环任务不补跑，错过的一次性任务补跑一次。 |
| `skillCenter` | 停用用户/团队自己安装的技能；开发者给 Agent 配置的技能照常。 |

## 团队管理

| 方法和路径 | 请求 → 成功响应 data |
| --- | --- |
| `GET /v1/me/teams` | 无 → `{ items: TeamSummaryDto[] }` (`200`)，停用团队功能时为空 |
| `POST /v1/teams` | `Idempotency-Key` 和 `CreateTeamRequest` → `TeamSummaryDto` (`200`) |
| `PATCH /v1/teams/:teamId` | `RenameTeamRequest` → `TeamSummaryDto` (`200`)，仅负责人或管理员 |
| `POST /v1/teams/:teamId/leave` | 无 → `{ left: true }` (`200`)；最后一位负责人不能退出 |
| `GET /v1/teams/:teamId/members` | 无 → `{ items: TeamMemberDto[] }` (`200`) |

成员契约见 [`team.ts`](../../runtime-ts/packages/protocol/src/team.ts)。成员资料只对活跃同队成员可见，`displayName`、`email`、`avatarRef` 缺失时返回 `null`；客户端也应接受尚未投影这些字段的兼容响应。`avatarRef` 为受控引用，不回传外部追踪地址；头像不可用时由客户端回退。改角色、移除和解散沿用已有接口；只有负责人可以授予管理员身份。已经部署的客户端也必须忽略未知的响应字段，否则新增成员资料字段会被旧的严格响应校验拒绝；这类客户端须在服务端开始返回资料前先升级。`POST /v1/teams/:teamId/members` 不再提供；新成员必须通过[邀请](#团队邀请)加入。同路径的 `GET` 仍用于列出成员。

## 团队邀请

| 方法和路径 | 请求 → 成功响应 data |
| --- | --- |
| `POST /v1/teams/:teamId/invitations` | `Idempotency-Key` 和 `CreateTeamLinkInvitationRequest` → `CreateTeamLinkInvitationResult` (`201`；幂等重放为 `200`) |
| `GET /v1/teams/:teamId/invitations` | `TeamInvitationListQuery` → `{ items: TeamInvitationDto[], nextCursor }` (`200`) |
| `DELETE /v1/teams/:teamId/invitations/:inviteId` | 无 → `{ revoked: true }` (`200`) |
| `POST /v1/teams/:teamId/email-invitations` | `Idempotency-Key` 和 `CreateTeamEmailInvitationRequest` → `TeamEmailInvitationDto` (`202`) |
| `POST /v1/teams/:teamId/email-invitations/:inviteId/resend` | `Idempotency-Key`，无正文 → 新的 `TeamEmailInvitationDto` (`202`)，原邀请同时作废 |
| `GET /v1/me/team-invitations` | `TeamInvitationListQuery` → `{ items: PendingTeamEmailInvitationDto[], nextCursor }` (`200`) |
| `POST /v1/team-invitations/preview` | `TeamInvitationProof` → `TeamInvitationPreviewDto` (`200`)，不执行加入 |
| `POST /v1/team-invitations/accept` | `TeamInvitationProof` → `AcceptTeamInvitationResult` (`200`) |
| `POST /v1/team-invitations/ignore` | `IgnoreTeamEmailInvitationRequest` → `{ ignored: true }` (`200`) |

邀请 schema 见 [`team-invitation.ts`](../../runtime-ts/packages/protocol/src/team-invitation.ts)。列表的 `nextCursor` 为 `null` 时没有下一页。负责人可邀请管理员和成员、管理全队邀请；管理员只可以发出和管理自己发出的成员邀请。有效期自创建起 168 小时，不允许客户端设定；普通链接可供多人在期限内使用，不因一次接受变为失效。只有发起普通链接的首次响应含 `token`；幂等重放返回 `token: null`，无法恢复原链接，可作废后重建。邮件接口与管理列表不暴露目标邮箱是否注册或已验证，投递状态 `sent` 只表示 SMTP 已接受。站内待办要求可独立验证的邮箱所有权证明；无需验证码注册时写入的兼容 `email_verified` 不构成证明。没有证明的旧账号可从收到的邮件链接确认。 邮箱邀请同事务排队，投递表不保存地址或令牌。邮件令牌只允许对当前登录账号绑定的同一邮箱生效，且只可核销一次；它不会把该账号升级为已验证邮箱。 SMTP 和受信 HTTPS 公共地址必须同时配置；关闭邮箱验证码不影响邀请发信。发信前若团队功能关停或 SMTP 配置移除，只有仍持有本轮租约且能证明令牌尚未发布的执行者才可清除摘要并回队，恢复后继续首次投递。发信结果不确定或投递租约失联时标记为 `unknown`，不自动重发；显式重发会在同一事务作废旧邀请并创建新邀请。SMTP 不可用不影响普通链接或仍有效的邮箱邀请接受。

共享链接使用同源 `/join#invite=<token>`。浏览器从片段取出 token 后清理地址栏，若需登录只在同源 `sessionStorage` 短暂保留并回到固定邀请页；不放到 API URL、OAuth state、重定向查询或日志。邀请响应不缓存。预览、接受、待办和忽略要求已登录的个人账号，不使用当前团队选择。预览和接受只接受 token 或已验证收件人自己的待办 ID，不接受客户端传入 Team ID。接受成功才刷新团队状态；重复接受不会升级已有角色、占用额外名额或让此前退出/被移除的同一成员重新加入。作废不撤销已加入的成员资格。

## 稳定错误码

页面根据错误 `code` 而非文案分支。未登录 `401 UNAUTHORIZED`；跨团队、未知 token、邮箱不匹配使用同形 `404 NOT_FOUND`。只对能证明有权查看的邀请报告 `410 TEAM_INVITATION_EXPIRED` / `TEAM_INVITATION_REVOKED`。

| HTTP | `error.code` |
| --- | --- |
| `403` | `FEATURE_DISABLED`、`TEAM_CREATION_FORBIDDEN`，或通用的 `FORBIDDEN` |
| `409` | `TEAM_CREATION_LIMIT_REACHED`、`TEAM_MEMBER_LIMIT_REACHED`、`TEAM_LAST_OWNER`、`USER_APP_FEATURE_SETTINGS_CONFLICT`，或通用的 `CONFLICT` |
| `429` | `RATE_LIMITED` |
| `503` | 邮件邀请未配置或暂不可用 `TEAM_EMAIL_INVITES_UNAVAILABLE`；其他依赖失败 `DEPENDENCY_UNAVAILABLE` |
