# Demo 持续部署

[Demo 持续部署](../../.github/workflows/cd-demo.yml)在本仓库 `main` 推送的「持续集成」成功后自动触发。部署在镜像构建前和发布前复查当前 `main` 提交及该提交最新的推送 CI，跳过已过期的提交。手工部署同样接受这两次复查。

每次 `main` 推送通过独立的 [macOS 进程骨架](../../.github/workflows/process-portability-macos.yml) 检查实际推送的提交。排队、失败和取消记录可在该工作流查看，Demo 可随主 CI 通过而发布。

## 运行配置恢复

[发布脚本](../../deploy/demo/remote-deploy.sh)在重建前和发布后调用 [runtime-config.sh](../../deploy/demo/runtime-config.sh) 备份模型、记忆、运行设置与沙箱配置。迁移完成后、服务启动前，仅在新库没有控制面配置修订和沙箱服务时自动恢复。脚本使用 `shared/runtime-config/latest.sql`，另保留最近 10 份备份。备份或恢复失败时发布继续，请检查告警。恢复事务失败不会留下部分写入。

切换数据卷前请另行[导出运行配置](../reference/configuration.md#运行配置迁移)，以便恢复网页工具或跨部署迁移。SQL 备份不含网页工具，不能上传至后台。两种恢复方式都依赖原来的 `MODEL_CREDENTIAL_ENCRYPTION_KEY`。
