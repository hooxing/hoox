// 复用仓库锁定的依赖。原型不加入生产 workspace。
import { createRequire } from "node:module";

const fromPersistence = createRequire(
  new URL("../packages/persistence/package.json", import.meta.url),
);
export const { Pool, Client } = fromPersistence("pg");
export const s3 = fromPersistence("@aws-sdk/client-s3");
export const pi = await import(
  new URL(
    "../packages/pi-adapter/node_modules/@earendil-works/pi-agent-core/dist/index.js",
    import.meta.url,
  )
);
export const ai = await import(
  new URL(
    "../packages/pi-adapter/node_modules/@earendil-works/pi-ai/dist/index.js",
    import.meta.url,
  )
);
