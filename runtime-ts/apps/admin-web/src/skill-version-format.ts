import { type AdminTranslate, zh } from "./i18n/copy.js";
/**
 * Skill 版本短号与 Agent 维护人名称展示辅助。
 * 在后端新增字段（versionLabel、createdByDisplayName、actor）尚未就绪或缺失时提供稳定降级。
 */

const SHORT_VERSION_PATTERN = /^v?\d+(?:\.\d+){0,2}$/iu;

export function formatSkillVersionLabel(
  version: string | undefined,
  versionLabel?: string | undefined,
): string {
  const explicit = versionLabel?.trim();
  if (explicit) return explicit;
  const raw = version?.trim();
  if (!raw) return "—";
  if (SHORT_VERSION_PATTERN.test(raw)) return raw;
  if (raw.startsWith("upload-")) {
    const suffix = raw.slice("upload-".length);
    return suffix.length > 8 ? `upload-${suffix.slice(0, 8)}…` : raw;
  }
  return raw.length > 12 ? `${raw.slice(0, 10)}…` : raw;
}

export interface SkillVersionLabelEntry {
  readonly version: string;
  readonly versionLabel?: string | undefined;
}

export interface SkillOptionWithOptionalLabels {
  readonly skillId: string;
  readonly displayName: string;
  readonly description: string;
  readonly versions: readonly string[];
  readonly versionLabel?: string | undefined;
  readonly versionLabels?:
    | readonly SkillVersionLabelEntry[]
    | Readonly<Record<string, string>>
    | undefined;
  readonly versionItems?: readonly SkillVersionLabelEntry[] | undefined;
}

export function resolveSkillOptionVersionLabel(
  option: SkillOptionWithOptionalLabels | undefined,
  version: string,
): string {
  if (!option) return formatSkillVersionLabel(version);
  const { versionLabels } = option;
  if (Array.isArray(versionLabels)) {
    const matched = versionLabels.find((item) => item.version === version)?.versionLabel;
    if (matched?.trim()) return matched.trim();
  } else if (versionLabels !== undefined) {
    const fromMap = (versionLabels as Readonly<Record<string, string>>)[version];
    if (fromMap?.trim()) return fromMap.trim();
  }
  const fromItem = option.versionItems?.find((item) => item.version === version)?.versionLabel;
  if (fromItem?.trim()) return fromItem.trim();
  if (option.versions[0] === version && option.versionLabel?.trim()) {
    return option.versionLabel.trim();
  }
  return formatSkillVersionLabel(version);
}

export function resolveSkillSubmissionVersionLabel(submission: {
  readonly version: string;
  readonly versionLabel?: string | undefined;
}): string {
  return formatSkillVersionLabel(submission.version, submission.versionLabel);
}

export function formatAgentCreator(
  item?: {
    readonly createdBy?: string | undefined;
    readonly createdByDisplayName?: string | undefined;
  },
  t: AdminTranslate = zh,
): string {
  const displayName = item?.createdByDisplayName?.trim();
  return displayName && displayName.length > 0 ? displayName : t("administrator");
}
