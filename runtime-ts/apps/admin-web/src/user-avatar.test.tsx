// @vitest-environment jsdom

import { resolveUserAvatar } from "@hoox/ui-theme/user-avatar";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { App } from "./app.js";
import type { AdminControlApiContract } from "./control-api.js";
import { UserManagementWorkspace } from "./operations-console.js";
import { UserAppFeaturesPanel } from "./user-app-features-panel.js";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("管理后台动物头像与用户端一致性", () => {
  it("后台用户目录头像按 userId 与用户端保持完全一致，且改名不变", () => {
    const expected = resolveUserAvatar({ userId: "usr_linxiao" });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      act(() =>
        root.render(
          <UserManagementWorkspace
            value={{
              total: 1,
              items: [
                {
                  userId: "usr_linxiao",
                  displayName: "林晓",
                  email: "linxiao@qinghe.cn",
                  status: "active",
                  createdAt: "2026-10-01T08:00:00.000Z",
                  lastActiveAt: "2026-12-10T08:00:00.000Z",
                  activeSessions: 2,
                  conversationCount: 14,
                  runCount: 38,
                },
              ],
            }}
            loading={false}
            query=""
            busy={false}
            onSearch={vi.fn()}
            onStatusChange={vi.fn(async () => true)}
          />,
        ),
      );

      const avatar = host.querySelector<HTMLElement>(".user-avatar");
      const img = avatar?.querySelector<HTMLImageElement>("img");
      expect(avatar?.getAttribute("aria-hidden")).toBe("true");
      expect(avatar?.getAttribute("data-avatar-animal")).toBe(expected.animalId);
      expect(avatar?.getAttribute("data-avatar-tone")).toBe(String(expected.toneIndex));
      expect(img?.getAttribute("src")).toBe(expected.src);
      expect(img?.getAttribute("alt")).toBe("");
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it("后台团队创建者名单芯片与候选项头像同样按 userId 与用户端保持一致", async () => {
    const selectedExpected = resolveUserAvatar({ userId: "usr_linxiao" });
    const candidateExpected = resolveUserAvatar({ userId: "usr_chensiyu" });
    const controlApi = {
      listTeamCreatorCandidates: vi.fn(async () => [
        { userId: "usr_linxiao", displayName: "林晓", email: "linxiao@qinghe.cn" },
        { userId: "usr_chensiyu", displayName: "陈思语", email: "chensiyu@qinghe.cn" },
      ]),
      saveUserAppFeatureSettings: vi.fn(),
    } as unknown as AdminControlApiContract;

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(
          <UserAppFeaturesPanel
            controlApi={controlApi}
            settings={{
              generation: 1,
              features: {
                teams: true,
                cloudDrive: true,
                personalization: true,
                scheduledTasks: true,
                skillCenter: true,
              },
              team: {
                creationMode: "allowlist",
                creatorUserIds: ["usr_linxiao"],
                maxTeamsPerCreator: 5,
                maxMembersPerTeam: 20,
              },
              mail: {
                configured: true,
                configurationPath: "/user-app?tab=auth",
              },
            }}
            onSaved={vi.fn()}
            onReload={vi.fn(async () => undefined)}
            onGoToMailSettings={vi.fn()}
          />,
        );
      });
      await vi.waitFor(() => {
        expect(host.querySelector(".user-app-candidate-avatar")).not.toBeNull();
      });

      const chipAvatar = host.querySelector<HTMLElement>(".user-app-chip-avatar");
      const candidateAvatar = host.querySelector<HTMLElement>(".user-app-candidate-avatar");
      expect(chipAvatar?.getAttribute("data-avatar-animal")).toBe(selectedExpected.animalId);
      expect(chipAvatar?.getAttribute("data-avatar-tone")).toBe(String(selectedExpected.toneIndex));
      expect(candidateAvatar?.getAttribute("data-avatar-animal")).toBe(candidateExpected.animalId);
      expect(candidateAvatar?.getAttribute("data-avatar-tone")).toBe(
        String(candidateExpected.toneIndex),
      );
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it("后台顶栏操作员头像按本人 userId 计算，与用户目录同一人完全一致且不回显 ID", async () => {
    const expected = resolveUserAvatar({ userId: "usr_linxiao" });
    const controlApi = {
      getControlAccess: vi.fn(async () => ({
        allowed: true,
        actor: {
          userId: "usr_linxiao",
          displayName: "林晓",
          email: "linxiao@qinghe.cn",
        },
      })),
      getUserAppSettings: vi.fn(async () => ({
        enabled: true,
        defaultAgentId: "agent_default",
        generation: 1,
      })),
      listUsers: vi.fn(async () => ({
        total: 1,
        items: [
          {
            userId: "usr_linxiao",
            displayName: "林晓 · 华东大区产品与商业化协同负责人",
            email: "linxiao@qinghe.cn",
            status: "active" as const,
            createdAt: "2026-10-01T08:00:00.000Z",
            lastActiveAt: "2026-12-10T08:00:00.000Z",
            activeSessions: 2,
            conversationCount: 14,
            runCount: 38,
          },
        ],
      })),
    } as unknown as AdminControlApiContract;
    const apiClient = {
      getPublicationAccess: vi.fn(async () => true),
    } as unknown as NonNullable<Parameters<typeof App>[0]["apiClient"]>;

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(<App apiClient={apiClient} controlApi={controlApi} initialPath="/users" />);
      });
      await vi.waitFor(() => {
        expect(host.querySelector(".platform-operator-avatar")).not.toBeNull();
        expect(host.querySelector(".user-row .user-avatar")).not.toBeNull();
      });

      const headerOperator = host.querySelector<HTMLElement>(".platform-operator");
      const headerAvatar = host.querySelector<HTMLElement>(".platform-operator-avatar");
      const rowAvatar = host.querySelector<HTMLElement>(".user-row .user-avatar");

      expect(headerOperator?.textContent).not.toContain("usr_linxiao");
      expect(headerAvatar?.getAttribute("data-avatar-animal")).toBe(expected.animalId);
      expect(headerAvatar?.getAttribute("data-avatar-tone")).toBe(String(expected.toneIndex));
      expect(rowAvatar?.getAttribute("data-avatar-animal")).toBe(expected.animalId);
      expect(rowAvatar?.getAttribute("data-avatar-tone")).toBe(String(expected.toneIndex));
      expect(headerAvatar?.querySelector("img")?.getAttribute("src")).toBe(
        rowAvatar?.querySelector("img")?.getAttribute("src"),
      );
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
