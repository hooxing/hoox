import { address, allocate, barrier, config, get, hash, pool, put, tx } from "./common.mjs";
import { ai, pi, s3 } from "./deps.mjs";
import { objectClient, sleep } from "./infra.mjs";

const cfg = await config(),
  db = pool(cfg, true),
  store = objectClient(cfg);
const { runAgentLoopContinue } = pi;
const { fauxProvider, fauxAssistantMessage, fauxToolCall } = ai;
async function execute(c, head) {
  const scope = (fn) => tx(c, head, fn);
  const r = await scope(
    async (q) =>
      (
        await q.query(
          "update runs set gen=gen+1 where id=$1 and step not in ('unknown','done') returning *",
          [head.id],
        )
      ).rows[0],
  );
  if (!r) return;
  const { capability } = await scope(
    async (q) =>
      (await q.query("select capability from releases where id=$1", [r.release])).rows[0],
  );
  if (hash(capability) !== r.cap_hash) throw Error("capability mismatch");
  const cap = JSON.parse(capability);
  async function change(fn) {
    await scope(async (q) => {
      const locked = await q.query(
        "select id from runs where id=$1 and gen=$2 and step=$3 for update",
        [r.id, r.gen, r.step],
      );
      if (!locked.rowCount) throw Error("lost ownership");
      await fn(q);
    });
  }
  async function update(q, set, args = []) {
    const saved = (await q.query(`update runs set ${set} where id=$1 returning *`, [r.id, ...args]))
      .rows[0];
    Object.assign(r, saved);
  }
  async function emit(q, type, payload) {
    await q.query(
      "insert into events select $1::uuid,$2,$3,coalesce(max(seq),0)+1,$4,$5 from events where run=$1",
      [r.id, r.tenant, r.actor, type, JSON.stringify(payload)],
    );
  }
  async function dispatch(kind, key, mode, bytes) {
    const column = kind === "model" ? "model_sent" : "tool_sent";
    const url = `http://127.0.0.1:${cfg.remotePort}/${kind}/${key}`;
    const headers = { authorization: `Bearer ${cfg.remoteToken}`, "x-run": r.id, "x-mode": mode };
    if (r[column]) {
      if (mode === "opaque") {
        await change(async (q) => {
          await emit(q, "requires_reconciliation", { operation: kind });
          await update(q, "step='unknown'");
        });
        throw Error("requires reconciliation");
      }
      const query = await fetch(url, { headers });
      if (query.ok) return query.json();
      if (query.status !== 404) throw Error("query failed");
    } else await change((q) => update(q, `${column}=true`));
    const reply = await fetch(url, { method: "POST", headers, body: bytes });
    if (!reply.ok) throw Error("dispatch failed");
    return reply.json();
  }
  await barrier(cfg, "IG01", r.id);
  const input = await scope(
    async (q) =>
      (await q.query("select * from objects where id=$1 and state='live'", [r.input])).rows[0],
  );
  if (!input) throw Error("missing input");
  const user = {
    role: "user",
    content: JSON.stringify({ message: r.message, attachment: r.input }),
    timestamp: 0,
  };
  const toolResult = () => ({
    role: "toolResult",
    toolCallId: r.call_id,
    toolName: "generate_file",
    isError: false,
    content: [{ type: "text", text: "result.txt" }],
    timestamp: 0,
  });
  async function tool() {
    if (r.step !== "tool") throw Error("tool in wrong step");
    const bytes = await get(store, cfg, input);
    const result = await dispatch("tool", r.call_id, r.mode, bytes);
    await change(async (q) => {
      await update(q, "receipt=$2,step='file'", [result]);
      await emit(q, "tool.completed", { callId: r.call_id });
    });
    await barrier(cfg, "IG05", r.id);
  }
  async function file() {
    const source = await fetch(`http://127.0.0.1:${cfg.remotePort}/result/${r.receipt.handle}`, {
      headers: { authorization: `Bearer ${cfg.remoteToken}` },
    });
    if (!source.ok) throw Error("sandbox result unavailable");
    const bytes = Buffer.from(await source.arrayBuffer());
    if (bytes.length !== r.receipt.size || hash(bytes) !== r.receipt.digest)
      throw Error("sandbox result mismatch");
    let object;
    await change(async (q) => {
      object = await allocate(q, r, `output:${r.id}`, hash(bytes));
    });
    await put(store, cfg, object, bytes);
    await barrier(cfg, "IG06", r.id);
    await change(async (q) => {
      // 私有对象保留 staged，发布时与终态同事务提交。
      await update(q, "output=$2,step='final_model',model_sent=false", [object.id]);
    });
  }
  async function loop() {
    const faux = fauxProvider({ tokensPerSecond: 25, tokenSize: { min: 1, max: 1 } });

    let streamOffset = 0;
    const stream = async (model, ctx, options) => {
      if (!["model", "final_model"].includes(r.step)) throw Error("model step not authorized");
      const actualTools = ctx.tools.map(({ name, description, parameters }) => ({
        name,
        description,
        parameters,
      }));
      const prefix = JSON.stringify({
        system: ctx.systemPrompt,
        developer: cap.developer,
        tools: actualTools,
      });
      if (prefix !== capability) throw Error("wire prefix mismatch");
      const phase = r.step === "model" ? "initial" : "final";
      const result =
        phase === "final" && r.final_text !== null
          ? { text: r.final_text }
          : await dispatch(
              "model",
              `${r.id}-${phase}`,
              r.model_mode,
              Buffer.from(`${prefix}\n${JSON.stringify(ctx.messages)}`),
            );

      if (phase === "final" && r.final_text === null)
        await change((q) => update(q, "final_text=$2", [result.text]));
      faux.setResponses([
        result.tool
          ? fauxAssistantMessage(fauxToolCall(result.tool, result.args, { id: r.call_id }), {
              stopReason: "toolUse",
              timestamp: 0,
            })
          : fauxAssistantMessage(result.text, { timestamp: 0 }),
      ]);
      return faux.provider.streamSimple(model, ctx, options);
    };
    const tools = [
      {
        ...cap.tools[0],
        label: "Generate",
        execute: async () => {
          await tool();
          await file();
          return { content: toolResult().content, details: {} };
        },
      },
    ];
    const messages = r.step === "model" ? [user] : [user, r.decision, toolResult()];
    await runAgentLoopContinue(
      { systemPrompt: cap.system, tools, messages },
      { model: faux.getModel(), convertToLlm: (messages) => messages, toolExecution: "sequential" },
      async (e) => {
        if (
          r.step === "final_model" &&
          e.type === "message_update" &&
          e.assistantMessageEvent.type === "text_delta"
        ) {
          const delta = e.assistantMessageEvent.delta;
          if (r.final_text.slice(streamOffset, streamOffset + delta.length) !== delta)
            throw Error("divergent stream");
          const previous = streamOffset;
          streamOffset += delta.length;
          if (streamOffset <= r.emitted) return;
          const suffix = delta.slice(Math.max(0, r.emitted - previous));
          await change(async (q) => {
            await emit(q, "message.delta", { delta: suffix });
            await update(q, "emitted=$2", [streamOffset]);
          });
          await barrier(cfg, "DELTA", r.id);
          return;
        }
        if (e.type !== "message_end" || e.message.role !== "assistant") return;
        if (["aborted", "error"].includes(e.message.stopReason)) throw Error("model failure");
        if (r.step === "model") {
          const calls = e.message.content.filter((x) => x.type === "toolCall");
          if (
            calls.length !== 1 ||
            calls[0].id !== r.call_id ||
            calls[0].name !== "generate_file" ||
            Object.keys(calls[0].arguments).length
          )
            throw Error("invalid decision");
          await change(async (q) => {
            await update(q, "decision=$2,step='tool'", [e.message]);
            await emit(q, "tool.requested", { callId: r.call_id });
          });
          await barrier(cfg, "IG03", r.id);
        } else if (r.step === "final_model") {
          const text = e.message.content
            .filter((x) => x.type === "text")
            .map((x) => x.text)
            .join("");
          if (!text || text !== r.final_text || r.emitted !== text.length)
            throw Error("incomplete stream");
          await change((q) => update(q, "final_text=$2,step='publish'", [text]));
        }
      },
      undefined,
      stream,
    );
  }
  if (r.step === "tool") await tool();
  if (r.step === "file") await file();
  if (["model", "final_model"].includes(r.step)) await loop();
  if (r.step !== "publish") return;
  await change(async (q) => {
    const sealed = await q.query(
      "update objects set state='live' where id=$1 and state='staged' returning id",
      [r.output],
    );
    if (!sealed.rowCount) throw Error("object retired");
    await emit(q, "run.completed", { fileId: r.output });
    await update(q, "step='done'");
  });
}
let nextGc = 0;
while (true) {
  if (Date.now() > nextGc) {
    nextGc = Date.now() + 30000;
    for (const o of (await db.query("select * from garbage()")).rows) {
      const retired = await tx(db, o, (q) =>
        q.query(
          "update objects set state='retired',expires=now()+interval '1 minute' where id=$1 and state <> 'live' and expires<now() returning id",
          [o.id],
        ),
      );
      if (retired.rowCount) await store.send(new s3.DeleteObjectCommand(address(cfg, o)));
    }
  }
  const heads = (await db.query("select * from heads()")).rows;
  for (const h of heads) {
    const c = await db.connect();
    let broken = false;
    const onError = () => {
      broken = true;
    };
    c.on("error", onError);
    try {
      const lock = (
        await c.query("select pg_try_advisory_lock(hashtextextended($1,0)) as ok", [h.thread])
      ).rows[0];
      if (
        lock.ok &&
        (await c.query("select id from heads() where thread=$1", [h.thread])).rows[0]?.id === h.id
      )
        await execute(c, h);
    } catch (e) {
      console.error("worker", e.code || e.message);
    } finally {
      try {
        await c.query("select pg_advisory_unlock_all()");
      } catch {
        broken = true;
      }
      c.off("error", onError);
      c.release(broken);
    }
  }
  await sleep(75);
}
