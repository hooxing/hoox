# Hoox 文档约束

本文件定义 `docs/` 的维护原则。根 `AGENTS.md` 中的安全、验证与提交规则继续适用。

## 核心原则

- **只保留当前有效文档**：`docs/` 只面向首次来访的开发者、集成者与部署者，从仓库 `HEAD` 视角描述当前行为、边界与约束。不保留已完成计划、治理流水账、评审过程、Spike 或归档目录；历史讨论以 PR 与 Git 历史为准。
- **一个事实一个主要归属**：避免跨文档复制大段说明；其他位置只保留完成局部任务所需的摘要和相对链接。没有独立读者或事实归属时，直接更新现有文档，不新增文件。
- **自动生成产物不手改**：`docs/reference/openapi/public-v1.json` 由 `corepack pnpm api:openapi:generate` 生成，修改事实源后重新生成并在同一提交中校验（`corepack pnpm api:openapi:check`）。
- **保留完整命题**：精简文字时不得删去主体与动作、条件/时机/顺序、必须/禁止/例外、所有权、副作用、失败方式与安全/兼容/恢复约束。

## 文档归属

| 位置 | 职责 |
| --- | --- |
| `README.md` / `README.en.md` | 项目定位、核心能力、最短启动路径、最小集成示例与角色导航 |
| `docs/development.md` | `quickstart` 快速上手、手动本地开发、数据库迁移与常用命令 |
| `docs/project-status.md` | 当前版本成熟度、已实现能力、生产验收缺口与后续方向 |
| `docs/architecture/overview.md` | 一页架构概览、核心边界、不变量、仓库结构与依赖规则 |
| `docs/operations/production-readiness.md` | 自托管部署最小说明、秘密分片、升级回滚边界与生产验收清单 |
| `docs/reference/` | 环境变量、公开 API v1、OpenAPI、SDK、嵌入组件、Webhook、CLI、YAML 与品牌参考 |

## 修改与验证

- 移动、重命名或删除文档前，必须搜索并同步更新全库入链（含 `runtime-ts/`、`scripts/`、`tests/` 与根文档）。
- 命令、路径、端口、环境变量、版本号和协议字段必须与当前代码、配置及测试核对一致。
- 不得在文档、示例、日志或截图中写入真实凭据、生产数据或内部秘密。
- 改动文档后至少执行 `corepack pnpm format:check`、`corepack pnpm lint` 和 `git diff --check`；涉及代码、测试或生成产物时同步执行 `corepack pnpm check`。
