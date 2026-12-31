# 单机自托管

[`deploy/selfhost/`](../../deploy/selfhost/) 用一份 Compose 在一台机器上启动 Hoox 全部服务：PostgreSQL、SeaweedFS 对象存储、网关和六个应用进程。镜像默认从当前源码构建，支持 amd64 与 arm64；v0.1.8 起也可以[拉取已发布的镜像](#拉取已发布的镜像)。

## 启动

需要 Git、Docker Engine 与 Docker Compose v2（CI 在 2.38.2 和 5.1.3 上验证；更早版本未验证，`up --wait` 可能把正常退出的初始化服务判为失败）。执行对话还需要一个模型 API（OpenAI 兼容，HTTPS 地址）和一个 Sandbox（[E2B](https://e2b.dev/)、CubeSandbox 或腾讯云 AGS）。

```sh
git clone https://github.com/hooxing/hoox.git && cd hoox
docker compose -f deploy/selfhost/docker-compose.yml up -d --build --wait
deploy/selfhost/hoox.sh setup-token
```

首次启动自动生成全部密钥和数据库密码、创建角色并执行迁移。密钥保存在 Docker 卷内，不打印到日志。

1. 打开 `http://localhost:8080/admin/`，用上面输出的安装令牌创建管理员。
2. 在「模型」保存供应商、模型与 API Key，在「沙箱」[配置沙箱并应用分配](../reference/configuration.md#后台沙箱配置)。两项都可用后任务才开始执行。
3. 打开 `http://localhost:8080/app` 对话。内置一个发布好的默认助手。换成自己的 Agent 时，在「Agent → 新建 Agent → 导入 YAML」导入后发布版本，再点「设为用户端 Agent」。

### 拉取已发布的镜像

从 v0.1.8 起，版本镜像发布在 `ghcr.io/hooxing/hoox`（amd64、arm64），可以跳过本机构建。以 [Releases](https://github.com/hooxing/hoox/releases) 中列出的版本为准，需要的版本还没列出时按上面的方式从源码构建。代码检出与镜像相同的版本标签，让 Compose 文件与镜像一致。

```sh
git clone --branch v0.1.12 https://github.com/hooxing/hoox.git && cd hoox
printf 'HOOX_IMAGE=ghcr.io/hooxing/hoox:v0.1.12\nHOOX_PULL_POLICY=missing\n' >> deploy/selfhost/.env
docker compose -f deploy/selfhost/docker-compose.yml up -d --no-build --wait
deploy/selfhost/hoox.sh setup-token
```

拉取提示 `denied` 或 `not found` 时说明该版本的镜像尚未发布：从 `deploy/selfhost/.env` 删掉这两行，改用 `up -d --build --wait`。之后的步骤与从源码构建相同。

## 账号与注册

全新安装默认关闭「开放注册」，首次设置完成后只有管理员一个账号。需要别人自行注册时，在后台「身份与登录」打开「开放注册」。邮箱注册在开启「邮箱验证码」之前不核实邮箱归属。升级已在使用的部署不改变原有行为，包括从未在后台保存过身份设置的部署。

- 团队邮件邀请：收到邀请的人还没有账号时，要先打开开放注册，才能注册并接受邀请。已有账号的人不受影响。
- 单点登录：新员工首次用公司账号登录需要打开开放注册。启用自定义 OIDC / OAuth 2.0 时「停用内置登录」默认开启，此时打开开放注册只放开公司账号，邮箱、手机号和第三方注册仍不可用。

## 配置

启动参数写在 `deploy/selfhost/.env`（不纳入 Git），全部可省略：

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `HOOX_PORT` | `8080` | 应用与后台端口 |
| `HOOX_FILES_PORT` | `8081` | 文件下载端口 |
| `HOOX_PUBLIC_URL` | `http://localhost:<HOOX_PORT>` | 浏览器访问应用的地址 |
| `HOOX_FILES_URL` | `http://localhost:<HOOX_FILES_PORT>` | 浏览器下载文件的地址，须与应用地址不同源 |
| `HOOX_BIND` | `127.0.0.1` | 端口绑定的网卡 |

改动后执行 `docker compose -f deploy/selfhost/docker-compose.yml up -d --force-recreate --wait`。

### 对外访问

网关只提供 HTTP，纯 HTTP 只用于本机 `localhost`。对外之前先确认后台「身份与登录」的「开放注册」符合预期（[账号与注册](#账号与注册)）。

其他机器访问时，在前面部署终止 TLS 的反向代理，为应用和文件各配一个域名，分别转发到 `8080` 和 `8081`，保留 `Host` 请求头（文件下载地址按它签名），放开响应缓冲以支持长连接事件流，请求体上限不低于 17 MB（nginx 默认只有 1 MB）。应用不读取 `X-Forwarded-*`：登录 Cookie 的 `Secure` 属性和回调地址由 `HOOX_PUBLIC_URL` 决定，必须写成浏览器实际访问的 `https://` 地址。

```sh
# deploy/selfhost/.env
HOOX_PUBLIC_URL=https://hoox.example.invalid
HOOX_FILES_URL=https://files.example.invalid
```

## 备份、恢复与升级

```sh
deploy/selfhost/hoox.sh backup                # 备份到 deploy/selfhost/backups/<UTC 时间>/
deploy/selfhost/hoox.sh restore <备份目录>    # 清空当前数据后恢复
git pull && deploy/selfhost/hoox.sh upgrade   # 构建新镜像、备份、重启并执行迁移
```

- 使用已发布镜像时，先把 `deploy/selfhost/.env` 的 `HOOX_IMAGE` 改成新版本，检出同一版本标签（`git fetch --tags && git checkout v<版本>`），再执行 `hoox.sh upgrade`；此时它拉取镜像而不构建。回退时把两处改回旧版本，不需要本机构建。
- 恢复先完整读取备份的三个文件，任何一个损坏就退出，现有数据不动。
- 备份和升级期间服务短暂停止。备份包含数据库、文件和**全部密钥**，按秘密保管并另存到本机之外。`HOOX_BACKUP_DIR` 可改备份位置。
- 升级到迁移 `0118` 时，迁移事务需要对 `run_trajectory_entries` 取得 `ACCESS EXCLUSIVE` 锁，期间会阻塞该表读写。新约束只检查后续写入和更新，历史对象无需搬迁或重写。单次锁等待超过 5 秒会回滚迁移，排除长事务后重试。先完成迁移，再启动新版服务。旧版后台无法读取新写入的数据库正文，仍有此类记录时数据库回退脚本会拒绝执行。
- 迁移只向前执行。回退版本时先检出旧版本并执行 `docker compose -f deploy/selfhost/docker-compose.yml build`，再恢复升级前的备份，备份之后写入的数据会丢失。
- `docker compose ... down` 保留数据；加 `--volumes` 会永久删除数据库、文件和密钥。

## 适用边界

- 单机、单副本，没有高可用和自动回滚。
- 应用进程以 development 运行模式装配，与 [Demo 部署](../../deploy/demo/)一致。它不提供 production 模式要求的依赖端 TLS 等校验，上线要求见[部署与生产就绪说明](production-readiness.md)。
- 邮件投递、第三方登录和 OpenTelemetry 未接线。仓库内置的办公 Skills 不会自动发布。
