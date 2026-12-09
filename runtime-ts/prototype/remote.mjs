import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { barrier, body, config, Failure, hash, serve } from "./common.mjs";

const cfg = await config();
const db = new DatabaseSync(join(cfg.dir, "receiver.sqlite"));
db.exec(
  "pragma journal_mode=WAL; pragma synchronous=FULL; create table if not exists ledger(kind,key,digest,received integer,effects integer,result text,fingerprint text,mode text,primary key(kind,key)); create table if not exists captures(key text,prefix blob,user_data blob); create table if not exists workspace(handle text primary key,bytes blob)",
);
serve(cfg.remotePort, async (req, res) => {
  if (req.headers.authorization !== `Bearer ${cfg.remoteToken}`) throw new Failure(401);
  const [kind, key] = req.url.slice(1).split("/");
  if (req.method === "GET" && kind === "evidence")
    return {
      ledger: db
        .prepare(
          "select kind,key,digest,received,effects,fingerprint,mode from ledger order by rowid",
        )
        .all(),
      captures: db
        .prepare(
          "select key,hex(prefix) as prefixHex,hex(user_data) as dynamicHex from captures order by rowid",
        )
        .all(),
    };
  if (kind === "result" && req.method === "GET") {
    const file = db.prepare("select bytes from workspace where handle=?").get(key);
    if (!file) throw new Failure(404);
    res.setHeader("content-type", "application/octet-stream");
    res.end(Buffer.from(file.bytes));
    return;
  }
  if (!["tool", "model"].includes(kind) || !key) throw new Failure(404);
  const lookup = () => db.prepare("select * from ledger where kind=? and key=?").get(kind, key);
  if (req.method === "GET") {
    const row = lookup();
    if (!row || row.mode === "opaque") throw new Failure(404);
    return JSON.parse(row.result);
  }
  if (req.method !== "POST") throw new Failure(405);
  const raw = await body(req);
  const mode = req.headers["x-mode"];
  const digest = hash(raw);
  const row = lookup();
  if (row && row.digest !== digest) throw new Failure(409);
  if (row && mode !== "opaque") {
    db.prepare("update ledger set received=received+1 where kind=? and key=?").run(kind, key);
    return JSON.parse(row.result);
  }
  let result;
  db.exec("begin immediate");
  try {
    if (kind === "model") {
      const cut = raw.indexOf(10);
      if (cut < 0) throw new Failure(400);
      const prefix = raw.subarray(0, cut),
        dynamic = raw.subarray(cut + 1);
      db.prepare("insert into captures values(?,?,?)").run(key, prefix, dynamic);
      const context = JSON.parse(dynamic);
      result =
        context.at(-1)?.role === "toolResult"
          ? { text: "文件生成完成。可以下载。" }
          : { tool: "generate_file", args: {} };
    } else {
      // 无容器时的沙箱协议替身，接收原字节并生成文件；不解释命令。
      const bytes = Buffer.from(`${hash(raw)}\n`);
      result = { handle: randomUUID(), digest: hash(bytes), size: bytes.length };
      db.prepare("insert into workspace values(?,?)").run(result.handle, bytes);
    }
    const encoded = JSON.stringify(result);
    db.prepare(
      "insert into ledger values(?,?,?,1,1,?,?,?) on conflict(kind,key) do update set received=received+1,effects=effects+excluded.effects*?",
    ).run(
      kind,
      key,
      digest,
      encoded,
      result.digest || hash(encoded),
      mode,
      mode === "opaque" ? 1 : 0,
    );
    db.exec("commit");
  } catch (e) {
    db.exec("rollback");
    throw e;
  }
  if (kind === "tool" || key.endsWith("-initial"))
    await barrier(cfg, kind === "tool" ? "IG04" : "IG02", req.headers["x-run"]);
  return result;
});
