import { act } from "react";

// 有界等待某个具体断言成立：页面数据经 Query、effect 与 React 提交异步到达，
// 固定轮数不构成就绪信号。超时后抛出最后一次断言错误，便于定位哪个可见状态没有出现。
// 本模块不注册任何全局钩子，可安全用于不使用 admin-component 的测试文件。
export async function waitForAssertion(assertion: () => void, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      assertion();
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
  }
}
