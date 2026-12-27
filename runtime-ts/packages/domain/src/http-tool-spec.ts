export type HttpToolMethod = "GET" | "POST" | "PUT" | "PATCH";

type Parameter = Readonly<
  {
    name: string;
    location: "path" | "query" | "body";
    type: "string" | "number" | "integer" | "boolean";
  } & (
    | { source: "model"; required: boolean; description?: string }
    | { source: "fixed"; value: string | number | boolean }
  )
>;

export interface HttpToolSpec {
  readonly format: 1;
  readonly method: HttpToolMethod;
  readonly description: string;
  readonly pathTemplate: string;
  readonly parameters: readonly Parameter[];
  readonly auth:
    | { readonly kind: "bearer" | "hmac_v1" | "none" }
    | { readonly kind: "header"; readonly name: string };
  readonly resultPaths: readonly string[];
}

function invalid(): never {
  throw new TypeError("HTTP_TOOL_SPEC_INVALID");
}

const byteLength = (text: string) => new TextEncoder().encode(text).length;
const parameterName = /^[A-Za-z0-9._~-]{1,64}$/u;
const authenticationKey =
  /^(?:.*[-_.])?(?:api[-_]?key|access[-_]?key|key|token|secret|password|passwd|signature|credential|authorization|sig|auth)$/iu;

const paginationOrSort = /^(?:(?:(?:next|prev|previous)[-_.])?page[-_.]token|sort[-_.]key)$/iu;

function checkQueryName(name: string) {
  if (authenticationKey.test(name) && !paginationOrSort.test(name))
    throw new TypeError("查询参数不能包含密钥，请将密钥填到「鉴权」里。");
}

function onlyKeys(object: object, allowed: readonly string[]) {
  if (
    !object ||
    typeof object !== "object" ||
    Array.isArray(object) ||
    Object.keys(object).some((key) => !allowed.includes(key))
  )
    invalid();
}

function checkName(name: string) {
  if (
    typeof name !== "string" ||
    !parameterName.test(name) ||
    ["__proto__", "constructor", "prototype"].includes(name)
  )
    invalid();
}

