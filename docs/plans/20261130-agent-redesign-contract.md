# Agent 改版：前后端联调契约

状态：进行中。本文供 Agent 编辑器联调，长期契约见 [Agent 定义](../architecture/agent-definition.md)和 [Agent 配置文件](../reference/agent-configuration.md)。

| 表面 | 联调约定 |
| --- | --- |
| 创建、保存新草稿、Revision 详情 | `content.harnessPrompt?: string`。提供时完整替换 Harness 正文，按原文保存；省略就使用平台默认。空字符串、纯空白和 `null` 不合法；前端留空或点击「恢复默认」后应省略该键，而非保存默认文本副本。 |
| `GET /v1/admin/control/agent-definitions` | 成功响应的 `data.defaultHarnessPrompt: string` 提供平台默认 Harness 正文，不包含外层结构标记。可用于显示默认值或作为自定义编辑的起点；无需额外请求。 |
| 版本比较 | 两份 Revision 详情仍用 `agentRevisionChangedFields` 比较；自定义正文新增、修改或恢复默认均返回 `harnessPrompt`。版本历史 `changedSections` 对应 `instructions`。省略值显示为使用平台默认，而不是空正文。 |
| 导入导出 | YAML v1 使用 `revision.content.harnessPrompt`，省略表示随平台默认。`replyLanguage` 不再属于请求、响应或 YAML；旧配置文件导入前删掉该键。已有 Revision 和 Run 快照读取时在核对原始摘要后忽略该旧字段。 |

自定义正文上限为 **16 KiB UTF-8**（前端可用 `TextEncoder` 计数）；与 Operator 指令一样不接受 `{{…}}` 和 `${…}` 模板变量。正文需为 NFC，不含控制、零宽或非法 Unicode 字符（允许换行），不能嵌入 Runtime Prompt 的外层分区标记。Harness 仅影响模型行为，不决定工具权限；请求事实与低信任内容不进入 Harness。

后端与编辑器应一起发布：旧编辑器仍会发送 `replyLanguage`，旧后端也不能读取按新契约写入的 Revision。本次不改数据库结构或历史行；写入新格式后回退服务时，须使用支持新旧内容的读取版本。
