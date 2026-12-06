-- 第六轮 D-6.2：删除 D-1 之后已无生产读写路径的四张孤表。
-- 依赖核对：除 resource_promotion_idempotency 指向 resource_promotion_authorizations 的外键外，
-- 0001 基线之后的迁移与基线本身均无视图、函数、触发器或其他外键引用这四张表；DROP 不使用 CASCADE，
-- 若存在未知依赖迁移会失败回滚，而不会静默删除依赖对象。
-- 子表先删，再删被引用的授权表。已执行的 0001 与此前迁移均未改动。

DROP TABLE resource_promotion_idempotency;
DROP TABLE resource_promotion_authorizations;
DROP TABLE artifact_deliverable_commands;
DROP TABLE workspace_artifact_publication_intents;