// 必须在 URL 归一化前解析，避免点段、反斜杠或编码花括号改变路径结构。
export function parseHttpToolAddress(address: string) {
  if (byteLength(address) > 2048 || /[\p{Cc} \\#]/u.test(address)) invalid();
  const match =
    /^https:\/\/((?:[A-Za-z0-9.-]+|\[[0-9a-fA-F:.]+\])(?::\d{1,5})?)(\/[^?]*)?(?:\?(.*))?$/u.exec(
      address,
    );
  if (!match) invalid();
  let url: URL;
  try {
    url = new URL("https://" + match[1]);
  } catch {
    return invalid();
  }
  if (url.port === "0" || !url.hostname) invalid();
  const pathTemplate = match[2] || "/";
  const pathNames = new Set<string>();
  const segments = pathTemplate.split("/").slice(1);
  if (segments.at(-1) === "") segments.pop();
  for (const segment of segments) {
    if (segment.startsWith("{") && segment.endsWith("}")) {
      const name = segment.slice(1, -1);
      checkName(name);
      if (pathNames.has(name)) invalid();
      pathNames.add(name);
    } else if (!/^[A-Za-z0-9._~-]+$/u.test(segment) || segment === "." || segment === "..")
      invalid();
  }
  const query = new Map<string, string>();
  if (match[3] && /%(?![\da-f]{2})|[{}]/iu.test(match[3])) invalid();
  for (const [name, value] of new URLSearchParams(match[3])) {
    checkName(name);
    checkQueryName(name);
    if (pathNames.has(name) || query.has(name) || /[\p{Cc}\ufffd]/u.test(value)) invalid();
    query.set(name, value);
  }
  return { endpoint: url.origin, pathTemplate, pathNames, query };
}

function checkHeader(name: string) {
  if (
    typeof name !== "string" ||
    !/^[!#$%&'*+.^_\x60|~0-9A-Za-z-]{1,128}$/u.test(name) ||
    /^(?:host|authorization|cookie2?|set-cookie|connection|keep-alive|te|trailer|transfer-encoding|upgrade|expect|via|forwarded|origin|referer|user-agent|accept|range|date|idempotency-key|__proto__|constructor|prototype)$/iu.test(
      name,
    ) ||
    /^(?:proxy-|content-|x-hoox-|x-forwarded|x-real-ip|x-original-|x-rewrite-|x-http-method|x-method-override|x-idempotency-|sec-|if-)/iu.test(
      name,
    )
  )
    invalid();
}

function scalar(p: Parameter, value: unknown): string | number | boolean {
  if (typeof value === "string" && p.type === "string" && !value.includes("\0")) return value;
  if (typeof value === "boolean" && p.type === "boolean") return value;
  if (
    typeof value === "number" &&
    ((p.type === "integer" && Number.isSafeInteger(value)) ||
      (p.type === "number" && Number.isFinite(value)))
  )
    return value;
  return invalid();
}

function pathSegment(value: unknown) {
  const text = String(value);
  if (!text || text === "." || text === ".." || /[/\\\p{Cc}]|%[a-f\d]{2}/iu.test(text)) invalid();
  return encodeURIComponent(text);
}

export function httpToolModelSchema(endpoint: string, spec: HttpToolSpec) {
  onlyKeys(spec, [
    "format",
    "method",
    "description",
    "pathTemplate",
    "parameters",
    "auth",
    "resultPaths",
  ]);
  if (
    spec.format !== 1 ||
    !["GET", "POST", "PUT", "PATCH"].includes(spec.method) ||
    typeof spec.description !== "string" ||
    !spec.description.trim() ||
    byteLength(spec.description) > 2048 ||
    typeof spec.pathTemplate !== "string" ||
    !Array.isArray(spec.parameters) ||
    spec.parameters.length > 128 ||
    !Array.isArray(spec.resultPaths) ||
    spec.resultPaths.length > 64 ||
    new Set(spec.resultPaths).size !== spec.resultPaths.length ||
    byteLength(JSON.stringify(spec)) > 49152
  )
    invalid();
  const address = parseHttpToolAddress(endpoint + spec.pathTemplate);
  if (address.endpoint !== endpoint || address.pathTemplate !== spec.pathTemplate) invalid();
  for (const path of spec.resultPaths) {
    if (
      typeof path !== "string" ||
      path.length > 512 ||
      !/^(?:[^\s.[\]]+|\[(?:0|[1-9]\d*|)\])(?:\[(?:0|[1-9]\d*|)\]|\.[^\s.[\]]+)*$/u.test(path) ||
      (path.match(/[.[]/gu)?.length ?? 0) > 32
    )
      invalid();
  }
  if (spec.auth?.kind === "header") {
    onlyKeys(spec.auth, ["kind", "name"]);
    checkHeader(spec.auth.name);
  } else {
    onlyKeys(spec.auth, ["kind"]);
    if (spec.auth.kind !== "none" && spec.auth.kind !== "bearer" && spec.auth.kind !== "hmac_v1")
      invalid();
  }
  const names = new Set<string>();
  const properties = new Map<string, object>();
  const required: string[] = [];
  for (const p of spec.parameters) {
    checkName(p.name);
    if (names.has(p.name) || !["string", "integer", "number", "boolean"].includes(p.type))
      invalid();
    names.add(p.name);
    if (p.location === "path") {
      if (!address.pathNames.delete(p.name)) invalid();
    } else if (p.location === "query") {
      checkQueryName(p.name);
      if (spec.method !== "GET" && p.source !== "fixed") invalid();
    } else if (p.location !== "body" || spec.method === "GET") invalid();
    const common = ["name", "type", "source", "location"];
    if (p.source === "model") {
      onlyKeys(p, [...common, "required", "description"]);
      if (
        typeof p.required !== "boolean" ||
        (p.location === "path" && !p.required) ||
        (p.description !== undefined &&
          (typeof p.description !== "string" || byteLength(p.description) > 2048))
      )
        invalid();
      properties.set(p.name, {
        type: p.type,
        ...(p.description === undefined ? {} : { description: p.description }),
      });
      if (p.required) required.push(p.name);
    } else if (p.source === "fixed") {
      onlyKeys(p, [...common, "value"]);
      const value = scalar(p, p.value);
      if (p.location === "path") pathSegment(value);
    } else invalid();
  }
  if (address.pathNames.size) invalid();
  return {
    type: "object",
    properties: Object.fromEntries(properties),
    required,
    additionalProperties: false,
  };
}

/** 仅从已校验的版本绑定构造路径、查询与正文，禁止参数跨位置覆盖。 */
export function bindHttpToolRequest(
  endpoint: string,
  spec: HttpToolSpec,
  args: Readonly<Record<string, unknown>>,
) {
  const unused = new Set(Object.keys(args));
  const query = new URLSearchParams();
  const body = new Map<string, unknown>();
  let path = spec.pathTemplate;
  for (const p of spec.parameters) {
    if (p.source === "model" && !unused.delete(p.name)) {
      if (p.required) invalid();
      continue;
    }
    const value = scalar(p, p.source === "fixed" ? p.value : args[p.name]);
    if (p.location === "path") path = path.replace("{" + p.name + "}", pathSegment(value));
    else if (p.location === "query") query.set(p.name, String(value));
    else body.set(p.name, value);
  }
  if (unused.size) invalid();
  const url = new URL(endpoint + path);
  if (
    url.origin !== endpoint ||
    url.pathname !== path ||
    path.split("/").length !== spec.pathTemplate.split("/").length
  )
    invalid();
  query.sort();
  return {
    path: path + (query.size ? "?" + query.toString() : ""),
    body: spec.method === "GET" ? "" : JSON.stringify(Object.fromEntries(body)),
  };
}
