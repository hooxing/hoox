import { once } from "node:events";
import { createPostgresPool } from "../../runtime-ts/packages/persistence/src/postgres.ts";
import { RunTrajectoryCipher } from "../../runtime-ts/packages/persistence/src/run-trajectory-cipher.ts";
import { PgRunTrajectoryStore } from "../../runtime-ts/packages/persistence/src/run-trajectory-store.ts";

// 仅在独立测试进程内截住真实 PostgreSQL 的响应。连接串和密钥不经过命令行。
const [{ connectionString, schema, key, record, killAfter }] = await once(process, "message");
const pool = createPostgresPool({ connectionString, schema });
pool.on("connect", (client) => {
  const query = client.query.bind(client);
  client.query = async (...args) => {
    const result = await query(...args);
    if (args[0].startsWith(killAfter)) process.kill(process.pid, "SIGKILL");
    return result;
  };
});
const writer = new PgRunTrajectoryStore(pool, {}, undefined, {
  cipher: new RunTrajectoryCipher(key),
});
await writer.persist(record);
await pool.end();
process.disconnect();
