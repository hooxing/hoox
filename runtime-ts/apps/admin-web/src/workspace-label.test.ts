import { describe, expect, it } from "vitest";
import { zh } from "./i18n/copy.js";
import type { IntegrationTenantDto } from "./integration-api.js";
import { workspaceOptions } from "./workspace-label.js";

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
