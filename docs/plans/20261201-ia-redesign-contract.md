# P1 整体导航改版后端接口契约

> 状态：进行中。本文供整体导航改版前端对接后端契约，不替代当前协议 Schema；字段定义以 `runtime-ts/packages/protocol/src` 为准。

## 工作台管理员入口

`GET /v1/auth/me` 在现有 `id`、`displayName`、`email` 外可返回 `canAccessAdmin?: boolean`。该值由服务端使用当前已认证用户 ID 查询真实控制面授权；有授权为 `true`，普通成员为 `false`。客户端不能提交或覆盖此字段。仅在部署提供权限查询能力时返回，旧客户端仍按既有 profile 字段工作。

## 后台当前操作人

`GET /v1/admin/control/access` 保留 `allowed` 与既有可选字段，并可返回 `actor: { displayName, email }`。仅当当前请求是有后台权限的本地产品会话、且能查到该会话本人账号资料时返回；访问令牌、CLI 等非本地账号认证以及缺少本地账号资料时省略。该对象仅查询当前认证主体，不返回其他用户资料。

## Skill 发布

创建提交请求的 `licenseSpdx` 改为可选；省略时允许上传、提交和发布。响应中旧数据仍保留既有许可证值，新数据未填写时省略该字段。Hoox 不根据许可证字段作准入或强制校验。已有 Skill 版本标识、发布流程和历史数据不变。

## Agent 维护人

Agent 版本列表和历史响应为每条版本增加 `createdByDisplayName` 字段；账号资料不存在时返回空字符串。该字段只用于展示，不替代 `createdBy`，也不改变版本标识或权限判定。新建版本只快照创建者显示名，历史版本由迁移回填；不读取或返回创建者邮箱等其他资料。

## Skill 短版本号

Skill 管理 Agent 选项保留原有 `versions: string[]`，并可附带 `versionLabels: { version, versionLabel }[]`；标签按同一 Skill 的发布创建时间及原版本标识稳定排序为 `v1`、`v2`……。调用方继续使用原版本标识读写，历史标签不会因后续发布改变。
