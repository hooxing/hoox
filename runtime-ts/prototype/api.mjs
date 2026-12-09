import { randomUUID } from "node:crypto";
import {
  allocate,
  barrier,
  body,
  config,
  Failure,
  get,
  hash,
  pool,
  put,
  serve,
  tx,
} from "./common.mjs";
import { objectClient, sleep } from "./infra.mjs";

const cfg = await config(),
  db = pool(cfg),
  store = objectClient(cfg);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const required = (x) => {
  if (!x) throw new Failure(404);
  return x;
};
const status = (r) =>
  r.step === "done" ? "succeeded" : r.step === "unknown" ? "requires_reconciliation" : "running";
serve(cfg.apiPort, async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/health") return { ready: true };
  const s = cfg.identities.find((u) => req.headers.authorization === `Bearer ${u.token}`);
  if (!s) throw new Failure(401);
  const path = url.pathname.split("/").filter(Boolean),
    [area, id, action] = path;
  if (id && !uuid.test(id)) throw new Failure(404);
  const scope = (fn) => tx(db, s, fn);
  const row = async (c, sql, args) => required((await c.query(sql, args)).rows[0]);
  const key = req.headers["idempotency-key"];
  if (req.method === "POST" && (!key || key.length > 200)) throw new Failure(400);
  if (req.method === "POST" && area === "uploads" && !id) {
    const bytes = await body(req);
    if (bytes.length > 16 * 1024 * 1024) throw new Failure(413);
    const o = await scope((c) => allocate(c, s, `upload:${key}`, hash(bytes)));
    if (o.state !== "live") {
      await put(store, cfg, o, bytes);
      await scope((c) =>
        row(c, "update objects set state='live' where id=$1 and state <> 'retired' returning id", [
          o.id,
        ]),
      );
    }
    return { id: o.id };
  }
  if (area === "threads" && !id && req.method === "GET")
    return scope(async (c) => ({
      items: (await c.query("select id from threads order by id")).rows,
    }));
  if (area === "threads" && !id && req.method === "POST") {
    const bytes = await body(req),
      digest = hash(bytes);
    return scope(async (c) => {
      await c.query("insert into threads values($1,$2,$3,$4,$5) on conflict do nothing", [
        randomUUID(),
        s.tenant,
        s.actor,
        key,
        digest,
      ]);
      const r = await row(c, "select id,digest from threads where key=$1", [key]);
      if (r.digest !== digest) throw new Failure(409);
      return { id: r.id };
    });
  }
  if (area === "threads" && id && !action && req.method === "GET")
    return scope((c) => row(c, "select id from threads where id=$1", [id]));
  if (area === "threads" && action === "runs" && req.method === "POST") {
    let data;
    const bytes = await body(req);
    try {
      data = JSON.parse(bytes);
    } catch {
      throw new Failure(400);
    }
    if (!data || typeof data !== "object") throw new Failure(400);
    if (!uuid.test(data.input) || typeof data.message !== "string") throw new Failure(400);
    const mode = data.mode || "idempotent",
      modelMode = data.modelMode || "idempotent";
    if (![mode, modelMode].every((v) => ["opaque", "idempotent"].includes(v)))
      throw new Failure(400);
    const digest = hash(JSON.stringify([data.input, data.message, mode, modelMode]));
    return scope(async (c) => {
      await row(c, "select id from threads where id=$1", [id]);
      await row(c, "select id from objects where id=$1 and state='live' and key like 'upload:%'", [
        data.input,
      ]);
      const rel = await row(c, "select id,capability from releases where id='prototype-v1'", []);
      await c.query(
        "insert into runs(id,tenant,actor,thread,input,key,digest,message,release,cap_hash,mode,model_mode) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) on conflict do nothing",
        [
          randomUUID(),
          s.tenant,
          s.actor,
          id,
          data.input,
          key,
          digest,
          data.message,
          rel.id,
          hash(rel.capability),
          mode,
          modelMode,
        ],
      );
      const r = await row(c, "select id,digest from runs where thread=$1 and key=$2", [id, key]);
      if (r.digest !== digest) throw new Failure(409);
      return { id: r.id };
    });
  }
  if (area === "files" && req.method === "GET") {
    const o = await scope((c) =>
      row(c, "select * from objects where id=$1 and state='live'", [id]),
    );
    const bytes = await get(store, cfg, o);
    res.setHeader("content-type", "application/octet-stream");
    res.end(bytes);
    return;
  }
  if (area !== "runs" || !id || req.method !== "GET") throw new Failure(404);
  const read = (c) => row(c, "select id,step,output from runs where id=$1", [id]);
  const run = await scope(read);
  if (!action) return { id, status: status(run) };
  if (action === "artifacts")
    return { items: run.step === "done" ? [{ id: run.output, name: "result.txt" }] : [] };
  if (!["stream", "events"].includes(action)) throw new Failure(404);
  const cursor = req.headers["last-event-id"] || url.searchParams.get("after");
  let seq = 0;
  if (cursor) {
    const [runId, n] = cursor.split(":");
    if (runId !== id || !/^\d+$/.test(n) || !Number.isSafeInteger(Number(n)))
      throw new Failure(404);
    seq = Number(n);
  }
  async function batch() {
    return scope(async (c) => {
      const r = await read(c);
      const events = (
        await c.query("select seq,type,payload from events where run=$1 and seq>$2 order by seq", [
          id,
          seq,
        ])
      ).rows;
      return { events, terminal: ["done", "unknown"].includes(r.step) };
    });
  }
  if (action === "events") return { items: (await batch()).events };
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
  res.flushHeaders();
  while (!res.destroyed) {
    const { events, terminal } = await batch();
    for (const e of events) {
      if (e.type === "run.completed") await barrier(cfg, "IG07", id);
      res.write(`id: ${id}:${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
      seq = e.seq;
    }
    if (terminal) {
      res.end();
      return;
    }
    await sleep(25);
  }
});
