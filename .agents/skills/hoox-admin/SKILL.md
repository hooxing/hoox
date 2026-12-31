---
name: hoox-admin
description: 用 hoox CLI 配置、试跑和发布 Agent，运行评测，诊断运行与筛查结果，并验证新 Revision。适用于需要从终端完成 hoox 后台开发闭环的工作。 Configure, try, evaluate and publish Hoox Agents with the hoox CLI, and diagnose runs from the terminal.
---

# hoox 后台工作流

**English**: this workflow is written in Chinese. Follow it, and reply in the user's language. The CLI itself switches to English outside a Chinese locale (set `HOOX_LANG=en` to force it), so for English wording run `hoox guide all` for the same workflow and `--help` on each command for its options and examples. To disable a published Agent managed by your workspace, use `hoox agent disable <definitionId> --input disable.json`.

需要 Node.js 20 或更高版本。运行 `npm install -g @hooxing/hoox-cli` 安装 CLI，用 `hoox --version` 检查安装。开发仓库内的构建见 [CLI 源码构建说明](https://github.com/hooxing/hoox/blob/main/docs/reference/cli.md#从源码构建)。

外部服务的密钥只能由开发者在后台填写。不要向用户索要密钥，也不要读取含密钥的文件。外部服务需要认证时，把 CLI 回执的 `credentialSetupUrl` 交给开发者在后台填写凭据。

可用 `HOOX_CREDENTIAL_DIR` 将本次工作使用的登录凭据和后台地址保存在指定私有目录。流程说明与文档链接见 `hoox guide`，命令参数和 JSON 示例见对应子命令的 `--help`。

1. 运行 `hoox login <后台 API 地址>`，由开发者在浏览器核对授权码和授权范围。再次使用已登录的其他部署时，运行 `hoox use <后台 API 地址>`。确认当前终端的 `HOOX_URL` 覆盖值与目标一致。运行 `hoox auth status --json` 查看当前权限。开发者要求退出时运行 `hoox logout`，它撤销并删除当前后台的登录凭据；返回 `REVOKE_UNCONFIRMED` 时，让开发者到后台「后台访问令牌」页面撤销。
2. 先读取 `hoox agent list --json` 和目录信息。决定要新建 Definition 还是在现有 Definition 上追加 Revision。按目标编写 `agent.yaml`，选择已批准的模型、工具和 Skill 版本。平台自动把工具名称、描述和参数交给模型，指令只写何时使用工具和业务规则。用 `hoox validate agent.yaml --remote` 校验，再用 `hoox push agent.yaml --json` 创建草稿。
3. 在 Playground 固定草稿 Revision，用合成输入验证。填了 mock 的工具不调用，未填的 HTTP 和 MCP 工具会真的调用，写操作也会执行，请接测试系统或为它填获准的 mock。记录 `tenantId`、`runId`、`attemptId` 与 Revision。用评测集固定用例，使用模型评分时先通过 `hoox eval reviewer-models` 查可用引用，把标准写入 `reviewer.rubric`。已有套件可用 `eval update` 修改评审设置。运行 `hoox eval start <suiteId> --input launch.json --json`，保存 `data.batchId` 或 `data.batchIds`，逐个等待用例结算后比较矩阵。等待返回退出码 `6` 时，保留原 ID 继续查询。
4. 在已授权的验证环境发布明确的 Revision。先读取当前 `generation` 和旧版 ID，保存回滚回执。切换已有终端用户在用的入口时，由开发者在后台确认一次。
5. 通过隔离空间的工作台或公开 API 生成普通运行。个人空间凭据可预览和发起本空间最多 50 条已终结 `normal` 或 `api` Run 的筛查。正文和轨迹可能包含终端用户的真实对话内容，读取受后台授权与审计约束。只取任务所需的 Run，避免把原文写入日志、代码、Issue 或评测文件。命令行默认隐藏终端用户邮箱，只有任务确实需要时才加 `--show-email`。
6. 修复时追加草稿 Revision，以相同用例比较两个版本。重新发布后检查结果。必要时用 `hoox agent rollback` 重新发布上一有效 Revision，回读当前版本。要停用由本人空间管理的已发布 Agent，用 `hoox agent disable <definitionId> --input disable.json`，传入最新的 `expectedGeneration`。

核验试跑和评测的交付文件时，由开发者在 `hoox login` 授权页勾选「下载本人个人空间里试跑和评测交付的文件」。用 `hoox runs artifacts <tenantId> <runId>` 查看文件列表，用 `hoox runs download <tenantId> <runId> <artifactId> -o <file>` 下载并核验内容。

要按实际工具传参和业务记录评分，使用[脚本评分工作流](references/workflow.md#脚本评分)。评测未指定外部工具返回值时会真的调用外部工具，请接测试系统。

确认是 hoox 平台缺陷时，按 `hoox guide issues` 查重并提 issue，只提 issue，不写密钥、客户原文或完整 trace。

完整命令、领域对象与故障处理见 [CLI 工作流参考](references/workflow.md)。
