export function startRunScreeningLoop(driver: { tick(): Promise<boolean> }) {
  let pending: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (pending) return;
    pending = driver
      .tick()
      .then(() => undefined)
      .catch(() => {
        console.error("运行筛查后台处理未完成");
      })
      .finally(() => {
        pending = undefined;
      });
  }, 1000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await pending;
  };
}
