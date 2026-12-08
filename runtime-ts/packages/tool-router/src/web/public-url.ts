import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { WebToolError } from "./web-errors.js";

const ipv6Global = ipaddr.IPv6.parse("2000::");
const ipv6Special = ipaddr.IPv6.parse("2001::");
const ipv6Documentation = ipaddr.IPv6.parse("3fff::");

function blocked() {
  return new WebToolError("URL_BLOCKED", "只允许访问公网网页，不允许内网、回环或云元数据地址");
}

function publicAddress(address: string): boolean {
  const ip = ipaddr.process(address);
  if (ip.range() !== "unicast") return false;
  // Azure WireServer 不在任何私网网段内。
  if (ip.kind() === "ipv4") return ip.toString() !== "168.63.129.16";
  return ip.match(ipv6Global, 3) && !ip.match(ipv6Special, 23) && !ip.match(ipv6Documentation, 20);
}

function hostname(url: URL): string {
  return url.hostname.replace(/^\[|\]$/gu, "");
}

export function parsePublicUrl(input: string, base?: URL): URL {
  let url: URL;
  try {
    url = new URL(input, base);
  } catch {
    throw new WebToolError("URL_INVALID", "网页地址必须是 HTTP 或 HTTPS URL");
  }
  if (
    url.href.length > 8192 ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port
  )
    throw new WebToolError("URL_INVALID", "仅支持不带凭据的标准端口 HTTP/HTTPS 网页地址");
  const host = hostname(url).replace(/\.$/u, "");
  if (
    isIP(host)
      ? !publicAddress(host)
      : !host.includes(".") || /\.(?:localhost|local|internal|home\.arpa)$/u.test(host)
  )
    throw blocked();
  url.hash = "";
  return url;
}

export async function resolvePublicAddress(
  url: URL,
  signal: AbortSignal,
  lookupAll = (host: string) => lookup(host, { all: true }),
) {
  const host = hostname(url);
  const family = isIP(host);
  if (family !== 0) return { address: host, family };
  const addresses = await new Promise<Awaited<ReturnType<typeof lookupAll>>>((resolve, reject) => {
    signal.throwIfAborted();
    const cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    void lookupAll(host)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", cancel));
  });
  const preferred = addresses.find(({ family }) => family === 4) ?? addresses[0];
  if (
    preferred === undefined ||
    addresses.some(({ address }) => !isIP(address) || !publicAddress(address))
  )
    throw blocked();
  return preferred;
}
