interface RawHeaderSource {
  readonly raw: { readonly rawHeaders?: readonly string[] };
  readonly headers: Readonly<Record<string, unknown>>;
}

/** 优先读取原始头以保留重复值；仅在没有原始头时回退到框架提供的值。name 须为小写。 */
export function headerValues(request: RawHeaderSource, name: string): readonly string[] {
  const rawHeaders = request.raw.rawHeaders;
  if (Array.isArray(rawHeaders)) {
    const values: string[] = [];
    for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
      if (rawHeaders[index]?.toLowerCase() === name) {
        const value = rawHeaders[index + 1];
        if (value !== undefined) values.push(value);
      }
    }
    return values;
  }
  const value = request.headers[name];
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value : [];
}
