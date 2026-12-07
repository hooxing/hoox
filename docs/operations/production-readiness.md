# 生产就绪说明

本页说明仓库当前能证明的生产边界，以及正式生产发布前仍需在目标环境完成的验收。Hoox 处于 `0.x` 阶段，仓库目前只维护 [Demo 持续部署](demo-cd.md) 一条发布路径，不提供生产镜像、SBOM 或发布清单。

## 当前可以由仓库证明的内容

- API、Scheduler、Worker 使用独立 production 装配，不回退到 development 身份、Fake Sandbox 或内存队列。
- production 配置拒绝 development 变量、明文依赖端点、错误 TLS/角色和未声明环境键；`pnpm config:check:production` 校验示例与契约一致。
- 依赖使用精确版本并提交锁文件，pnpm 版本和 registry integrity 固定；CI 执行生产依赖漏洞审计。
- vendored 源码保留上游版本、许可证与来源说明。

## 仓库不能替目标环境证明的内容

- 生产容器镜像的 runtime-only 闭包、非 root 运行、只读文件系统与 SBOM。
- 真实 PostgreSQL、S3、Sandbox、模型和代理的联合 readiness。
- Web/OIDC 产品身份、账号恢复、会话撤销和组织级权限。
- 完整跨 Tenant 越权矩阵和运维人员访问审计。
- CDN/S3 的 CORS、`nosniff`、CSP、缓存与专用下载 origin。
- 容量、性能、限流、配额、成本阈值和依赖故障预算。
- 备份恢复、集群回滚、跨版本兼容和破坏性迁移演练。
- 部署平台 admission policy、entrypoint/command 防覆盖和网络策略。

## Production 配置

### 评测角色升级

生产运维任务显式注入 `RUNTIME_ENV=production`。`DATABASE_BOOTSTRAP_URL` 和 `MIGRATION_DATABASE_URL` 必须与生产服务的数据库 URL 一样，只带 `?sslmode=verify-full`；客户端验证 PostgreSQL 证书链与主机名，私有 CA 可在启动 Node 时通过 `NODE_EXTRA_CA_CERTS` 配置。命令不会隐式读取 `.env`。

从已应用 0031 的生产数据库升级时，发布负责人先安排数据库平台管理员（受控 PostgreSQL 超级用户）执行派生角色预置，再由数据库迁移身份执行 Schema 迁移：

1. 将既有 `DATABASE_BOOTSTRAP_URL`（受控超级用户连接）和 `DATABASE_RUNTIME_ROLE` 注入一次性运维任务；不向 API、Worker、Scheduler 或 Migrator 注入该超级用户凭据。
2. 使用发布版本执行 `pnpm db:evaluation-role:bootstrap`。该命令只创建或校验按数据库角色契约从 `DATABASE_RUNTIME_ROLE` 派生的评测角色，并建立 `INHERIT FALSE, SET TRUE, ADMIN FALSE` 的 Runtime 成员关系；迁移仅向该派生角色授予既有评测命令视图读取权限；评审 Provider 凭据由 Admin Control 经既有凭据解析路径读取；不创建应用登录角色、不改密码，也不运行 Schema 迁移。
3. 预置成功后撤销/卸载超级用户凭据，再以受限 Migrator 配置 `MIGRATION_DATABASE_URL` 等既有迁移变量执行 `pnpm db:migrate:up`。
4. 若角色属性、已有成员关系或权限校验失败，预置事务回滚并输出不含凭据的诊断。由数据库管理员检查派生角色与授权，按变更管理流程修复不安全状态，再安全重试预置；预置成功而迁移失败时保留角色，先修复迁移失败原因，再重复 `pnpm db:migrate:up`。两条命令均可安全重试，不要把超级用户凭据交给 Migrator，也不要让 Runtime/Migrator 获得 `CREATEROLE`。

`pnpm db:migrate:up` 在角色缺失时会在 DDL 前终止，并给出以上预置命令提示。不得尝试以 `db:roles:bootstrap` 或 `db:setup` 代替该生产步骤；它们只在显式的 `development` 模式开放。

回滚评审应用前，先停止接收新批次，排空活动批次和在途调用。保留评审 Schema 时，旧镜像可继续发起普通批次；它不会执行模型评审，也不能通过旧评测接口读写受限配置。数据库拒绝旧接口直接删除带评分配置的套件；只有新版先经正文授权，在同一事务中删除配置及套件，才能完成删除。有批次引用时，两项删除一起回滚。迁移保留原有配置，不替旧配置补签摘要；要启用缺少批准摘要的旧配置，须在新版重新选择已发布模型并保存。新写入的模型理由不在旧结果字段中，已迁移的套件也不在旧列保留评分标准。旧接口对普通套件仍采用原有读写权限（例如列表会返回用例断言，operator 可删除无配置、无批次引用的套件）。回滚脚本不会自动封禁这些接口。若需保持新版正文与只读边界，只能退到有相同脱敏及鉴权能力的镜像，或在启动旧镜像前阻断不具正文权限者访问评测接口，并停用模型评审套件的编辑与运行。

