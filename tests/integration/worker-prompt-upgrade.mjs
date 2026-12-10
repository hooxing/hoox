import { registerHooks } from "node:module";

// 仅在接手进程中替换已构建 Prompt Builder 的版本标记，实际发送的 system 和派生摘要一起变化。
registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.endsWith("/packages/prompt-builder/dist/index.js")) return loaded;
    const source = Buffer.from(loaded.source).toString("utf8");
    return {
      ...loaded,
      source: source.replace(/runtime-system-prompt\.v\d+/u, "runtime-system-prompt.test-upgrade"),
    };
  },
});
