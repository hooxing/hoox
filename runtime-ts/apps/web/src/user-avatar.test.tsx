// @vitest-environment jsdom

import { resolveUserAvatar } from "@hoox/ui-theme/user-avatar";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { AccountMenu } from "./account-access.js";
import { MemberAvatar } from "./team-display.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function mount(element: React.ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(element));
  return {
    host,
    rerender(next: React.ReactElement) {
      act(() => root.render(next));
    },
    unmount() {
      act(() => root.unmount());
      host.remove();
    },
  };
}

describe("用户端动物头像集成", () => {
  it("侧栏与账户菜单两处头像按 userId 保持一致，改名不变，且按钮保留可读名称而装饰图 alt 为空", () => {
    const expected = resolveUserAvatar({ userId: "usr_linxiao" });
    const view = mount(
      <AccountMenu
        profile={{ id: "usr_linxiao", displayName: "林晓", email: "linxiao@qinghe.cn" }}
        onSignOut={vi.fn()}
      />,
    );
    try {
      const trigger = view.host.querySelector<HTMLButtonElement>(".account-menu-trigger");
      expect(trigger?.textContent).toContain("林晓");
      const triggerAvatar = trigger?.querySelector<HTMLElement>(".account-avatar");
      const triggerImg = triggerAvatar?.querySelector<HTMLImageElement>("img");
      expect(triggerAvatar?.getAttribute("aria-hidden")).toBe("true");
      expect(triggerAvatar?.getAttribute("data-avatar-animal")).toBe(expected.animalId);
      expect(triggerAvatar?.getAttribute("data-avatar-tone")).toBe(String(expected.toneIndex));
      expect(triggerImg?.getAttribute("alt")).toBe("");

      act(() => trigger?.click());
      const popoverAvatar = view.host.querySelector<HTMLElement>(
        ".account-menu-popover .account-avatar.large",
      );
      expect(popoverAvatar?.getAttribute("data-avatar-animal")).toBe(expected.animalId);
      expect(popoverAvatar?.getAttribute("data-avatar-tone")).toBe(String(expected.toneIndex));
      expect(popoverAvatar?.querySelector("img")?.getAttribute("alt")).toBe("");

      // 改名后同一 userId 的动物与底色完全不变
      view.rerender(
        <AccountMenu
          profile={{
            id: "usr_linxiao",
            displayName: "林晓（华东大区高级产品总监）",
            email: "linxiao@qinghe.cn",
          }}
          onSignOut={vi.fn()}
        />,
      );
      expect(
        view.host
          .querySelector(".account-menu-trigger .account-avatar")
          ?.getAttribute("data-avatar-animal"),
      ).toBe(expected.animalId);
      expect(
        view.host
          .querySelector(".account-menu-trigger .account-avatar")
          ?.getAttribute("data-avatar-tone"),
      ).toBe(String(expected.toneIndex));
    } finally {
      view.unmount();
    }
  });

  it("MemberAvatar 优先显示 avatarRef，加载失败回退到按 userId 派生的动物头像", () => {
    const expected = resolveUserAvatar({ userId: "usr_chensiyu" });
    const view = mount(
      <MemberAvatar
        userId="usr_chensiyu"
        displayName="陈思语"
        avatarRef="https://avatars.example.invalid/chensiyu.png"
      />,
    );
    try {
      const img = view.host.querySelector<HTMLImageElement>(".team-avatar img");
      expect(img?.getAttribute("src")).toBe("https://avatars.example.invalid/chensiyu.png");
      expect(img?.getAttribute("alt")).toBe("");

      act(() => {
        img?.dispatchEvent(new Event("error"));
      });
      const avatar = view.host.querySelector<HTMLElement>(".team-avatar");
      expect(avatar?.getAttribute("data-avatar-animal")).toBe(expected.animalId);
      expect(avatar?.getAttribute("data-avatar-tone")).toBe(String(expected.toneIndex));
      expect(avatar?.querySelector("img")?.getAttribute("src")).toBe(expected.src);
    } finally {
      view.unmount();
    }
  });

  it("未登录邀请页缺少 userId 时退回按展示名稳定哈希", () => {
    const expected = resolveUserAvatar({ displayName: "沈清和" });
    const view = mount(<MemberAvatar displayName="沈清和" />);
    try {
      const avatar = view.host.querySelector<HTMLElement>(".team-avatar");
      expect(avatar?.getAttribute("data-avatar-animal")).toBe(expected.animalId);
      expect(avatar?.getAttribute("data-avatar-tone")).toBe(String(expected.toneIndex));
    } finally {
      view.unmount();
    }
  });
});
