import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const prototype = resolve(process.argv[2]);
const requirePg = createRequire(join(prototype, "../packages/persistence/package.json"));
const { S3Client, GetObjectCommand } = requirePg("@aws-sdk/client-s3");
const rounds = Number(process.argv[3] || 1);
assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 5);
const keys = {
  "tool.requested": "callId",
  "tool.completed": "callId",
  "message.delta": "delta",
  "run.completed": "fileId",
  requires_reconciliation: "operation",
};
const prefixes = new Set();
async function until(fn, label) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await sleep(30);
  }
  throw Error(`timeout: ${label}`);
}

async function sample(point, opaque, round) {
  const dir = `/tmp/r7a-${randomUUID().slice(0, 12)}`;
  const children = [];
  function start(role) {
    const proc = spawn(process.execPath, [join(prototype, `${role}.mjs`), dir], {
      stdio: "ignore",
    });
    children.push(proc);
    return proc;
  }
  const launch = start("start"),
    observations = { point, opaque, round };
  const streams = [];
  try {
    await until(() => existsSync(join(dir, "ready")), "ready");
    const c = JSON.parse(readFileSync(join(dir, "config.json")));
    const url = `http://127.0.0.1:${c.apiPort}`;
    const auth = (user) =>
      user ? { authorization: `Bearer ${c.identities.find((x) => x.actor === user).token}` } : {};
    const rq = (user, path, body, key, extra = {}) =>
      fetch(url + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { ...auth(user), ...(key ? { "Idempotency-Key": key } : {}), ...extra },
        body,
        signal: AbortSignal.timeout(30000),
      });
    const user = round % 2 ? "alice" : "bob",
      other = user === "alice" ? "bob" : "alice";
    const id = randomUUID(),
      bytes = Buffer.from(`file-${id}`);
    const post = async (u, path, data, k) => {
      const r = await rq(u, path, data, k);
      assert.equal(r.status, 200, path);
      return (await r.json()).id;
    };
    async function get(u, path) {
      const res = await rq(u, path);
      assert.equal(res.status, 200, path);
      return res.json();
    }
    async function replay(path, data) {
      const n = point === "normal" ? 10 : 1;
      const ids = await Promise.all(Array.from({ length: n }, () => post(user, path, data, id)));
      assert.equal(new Set(ids).size, 1);
      return ids[0];
    }
    const input = await replay("/uploads", bytes);
    const thread = await replay("/threads", "{}");
    const foreign = await post(other, "/threads", "{}", id);
    assert.notEqual(foreign, thread);
    const data = {
      input,
      message: `marker-${id}`,
      mode: opaque && point === "IG04" ? "opaque" : "idempotent",
      modelMode: opaque && point === "IG02" ? "opaque" : "idempotent",
    };
    const target = point === "stale" ? "IG03" : point;
    if (point !== "normal") writeFileSync(join(dir, `arm-${target}`), "*");
    const run = await replay(`/threads/${thread}/runs`, JSON.stringify(data));
    const root = `/runs/${run}`;
    const privateMarkers = [c.apiPassword, c.workerPassword, c.remoteToken, c.objectPassword];
    if (point === "normal") {
      for (const [path, body] of [
        ["/uploads", "changed"],
        ["/threads", '{"changed":1}'],
        [`/threads/${thread}/runs`, JSON.stringify({ ...data, message: "changed" })],
      ])
        assert.equal((await rq(user, path, body, id)).status, 409);
    }
    const rejectedUsers = user === "alice" ? ["alex", "bob"] : ["alice", "alex"];
    for (const denied of rejectedUsers) {
      for (const path of [
        `/threads/${thread}`,
        root,
        `${root}/events`,
        `${root}/stream`,
        `${root}/artifacts`,
        `/files/${input}`,
      ]) {
        const res = await rq(denied, path);
        assert.equal(res.status, 404, path);
        assert(!(await res.text()).includes(id));
      }
      assert(!(await get(denied, "/threads")).items.some((t) => t.id === thread));
      assert.equal(
        (await rq(denied, `${root}/stream`, undefined, undefined, { "Last-Event-ID": `${run}:1` }))
          .status,
        404,
      );
      const localThread = await post(denied, "/threads", "{}", id);
      assert.equal(
        (await rq(denied, `/threads/${localThread}/runs`, JSON.stringify(data), id)).status,
        404,
      );
    }
    assert.equal((await rq(null, root)).status, 401);
    const frames = [];
    async function stream(sink, cursor, onFrame) {
      const controller = new AbortController();
      streams.push(controller);
      const r = await fetch(`${url + root}/stream`, {
        headers: { ...auth(user), ...(cursor ? { "Last-Event-ID": cursor } : {}) },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
      });
      assert.equal(r.status, 200);
      let buf = "";
      const decoder = new TextDecoder();
      for await (const chunk of r.body) {
        buf += decoder.decode(chunk, { stream: true });
        while (true) {
          const i = buf.indexOf("\n\n");
          if (i < 0) break;
          const frame = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const row = JSON.parse(
            frame
              .split("\n")
              .find((x) => x.startsWith("data: "))
              .slice(6),
          );
          assert(frame.startsWith(`id: ${run}:${row.seq}\n`));
          sink.push(row);
          if (onFrame?.(row)) return;
        }
      }
    }
    const read = stream(frames).then(
      () => null,
      (e) => e,
    );
    const splitFrames = [];
    const hit = join(dir, `hit-${target}-${run}`);
    async function restart(role) {
      const pid = Number(readFileSync(join(dir, `${role}.pid`)));
      process.kill(pid, "SIGKILL");
      const p = start(role);
      writeFileSync(join(dir, `${role}.pid`), String(p.pid));
      if (role === "api")
        await until(async () => {
          try {
            return (await rq(user, "/health")).ok;
          } catch {
            return false;
          }
        }, "api restart");
    }
    if (point !== "normal") {
      await until(() => existsSync(hit), `hit ${point}`);
      if (point === "IG06") {
        assert.equal((await get(user, `${root}/artifacts`)).items.length, 0);
        const select = "select tenant,id,state from objects where key='output:' || $1";
        const { Client } = requirePg("pg");
        const pg = new Client({
          host: "127.0.0.1",
          port: c.pgPort,
          user: "proto_api",
          password: c.apiPassword,
          connectionTimeoutMillis: 3000,
          database: "postgres",
        });
        await pg.connect();
        let physical;
        try {
          const identity = c.identities.find((x) => x.actor === user);
          await pg.query(
            "select set_config('app.tenant',$1,false),set_config('app.actor',$2,false)",
            [identity.tenant, identity.actor],
          );
          physical = (await pg.query(select, [run])).rows[0];
        } finally {
          await pg.end();
        }
        assert.equal(physical.state, "staged");
        assert.equal((await rq(user, `/files/${physical.id}`)).status, 404);
        const key = `${physical.tenant}/${physical.id}`;
        privateMarkers.push(key);
        const s3 = new S3Client({
          region: "us-east-1",
          endpoint: c.s3url,
          forcePathStyle: true,
          credentials: { accessKeyId: c.objectUser, secretAccessKey: c.objectPassword },
        });
        try {
          const obj = await s3.send(new GetObjectCommand({ Bucket: c.bucket, Key: key }));
          assert.equal(
            await obj.Body.transformToString(),
            `${createHash("sha256").update(bytes).digest("hex")}\n`,
          );
        } finally {
          s3.destroy();
        }
      }
      if (point === "DELTA") {
        await until(() => frames.some((x) => x.type === "message.delta"), "live delta");
        assert.equal((await get(user, root)).status, "running");
        await stream(splitFrames, undefined, (e) => e.type === "message.delta");
      }
      if (point === "IG07") {
        assert.equal((await get(user, root)).status, "succeeded");
        assert(!frames.some((x) => x.type === "run.completed"));
      }
      if (point === "stale") {
        execFileSync(
          process.execPath,
          [
            join(prototype, "disconnect.mjs"),
            dir,
            String(readFileSync(join(dir, "worker.pid"))).trim(),
          ],
          { stdio: "ignore" },
        );
        start("worker");
        await until(
          async () => (await get(user, root)).status === "succeeded",
          "replacement before release",
        );
      } else await restart(point === "IG07" ? "api" : "worker");
      writeFileSync(`${hit}.release`, "");
    }
    const expected = opaque ? "requires_reconciliation" : "succeeded";
    await until(async () => (await get(user, root)).status === expected, "run outcome");
    const streamError = await read;
    if (point === "IG07") {
      if (streamError)
        await stream(frames, frames.length ? `${run}:${frames.at(-1).seq}` : undefined);
    } else assert.ifError(streamError);
    const page = (await get(user, `${root}/events`)).items;
    if (point === "DELTA") {
      await stream(splitFrames, `${run}:${splitFrames.at(-1).seq}`);
      assert.deepEqual(splitFrames, page);
    }
    for (const marker of privateMarkers)
      assert(!JSON.stringify(page).includes(marker), "公开事件包含内部值");
    assert.deepEqual(frames, page);
    assert.deepEqual(
      page.map((x) => Number(x.seq)),
      page.map((_, i) => i + 1),
    );
    for (const e of page) {
      assert.deepEqual(Object.keys(e).sort(), ["payload", "seq", "type"]);
      assert(keys[e.type]);
      assert.deepEqual(Object.keys(e.payload), [keys[e.type]]);
    }
    for (const cut of new Set([
      0,
      1,
      page.findIndex((e) => e.type === "message.delta") + 1,
      Math.max(0, page.length - 1),
    ])) {
      for (let j = 0; j < 2; j++) {
        const suffix = [];
        await stream(suffix, `${run}:${cut}`);
        assert.deepEqual(suffix, page.slice(cut));
      }
    }
    if (opaque) {
      for (let i = 0; i < 2; i++) {
        await restart("worker");
        const db = new (requirePg("pg").Client)({
          host: "127.0.0.1",
          port: c.pgPort,
          user: "proto_worker",
          password: c.workerPassword,
          database: "postgres",
        });
        await db.connect();
        try {
          const name = `hoox-proto-${readFileSync(join(dir, "worker.pid"), "utf8").trim()}`;
          await until(
            async () =>
              (
                await db.query(
                  "select 1 from pg_stat_activity where application_name=$1 and query like '%heads()%'",
                  [name],
                )
              ).rowCount > 0,
            "replacement scanned",
          );
        } finally {
          await db.end();
        }
        await sleep(200);
        assert.equal((await get(user, root)).status, expected);
      }
      assert.equal((await get(user, `${root}/artifacts`)).items.length, 0);
    } else {
      assert(page.filter((e) => e.type === "message.delta").length >= 2);
      const outputs = (await get(user, `${root}/artifacts`)).items;
      assert.equal(outputs.length, 1);
      const output = outputs[0];
      assert.equal(output.name, "result.txt");
      const res = await rq(user, `/files/${output.id}`);
      assert.equal(await res.text(), `${createHash("sha256").update(bytes).digest("hex")}\n`);
      for (const denied of rejectedUsers)
        assert.equal((await rq(denied, `/files/${output.id}`)).status, 404);
      assert.equal(page.filter((e) => e.type === "run.completed").length, 1);
      assert.equal(page.filter((e) => e.type === "tool.completed").length, 1);
      assert.equal(
        page
          .filter((e) => e.type === "message.delta")
          .map((e) => e.payload.delta)
          .join(""),
        "文件生成完成。可以下载。",
      );
    }
    const remote = await fetch(`http://127.0.0.1:${c.remotePort}/evidence`, {
      headers: { authorization: `Bearer ${c.remoteToken}` },
    });
    const ev = await remote.json(),
      tools = ev.ledger.filter((x) => x.kind === "tool");
    assert.equal(tools.length, opaque && point === "IG02" ? 0 : 1);
    assert.equal(ev.ledger.length, opaque ? (point === "IG02" ? 1 : 2) : 3);
    for (const row of ev.ledger) {
      assert.equal(row.effects, 1);
      assert.equal(row.received, 1);
    }
    for (const cap of ev.captures) {
      prefixes.add(cap.prefixHex);
      const prefix = Buffer.from(cap.prefixHex, "hex").toString();
      assert(!prefix.includes(id));
      assert(!prefix.includes(input));
      const dynamic = JSON.parse(Buffer.from(cap.dynamicHex, "hex").toString());
      assert(
        dynamic
          .filter((x) => JSON.stringify(x).includes(`marker-${id}`))
          .every((x) => x.role === "user"),
      );
      assert(dynamic.some((x) => x.role === "user" && JSON.stringify(x).includes(input)));
    }
    assert.equal(prefixes.size, 1);
    return {
      ...observations,
      status: expected,
      events: page.length,
      toolEffects: tools.length,
      prefixSha256: createHash("sha256")
        .update(Buffer.from([...prefixes][0], "hex"))
        .digest("hex"),
    };
  } finally {
    for (const s of streams) s.abort();
    for (const p of children.slice(1).reverse()) p.kill("SIGTERM");
    launch.kill("SIGTERM");
    await until(() => launch.exitCode !== null || launch.signalCode !== null, "cleanup");
  }
}

for (let n = 1; n <= rounds; n++) {
  for (const point of [
    "normal",
    "IG01",
    "IG02",
    "IG03",
    "IG04",
    "IG05",
    "IG06",
    "IG07",
    "DELTA",
    "stale",
  ]) {
    for (const opaque of point === "IG02" || point === "IG04" ? [false, true] : [false]) {
      try {
        console.log(JSON.stringify(await sample(point, opaque, n)));
      } catch (e) {
        console.log(JSON.stringify({ point, opaque, round: n, error: e.message.slice(0, 160) }));
        process.exitCode = 1;
      }
    }
  }
}
