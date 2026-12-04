const threadV2Keys = [
  "THREAD_SERIAL_QUEUE_V2_ENABLED",
  "THREAD_CONTEXT_V2_WRITE_ENABLED",
  "THREAD_CONTEXT_V2_SHADOW_READ_ENABLED",
  "THREAD_CONTEXT_V2_READ_ENABLED",
  "THREAD_INPUT_ROUTING_V2_ENABLED",
] as const;

export function assertThreadV2Environment(
  values: Readonly<Record<(typeof threadV2Keys)[number], boolean | undefined>>,
): void {
  const disabled = threadV2Keys.filter((key) => values[key] === false);
  if (disabled.length === 0) return;
  throw new TypeError(
    `Thread V2 不再支持设为 false：${disabled.join(",")}；请设为 true 或移除这些配置`,
  );
}
