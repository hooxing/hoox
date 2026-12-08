import { WEB_PROVIDERS, type WebProvider } from "@hoox/protocol";
import { WebProviderClient } from "./providers.js";
import { WebToolError } from "./web-errors.js";

const provider = process.argv[2] as WebProvider;
if (!WEB_PROVIDERS.includes(provider)) {
  console.error("用法：指定 deepseek、baidu 或 tavily，并从 stdin 提供一行 API Key");
  process.exit(2);
}
let key = "";
for await (const chunk of process.stdin.setEncoding("utf8")) {
  key += chunk;
  if (key.length > 4098) break;
}
key = key.trim();
if (!/^[!-~]{1,4096}$/u.test(key)) {
  console.error("需要一行有效的 API Key；不会打印凭据或网页内容");
  process.exit(2);
}
const client = new WebProviderClient();
try {
  const results = await client.search(provider, key, "IANA example domain", 1);
  if (!results.length) throw new Error("EMPTY_RESULTS");
  console.log(`${provider}: search OK (${results.length})`);
  if (provider !== "baidu") {
    const page = await client.extract(provider, key, "https://example.com/");
    console.log(`${provider}: fetch OK (${Buffer.byteLength(page.markdown, "utf8")} bytes)`);
  }
} catch (error) {
  console.error(
    error instanceof WebToolError
      ? [provider, error.code, error.upstreamStatus].filter(Boolean).join(" ")
      : `${provider}: smoke failed`,
  );
  process.exitCode = 1;
}
