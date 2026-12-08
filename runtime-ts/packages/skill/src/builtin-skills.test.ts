import { describe, expect, it } from "vitest";
import {
  assertRunSkillSnapshot,
  BUILTIN_BROWSER_SKILL_NAME,
  digestRunSkillSnapshot,
  effectiveSkillSnapshotDigest,
  mergeAvailableSkillsWithBuiltins,
  renderBuiltinSkillInstruction,
  resolveBuiltinSkillInvocation,
  resolveBuiltinSkillsForAgent,
  type RunSkillSnapshot,
  SkillRuntimeError,
} from "./index.js";

function emptySnapshot(
  explicitInvocation?: RunSkillSnapshot["explicitInvocation"],
): RunSkillSnapshot {
  const base = {
    items: Object.freeze([]),
    ...(explicitInvocation === undefined ? {} : { explicitInvocation }),
  };
  return Object.freeze({
    schemaVersion: 1 as const,
    digest: digestRunSkillSnapshot(base),
    ...base,
  });
}

describe("builtin browser skill", () => {
  it("仅在 browserEnabled 为 true 时挂载内置 browser Skill，且包含关键规范", () => {
    expect(resolveBuiltinSkillsForAgent({})).toEqual([]);
    expect(resolveBuiltinSkillsForAgent({ browserEnabled: false })).toEqual([]);

    const builtins = resolveBuiltinSkillsForAgent({ browserEnabled: true });
    expect(builtins).toHaveLength(1);
    const browser = builtins[0];
    expect(browser?.invocationName).toBe(BUILTIN_BROWSER_SKILL_NAME);
    expect(browser?.description).toContain("agent-browser");
    expect(browser?.instructions).toContain("agent-browser");
    expect(browser?.instructions).toContain("snapshot -i");
    expect(browser?.instructions).toContain("screenshot --annotate");
    expect(browser?.instructions).toContain("/workspace/downloads/");
    expect(browser?.instructions).toContain("AGENT_BROWSER_DOWNLOAD_PATH=/workspace/downloads");
    expect(browser?.instructions).toContain("get attr @e5 href");
    expect(browser?.instructions).toContain("curl -fsSL");
    expect(browser?.instructions).toContain("os error 11");
    expect(browser?.instructions).toContain("agent-browser install");
    expect(browser?.instructions).toContain("mktemp -d");
    expect(browser?.instructions).toContain("不可信");
    expect(browser?.instructions).toContain("timeout_ms");
    expect(browser?.instructions).toContain("15 步");

    // 多次解析保持字节与摘要完全稳定
    expect(resolveBuiltinSkillsForAgent({ browserEnabled: true })[0]).toBe(browser);
  });

  it("合并可用目录与解析调用时，显式安装的同名 Skill 优先于内置 Skill", () => {
    const builtins = resolveBuiltinSkillsForAgent({ browserEnabled: true });
    const withoutShadow = emptySnapshot();
    expect(mergeAvailableSkillsWithBuiltins(withoutShadow, builtins).map((s) => s.name)).toEqual([
      "browser",
    ]);
    expect(resolveBuiltinSkillInvocation(withoutShadow, builtins, "browser")?.invocationName).toBe(
      "browser",
    );
    expect(effectiveSkillSnapshotDigest(withoutShadow, builtins)).not.toBe(withoutShadow.digest);
    expect(effectiveSkillSnapshotDigest(withoutShadow, [])).toBe(withoutShadow.digest);

    const shadowedItems = Object.freeze([
      Object.freeze({
        source: "agent" as const,
        invocationName: "browser",
        canonicalKey: "custom-browser",
        skillVersion: "2.0.0",
        description: "自定义浏览器技能",
        entrypointDigest: "a".repeat(64),
        packageDigest: "b".repeat(64),
      }),
    ]);
    const shadowed: RunSkillSnapshot = Object.freeze({
      schemaVersion: 1 as const,
      items: shadowedItems,
      digest: digestRunSkillSnapshot({ items: shadowedItems }),
    });
    expect(mergeAvailableSkillsWithBuiltins(shadowed, builtins)).toEqual([
      { name: "browser", description: "自定义浏览器技能" },
    ]);
    expect(resolveBuiltinSkillInvocation(shadowed, builtins, "browser")).toBeUndefined();
    expect(effectiveSkillSnapshotDigest(shadowed, builtins)).toBe(shadowed.digest);
  });

  it("支持显式 /browser 调用校验及内置指令渲染边界", () => {
    const builtins = resolveBuiltinSkillsForAgent({ browserEnabled: true });
    const browser = builtins[0];
    expect(browser).toBeDefined();
    if (browser === undefined) return;

    const snapshot = emptySnapshot({
      invocationName: "browser",
      args: "打开 https://example.com 截图",
    });
    expect(() => assertRunSkillSnapshot(snapshot)).toThrow("显式 Skill 不在 Run 快照中");
    expect(() =>
      assertRunSkillSnapshot(snapshot, { allowedExplicitNames: [BUILTIN_BROWSER_SKILL_NAME] }),
    ).not.toThrow();

    const rendered = renderBuiltinSkillInstruction(browser, "打开示例站");
    expect(rendered.name).toBe("browser");
    expect(rendered.digest).toBe(`sha256:${browser.entrypointDigest}`);
    expect(rendered.modelText).toContain('[RUNTIME_SKILL_INSTRUCTION schema=1 name="browser"');
    expect(rendered.modelText).toContain('args="打开示例站"');
    expect(rendered.modelText).toContain("resources=[]");

    expect(() => renderBuiltinSkillInstruction(browser, "x".repeat(16 * 1024 + 1))).toThrow(
      SkillRuntimeError,
    );
  });
});
