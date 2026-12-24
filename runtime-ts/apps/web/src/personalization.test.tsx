// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api.js";
import {
  isPersonalizationTooLarge,
  PERSONALIZATION_MAX_BYTES,
  PERSONALIZATION_MAX_CHARACTERS,
  PersonalizationDialog,
  personalizationSize,
} from "./personalization.js";

describe("个人个性化弹窗", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("用户加入团队后显示默认开启的团队任务开关并按版本保存", async () => {
    const update = vi.fn(
      async (input: {
        readonly content: string;
        readonly applyToTeamTasks: boolean;
        readonly expectedVersion: number;
      }) => ({
        content: input.content,
        applyToTeamTasks: input.applyToTeamTasks,
        version: 2,
      }),
    );
    await act(async () =>
      root.render(
        <PersonalizationDialog
          api={{
            getPersonalPersonalization: async () => ({
              content: "默认中文",
              applyToTeamTasks: true,
              version: 1,
            }),
            updatePersonalPersonalization: update,
          }}
          hasTeams
          onClose={vi.fn()}
        />,
      ),
    );
    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox?.checked).toBe(true);
    expect(checkbox?.getAttribute("aria-label")).toBe("应用于团队任务");
    expect(container.textContent).toContain("应用于团队任务");
    expect(container.textContent).toContain("已开启");

    await act(async () => checkbox?.click());
    expect(container.textContent).toContain("已关闭");
    const form = container.querySelector("form");
    await act(async () =>
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(update).toHaveBeenCalledWith({
      content: "默认中文",
      applyToTeamTasks: false,
      expectedVersion: 1,
    });
  });

  it("连续保存沿用新版本号并提示已保存；冲突时保留输入，重新载入后可继续保存", async () => {
    let server = { content: "初稿", applyToTeamTasks: true, version: 1 };
    const api = {
      getPersonalPersonalization: vi.fn(async () => server),
      updatePersonalPersonalization: vi.fn(
        async (input: { content: string; applyToTeamTasks: boolean; expectedVersion: number }) => {
          if (input.expectedVersion !== server.version)
            throw new ApiError("资源状态已经变化", 409, true, "CONFLICT");
          server = { ...input, version: server.version + 1 };
          return server;
        },
      ),
    };
    await act(async () =>
      root.render(<PersonalizationDialog api={api} hasTeams={false} onClose={vi.fn()} />),
    );
    const textarea = () => container.querySelector<HTMLTextAreaElement>("textarea")!;
    const type = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
          textarea(),
          value,
        );
        textarea().dispatchEvent(new Event("input", { bubbles: true }));
      });
    const save = () =>
      act(async () => {
        container
          .querySelector("form")!
          .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
    const status = () => container.querySelector('[role="status"]')!.textContent;

    await type("第二版");
    await save();
    expect(status()).toBe("已保存");
    await type("");
    expect(status()).toBe("");
    await save();
    expect(server).toMatchObject({ content: "", version: 3 });
    expect(status()).toBe("已保存");

    server = { content: "别的窗口写的", applyToTeamTasks: true, version: 4 };
    await type("我正在写的");
    await save();
    expect(textarea().value).toBe("我正在写的");
    expect(status()).toBe("");
    const alert = container.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("你的输入还在");
    await act(async () => alert.querySelector("button")!.click());
    expect(textarea().value).toBe("别的窗口写的");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await type("合并后的内容");
    await save();
    expect(server).toMatchObject({ content: "合并后的内容", version: 5 });
  });

  it("尚未加入团队时隐藏团队开关，但不改变服务端已有值", async () => {
    await act(async () =>
      root.render(
        <PersonalizationDialog
          api={{
            getPersonalPersonalization: async () => ({
              content: "默认中文",
              applyToTeamTasks: false,
              version: 3,
            }),
            updatePersonalPersonalization: vi.fn(),
          }}
          hasTeams={false}
          onClose={vi.fn()}
        />,
      ),
    );
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(container.textContent).not.toContain("应用于团队任务");
  });

  it("字符计数按 Unicode code point 而不是 UTF-16 单元", () => {
    expect(personalizationSize("✈️")).toEqual({ characters: 2, bytes: 6 });
  });

  it("弹窗有名称、约束键盘焦点，Esc 关闭后恢复原焦点", async () => {
    const trigger = document.createElement("button");
    document.body.append(trigger);
    trigger.focus();
    const onClose = vi.fn();
    await act(async () =>
      root.render(
        <PersonalizationDialog
          api={{
            getPersonalPersonalization: async () => ({
              content: "",
              applyToTeamTasks: false,
              version: 1,
            }),
            updatePersonalPersonalization: vi.fn(),
          }}
          hasTeams={false}
          onClose={onClose}
        />,
      ),
    );
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.getAttribute("aria-labelledby")).toBe("personalization-title");
    expect(document.activeElement).toBe(dialog);
    const buttons = [...container.querySelectorAll("button")];
    buttons.at(-1)?.focus();
    await act(async () =>
      buttons
        .at(-1)
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
        ),
    );
    expect(document.activeElement).toBe(buttons[0]);
    await act(async () =>
      dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(onClose).toHaveBeenCalledOnce();
    await act(async () => root.render(null));
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });
});

describe("个性化内容上限", () => {
  it("字符数以 2000 为界；上限常量与既有取值一致", () => {
    expect(isPersonalizationTooLarge(personalizationSize("a".repeat(2_000)))).toBe(false);
    expect(isPersonalizationTooLarge(personalizationSize("a".repeat(2_001)))).toBe(true);
    // 2000 个 3 字节汉字为 6000 字节，仍在 8 KiB 之内；字符上限先于字节上限生效。
    expect(isPersonalizationTooLarge(personalizationSize("汉".repeat(2_000)))).toBe(false);
    expect(PERSONALIZATION_MAX_CHARACTERS).toBe(2_000);
    expect(PERSONALIZATION_MAX_BYTES).toBe(8_192);
  });
});
