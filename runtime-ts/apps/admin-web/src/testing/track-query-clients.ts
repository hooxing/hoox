import { vi } from "vitest";

// 作为测试文件的首个静态导入引入，集中登记应用内部自建的 QueryClient（如 App），
// 避免在各测试文件中复制相同的 vi.mock("@tanstack/react-query", ...) 工厂。
vi.mock("@tanstack/react-query", async (importOriginal) => {
  const { trackQueryClients } = await import("./query-client-registry.js");
  return trackQueryClients(await importOriginal<typeof import("@tanstack/react-query")>());
});
