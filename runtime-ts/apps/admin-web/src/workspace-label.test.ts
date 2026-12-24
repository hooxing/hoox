import { createTranslator } from "@hoox/ui-theme/locale";
import { describe, expect, it } from "vitest";
import { type AdminTranslate, zh } from "./i18n/copy.js";
import { en } from "./i18n/en.js";
import type { IntegrationTenantDto } from "./integration-api.js";
import { metricWorkspaceName, runUserName, workspaceOptions } from "./workspace-label.js";

const english = createTranslator(en, "en") as AdminTranslate;

const personal = (
  tenantId: string,
  extra: Partial<IntegrationTenantDto> = {},
): IntegrationTenantDto => ({
  tenantId,
  displayName: "",
  kind: "personal",
  isDefault: false,
  ...extra,
});

describe("空间标签", () => {
  it("带上姓名与邮箱，没有两者时用接入方标识或短代号，重名可区分且不含空间 ID", () => {
    const labels = workspaceOptions(
      [
        personal("tenant_a", { displayName: "lin@example.invalid", ownerName: "林知远" }),
        personal("tenant_b", { apiUserId: "crm:42" }),
        personal("tenant_c"),
        personal("tenant_d"),
        { tenantId: "tenant_e", displayName: "协同办公组", kind: "team", isDefault: false },
        { tenantId: "tenant_f", displayName: "协同办公组", kind: "team", isDefault: false },
      ],
      zh,
    ).map((item) => item.label);

    expect(labels.slice(0, 2)).toEqual(["林知远（lin@example.invalid）", "接入用户 crm:42"]);
    expect(labels[2]).toMatch(/^未命名个人空间 [0-9A-F]{6}$/u);
    expect(labels[4]).toMatch(/^协同办公组 · [0-9A-F]{6}$/u);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels.join()).not.toContain("tenant_");
  });
});

describe("运行发起人与指标行的叫法", () => {
  it("API 终端用户显示接入方标识，账号用户仍显示姓名", () => {
    const apiUser = { userDisplayName: "crm:42", userSource: "api_mapping" as const };
    expect(runUserName(apiUser, zh)).toBe("接入用户 crm:42");
    expect(runUserName(apiUser, english)).toBe("API user crm:42");
    expect(runUserName({ userDisplayName: "林知远" }, english)).toBe("林知远");
    expect(runUserName({}, zh)).toBeUndefined();
  });

  it("指标行按空间类型给出两种语言的名称，不直接用服务端的中文后缀", () => {
    const names = (row: Partial<Parameters<typeof metricWorkspaceName>[0]>) =>
      [zh, english].map((t) =>
        metricWorkspaceName({ tenantId: "tenant_a", tenantName: "服务端名称", ...row }, t),
      );
    expect(names({ tenantKind: "team" })).toEqual(["服务端名称", "服务端名称"]);
    expect(names({ tenantKind: "personal", tenantOwner: "林知远" })).toEqual([
      "林知远的个人空间",
      "林知远's personal workspace",
    ]);
    expect(names({ tenantKind: "api_user", tenantOwner: "crm:42" })).toEqual([
      "接入用户 crm:42",
      "API user crm:42",
    ]);
    expect(names({ tenantKind: "removed" })).toEqual(["已删除的空间", "Deleted workspace"]);
    // 没有归属人时用短代号区分。
    expect(names({ tenantKind: "personal" })[1]).toMatch(
      /^Unnamed personal workspace [0-9A-F]{6}$/u,
    );
    expect(names({})).toEqual(["服务端名称", "服务端名称"]);
  });
});
