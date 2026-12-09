import { createHash, randomUUID } from "node:crypto";
import { access, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { Pool, s3 } from "./deps.mjs";
import { sleep } from "./infra.mjs";
export const hash = (value) => createHash("sha256").update(value).digest("hex");
export const spec = {
  system: "根据用户输入生成文件。",
  developer: "仅运行已批准的生成工具。",
  tools: [
    {
      name: "generate_file",
      description: "用附件生成 result.txt",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  ],
};
export const capability = JSON.stringify(spec);
export const config = async () => JSON.parse(await readFile(join(process.argv[2], "config.json")));
export function pool(c, worker = false) {
  return new Pool({
    application_name: `hoox-proto-${process.pid}`,
    host: "127.0.0.1",
    port: c.pgPort,
    database: "postgres",
    user: worker ? "proto_worker" : "proto_api",
    password: worker ? c.workerPassword : c.apiPassword,
  });
}
export async function tx(db, s, body) {
  const owned = typeof db.connect === "function" && typeof db.release !== "function";
  const c = owned ? await db.connect() : db;
  try {
    await c.query("begin");
    await c.query("select set_config('app.tenant',$1,true),set_config('app.actor',$2,true)", [
      s.tenant,
      s.actor,
    ]);
    const r = await body(c);
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    if (owned) c.release();
  }
}
export class Failure extends Error {
  constructor(status) {
    super(String(status));
    this.status = status;
  }
}
export async function body(req) {
  const chunks = [];
  let length = 0;
  for await (const b of req) {
    length += b.length;
    if (length > 24 * 1024 * 1024) throw new Failure(413);
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}
export function serve(port, handler) {
  const server = createServer(async (req, res) => {
    try {
      const data = await handler(req, res);
      if (data !== undefined) {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(data));
      }
    } catch (e) {
      if (!res.headersSent) {
        res.statusCode = e.status || 500;
        res.end(JSON.stringify({ error: res.statusCode }));
      } else res.destroy();
      if (!e.status) console.error(e.code || e.name);
    }
  });
  server.listen(port, "127.0.0.1");
  return server;
}
export async function barrier(cfg, point, id) {
  const path = join(cfg.dir, `arm-${point}`);
  let target;
  try {
    target = (await readFile(path, "utf8")).trim();
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw e;
  }
  if (target !== "*" && target !== id) return;
  const hit = join(cfg.dir, `hit-${point}-${id}`);
  try {
    await rename(path, `${hit}.claimed`);
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw e;
  }
  await writeFile(hit, JSON.stringify({ id, pid: process.pid, point }));
  while (true) {
    try {
      await access(`${hit}.release`);
      return;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    await sleep(25);
  }
}
export async function allocate(c, s, key, digest) {
  await c.query(
    "insert into objects(id,tenant,actor,key,digest,state) values ($1,$2,$3,$4,$5,'staged') on conflict do nothing",
    [randomUUID(), s.tenant, s.actor, key, digest],
  );
  const r = (await c.query("select * from objects where key=$1 for update", [key])).rows[0];
  if (!r || r.digest !== digest || r.state === "retired") throw new Failure(409);
  return r;
}
export function address(c, o) {
  return { Bucket: c.bucket, Key: `${o.tenant}/${o.id}` };
}
export async function put(store, cfg, o, bytes) {
  if (hash(bytes) !== o.digest) throw Error("digest");
  try {
    await store.send(
      new s3.PutObjectCommand({
        ...address(cfg, o),
        Body: bytes,
        IfNoneMatch: "*",
        ChecksumSHA256: Buffer.from(o.digest, "hex").toString("base64"),
      }),
    );
  } catch (e) {
    if (e.$metadata?.httpStatusCode !== 412) throw e;
    await get(store, cfg, o);
  }
}
export async function get(store, cfg, o) {
  const r = await store.send(new s3.GetObjectCommand(address(cfg, o)));
  const bytes = Buffer.from(await r.Body.transformToByteArray());
  if (hash(bytes) !== o.digest) throw Error("digest");
  return bytes;
}