只有在没有受限套件配置、评审配置快照、尝试、用量及评分事实时，才允许回退评审 Schema。否则保留新数据库，只按上述条件回退应用；不要删除事实、把评分标准搬回旧列或关闭 RLS 来解除保护。

`deploy/production.env.example` 是多个服务字段的合集，不是一个可以整包注入所有容器的共享秘密文件。

| 服务 | 应获得 | 不应获得 |
| --- | --- | --- |
| API | PG、S3、JWT/身份、TLS、公开 origin | 模型、Sandbox 执行、迁移器、MinIO root |
| Scheduler | PG、轨迹对象存储清理凭据、Cube/E2B 生命周期、可选标题模型 | 主模型、API JWT 私钥、Worker Coordinator 身份 |
| Worker | PG、S3、Sandbox、主模型 | API 身份私钥、Admin 管理凭据 |
| Admin API | 独立管理身份、Admin Control PG、Skill Publisher PG、发布对象存储凭据、读取 Run 轨迹所需的 S3 凭据及后台 Provider 凭据解密配置 | 普通 Runtime 全量秘密 |

Scheduler、Worker 与 Admin API 的轨迹存储配置必须指向同一个 bucket。Scheduler 使用专用只读目录连接枚举 Tenant ID，再逐 Tenant 经 Runtime RLS 执行轨迹与 Sandbox 清理、Thread Sandbox 生命周期和标题生成；不复用 Worker Coordinator 身份，也无需为每个租户单独部署。`RUN_TRAJECTORY_RETENTION_DAYS` 默认 30 天、允许 1–365 天。轨迹写入故障不影响 Run，但应监控不含正文的 `运行轨迹事件写入失败` 与 `运行轨迹保留清理失败` 日志。清理会先按 `blob_operation_id` 收敛 pending 提交、绑定稳定引用后再释放引用，再回收对象和移除索引；对象删除失败或提交仍在途时保留到期索引作为下一周期的重试锚点。

production 入口对非空 `NODE_*` 默认拒绝，只允许镜像固定的 `NODE_ENV`、`NODE_VERSION` 和私有 CA 通道 `NODE_EXTRA_CA_CERTS`；同时拒绝环境代理和 OpenSSL CA/config/provider 覆盖。该边界不能抵抗有权替换镜像 entrypoint 或 command 的部署者，必须由平台策略补足。

`API_PUBLIC_ORIGIN` 是浏览器/API 对外 origin；`S3_PUBLIC_ENDPOINT` 必须使用不同的专用对象 origin，禁止通过应用同源路径代理对象正文。

内部 API 端点（`/internal/`）只供控制面从私网或本机回环调用。生产入口必须拒绝直接或经重写访问这些端点，包括从 `/api/internal/` 去掉 `/api` 前缀的转发；不得将 Runtime API 的内部监听直接暴露给公网。Demo Nginx 与两个工作台的开发代理都会拒绝该前缀。

