# Demo 运行配置恢复

[发布脚本](../../deploy/demo/remote-deploy.sh)在重建前和发布后调用 [runtime-config.sh](../../deploy/demo/runtime-config.sh) 备份模型、记忆、运行设置与沙箱配置。迁移完成后、服务启动前，仅在新库没有控制面配置修订和沙箱服务时自动恢复。脚本使用 `shared/runtime-config/latest.sql`，另保留最近 10 份备份。备份或恢复失败时发布继续，请检查告警。恢复事务失败不会留下部分写入。

切换数据卷前请另行[导出运行配置](../reference/configuration.md#运行配置迁移)，以便恢复网页工具或跨部署迁移。SQL 备份不含网页工具，不能上传至后台。两种恢复方式都依赖原来的 `MODEL_CREDENTIAL_ENCRYPTION_KEY`。
