export async function userAppClosed(apiOrigin) {
  try {
    const response = await fetch(new URL("/v1/public/user-app", apiOrigin), {
      method: "HEAD",
      redirect: "error",
      signal: AbortSignal.timeout(1_000),
    });
    // 只有明确的关闭结果阻断网页；API 故障不冒充关闭状态。
    return response.status === 404;
  } catch {
    return false;
  }
}
