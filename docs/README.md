# Hoox 文档中心

本目录只保留面向开发者、集成者与部署者的**当前有效文档**（对应版本 `v0.1.11`）。历史计划、架构治理台账、早期 Spike 与验证记录可在 Git 历史中查阅。

## 按角色阅读

| 你的角色 | 入口文档 | 说明 |
| --- | --- | --- |
| **首次体验 / 本地开发** | [快速上手与开发指南](development.md) | 3 步 `quickstart`、手动本地装配、数据库迁移与常用命令 |
| **评估项目与现状** | [项目状态与后续方向](project-status.md) · [变更记录](../CHANGELOG.md) | `v0.1.11` 已实现能力、生产验收缺口、兼容性与后续方向 |
| **集成到自己的产品** | [从零接入指南](reference/public-api-integration.md) · [参考文档索引](reference/README.md) · [公开 API v1](reference/public-api.md) · [TypeScript SDK](reference/sdk-typescript.md) · [可嵌入聊天组件](reference/chat-embed.md) · [Webhook](reference/webhooks.md) | 服务凭据调用、终端用户映射、SSE 续连、客户端工具、验签与 OpenAPI |
| **配置与白标定制** | [配置参考](reference/configuration.md) · [Agent YAML](reference/agent-configuration.md) · [`hoox` CLI](reference/cli.md) · [品牌设置](reference/branding.md) | 环境变量、Agent 导入导出、命令行推送拉取与白标外观 |
| **自托管部署与运维** | [单机自托管](operations/self-hosting.md) · [部署与生产就绪说明](operations/production-readiness.md) | 一条命令启动、备份与升级、服务秘密分片、TLS 与角色升级、回滚边界与上线清单 |
| **理解架构与参与贡献** | [架构概览](architecture/overview.md) · [贡献指南](../CONTRIBUTING.md) | 一页架构图、领域模型、执行与恢复、隔离边界、仓库结构与依赖规则 |

## 目录结构

```text
docs/
├── README.md                            # 文档中心入口
├── AGENTS.md                            # 文档维护约束
├── project-status.md                    # 项目状态与后续方向
├── development.md                       # 快速上手、本地开发与常用命令
├── architecture/
│   └── overview.md                      # 一页架构概览与仓库结构
├── operations/
│   ├── self-hosting.md                  # 单机自托管：启动、备份与升级
│   └── production-readiness.md          # 部署与运维最小说明、生产就绪边界
└── reference/
    ├── README.md                        # 参考文档索引
    ├── configuration.md                 # 环境变量与配置参考
    ├── public-api-integration.md        # 后端接入、带文件对话与交付物下载
    ├── public-api.md                    # 公开 API v1 参考
    ├── openapi/public-v1.json           # OpenAPI 3.1（自动生成）
    ├── sdk-typescript.md                # TypeScript SDK 与验签参考
    ├── chat-embed.md                    # @hooxing/chat-ui 可嵌入聊天组件
    ├── webhooks.md                      # Webhook 事件与验签参考
    ├── cli.md                           # hoox 命令行参考
    ├── agent-configuration.md           # Agent YAML 配置参考
    └── branding.md                      # 白标品牌设置参考
```

文档维护规则见 [`docs/AGENTS.md`](AGENTS.md)。