D5 数据迁移应用后，部署失败不得自动回滚到旧镜像：旧 Admin Control 镜像可能仍直接读取已被撤权的敏感列。[Demo 发布](./demo-cd.md#失败与回滚)使用迁移器在实际目标事务提交后返回的新增迁移数；应用过新迁移或无法确认结果时，保留数据库和待前向修复标记，后续发布即使没有新迁移也不能自动启动旧镜像，直到成功验收。此类发布故障统一采用前向修复——保留新数据库，修复问题后发布新版本；不要为应用回滚执行 D5 down 迁移，也不要假定旧镜像兼容新的敏感列 ACL。

生产故障采用前向修复；下行迁移仅用于允许破坏性回退的测试或开发环境。需要下行时，先从入口停用导入、下载和评测启动请求，保留 Control/API 的对账链路；取消或等待在途批次，删除要退役的导入用例及相关批次历史。

确认排空时，用迁移身份在目标 Schema 只读核对以下记录；任一阻断集合非空都应继续对账，而不是直接删除台账：

- `agent_evaluation_attachment_commands`：复制命令须为 `reclaimed` 或 `fenced`；其他命令不能停在 `issued`、`executing` 或 `unknown`。
- `agent_evaluation_case_attachments`、`agent_evaluation_batch_attachments`、`agent_evaluation_released_blobs`：均须为空；评测用例和用例快照也不得仍引用导入来源。
- `agent_evaluation_materialization_staging`：没有 `preparing`、`staged` 或 `release_pending`。按 `tenant_id` 和 `blob_operation_id` 关联 `blob_commits` 核对失败物化：未签发 PUT 许可或确认被拒绝可直接终止；结果未知须记录 `upload_state='fenced'`，关联操作为 `abandoned`。已确认上传的失败物化须等引用及 GC 对账完成。不要把一次 HEAD 未发现对象视为已释放。

核对通过后再停内部命令链路并执行下行迁移；迁移持锁复核，拒绝仍有阻断记录的下行操作。

启用真实对话附件导入前，必须核验实际部署的 OSS RAM 或 S3 IAM 策略。Admin Control 的轨迹身份只读轨迹对象，Skill Publisher 身份只访问 Skill 发布所需对象；两者都不能读取源 `resource` 对象或直接访问评测受保护副本。对 API 对象身份按用途分别核对权限：

- **既有 Runtime 权限**：保留正常 Runtime 所需的租户对象权限。导入读取源 Resource 时，API 只操作数据库核准的精确物理键；物化成功后的稳定 Resource 仍按既有 Runtime 的引用和回收规则处理。
- **评测目录副本附加权限**：只在受保护副本专用前缀增加读、条件创建、普通覆盖写围栏和删除权限，不扩展到无关前缀。
- **执行者 Tenant 暂存**：通过 Runtime Blob 句柄访问该 Tenant 的 `staging/resource/deliver-eval-*` 键，允许条件创建、为晋升读取和校验暂存对象、正常清理时删除已确认的对象，以及为未确认写入执行同键普通覆盖。未知写入必须保留围栏，不能用删除代替覆盖。

用部署等价的身份分别验证允许的条件创建、普通覆盖、读回和按状态清理，以及未获准前缀的拒绝用例。MinIO 回退策略或示例凭据不同不能证明实际 OSS 隔离。

受保护副本前缀和执行者租户的 `staging/resource/deliver-eval-*` 键都必须支持同键条件创建与普通覆盖的原子顺序。上线验收须验证写入零字节围栏后，同键迟到的条件写入被拒绝。这些键不得开启保留旧字节的版本控制或保留规则，也不得由生命周期规则自动删除其围栏；不能提供此保证时不得启用附件导入。不要以删围栏代替排空。

## 用户端功能策略发布

按[功能开关契约](../specs/user-app-team-api.md)发布时，先应用向前兼容的迁移，在 API、Scheduler、Worker 和后台升级期间阻断设置写入。核对旧 API、Scheduler 和 Worker 已停止接收或领取工作，且在途执行已完成或交给新版按持久事实恢复，再放行后台设置写口。只替换后台或只隐藏旧客户端入口，不能防止旧进程继续执行已停用的动作。

放行前从部署入口验证设置写口确已关闭，确认旧进程排空后才恢复写入。API 与后台使用的 `API_PUBLIC_ORIGIN`（Demo 为 `DEMO_PUBLIC_ORIGIN`）必须指向同一个受信用户端 HTTPS origin；升级现有 Demo 时检查实际共享配置文件，而非只改示例。后台的发信布尔只表示所需配置项已填写，不证明凭据可解密或 SMTP 可达；上线前由实际发信 API 验证投递。

回滚时先阻断后台写入并隔离不识别已保存策略的旧进程；若不能保持已有停用边界，保持对应流量和消费入口关闭。保留现有设置、邀请、队列和迁移记录，不用 down 或直接修改数据库事实恢复旧行为。

## 正式生产发布前必须完成

1. 为 API、Scheduler、Worker 建立生产镜像构建方式，从受保护分支的绿色 CI 提交构建一次并记录不可变 digest。
2. 在 Linux 预生产环境使用最小权限角色连接真实 PG、S3、Sandbox 与模型。
3. 验证 API、Scheduler、Worker 的启动、readiness、排空和关闭。
4. 验证身份、Membership、Tenant/RLS、Artifact 预览下载和对象 origin 越权矩阵。
5. 验证 CDN/S3 的 CORS、CSP、`nosniff`、缓存和响应头。
6. 完成备份与恢复演练，确认迁移前后版本与回滚兼容边界。
7. 定义容量、错误率、队列、租约、外部依赖和资源增长的观察阈值。
8. 执行灰度、停止扩容、应用回滚和必要时只读/停服的演练。

## 发布原则

- 先执行向前兼容迁移，再灰度不可变镜像 digest。
- 禁止在目标环境现场重新构建镜像。
- 必要探针失败时停止扩容，不通过放宽 TLS、角色、JWT 或 Tenant 边界救火。
- 数据库 down 只在迁移明确可逆且备份已验证时执行。
- 无法证明 Workspace→Revision→Artifact 闭环时，进入只读或停服应急状态。
- 发布证据不得包含连接串、JWT、API Key、私钥和用户正文。

## 依赖与许可证

安全修复通过精确直接依赖和限定版本线或父依赖的 override 固定版本；升级 Better Auth 时同步 `.pnpmfile.cjs` 的版本匹配，继续裁剪服务端未使用的框架、ORM 和测试 optional peer，避免开发工具进入生产闭包。第三方许可证和来源见仓库根目录 `THIRD_PARTY_NOTICES.md`。
