// @vitest-environment jsdom

import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import {
  resolveUserAvatar,
  USER_AVATAR_ANIMALS,
  USER_AVATAR_TONES,
  UserAvatar,
} from "./user-avatar.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const vendorDir = resolve(import.meta.dirname, "../../vendor/fluent-emoji-animals");

function render(element: React.ReactElement) {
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

describe("共享用户默认动物头像契约", () => {
  it("锁定 28 种动物的顺序与数量，以及 8 种柔和底色，避免变更破坏已有用户映射", () => {
    expect(USER_AVATAR_ANIMALS.map((item) => item.id)).toEqual([
      "fox",
      "cat",
      "dog",
      "panda",
      "koala",
      "rabbit",
      "bear",
      "tiger",
      "penguin",
      "hamster",
      "frog",
      "lion",
      "polar-bear",
      "wolf",
      "raccoon",
      "cow",
      "unicorn",
      "moose",
      "chick",
      "hatching-chick",
      "owl",
      "octopus",
      "crab",
      "whale",
      "seal",
      "sloth",
      "parrot",
      "dragon",
    ]);
    expect(USER_AVATAR_TONES).toEqual([
      "#f6e3d3",
      "#dfe8cf",
      "#dbe6f3",
      "#f3dde4",
      "#e7e0f2",
      "#f5ecc8",
      "#d5ebe6",
      "#ece7df",
    ]);
  });

  it("所有动物素材随仓库打包，为合法 WebP 且单张不超过 10 KB，并附带 MIT 许可", () => {
    expect(existsSync(join(vendorDir, "LICENSE"))).toBe(true);
    expect(readFileSync(join(vendorDir, "LICENSE"), "utf8")).toContain("MIT License");

    for (const animal of USER_AVATAR_ANIMALS) {
      const filePath = join(vendorDir, `${animal.id}.webp`);
      expect(existsSync(filePath), filePath).toBe(true);
      const stat = statSync(filePath);
      expect(stat.size, `${animal.id}.webp 超过 10 KB`).toBeLessThanOrEqual(10 * 1024);
      const header = readFileSync(filePath).subarray(0, 12);
      expect(header.subarray(0, 4).toString("ascii")).toBe("RIFF");
      expect(header.subarray(8, 12).toString("ascii")).toBe("WEBP");
    }
  });

  it("对固定用户 ID 哈希结果完全稳定，且改名不变", () => {
    expect(resolveUserAvatar({ userId: "usr_linxiao", displayName: "林晓" })).toMatchObject({
      animalId: "chick",
      animalIndex: 18,
      toneIndex: 0,
    });
    expect(resolveUserAvatar({ userId: "usr_chensiyu", displayName: "陈思语" })).toMatchObject({
      animalId: "raccoon",
      animalIndex: 14,
      toneIndex: 5,
    });
    expect(resolveUserAvatar({ userId: "usr_zhouming", displayName: "周明" })).toMatchObject({
      animalId: "lion",
      animalIndex: 11,
      toneIndex: 2,
    });
    expect(resolveUserAvatar({ userId: "usr_wuyun", displayName: "吴韵" })).toMatchObject({
      animalId: "tiger",
      animalIndex: 7,
      toneIndex: 5,
    });
    expect(resolveUserAvatar({ userId: "dev-user-a", displayName: "Hoox" })).toMatchObject({
      animalId: "hatching-chick",
      animalIndex: 19,
      toneIndex: 0,
    });

    const beforeRename = resolveUserAvatar({ userId: "usr_linxiao", displayName: "林晓" });
    const afterRename = resolveUserAvatar({
      userId: "usr_linxiao",
      displayName: "林晓 · 平台运营负责人",
    });
    expect(afterRename).toEqual(beforeRename);
  });

  it("在大量用户 ID 上动物、底色与 224 种组合分布均匀", () => {
    const sampleSize = 5600;
    const animalCounts = new Array<number>(USER_AVATAR_ANIMALS.length).fill(0);
    const toneCounts = new Array<number>(USER_AVATAR_TONES.length).fill(0);
    const pairs = new Set<string>();

    for (let i = 0; i < sampleSize; i += 1) {
      const resolved = resolveUserAvatar({ userId: `usr_member_${i}` });
      animalCounts[resolved.animalIndex] = (animalCounts[resolved.animalIndex] ?? 0) + 1;
      toneCounts[resolved.toneIndex] = (toneCounts[resolved.toneIndex] ?? 0) + 1;
      pairs.add(`${resolved.animalIndex}:${resolved.toneIndex}`);
    }

    // 动物期望均值 200（允许合理统计波动 140..260），全部 28 种覆盖
    for (const count of animalCounts) {
      expect(count).toBeGreaterThanOrEqual(140);
      expect(count).toBeLessThanOrEqual(260);
    }
    // 底色期望均值 700（允许合理统计波动 580..820），全部 8 种覆盖
    for (const count of toneCounts) {
      expect(count).toBeGreaterThanOrEqual(580);
      expect(count).toBeLessThanOrEqual(820);
    }
    // 域分离哈希确保全部 28 * 8 = 224 种组合均可达到
    expect(pairs.size).toBe(USER_AVATAR_ANIMALS.length * USER_AVATAR_TONES.length);
  });

  it("缺失 userId 时退回使用展示名哈希，均为空时仍稳定渲染", () => {
    const byName = resolveUserAvatar({ displayName: "沈清和" });
    expect(resolveUserAvatar({ userId: "   ", displayName: "沈清和" })).toEqual(byName);
    expect(resolveUserAvatar({ userId: null, displayName: "沈清和" })).toEqual(byName);
    expect(resolveUserAvatar({})).toEqual(resolveUserAvatar({ userId: "", displayName: "  " }));
  });

  it("存在安全 avatarRef 时优先显示真实头像，加载失败时回退到同一用户的动物头像", () => {
    const view = render(
      <UserAvatar
        userId="usr_linxiao"
        displayName="林晓"
        avatarRef="https://avatars.example.invalid/linxiao.png"
      />,
    );
    try {
      const wrapper = view.host.querySelector<HTMLElement>(".hoox-user-avatar");
      const img = view.host.querySelector<HTMLImageElement>("img");
      expect(wrapper?.getAttribute("aria-hidden")).toBe("true");
      expect(wrapper?.getAttribute("data-avatar-tone")).toBe("0");
      expect(wrapper?.getAttribute("data-avatar-animal")).toBeNull();
      expect(img?.className).toBe("hoox-user-avatar-photo");
      expect(img?.getAttribute("src")).toBe("https://avatars.example.invalid/linxiao.png");
      expect(img?.getAttribute("alt")).toBe("");

      act(() => {
        img?.dispatchEvent(new Event("error"));
      });

      const fallbackImg = view.host.querySelector<HTMLImageElement>("img");
      expect(wrapper?.getAttribute("data-avatar-animal")).toBe("chick");
      expect(fallbackImg?.className).toBe("hoox-user-avatar-animal");
      expect(fallbackImg?.getAttribute("alt")).toBe("");
      expect(fallbackImg?.getAttribute("src")).toBe(
        resolveUserAvatar({ userId: "usr_linxiao" }).src,
      );
    } finally {
      view.unmount();
    }
  });

  it("拒绝不安全的 avatarRef 协议并直接渲染动物头像，非装饰模式保留可读 alt", () => {
    const view = render(
      <UserAvatar
        userId="usr_zhouming"
        displayName="周明"
        avatarRef="javascript:alert(1)"
        alt="周明的头像"
      />,
    );
    try {
      const wrapper = view.host.querySelector<HTMLElement>(".hoox-user-avatar");
      const img = view.host.querySelector<HTMLImageElement>("img");
      expect(wrapper?.getAttribute("aria-hidden")).toBeNull();
      expect(wrapper?.getAttribute("data-avatar-animal")).toBe("lion");
      expect(img?.className).toBe("hoox-user-avatar-animal");
      expect(img?.getAttribute("alt")).toBe("周明的头像");
    } finally {
      view.unmount();
    }
  });
});
