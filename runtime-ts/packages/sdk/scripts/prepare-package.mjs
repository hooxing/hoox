import { copyFile, readFile, writeFile } from "node:fs/promises";

const repository = new URL("../../../../", import.meta.url);
const dist = new URL("../dist/", import.meta.url);
await copyFile(new URL("LICENSE", repository), new URL("LICENSE", dist));
// SDK 不包含产品的 vendored 源码，随包保留 NOTICE 中的 Hoox 署名即可。
const notice = await readFile(new URL("NOTICE", repository), "utf8");
await writeFile(new URL("NOTICE", dist), `${notice.split(/\r?\n\r?\n/u, 1)[0]}\n`);
