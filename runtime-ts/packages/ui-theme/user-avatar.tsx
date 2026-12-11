import bearUrl from "@hoox/vendor-fluent-emoji-animals/bear.webp";
import catUrl from "@hoox/vendor-fluent-emoji-animals/cat.webp";
import chickUrl from "@hoox/vendor-fluent-emoji-animals/chick.webp";
import cowUrl from "@hoox/vendor-fluent-emoji-animals/cow.webp";
import crabUrl from "@hoox/vendor-fluent-emoji-animals/crab.webp";
import dogUrl from "@hoox/vendor-fluent-emoji-animals/dog.webp";
import dragonUrl from "@hoox/vendor-fluent-emoji-animals/dragon.webp";
import foxUrl from "@hoox/vendor-fluent-emoji-animals/fox.webp";
import frogUrl from "@hoox/vendor-fluent-emoji-animals/frog.webp";
import hamsterUrl from "@hoox/vendor-fluent-emoji-animals/hamster.webp";
import hatchingChickUrl from "@hoox/vendor-fluent-emoji-animals/hatching-chick.webp";
import koalaUrl from "@hoox/vendor-fluent-emoji-animals/koala.webp";
import lionUrl from "@hoox/vendor-fluent-emoji-animals/lion.webp";
import mooseUrl from "@hoox/vendor-fluent-emoji-animals/moose.webp";
import octopusUrl from "@hoox/vendor-fluent-emoji-animals/octopus.webp";
import owlUrl from "@hoox/vendor-fluent-emoji-animals/owl.webp";
import pandaUrl from "@hoox/vendor-fluent-emoji-animals/panda.webp";
import parrotUrl from "@hoox/vendor-fluent-emoji-animals/parrot.webp";
import penguinUrl from "@hoox/vendor-fluent-emoji-animals/penguin.webp";
import polarBearUrl from "@hoox/vendor-fluent-emoji-animals/polar-bear.webp";
import rabbitUrl from "@hoox/vendor-fluent-emoji-animals/rabbit.webp";
import raccoonUrl from "@hoox/vendor-fluent-emoji-animals/raccoon.webp";
import sealUrl from "@hoox/vendor-fluent-emoji-animals/seal.webp";
import slothUrl from "@hoox/vendor-fluent-emoji-animals/sloth.webp";
import tigerUrl from "@hoox/vendor-fluent-emoji-animals/tiger.webp";
import unicornUrl from "@hoox/vendor-fluent-emoji-animals/unicorn.webp";
import whaleUrl from "@hoox/vendor-fluent-emoji-animals/whale.webp";
import wolfUrl from "@hoox/vendor-fluent-emoji-animals/wolf.webp";
import { useState } from "react";

export interface UserAvatarAnimal {
  readonly id: string;
  readonly src: string;
}

/**
 * 顺序与数量已锁定（28 种）：调整顺序、删除或追加条目都会改变取模结果，
 * 导致已有用户分配到的默认动物变化；任何改动必须同步评估兼容性并更新锁定测试。
 */
export const USER_AVATAR_ANIMALS: readonly UserAvatarAnimal[] = Object.freeze([
  Object.freeze({ id: "fox", src: foxUrl }),
  Object.freeze({ id: "cat", src: catUrl }),
  Object.freeze({ id: "dog", src: dogUrl }),
  Object.freeze({ id: "panda", src: pandaUrl }),
  Object.freeze({ id: "koala", src: koalaUrl }),
  Object.freeze({ id: "rabbit", src: rabbitUrl }),
  Object.freeze({ id: "bear", src: bearUrl }),
  Object.freeze({ id: "tiger", src: tigerUrl }),
  Object.freeze({ id: "penguin", src: penguinUrl }),
  Object.freeze({ id: "hamster", src: hamsterUrl }),
  Object.freeze({ id: "frog", src: frogUrl }),
  Object.freeze({ id: "lion", src: lionUrl }),
  Object.freeze({ id: "polar-bear", src: polarBearUrl }),
  Object.freeze({ id: "wolf", src: wolfUrl }),
  Object.freeze({ id: "raccoon", src: raccoonUrl }),
  Object.freeze({ id: "cow", src: cowUrl }),
  Object.freeze({ id: "unicorn", src: unicornUrl }),
  Object.freeze({ id: "moose", src: mooseUrl }),
  Object.freeze({ id: "chick", src: chickUrl }),
  Object.freeze({ id: "hatching-chick", src: hatchingChickUrl }),
  Object.freeze({ id: "owl", src: owlUrl }),
  Object.freeze({ id: "octopus", src: octopusUrl }),
  Object.freeze({ id: "crab", src: crabUrl }),
  Object.freeze({ id: "whale", src: whaleUrl }),
  Object.freeze({ id: "seal", src: sealUrl }),
  Object.freeze({ id: "sloth", src: slothUrl }),
  Object.freeze({ id: "parrot", src: parrotUrl }),
  Object.freeze({ id: "dragon", src: dragonUrl }),
]);

