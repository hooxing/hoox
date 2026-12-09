# 单次工具调用恢复原型

此目录为独立黑盒测试夹具。真实 PostgreSQL 与 MinIO 分别保存恢复状态与文件。模型是经 HTTP 传输的确定性替身，Pi 实际运行模型/工具循环。沙箱接收器只接受一个固定的字节变换，在独立进程的 SQLite 中记录外部效果及暂存结果。没有运行容器、任意命令或真实模型。

## 启动与清理

使用仓库锁定的 Node 与依赖，另需 PostgreSQL 17 的 initdb/postgres 和可执行的 MinIO server。在本机默认读取 ~/.local/pgsql17/bin 与 ~/.local/minio-src/minio-RELEASE.2025-04-22T22-12-26Z；其他机器指定 PROTO_PGBIN、PROTO_MINIO。目录名用较短的绝对路径，以适配 PG Unix socket。运行账号须可启动本地 PG。所有服务仅监听 loopback。目录必须尚不存在，启动时自动建库、建桶、seed 新的身份和一个冻结版本；仅用测试目录内生成的随机凭据。

```sh
corepack pnpm install --frozen-lockfile
d=/tmp/hoox-r7-mycheck
p=runtime-ts/prototype
node "$p/start.mjs" "$d" &
launcher=$!
while [ ! -f "$d/ready" ] && kill -0 "$launcher" 2>/dev/null; do sleep 0.1; done
test -f "$d/ready"
node "$p/probe.mjs" "$d" sample alice
node "$p/probe.mjs" "$d" evidence
```

停止自行启动的替补 Worker/API 后，向启动器发 TERM。启动器停止自己创建的子进程并删除本次临时目录（含证据、数据库、桶）。不同独立执行应使用不同目录。仅重启 API 或 Worker 不删除数据。

```sh
kill -TERM "$launcher"
wait "$launcher"
```

## HTTP 合同

从目录的 config.json 取 apiPort，以 identities 中对应 actor 的 token 发 Bearer 请求。alice 是 A 的拥有者，alex 也属于 A，但无权读 alice 的 Thread；bob 属于 B。凭据不写入日志。所有 POST 均带 Idempotency-Key。同一创建域、身份与键重放相同 ID，冲突返回 409。文件下载直接使用有鉴权的字节端点。只在本机测试所列操作。

| 操作 | 请求 | 返回 |
|---|---|---|
| 上传 | POST /uploads，原字节 | {id}，已确认上传 |
| 创建/列出/读取 Thread | POST /threads，固定 {}；GET /threads；GET /threads/{id} | {id} 或 {items:[{id}]} |
| 发消息 | POST /threads/{id}/runs，JSON 含 input（上传 ID）、message，可选 mode、modelMode | {id} |
| 状态 | GET /runs/{id} | {id,status}，running / succeeded / requires_reconciliation |
| 观察 | GET /runs/{id}/stream；GET /runs/{id}/events | SSE 每批一行持久事件；分页响应 {items}；Last-Event-ID 或 after 是 runId:seq |
| 交付 | GET /runs/{id}/artifacts；GET /files/{fileId} | {items:[{id,name}]}；完整字节 |

模型/工具的模式分别由 modelMode / mode 控制，均默认 idempotent，可取 opaque。opaque 模式下请求可能已经送出时停在 requires_reconciliation。模型未知不再派工具。派单每 75 ms 补扫，进程死亡释放 PG 会话锁，接管增加代数。没有定时租约；独立测试可给 30 秒观察余量。

上传合成文件并自动生成 Thread、Run，以一行 JSON 返回 input、thread、run、expected 的命令如下。sample 还会消费 SSE 并验证文件；submit 只提交。下载内容应等于输入的 SHA-256 小写十六进制加一个 LF。

```sh
node "$p/probe.mjs" "$d" submit alice opaque idempotent
```

公开事件的外层字段仅 seq、type、payload。tool.requested 与 tool.completed 的 payload 仅 callId；message.delta 仅 delta；run.completed 仅 fileId；requires_reconciliation 仅 operation。未认证返回 401，越权或资源不存在均返回 404。分页与流读取同一份公开记录。

## 故障屏障与独立观察

以下为 IG03 示例。单任务写星号；已知 Run ID 时可写精确 ID。先布置，再提交。命中标志只在到达真实边界后出现，*.claimed 是内部竞争标记。IG02/04 在独立接收器事务提交后扣回包。IG07 必须有活跃 SSE。DELTA 在一个真实 Pi 文本增量落账之后阻塞。

```sh
printf '%s' '*' > "$d/arm-IG03"
node "$p/probe.mjs" "$d" submit > "$d/sample.json"
run=$(jq -r .run "$d/sample.json")
hit="$d/hit-IG03-$run"
while [ ! -f "$hit" ]; do sleep 0.05; done
kill -KILL "$(cat "$d/worker.pid")"
node "$p/worker.mjs" "$d" &
replacement=$!
printf '%s' "$replacement" > "$d/worker.pid"
touch "$hit.release"
```

| 屏障 | 暂停位置 | 杀进程 |
|---|---|---|
| IG01 | 已抢到线程会话锁并提交新代数，尚未调用模型 | worker |
| IG02 | 独立模型接收器已记初始推理，响应未发 | worker |
| IG03 | 完整 assistant 决定和 tool.requested 同事务提交，未发工具 | worker |
| IG04 | 工具接收器已提交效果、结果和独立计数，响应未发 | worker |
| IG05 | 已确认工具回执及 tool.completed，尚未读取输出字节 | worker |
| IG06 | S3 已完成条件 PUT，PG 可见文件引用尚未提交 | worker |
| IG07 | API 在 SSE 发送已提交的末事件前 | api，以 api.mjs 启动替补 |
| DELTA | 模型文本分块入库后、生成下一公开分块前 | worker |

失联竞态：让旧 Worker 停于 IG03，保留 OS 进程；执行 `node runtime-ts/prototype/disconnect.mjs DIR OLD_PID` 切断它持锁的 PG 会话。再起第二个 worker.mjs，等新 Worker 完成后给旧 Worker 的 hit 文件加 .release。旧 Worker 不得重用断线连接提交。该实验没有伪造 PostgreSQL COMMIT 丢回包。

独立接收器证据用 probe.mjs DIR evidence 获取。ledger 的 received 只数实际 POST 到达次数；effects 为真正生效数；key 为持久逻辑调用号，digest 为请求载荷摘要，fingerprint 为模型回复摘要或沙箱文件 SHA-256。captures 中 prefixHex 为模型传输首行的原字节，dynamicHex 为后续用户/消息字节。二者只应用于合成样本。接收器与执行器分别落账；读证据不会回送工具执行结果。输入与发布文件在 MinIO，PG 工具回执含沙箱句柄、长度与摘要。
