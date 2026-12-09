import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const [dir, cmd = "sample", user = "alice", mode = "idempotent", modelMode = "idempotent"] =
  process.argv.slice(2);
const c = JSON.parse(await readFile(join(dir, "config.json")));
const headers = { authorization: `Bearer ${c.identities.find((x) => x.actor === user).token}` };
const url = `http://127.0.0.1:${c.apiPort}`;
async function post(path, body, key) {
  const res = await fetch(url + path, {
    method: "POST",
    body,
    headers: { ...headers, "idempotency-key": key },
  });
  if (!res.ok) throw Error(`${res.status} ${path}`);
  return (await res.json()).id;
}
if (cmd === "evidence") {
  const res = await fetch(`http://127.0.0.1:${c.remotePort}/evidence`, {
    headers: { authorization: `Bearer ${c.remoteToken}` },
  });
  console.log(await res.text());
} else {
  const tag = randomUUID();
  const bytes = Buffer.from(`input-${tag}`);
  const input = await post("/uploads", bytes, tag);
  const thread = await post("/threads", "{}", tag);
  const run = await post(
    `/threads/${thread}/runs`,
    JSON.stringify({ input, message: `sentinel-${tag}`, mode, modelMode }),
    tag,
  );
  console.log(
    JSON.stringify({
      input,
      thread,
      run,
      expected: `${createHash("sha256").update(bytes).digest("hex")}\n`,
    }),
  );
  if (cmd === "sample") {
    const stream = await fetch(`${url}/runs/${run}/stream`, {
      headers,
      signal: AbortSignal.timeout(25000),
    });
    console.log(await stream.text());
    const { items } = await (await fetch(`${url}/runs/${run}/artifacts`, { headers })).json();
    if (items.length !== 1) throw Error("file missing");
    const actual = await (await fetch(`${url}/files/${items[0].id}`, { headers })).text();
    if (actual !== `${createHash("sha256").update(bytes).digest("hex")}\n`)
      throw Error("file mismatch");
    console.log("download verified");
  }
}