/**
 * 底色槽位顺序与数量已锁定（8 种），与 user-avatar.css 中的 --user-avatar-bg-0..7 一一对应。
 * 修改数量或顺序都会改变已有用户的默认底色。
 */
export const USER_AVATAR_TONES: readonly string[] = Object.freeze([
  "#f6e3d3",
  "#dfe8cf",
  "#dbe6f3",
  "#f3dde4",
  "#e7e0f2",
  "#f5ecc8",
  "#d5ebe6",
  "#ece7df",
]);

export interface ResolvedUserAvatar {
  readonly animalId: string;
  readonly animalIndex: number;
  readonly src: string;
  readonly toneIndex: number;
  readonly backgroundColor: string;
}

const utf8Encoder = new TextEncoder();

/** FNV-1a 32-bit 叠加 Murmur3 fmix32 终混，保证跨运行时稳定且短字符串分布均匀。 */
function stableHash32(input: string): number {
  let hash = 0x811c9dc5;
  for (const byte of utf8Encoder.encode(input)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

function normalizeSeed(userId?: string | null, displayName?: string | null): string {
  const id = userId?.trim();
  if (id) return id;
  const name = displayName?.trim();
  if (name) return name;
  return "hoox-user";
}

/**
 * 优先按用户 ID 稳定映射到固定的“动物 + 底色”；前端无法获取用户 ID 时退回按展示名哈希。
 * 动物与底色使用域分离的独立哈希，避免 28 与 8 存在公约数导致组合退化。
 */
export function resolveUserAvatar(input: {
  readonly userId?: string | null | undefined;
  readonly displayName?: string | null | undefined;
}): ResolvedUserAvatar {
  const seed = normalizeSeed(input.userId, input.displayName);
  const animalIndex =
    stableHash32(`hoox-user-avatar:v1:animal:${seed}`) % USER_AVATAR_ANIMALS.length;
  const toneIndex = stableHash32(`hoox-user-avatar:v1:tone:${seed}`) % USER_AVATAR_TONES.length;
  const animal = USER_AVATAR_ANIMALS[animalIndex] ?? USER_AVATAR_ANIMALS[0];
  const backgroundColor = USER_AVATAR_TONES[toneIndex] ?? USER_AVATAR_TONES[0];
  if (animal === undefined || backgroundColor === undefined) {
    throw new Error("USER_AVATAR_CATALOG_EMPTY");
  }
  return {
    animalId: animal.id,
    animalIndex,
    src: animal.src,
    toneIndex,
    backgroundColor,
  };
}

function isSafeAvatarRef(avatarRef: string | null | undefined): avatarRef is string {
  if (!avatarRef) return false;
  const trimmed = avatarRef.trim();
  return (
    trimmed.startsWith("/") ||
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://")
  );
}

export interface UserAvatarProps {
  readonly userId?: string | null | undefined;
  readonly displayName?: string | null | undefined;
  readonly avatarRef?: string | null | undefined;
  readonly className?: string | undefined;
  /** 名字已有相邻文字时默认留空，作为装饰头像处理；仅无文字按钮/独立展示时传入可读名称。 */
  readonly alt?: string | undefined;
}

export function UserAvatar({
  userId,
  displayName,
  avatarRef,
  className,
  alt = "",
}: UserAvatarProps) {
  const [failedAvatarRef, setFailedAvatarRef] = useState<string>();
  const resolved = resolveUserAvatar({ userId, displayName });
  const trimmedRef = avatarRef?.trim();
  const showCustomPhoto = isSafeAvatarRef(trimmedRef) && failedAvatarRef !== trimmedRef;
  const classes = className ? `hoox-user-avatar ${className}` : "hoox-user-avatar";
  const decorative = alt === "";

  return (
    <span
      className={classes}
      data-avatar-animal={showCustomPhoto ? undefined : resolved.animalId}
      data-avatar-tone={resolved.toneIndex}
      aria-hidden={decorative ? "true" : undefined}
    >
      {showCustomPhoto ? (
        <img
          className="hoox-user-avatar-photo"
          src={trimmedRef}
          alt={alt}
          decoding="async"
          onError={() => setFailedAvatarRef(trimmedRef)}
        />
      ) : (
        <img className="hoox-user-avatar-animal" src={resolved.src} alt={alt} decoding="async" />
      )}
    </span>
  );
}
