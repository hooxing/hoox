# 后台界面验收

本地 React 应用加载测试接口数据；桌面视口 1440 × 900、设备倍率 2。

| 分组 | 亮色 | 暗色 |
| --- | --- | --- |
| 开始与构建 | [拼图](light-01.jpg) | [拼图](dark-01.jpg) |
| Agent 详情 | [拼图](light-02.jpg) | [拼图](dark-02.jpg) |
| 技能与外部工具 | [拼图](light-03.jpg) | [拼图](dark-03.jpg) |
| 评测与运行 | [拼图](light-04.jpg) | [拼图](dark-04.jpg) |
| 用户端与接入 | [拼图](light-05.jpg) | [拼图](dark-05.jpg) |
| 平台管理 | [拼图](light-06.jpg) | [拼图](dark-06.jpg) |
| 登录与初始化 | [拼图](light-07.jpg) | [拼图](dark-07.jpg) |

## 控件与状态

- 数据运营、用户管理和运行记录的提交按钮分别属于 platform-metric-filters、user-directory-search、run-filters。三页页头只保留刷新，Playground 提交按钮属于 playground-run。
- 网页工具、身份与登录、用户端功能和绑定页已开启的深色开关使用 rgb(14,74,56) 轨道和 rgb(220,230,106) 圆点。评测页签选中项圆角为 9999px。
- 品牌、运行设置、记忆与其他分节标题的实测值为标题 16px、说明 13px、顶间距 8px，次要文字在暗色主题为 rgb(165,172,182)。
- 页面及页签中检查到 72 个选择控件实例：68 个已打开并退出，4 个由当前业务状态禁用。
- 请求异常使用测试接口返回的 503、校验失败或冲突。数据列表以空集合检查。对于登录、初始化等无业务列表的页面，保留对应门禁场景。

## 页面与页签

- API Key
- Agent 管理
- Agent 详情-工具与 Skill
- Agent 详情-概览
- Agent 详情-版本与发布草稿 v4
- Agent 详情-评测
- Agent 详情-配置
- Webhook
- evaluation-cases
- evaluation-detail
- evaluation-launch
- evaluation-readonly
- evaluations
- external-draft
- external-new
- external-tools
- http-preview
- playground
- run-detail
- runs
- skill-publisher
- skill-upload
- skills
- start
- web-tools
- 企业登录
- 功能配置
- 后台访问令牌
- 品牌设置
- 操作审计
- 数据运营
- 新建 Agent
- 概览驾驶舱
- 模型服务
- 沙箱
- 用户端设置
- 用户管理
- 登录
- 记忆
- 身份与登录
- 运行设置
- 首次初始化

## 弹窗、抽屉与菜单

- Webhook 操作
- 一次性 API Key
- 一次性 Webhook 密钥
- 一次性令牌
- 下架确认
- 令牌有效期
- 企业连接设置
- 停用 Agent 确认
- 元数据
- 关闭用户端确认
- 切换用户端绑定
- 创建后台令牌
- 发布版本确认
- 密钥菜单
- 导入 Agent 配置
- 导入对话
- 导出附件确认
- 归档评测集
- 撤销版本确认
- 改绑确认
- 放弃草稿确认
- 新建密钥
- 新建评测集
- 更多筛选
- 添加 Webhook
- 添加技能包
- 状态筛选
- 用例导入
- 空间筛选
- 结果详情抽屉
- 编辑断言
- 编辑评测集
- 评测集菜单
- 首次初始化令牌
- 高级执行参数
- Agent 恢复、写入冲突、模型目录、模型发现和模型选择弹窗等，见 states/browser-flows 对应流程截图。

原图在 originals，各状态截图在 states。

两套主题均另验了浏览器原生撤销令牌确认框的取消路径，以及登录失败、初始化密码不一致和安装令牌输入。
