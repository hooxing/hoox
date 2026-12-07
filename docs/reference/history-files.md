# 历史文件与 ResourceFS

本文面向使用或维护历史文件能力的开发者，说明 Web/API 云盘与 Sandbox 只读目录的当前契约。文件事实的所有权与发布不变量见[Workspace、Resource 与交付物](../architecture/workspace-and-files.md)。

## 用户入口

`GET /v1/me/history-files` 按当前认证 `TenantScope` 搜索和分页浏览历史任务文件。`/download` 为固定 ResourceVersion 签发短期附件地址，`/preview` 只为允许内联显示的图片类型签发短期预览地址。路径中的 `me` 不表示只允许个人 Tenant；Web 云盘分别以个人空间或当前团队空间调用同一契约。默认时间窗口为最近六个月，默认每页 24 项，最大 50 项。

云盘和消息附件引用使用 Resource/ResourceVersion 身份，不复制同一 Tenant 内尚未使用的文件；列表和下载都会重新验证当前 Tenant 与 Membership。个人任务需要使用团队文件时，必须通过跨空间导入创建个人 ResourceVersion 副本，不能长期复用团队权限。

发送消息后，Thread 对话投影会保留附件的 Resource/ResourceVersion 身份、规范名称、媒体类型和大小，同时继续隐藏模型侧文件路径事实。当前对话图片使用 `GET /v1/threads/:threadId/attachments/:resourceId/versions/:versionId/preview` 签发内联地址；接口验证当前 Tenant 的活跃 Membership 和指定对话已受理的附件关系，不使用云盘的跨对话索引，也不接受只有文件 ID 的请求。成功响应的 `data` 含 `resourceId`、`versionId`、`name`、`mediaType`、`sizeBytes`、`url` 和 `expiresInSeconds`（300）。其他类型显示文件卡片。图片预览生命周期以不可变的 ResourceVersion 身份为准，输入状态更新和内容相同的 Run 轮询不得清空图片或重复签发地址；切换版本或组件重新进入时重新解析。附件已删除或不再可见时只省略该附件，消息正文仍可读取。

云盘功能关闭时，历史文件浏览、预览、下载、团队文件导入和无对话范围的 Resource 下载返回 `403 FEATURE_DISABLED`。旧目录关系保留，关闭期间新收的附件和新生成的交付物不登记到云盘；重新开启不补录。普通对话的自动标题仍由运行设置控制，不受云盘开关影响。当前对话已发送附件可通过带对话 ID 的 `GET /v1/threads/:threadId/attachments/:resourceId/versions/:versionId/download` 下载，图片使用同路径的 `/preview`；两者都用该对话的输入凭据核对目标版本，不使用历史索引。正式交付物继续使用 Artifact 下载接口。关停前签发的链接最长仍可用 300 秒。

云盘关闭时不能把其他对话的 ResourceVersion 直接提交为新附件。发送人仍可提交自己尚未关联到对话的新直传文件，或复用当前对话已受理的附件和正式交付物；新直传文件首次受理时只绑定一个对话。升级前未发送的旧上传没有此凭据，关闭期间需要重新直传。

## Sandbox 目录

当当前 Session 具备 ResourceFS 能力时，模型可以读取：

```text
/history       当前 Tenant 最近六个月有文件的历史任务
/thread-files  当前 Thread 的稳定历史文件入口
/resources     ResourceFS 底层只读视图和 Skill 市场资源
/workspace     当前 Thread 的可写 Workspace
```

`/history` 使用稳定语义目录名并处理重名，`/thread-files` 始终指向当前 Thread。历史和资源目录只读，不暴露 Tenant、Thread、Resource、Version、Blob key 或签名 URL 作为主要路径。

## 自动标题

可在后台运行设置选择低成本标题模型或关闭自动标题，配置方法见[配置参考](configuration.md#模型与上下文)。启用后首条已接受输入生成持久标题任务；Worker 按动态租户 assignment 异步消费，Scheduler 通过只读目录对个人与团队租户轮询消费。生成失败有界重试后使用确定性标题，用户主动改名不会被覆盖。未配置不领取任务；显式关闭收敛待处理任务。内部 pending 目录只在标题完成或确定性回退后公开，不影响当前任务的 `/thread-files`。

## 数据与 Provider

PostgreSQL 保存目录、所有权和不可变版本事实，S3 兼容存储保存 Blob。CubeSandbox 通过受控 Volume 读取 ResourceFS；没有对话身份的旧 Tenant Volume 在云盘或技能中心关闭时，会拒绝对应类别的目录和文件读取请求。E2B 与腾讯云 AGS 由 Worker 物化固定快照：云盘不开放时仅物化当前对话附件和交付物；技能中心关闭时只物化 Agent 快照中的精确技能版本，不物化市场目录。Sandbox 不是文件事实源，丢失或重建后必须从持久事实恢复。

## 跨空间规则

个人空间通过 `POST /v1/me/team-files/import` 导入团队文件。API 先验证个人目标空间和来源团队 Membership，再读取固定来源版本并在个人 Tenant 中创建副本。成员退出团队后，已导入的个人副本继续可用，但不能继续浏览该团队或导入新文件。

普通历史列表、下载和 Sandbox 路径都只服务当前 Tenant，不自动合并多个团队，也不允许用个人身份跨 Tenant 读取原文件。

## 当前限制

- 历史窗口固定为最近六个月，尚未提供用户自定义保留范围。
- Web 团队云盘一次只展示当前选择的团队，不聚合全部团队文件。
- 目录枚举适合先按任务名和文件名缩小范围，不应无差别读取大量历史正文。
