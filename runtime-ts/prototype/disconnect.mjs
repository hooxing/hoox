// 仅供本地故障注入。终止给定 Worker 持有 advisory lock 的专用连接，保留其 OS 进程。
import { config, pool } from "./common.mjs";

const cfg = await config(),
  pid = Number(process.argv[3]);
if (!Number.isSafeInteger(pid) || pid < 2) throw Error("worker pid required");
const db = pool(cfg, true);
try {
  const r = await db.query(
    "select pg_terminate_backend(a.pid) as dropped from pg_stat_activity a where a.usename=current_user and a.application_name=$1 and exists(select from pg_locks l where l.pid=a.pid and l.locktype='advisory' and l.granted)",
    [`hoox-proto-${pid}`],
  );
  if (r.rows.length !== 1 || !r.rows[0].dropped) throw Error("one active worker session required");
  console.log("disconnected");
} finally {
  await db.end();
}
