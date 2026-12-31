import {
  ApiOutlined,
  CloseOutlined,
  CodeSandboxOutlined,
  DatabaseOutlined,
  MessageOutlined,
  SettingOutlined,
  StarOutlined,
  ToolOutlined,
} from "@ant-design/icons";
import {
  type AdminAgentDefinitionList,
  AGENT_HARNESS_PROMPT_MAX_BYTES,
  AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES,
  type AgentPinnedModelReferenceDto,
  type AgentRevisionContentDto,
  type WebToolsConfiguration,
} from "@hoox/protocol";
import { Alert, Button, Input, Tag, Typography } from "antd";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type AgentDraftWorkspace,
  resetHarnessDraftState,
  resolveHarnessPromptForSave,
  updateHarnessDraftText,
  utf8ByteLength,
  validateHarnessPromptInput,
  validateOperatorInstructionsInput,
} from "./agent-harness.js";
import { AgentNotice } from "./agent-notice.js";
import type { PlaygroundMockToolSpec } from "./agent-playground-panel.js";
import { AdminDropdownSelect, AgentAvatar, type DropdownSelectOption } from "./agent-ui.js";
import type { SkillAdminApiContract } from "./api.js";
import { type AdminTranslate, legacy, localeOf, useAdminCopy, zh } from "./i18n/copy.js";
import { Identifier } from "./identifier.js";
import { type InlinePublishedSkill, InlineSkillUploadModal } from "./inline-skill-upload-modal.js";
import {
  formatPriceCompact,
  formatTokenCompact,
  type PinnedModelCatalogEntry,
} from "./model-config-helpers.js";
import { adminRuntimeTools } from "./runtime-tool-catalog.js";
import {
  resolveSkillOptionVersionLabel,
  type SkillOptionWithOptionalLabels,
} from "./skill-version-format.js";
import {
  countBuiltinToolAvailability,
  formatWebToolsActiveSummary,
  isWebToolPlatformEffective,
  WEB_TOOL_CATALOG,
  type WebToolCatalogItem,
  webFetchModeLabel,
  webProviderDisplayName,
} from "./web-tools-helpers.js";

export type ConfigPanelKey =
  | "builtin"
  | "ext"
  | "skill"
  | "qs"
  | "memory"
  | "sandbox"
  | "harness"
  | "welcome"
  | "calling"
  | "client"
  | "mocks";

export interface AgentConfigurationLinks {
  readonly memory?: (() => void) | undefined;
  readonly models?: (() => void) | undefined;
  readonly runtime?: (() => void) | undefined;
  readonly externalTools?: (() => void) | undefined;
  readonly skills?: (() => void) | undefined;
}

type SandboxBrowserStatus = NonNullable<AdminAgentDefinitionList["sandboxBrowserStatus"]>;

export function sandboxBrowserSummary(status: SandboxBrowserStatus, t: AdminTranslate): string {
  if (t === zh) return status.summary;
  if (status.probeFailureCode === "BROWSER_MEMORY_INSUFFICIENT") {
    return t("agentBrowserMemoryInsufficient", status.minMemoryMb);
  }
  if (status.probeFailureCode === "BROWSER_RUNTIME_UNAVAILABLE") {
    return t("agentBrowserRuntimeUnavailable");
  }
  return t(
    (
      {
        ready: "sandboxBrowserVerified",
        missing_template: "sandboxBrowserTemplateMissing",
        unverified: "sandboxBrowserUnverified",
        unmanaged: "sandboxNotManaged",
      } as const
    )[status.status],
  );
}

const TOOL_GROUP_ORDER = [
  legacy("filesAndCommands"),
  legacy("tasksAndDelivery"),
  legacy("agentCollaboration"),
] as const;

export const EMPTY_AGENT_CONTENT: AgentRevisionContentDto = {
  displayName: "",
  description: "",
  suggestedQuestions: [],
  operatorInstructions: "",
  model: { mode: "platform_default" },
  tools: { mode: "platform_default" },
  skillVersions: [],
  includeTenantSkills: false,
  sandboxIdleAction: "pause",
  memory: { mode: "platform_default" },
};

function pinnedModelKey(model: AgentPinnedModelReferenceDto): string {
  return JSON.stringify([model.providerKey, model.providerRevision, model.modelId]);
}

function validateClientToolSchemaDraft(raw: string, t: AdminTranslate = zh): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return t("clientToolSchemaInvalid");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return t("clientToolSchemaInvalid");
  }
  if (
    "type" in parsed &&
    parsed.type === "object" &&
    "additionalProperties" in parsed &&
    parsed.additionalProperties !== false
  ) {
    return t("clientToolSchemaNoExtraProps");
  }
  return undefined;
}

export interface AgentWorkspaceValidation {
  readonly missingRequiredFields: readonly string[];
  readonly blockingError: string | undefined;
  readonly payload: AgentRevisionContentDto | undefined;
}

export function validateAgentWorkspaceForSave(
  workspace: AgentDraftWorkspace,
  options: {
    readonly builtinToolLimit: readonly string[];
    readonly pinnedModelOptions: readonly AgentPinnedModelReferenceDto[];
    readonly externalToolOptions: Readonly<AdminAgentDefinitionList["externalToolOptions"]>;
    readonly skillOptions: readonly SkillOptionWithOptionalLabels[];
    readonly availabilityKnown: boolean;
  },
  t: AdminTranslate = zh,
): AgentWorkspaceValidation {
  const { content, harness, questionItems, clientToolSchemaDrafts, versionNotes } = workspace;
  const missingRequiredFields: string[] = [];
  if (!content.displayName.trim()) missingRequiredFields.push(t("displayName"));
  if (!content.description.trim()) missingRequiredFields.push(t("description"));
  if (!content.operatorInstructions.trim()) missingRequiredFields.push(t("instructions"));

  if (missingRequiredFields.length > 0) {
    return {
      missingRequiredFields,
      blockingError: t(
        "missingRequiredFieldsToast",
        missingRequiredFields.join(localeOf(t) === "en" ? ", " : "、"),
      ),
      payload: undefined,
    };
  }

  const instructionError = validateOperatorInstructionsInput(content.operatorInstructions, t);
  if (instructionError) {
    return { missingRequiredFields, blockingError: instructionError, payload: undefined };
  }
  const harnessError = validateHarnessPromptInput(harness, t);
  if (harnessError) {
    return { missingRequiredFields, blockingError: harnessError, payload: undefined };
  }

  const latestRevisionByProvider = new Map<string, number>();
  for (const model of options.pinnedModelOptions) {
    const current = latestRevisionByProvider.get(model.providerKey);
    if (current === undefined || model.providerRevision > current) {
      latestRevisionByProvider.set(model.providerKey, model.providerRevision);
    }
  }
  const latestPinnedKeys = new Set(
    options.pinnedModelOptions
      .filter((model) => model.providerRevision === latestRevisionByProvider.get(model.providerKey))
      .map(pinnedModelKey),
  );
  if (options.availabilityKnown && content.model.mode === "pinned") {
    const pinnedModel = content.model;
    const key = pinnedModelKey(pinnedModel);
    const hasNewer = options.pinnedModelOptions.some(
      (option) =>
        option.providerKey === pinnedModel.providerKey &&
        option.modelId === pinnedModel.modelId &&
        option.providerRevision > pinnedModel.providerRevision,
    );
    if (!latestPinnedKeys.has(key) && !hasNewer) {
      return {
        missingRequiredFields,
        blockingError: t("pinnedModelUnavailable"),
        payload: undefined,
      };
    }
  }

  const suggestedQuestions = questionItems.map((item) => item.text.trim()).filter(Boolean);
  if (
    suggestedQuestions.length > 12 ||
    suggestedQuestions.some((item) => utf8ByteLength(item) > 500)
  ) {
    return { missingRequiredFields, blockingError: t("suggestionsLimit"), payload: undefined };
  }

  const configured = content.tools.mode === "configured" ? content.tools : undefined;
  if (options.availabilityKnown && configured) {
    if (configured.builtinTools.some((tool) => !options.builtinToolLimit.includes(tool))) {
      return {
        missingRequiredFields,
        blockingError: t("removeDisabledBuiltinTools"),
        payload: undefined,
      };
    }
    if (
      configured.externalTools.some(
        (tool) => !options.externalToolOptions.some((opt) => opt.toolVersionId === tool.versionId),
      )
    ) {
      return {
        missingRequiredFields,
        blockingError: t("removeUnavailableExternalTools"),
        payload: undefined,
      };
    }
  }
  if (
    options.availabilityKnown &&
    content.skillVersions.some(
      (item) =>
        !options.skillOptions.some(
          (opt) => opt.skillId === item.skillId && opt.versions.includes(item.version),
        ),
    )
  ) {
    return {
      missingRequiredFields,
      blockingError: t("selectOrRemoveSkillVersion"),
      payload: undefined,
    };
  }
  if (Array.from(versionNotes).length > 2000) {
    return { missingRequiredFields, blockingError: t("versionNoteTooLong"), payload: undefined };
  }
  if (configured && configured.toolCallingMode === "ptc" && configured.clientTools.length > 0) {
    return {
      missingRequiredFields,
      blockingError: t("clientToolsNeedNativeCalling"),
      payload: undefined,
    };
  }
  if (content.browserEnabled === true) {
    if (
      options.availabilityKnown &&
      (!options.builtinToolLimit.includes("exec_command") ||
        !options.builtinToolLimit.includes("skill"))
    ) {
      return {
        missingRequiredFields,
        blockingError: t("browserNeedsPlatformRunSettings"),
        payload: undefined,
      };
    }
    if (
      configured &&
      (!configured.builtinTools.includes("exec_command") ||
        !configured.builtinTools.includes("skill"))
    ) {
      return {
        missingRequiredFields,
        blockingError: t("browserNeedsBuiltinToolsSelected"),
        payload: undefined,
      };
    }
  }

  let tools: AgentRevisionContentDto["tools"] = content.tools;
  if (configured) {
    const parsedClientTools = [];
    for (let index = 0; index < configured.clientTools.length; index += 1) {
      const tool = configured.clientTools[index]!;
      const raw = clientToolSchemaDrafts[index] ?? "";
      const schemaError = validateClientToolSchemaDraft(raw, t);
      if (schemaError) {
        return { missingRequiredFields, blockingError: schemaError, payload: undefined };
      }
      const inputSchema = JSON.parse(raw) as Record<string, unknown>;
      parsedClientTools.push({ ...tool, inputSchema });
    }
    tools = { ...configured, clientTools: parsedClientTools };
  }

  const { harnessPrompt: _ignored, ...rest } = content;
  const resolvedHarness = resolveHarnessPromptForSave(harness);
  return {
    missingRequiredFields,
    blockingError: undefined,
    payload: {
      ...rest,
      ...(resolvedHarness === undefined ? {} : { harnessPrompt: resolvedHarness }),
      tools,
      suggestedQuestions,
    },
  };
}

function CapRow({
  icon,
  label,
  chips,
  actionLabel,
  onClick,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly chips: ReactNode;
  readonly actionLabel: string;
  readonly onClick: () => void;
}) {
  return (
    <div className="agent-cap-row">
      <span className="agent-cap-icon" aria-hidden="true">
        {icon}
      </span>
      <strong className="agent-cap-label">{label}</strong>
      <div className="agent-cap-chips">{chips}</div>
      <button type="button" className="agent-cap-act" onClick={onClick}>
        {actionLabel}
      </button>
    </div>
  );
}

function ChipSlice({
  items,
  max = 6,
}: {
  readonly items: readonly {
    readonly key: string;
    readonly label: string;
    readonly title?: string | undefined;
    readonly warn?: boolean;
  }[];
  readonly max?: number | undefined;
}) {
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  return (
    <>
      {shown.map((item) => (
        <span
          key={item.key}
          className={`agent-tag${item.warn ? " is-warn" : ""}`}
          title={item.title ?? item.label}
        >
          {item.label}
        </span>
      ))}
      {rest > 0 && <span className="agent-tag">+{rest}</span>}
    </>
  );
}

export function AgentConfigPanel({
  workspace,
  onChangeWorkspace,
  readOnly,
  readOnlyBanner,
  showValidationErrors,
  defaultHarnessPrompt,
  defaultModelSummary,
  platformMemoryEnabled,
  builtinToolLimit,
  sandboxBrowserStatus,
  pinnedModelOptions,
  pinnedModelCatalog,
  webToolsConfiguration,
  externalToolOptions,
  skillOptions,
  skillApi,
  availabilityKnown = true,
  configurationLinks,
  onOpenWebTools,
  onOpenSandboxSettings,
  onSkillPublished,
  activePanel,
  onOpenPanel,
  mocksJson,
  onChangeMocksJson,
  mockTools,
  mocksValid,
  initialBrowserEnabled,
}: {
  readonly workspace: AgentDraftWorkspace;
  readonly onChangeWorkspace: (next: AgentDraftWorkspace) => void;
  readonly readOnly: boolean;
  readonly readOnlyBanner?: ReactNode;
  readonly showValidationErrors: boolean;
  readonly defaultHarnessPrompt: string;
  readonly defaultModelSummary?: string | undefined;
  readonly platformMemoryEnabled?: boolean | undefined;
  readonly builtinToolLimit: readonly string[];
  readonly sandboxBrowserStatus?: SandboxBrowserStatus | undefined;
  readonly pinnedModelOptions: readonly AgentPinnedModelReferenceDto[];
  readonly pinnedModelCatalog?: readonly PinnedModelCatalogEntry[] | undefined;
  readonly webToolsConfiguration?: WebToolsConfiguration | undefined;
  readonly externalToolOptions: Readonly<AdminAgentDefinitionList["externalToolOptions"]>;
  readonly skillOptions: Readonly<AdminAgentDefinitionList["skillOptions"]>;
  readonly skillApi?: SkillAdminApiContract | undefined;
  readonly availabilityKnown?: boolean | undefined;
  readonly configurationLinks?: AgentConfigurationLinks | undefined;
  readonly onOpenWebTools?: (() => void) | undefined;
  readonly onOpenSandboxSettings?: (() => void) | undefined;
  readonly onSkillPublished?: ((skill: InlinePublishedSkill) => void) | undefined;
  readonly activePanel: ConfigPanelKey | null;
  readonly onOpenPanel: (panel: ConfigPanelKey | null) => void;
  readonly mocksJson: string;
  readonly onChangeMocksJson: (next: string) => void;
  readonly mockTools: readonly PlaygroundMockToolSpec[];
  readonly mocksValid: boolean;
  readonly initialBrowserEnabled?: boolean | undefined;
}) {
  const { t } = useAdminCopy();
  const formId = useId();
  const [skillSearch, setSkillSearch] = useState("");
  const [skillUploadOpen, setSkillUploadOpen] = useState(false);
  const [inlineUploadedSkills, setInlineUploadedSkills] = useState<
    readonly SkillOptionWithOptionalLabels[]
  >([]);
  const [expandedClientTools, setExpandedClientTools] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const drawerCloseRef = useRef<HTMLButtonElement>(null);

  const { content, harness, questionItems, clientToolSchemaDrafts, clientToolRowIds } = workspace;

  const {
    memory: onOpenMemorySettings,
    models: onOpenModelSettings,
    runtime: onOpenRuntimeSettings,
    externalTools: onOpenExternalTools,
    skills: onOpenSkillLibrary,
  } = configurationLinks ?? {};

  const updateWorkspace = (updater: (prev: AgentDraftWorkspace) => AgentDraftWorkspace) => {
    if (readOnly) return;
    onChangeWorkspace(updater(workspace));
  };

  function change<K extends keyof AgentRevisionContentDto>(
    field: K,
    value: AgentRevisionContentDto[K],
  ) {
    updateWorkspace((prev) => ({
      ...prev,
      content: { ...prev.content, [field]: value },
    }));
  }

  useEffect(() => {
    if (!activePanel) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onOpenPanel(null);
      }
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [activePanel, onOpenPanel]);

  const effectiveSkillOptions = useMemo(() => {
    if (inlineUploadedSkills.length === 0) {
      return skillOptions as readonly SkillOptionWithOptionalLabels[];
    }
    const merged = new Map<string, SkillOptionWithOptionalLabels>();
    for (const option of skillOptions as readonly SkillOptionWithOptionalLabels[]) {
      merged.set(option.skillId, option);
    }
    for (const uploaded of inlineUploadedSkills) {
      const existing = merged.get(uploaded.skillId);
      if (!existing) {
        merged.set(uploaded.skillId, uploaded);
      } else {
        const versions = existing.versions.includes(uploaded.versions[0] ?? "")
          ? existing.versions
          : [...uploaded.versions, ...existing.versions];
        merged.set(uploaded.skillId, {
          ...existing,
          displayName: uploaded.displayName,
          description: uploaded.description,
          versions,
          versionLabels: {
            ...existing.versionLabels,
            ...uploaded.versionLabels,
          },
        });
      }
    }
    return [...merged.values()];
  }, [inlineUploadedSkills, skillOptions]);

  const latestPinnedModelOptions = useMemo(() => {
    const latestRev = new Map<string, number>();
    for (const model of pinnedModelOptions) {
      const current = latestRev.get(model.providerKey);
      if (current === undefined || model.providerRevision > current) {
        latestRev.set(model.providerKey, model.providerRevision);
      }
    }
    return pinnedModelOptions.filter(
      (model) => model.providerRevision === latestRev.get(model.providerKey),
    );
  }, [pinnedModelOptions]);

  const pinnedModels = useMemo(
    () => new Map(latestPinnedModelOptions.map((model) => [pinnedModelKey(model), model])),
    [latestPinnedModelOptions],
  );
  const pinnedCatalogByKey = useMemo(() => {
    const entries = pinnedModelCatalog ?? [];
    return new Map(
      entries.map((entry) => [
        pinnedModelKey({
          mode: "pinned",
          providerKey: entry.providerKey,
          providerRevision: entry.providerRevision,
          modelId: entry.modelId,
        }),
        entry,
      ]),
    );
  }, [pinnedModelCatalog]);

  const currentPinnedModel = content.model.mode === "pinned" ? content.model : undefined;
  const selectedModelKey =
    currentPinnedModel !== undefined ? pinnedModelKey(currentPinnedModel) : "platform_default";
  const newerModelOption =
    currentPinnedModel !== undefined && !pinnedModels.has(selectedModelKey)
      ? latestPinnedModelOptions.find(
          (option) =>
            option.providerKey === currentPinnedModel.providerKey &&
            option.modelId === currentPinnedModel.modelId &&
            option.providerRevision > currentPinnedModel.providerRevision,
        )
      : undefined;
  const outdatedPinnedModel = newerModelOption !== undefined ? currentPinnedModel : undefined;
  const outdatedProviderName =
    newerModelOption !== undefined
      ? (pinnedCatalogByKey.get(pinnedModelKey(newerModelOption))?.providerDisplayName ??
        newerModelOption.providerKey)
      : undefined;
  const unavailableModel =
    availabilityKnown &&
    currentPinnedModel !== undefined &&
    !pinnedModels.has(selectedModelKey) &&
    newerModelOption === undefined
      ? currentPinnedModel
      : undefined;

  const modelDropdownOptions = useMemo<readonly DropdownSelectOption[]>(() => {
    const list: DropdownSelectOption[] = [
      {
        value: "platform_default",
        label: defaultModelSummary
          ? t("platformDefaultCurrent", defaultModelSummary)
          : t("platformDefault"),
      },
    ];
    if (
      !availabilityKnown &&
      currentPinnedModel !== undefined &&
      !pinnedModels.has(selectedModelKey)
    ) {
      const meta = pinnedCatalogByKey.get(selectedModelKey);
      const modelLabel = meta?.modelName ?? currentPinnedModel.modelId;
      const providerLabel = meta?.providerDisplayName ?? currentPinnedModel.providerKey;
      list.push({
        value: selectedModelKey,
        label: `${modelLabel} · ${providerLabel}`,
      });
    }
    if (unavailableModel) {
      list.push({
        value: selectedModelKey,
        label: t("modelOptionUnavailable", unavailableModel.modelId, unavailableModel.providerKey),
        disabled: true,
      });
    }
    if (outdatedPinnedModel) {
      list.push({
        value: selectedModelKey,
        label: `${outdatedPinnedModel.modelId} · ${outdatedProviderName ?? outdatedPinnedModel.providerKey}${t("usingPreviousConfig")}`,
      });
    }
    for (const [key, model] of pinnedModels) {
      const meta = pinnedCatalogByKey.get(key);
      const group = meta?.providerDisplayName ?? model.providerKey;
      let label = `${model.modelId} · ${model.providerKey}`;
      if (meta !== undefined) {
        const metaParts = [formatTokenCompact(meta.contextWindow)];
        if (meta.supportsImages) metaParts.push(t("image"));
        if (meta.inputPricePerMillion !== undefined) {
          metaParts.push(formatPriceCompact(meta.inputPricePerMillion, meta.currency ?? "USD"));
        }
        label = `${meta.modelName}（${metaParts.join(" · ")}）`;
      }
      list.push({ value: key, label, group });
    }
    return list;
  }, [
    availabilityKnown,
    currentPinnedModel,
    defaultModelSummary,
    outdatedPinnedModel,
    outdatedProviderName,
    pinnedCatalogByKey,
    pinnedModels,
    selectedModelKey,
    t,
    unavailableModel,
  ]);

  const configured = content.tools.mode === "configured" ? content.tools : undefined;
  const unavailableTools = !availabilityKnown
    ? []
    : (configured?.builtinTools.filter((tool) => !builtinToolLimit.includes(tool)) ?? []);
  const unavailableExternalTools = !availabilityKnown
    ? []
    : (configured?.externalTools.filter(
        (tool) => !externalToolOptions.some((opt) => opt.toolVersionId === tool.versionId),
      ) ?? []);
  const ptcConflict = Boolean(
    configured && configured.toolCallingMode === "ptc" && configured.clientTools.length > 0,
  );
  const browserEnabled = content.browserEnabled === true;
  const browserPlatformToolsMissing =
    availabilityKnown &&
    browserEnabled &&
    (!builtinToolLimit.includes("exec_command") || !builtinToolLimit.includes("skill"));
  const browserConfiguredToolsMissing =
    browserEnabled &&
    configured !== undefined &&
    (!configured.builtinTools.includes("exec_command") ||
      !configured.builtinTools.includes("skill"));
  const browserPrerequisiteBlocked = browserPlatformToolsMissing || browserConfiguredToolsMissing;
  const memoryInert =
    platformMemoryEnabled === false &&
    (content.memory.mode === "platform_default" || content.memory.longTermEnabled);
  const staleSkillCount = !availabilityKnown
    ? 0
    : content.skillVersions.filter(
        (item) =>
          !effectiveSkillOptions.some(
            (opt) => opt.skillId === item.skillId && opt.versions.includes(item.version),
          ),
      ).length;

  const builtinCounts = useMemo(
    () =>
      countBuiltinToolAvailability(
        builtinToolLimit,
        configured?.builtinTools.filter((name) => builtinToolLimit.includes(name)),
        webToolsConfiguration,
      ),
    [builtinToolLimit, configured?.builtinTools, webToolsConfiguration],
  );

  const runtimeToolLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const tool of adminRuntimeTools(t)) map.set(tool.name, tool.label);
    for (const tool of WEB_TOOL_CATALOG(t)) map.set(tool.name, tool.label);
    return map;
  }, [t]);

  const visibleBuiltinGroups = useMemo(() => {
    const allowedSet = new Set(builtinToolLimit);
    const selectedSet = new Set(configured?.builtinTools ?? []);
    return TOOL_GROUP_ORDER.map((group) => ({
      group,
      items: adminRuntimeTools(t).filter(
        (tool) => tool.group === group && (allowedSet.has(tool.name) || selectedSet.has(tool.name)),
      ),
    })).filter((entry) => entry.items.length > 0);
  }, [builtinToolLimit, configured?.builtinTools, t]);

  const visibleWebTools = useMemo(() => {
    const allowedSet = new Set(builtinToolLimit);
    const selectedSet = new Set(configured?.builtinTools ?? []);
    return WEB_TOOL_CATALOG(t).filter(
      (tool) => allowedSet.has(tool.name) || selectedSet.has(tool.name),
    );
  }, [builtinToolLimit, configured?.builtinTools, t]);

  function ensureConfiguredTools(
    prevTools: AgentRevisionContentDto["tools"],
  ): Extract<AgentRevisionContentDto["tools"], { readonly mode: "configured" }> {
    if (prevTools.mode === "configured") return prevTools;
    return {
      mode: "configured",
      builtinTools: builtinToolLimit.filter((name) =>
        isWebToolPlatformEffective(name, webToolsConfiguration),
      ),
      externalTools: [],
      clientTools: [],
      toolCallingMode: "native",
    };
  }

  function switchToolsMode(nextMode: "platform_default" | "configured") {
    updateWorkspace((prev) => {
      const nextTools: AgentRevisionContentDto["tools"] =
        nextMode === "platform_default"
          ? { mode: "platform_default" }
          : ensureConfiguredTools(prev.content.tools);
      const defs = nextTools.mode === "configured" ? nextTools.clientTools : [];
      return {
        ...prev,
        content: { ...prev.content, tools: nextTools },
        clientToolSchemaDrafts: defs.map((item) => JSON.stringify(item.inputSchema, null, 2)),
        clientToolRowIds: defs.map(() => crypto.randomUUID()),
      };
    });
  }

  function ensureBrowserBuiltinTools(tools: AgentRevisionContentDto["tools"]) {
    if (tools.mode !== "configured") return tools;
    const next = [...tools.builtinTools];
    for (const toolName of ["exec_command", "skill", "read"] as const) {
      if (builtinToolLimit.includes(toolName) && !next.includes(toolName)) {
        next.push(toolName);
      }
    }
    return { ...tools, builtinTools: next };
  }

  function toggleBrowserEnabled(checked: boolean) {
    updateWorkspace((prev) => {
      const nextContent: AgentRevisionContentDto = {
        ...prev.content,
        tools: checked ? ensureBrowserBuiltinTools(prev.content.tools) : prev.content.tools,
      };
      if (checked) {
        return { ...prev, content: { ...nextContent, browserEnabled: true } };
      }
      if (initialBrowserEnabled === undefined) {
        const { browserEnabled: _removed, ...withoutBrowser } = nextContent;
        return { ...prev, content: withoutBrowser };
      }
      return { ...prev, content: { ...nextContent, browserEnabled: false } };
    });
  }

  function handleInlineSkillPublished(published: InlinePublishedSkill) {
    setSkillUploadOpen(false);
    setInlineUploadedSkills((current) => [
      {
        skillId: published.skillId,
        displayName: published.displayName,
        description: published.description,
        versions: [published.version],
        ...(published.versionLabel
          ? { versionLabels: { [published.version]: published.versionLabel } }
          : {}),
      },
      ...current.filter((item) => item.skillId !== published.skillId),
    ]);
    updateWorkspace((prev) => {
      const existing = prev.content.skillVersions.some(
        (item) => item.skillId === published.skillId,
      );
      const nextSkillVersions = existing
        ? prev.content.skillVersions.map((item) =>
            item.skillId === published.skillId
              ? { skillId: published.skillId, version: published.version }
              : item,
          )
        : prev.content.skillVersions.length < 64
          ? [
              ...prev.content.skillVersions,
              { skillId: published.skillId, version: published.version },
            ]
          : prev.content.skillVersions;
      return { ...prev, content: { ...prev.content, skillVersions: nextSkillVersions } };
    });
    onSkillPublished?.(published);
  }

  function addClientTool() {
    const rowId = crypto.randomUUID();
    const defaultSchema = { type: "object", properties: {}, additionalProperties: false };
    updateWorkspace((prev) => {
      const tools = ensureConfiguredTools(prev.content.tools);
      if (tools.clientTools.length >= 64) return prev;
      return {
        ...prev,
        content: {
          ...prev.content,
          tools: {
            ...tools,
            clientTools: [
              ...tools.clientTools,
              { name: "", description: "", inputSchema: defaultSchema },
            ],
          },
        },
        clientToolSchemaDrafts: [
          ...prev.clientToolSchemaDrafts,
          JSON.stringify(defaultSchema, null, 2),
        ],
        clientToolRowIds: [...prev.clientToolRowIds, rowId],
      };
    });
    setExpandedClientTools((prev) => new Set([...prev, rowId]));
  }

  function removeClientTool(index: number) {
    const removedId = clientToolRowIds[index];
    updateWorkspace((prev) => {
      if (prev.content.tools.mode !== "configured") return prev;
      return {
        ...prev,
        content: {
          ...prev.content,
          tools: {
            ...prev.content.tools,
            clientTools: prev.content.tools.clientTools.filter((_, i) => i !== index),
          },
        },
        clientToolSchemaDrafts: prev.clientToolSchemaDrafts.filter((_, i) => i !== index),
        clientToolRowIds: prev.clientToolRowIds.filter((_, i) => i !== index),
      };
    });
    if (removedId) {
      setExpandedClientTools((prev) => {
        const next = new Set(prev);
        next.delete(removedId);
        return next;
      });
    }
  }

  function updateQuestionItems(
    updater: (
      current: AgentDraftWorkspace["questionItems"],
    ) => AgentDraftWorkspace["questionItems"],
  ) {
    updateWorkspace((prev) => {
      const nextItems = updater(prev.questionItems);
      return {
        ...prev,
        questionItems: nextItems,
        questionsText: nextItems.map((entry) => entry.text).join("\n"),
      };
    });
  }

  const instructionBytes = utf8ByteLength(content.operatorInstructions);
  const instructionError = validateOperatorInstructionsInput(content.operatorInstructions, t);
  const harnessError = validateHarnessPromptInput(harness, t);
  const missingName = showValidationErrors && !content.displayName.trim();
  const missingDescription = showValidationErrors && !content.description.trim();
  const missingInstructions = showValidationErrors && !content.operatorInstructions.trim();
  const instructionsMessage =
    instructionError ?? (missingInstructions ? t("agentInstructionsMissing") : undefined);

  // Builtin summary chips
  const builtinSummaryChips = useMemo(() => {
    const list: { key: string; label: string; warn?: boolean }[] = [];
    if (!configured) {
      list.push({ key: "platform", label: t("followPlatformShort") });
      if (webToolsConfiguration?.enabled === false && builtinCounts.inactiveLimit > 0) {
        list.push({ key: "web-off", label: t("webToolsNotEnabledOnPlatform"), warn: true });
      }
      return list;
    }
    const regularTools = configured.builtinTools.filter(
      (name) => name !== "web_search" && name !== "web_fetch",
    );
    const hasWebTool = configured.builtinTools.some(
      (name) => name === "web_search" || name === "web_fetch",
    );
    for (const name of regularTools) {
      list.push({
        key: name,
        label: runtimeToolLabelMap.get(name) ?? name,
        warn: unavailableTools.includes(name),
      });
    }
    if (hasWebTool) {
      list.push({
        key: "web-tools",
        label: t("webTools"),
        warn: builtinCounts.preselectedInactive > 0,
      });
    }
    return list;
  }, [
    builtinCounts.inactiveLimit,
    builtinCounts.preselectedInactive,
    configured,
    runtimeToolLabelMap,
    t,
    unavailableTools,
    webToolsConfiguration?.enabled,
  ]);

  // 同一批次下的外部工具聚合为一个标签（名称 · N 个工具），避免重复胶囊占满多行。
  const extSummaryChips = useMemo(() => {
    if (!configured) return [];
    const grouped = new Map<
      string,
      { readonly key: string; readonly batchName: string; readonly names: string[] }
    >();
    // 查不到的工具不进摘要，不露版本编号；可用性已知时另有「N 项不可用」。
    const ordered: (
      | { readonly kind: "group"; readonly groupKey: string }
      | { readonly kind: "single"; readonly key: string; readonly label: string }
    )[] = [];
    let unnamed = 0;

    for (const tool of configured.externalTools) {
      const opt = externalToolOptions.find(
        (candidate) => candidate.toolVersionId === tool.versionId,
      );
      if (!opt) {
        unnamed += 1;
        continue;
      }
      const batchName = opt.batchName.trim();
      if (batchName) {
        const groupKey = `${opt.source}\0${batchName}`;
        const existing = grouped.get(groupKey);
        if (existing) {
          existing.names.push(opt.modelToolName);
        } else {
          grouped.set(groupKey, {
            key: `batch:${groupKey}`,
            batchName,
            names: [opt.modelToolName],
          });
          ordered.push({ kind: "group", groupKey });
        }
      } else {
        ordered.push({ kind: "single", key: tool.versionId, label: opt.modelToolName });
      }
    }

    const chips = ordered.map((entry) => {
      if (entry.kind === "single") {
        return { key: entry.key, label: entry.label };
      }
      const group = grouped.get(entry.groupKey)!;
      return {
        key: group.key,
        label:
          group.names.length > 1
            ? t("externalToolBatchCount", group.batchName, group.names.length)
            : group.batchName,
        title: `${group.batchName}: ${group.names.join(", ")}`,
      };
    });
    if (!availabilityKnown && unnamed > 0) {
      chips.push({ key: "unnamed", label: t("itemCount", unnamed) });
    }
    return chips;
  }, [availabilityKnown, configured, externalToolOptions, t]);

  // Skill summary chips
  const skillSummaryChips = useMemo(() => {
    const chips: { key: string; label: string; warn?: boolean }[] = content.skillVersions.map(
      (item) => {
        const opt = effectiveSkillOptions.find((candidate) => candidate.skillId === item.skillId);
        const versionLabel = resolveSkillOptionVersionLabel(opt, item.version);
        const available = !availabilityKnown || Boolean(opt?.versions.includes(item.version));
        return {
          key: item.skillId,
          label: `${opt?.displayName ?? item.skillId} ${versionLabel}`,
          warn: !available,
        };
      },
    );
    if (content.includeTenantSkills) {
      chips.push({ key: "tenant-skills", label: t("agentTenantSkills") });
    }
    return chips;
  }, [
    availabilityKnown,
    content.includeTenantSkills,
    content.skillVersions,
    effectiveSkillOptions,
    t,
  ]);

  const nonEmptyQuestions = questionItems.map((item) => item.text.trim()).filter(Boolean);
  const harnessIsCustom = resolveHarnessPromptForSave(harness) !== undefined;
  const clientToolSchemaInvalid = Boolean(
    configured?.clientTools.some((_, idx) =>
      Boolean(validateClientToolSchemaDraft(clientToolSchemaDrafts[idx] ?? "", t)),
    ),
  );
  const browserNeedsAttention =
    browserEnabled &&
    (browserPrerequisiteBlocked ||
      sandboxBrowserStatus?.status === "missing_template" ||
      sandboxBrowserStatus?.status === "unverified" ||
      sandboxBrowserStatus?.status === "unmanaged");

  const describeWebToolTile = (tool: WebToolCatalogItem): string => {
    if (webToolsConfiguration === undefined) return tool.description;
    if (tool.name === "web_search") {
      return webToolsConfiguration.searchProvider === null
        ? tool.description
        : t(
            "currentProvider",
            tool.description,
            webProviderDisplayName(webToolsConfiguration.searchProvider, t),
          );
    }
    return t(
      "currentMode",
      tool.description,
      webFetchModeLabel(webToolsConfiguration.fetchProvider, t),
    );
  };

  const renderDrawer = () => {
    if (!activePanel) return null;
    let title = "";
    let countLabel = "";
    let body: ReactNode = null;

    if (activePanel === "builtin") {
      title = t("builtinTools");
      countLabel = configured
        ? t("selectedCount", configured.builtinTools.length)
        : t("followPlatformShort");
      const platformDisabled = webToolsConfiguration?.enabled === false;
      const missingSearchProvider =
        webToolsConfiguration?.enabled === true && webToolsConfiguration.searchProvider === null;
      body = (
        <div className="agent-drawer-stack">
          <div className="agent-drawer-seg">
            <label
              className={`agent-drawer-opt${content.tools.mode === "platform_default" ? " is-checked" : ""}`}
            >
              <input
                type="radio"
                name="agent-tool-mode"
                checked={content.tools.mode === "platform_default"}
                disabled={readOnly}
                onChange={() => switchToolsMode("platform_default")}
              />
              <div>
                <strong>{t("followRunSettings")}</strong>
                <span className="agent-muted-text">{t("selectToolsModePlatformDesc")}</span>
              </div>
            </label>
            <label
              className={`agent-drawer-opt${content.tools.mode === "configured" ? " is-checked" : ""}`}
            >
              <input
                type="radio"
                name="agent-tool-mode"
                checked={content.tools.mode === "configured"}
                disabled={readOnly}
                onChange={() => switchToolsMode("configured")}
              />
              <div>
                <strong>{t("selectToolsExplicitly")}</strong>
                <span className="agent-muted-text">{t("selectToolsModeExplicitDesc")}</span>
              </div>
            </label>
          </div>

          {configured && unavailableTools.length > 0 && (
            <AgentNotice
              tone="blocking"
              title={t("unavailableBuiltinToolsTitle", unavailableTools.length)}
              actions={[
                ...(!readOnly
                  ? [
                      {
                        label: t("agentRemoveUnavailableTools"),
                        onClick: () =>
                          change("tools", {
                            ...configured,
                            builtinTools: configured.builtinTools.filter(
                              (name) => !unavailableTools.includes(name),
                            ),
                          }),
                      },
                    ]
                  : []),
                ...(onOpenRuntimeSettings
                  ? [{ label: t("navRunSettings"), onClick: onOpenRuntimeSettings }]
                  : []),
              ]}
            >
              {!readOnly && t("removeDisabledBuiltinTools")}
            </AgentNotice>
          )}

          {configured &&
            visibleBuiltinGroups.map(({ group, items }) => (
              <div key={group}>
                <h4 className="agent-drawer-heading">
                  {group === legacy("filesAndCommands")
                    ? t("filesAndCommands")
                    : group === legacy("tasksAndDelivery")
                      ? t("tasksAndDelivery")
                      : group}
                </h4>
                {items.map((tool) => {
                  const checked = configured.builtinTools.includes(tool.name);
                  const allowed = builtinToolLimit.includes(tool.name);
                  return (
                    <label
                      key={tool.name}
                      className={`agent-drawer-opt${checked ? " is-checked" : ""}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={readOnly || (!allowed && !checked)}
                        onChange={(event) =>
                          change("tools", {
                            ...configured,
                            builtinTools: event.target.checked
                              ? [...configured.builtinTools, tool.name]
                              : configured.builtinTools.filter((name) => name !== tool.name),
                          })
                        }
                      />
                      <div>
                        <strong>
                          {tool.label} <code className="mono agent-muted-text">{tool.name}</code>
                        </strong>
                        <span className="agent-muted-text">
                          {allowed ? tool.description : t("disabledOnPlatform")}
                        </span>
                      </div>
                    </label>
                  );
                })}
              </div>
            ))}

          <div>
            <h4 className="agent-drawer-heading">{t("webTools")}</h4>
            {webToolsConfiguration !== undefined && (
              <div className="agent-drawer-banner">
                <span className={`agent-tag${platformDisabled ? " is-warn" : " is-ok"}`}>
                  {platformDisabled ? t("notEnabledOnPlatform") : t("enabledOnPlatform")}
                </span>
                <span className="agent-drawer-banner-text">
                  {platformDisabled
                    ? t("webToolsNotEnabledOnPlatform")
                    : missingSearchProvider
                      ? t("platformNoSearchProvider")
                      : formatWebToolsActiveSummary(webToolsConfiguration, t)}
                </span>
                {onOpenWebTools && (
                  <button
                    type="button"
                    className="admin-btn admin-btn-outline admin-btn-sm"
                    onClick={() => {
                      onOpenPanel(null);
                      onOpenWebTools();
                    }}
                  >
                    {t("configureWebTools")}
                  </button>
                )}
              </div>
            )}
            {configured &&
              visibleWebTools.map((tool) => {
                const checked = configured.builtinTools.includes(tool.name);
                const effective =
                  builtinToolLimit.includes(tool.name) &&
                  isWebToolPlatformEffective(tool.name, webToolsConfiguration);
                return (
                  <label
                    key={tool.name}
                    className={`agent-drawer-opt${checked ? " is-checked" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={readOnly || (!effective && !checked)}
                      onChange={(event) =>
                        change("tools", {
                          ...configured,
                          builtinTools: event.target.checked
                            ? [...configured.builtinTools, tool.name]
                            : configured.builtinTools.filter((name) => name !== tool.name),
                        })
                      }
                    />
                    <div>
                      <strong>
                        {tool.label} <code className="mono agent-muted-text">{tool.name}</code>
                      </strong>
                      <span className="agent-muted-text">
                        {effective
                          ? describeWebToolTile(tool)
                          : t(
                              builtinToolLimit.includes(tool.name)
                                ? "agentNotEffective"
                                : "disabledOnPlatform",
                            )}
                      </span>
                    </div>
                  </label>
                );
              })}
          </div>
        </div>
      );
    } else if (activePanel === "ext") {
      title = t("navExternalTools");
      countLabel = t("selectedCount", configured?.externalTools.length ?? 0);
      body = (
        <div className="agent-drawer-stack">
          {unavailableExternalTools.length > 0 && (
            <AgentNotice
              tone="blocking"
              title={t("unavailableExternalToolsTitle", unavailableExternalTools.length)}
              actions={
                onOpenExternalTools
                  ? [
                      {
                        label: t("navExternalTools"),
                        onClick: () => {
                          onOpenPanel(null);
                          onOpenExternalTools();
                        },
                      },
                    ]
                  : []
              }
            >
              {t(readOnly ? "agentExternalToolsUnavailableReason" : "agentExternalToolsFix")}
            </AgentNotice>
          )}
          {externalToolOptions.map((tool) => {
            const selected = Boolean(
              configured?.externalTools.some((item) => item.versionId === tool.toolVersionId),
            );
            const duplicate =
              !selected &&
              Boolean(
                configured &&
                  externalToolOptions.some(
                    (other) =>
                      other.modelToolName === tool.modelToolName &&
                      configured.externalTools.some(
                        (item) => item.versionId === other.toolVersionId,
                      ),
                  ),
              );
            return (
              <label
                key={tool.toolVersionId}
                className={`agent-drawer-opt${selected ? " is-checked" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={selected}
                  disabled={readOnly || duplicate}
                  onChange={(event) => {
                    updateWorkspace((prev) => {
                      const tools = ensureConfiguredTools(prev.content.tools);
                      return {
                        ...prev,
                        content: {
                          ...prev.content,
                          tools: {
                            ...tools,
                            externalTools: event.target.checked
                              ? [
                                  ...tools.externalTools,
                                  { kind: tool.source, versionId: tool.toolVersionId },
                                ]
                              : tools.externalTools.filter(
                                  (item) => item.versionId !== tool.toolVersionId,
                                ),
                          },
                        },
                      };
                    });
                  }}
                />
                <div>
                  <strong>
                    {tool.batchName || tool.modelToolName}{" "}
                    <span className="agent-tag">{tool.source.toUpperCase()}</span>
                  </strong>
                  {duplicate && (
                    <span className="agent-muted-text">{t("httpDuplicateVersion")}</span>
                  )}
                  {tool.description && <span className="agent-muted-text">{tool.description}</span>}
                  <span className="mono agent-muted-text">
                    {tool.modelToolName} · <Identifier value={tool.toolVersionId} />
                  </span>
                </div>
              </label>
            );
          })}
          {unavailableExternalTools.map((tool) => (
            <label key={tool.versionId} className="agent-drawer-opt is-checked">
              <input
                type="checkbox"
                checked
                disabled={readOnly}
                onChange={() => {
                  if (!configured) return;
                  change("tools", {
                    ...configured,
                    externalTools: configured.externalTools.filter(
                      (item) => item.versionId !== tool.versionId,
                    ),
                  });
                }}
              />
              <div>
                <strong>{t("unavailableVersionRevoked")}</strong>
                <span className="agent-tag is-warn">{t("unavailable")}</span>
              </div>
            </label>
          ))}
          {externalToolOptions.length === 0 && unavailableExternalTools.length === 0 && (
            <p className="agent-muted-text">{t("httpSelectable")}</p>
          )}
          {onOpenExternalTools && (
            <div>
              <button
                type="button"
                className="admin-btn admin-btn-outline admin-btn-sm"
                onClick={() => {
                  onOpenPanel(null);
                  onOpenExternalTools();
                }}
              >
                {t("manageExternalTools")} ›
              </button>
            </div>
          )}
        </div>
      );
    } else if (activePanel === "skill") {
      title = "Skill";
      countLabel = t("selectedCountOf", content.skillVersions.length, 64);
      const query = skillSearch.trim().toLocaleLowerCase();
      const filteredSkills = effectiveSkillOptions.filter((opt) =>
        `${opt.displayName} ${opt.description} ${opt.skillId}`.toLocaleLowerCase().includes(query),
      );
      const missingSelectedSkills = content.skillVersions.filter(
        (item) => !effectiveSkillOptions.some((opt) => opt.skillId === item.skillId),
      );
      body = (
        <div className="agent-drawer-stack">
          <input
            type="search"
            className="admin-input"
            aria-label={t("searchSkills")}
            placeholder={t("searchSkillsPlaceholder")}
            value={skillSearch}
            onChange={(event) => setSkillSearch(event.target.value)}
          />
          {staleSkillCount > 0 && (
            <AgentNotice
              tone="blocking"
              title={t("staleSkillTitle", staleSkillCount)}
              actions={
                onOpenSkillLibrary
                  ? [
                      {
                        label: t("goToSkillLibrary"),
                        onClick: () => {
                          onOpenPanel(null);
                          onOpenSkillLibrary();
                        },
                      },
                    ]
                  : []
              }
            >
              {t(readOnly ? "agentStaleSkillReason" : "staleSkillBody")}
            </AgentNotice>
          )}
          {missingSelectedSkills.map((item) => (
            <label key={item.skillId} className="agent-drawer-opt is-checked">
              <input
                type="checkbox"
                checked
                disabled={readOnly}
                onChange={() =>
                  change(
                    "skillVersions",
                    content.skillVersions.filter((entry) => entry.skillId !== item.skillId),
                  )
                }
              />
              <div>
                <strong>{t === zh ? item.skillId : t("unavailableSkillName")}</strong>
                <span className="agent-tag is-warn">{t("pinnedVersionUnavailable")}</span>
              </div>
            </label>
          ))}
          {filteredSkills.length === 0 ? (
            <p className="agent-muted-text">
              {effectiveSkillOptions.length === 0
                ? skillApi && !readOnly
                  ? t("noPublishedSkillsUpload")
                  : t("noPublishedSkills")
                : t("noMatchingSkills")}
            </p>
          ) : (
            filteredSkills.map((opt) => {
              const selectedEntry = content.skillVersions.find(
                (entry) => entry.skillId === opt.skillId,
              );
              const checked = selectedEntry !== undefined;
              const currentVersion = selectedEntry?.version ?? opt.versions[0] ?? "";
              const versionAvailable = !checked || opt.versions.includes(currentVersion);
              const versionOptions: DropdownSelectOption[] = [
                ...(!versionAvailable
                  ? [
                      {
                        value: currentVersion,
                        label: t(
                          "unavailableItem",
                          resolveSkillOptionVersionLabel(opt, currentVersion),
                        ),
                      },
                    ]
                  : []),
                ...opt.versions.map((ver, index) => ({
                  value: ver,
                  label: `${resolveSkillOptionVersionLabel(opt, ver)}${index === 0 ? t("latestPublishedParen") : ""}`,
                })),
              ];
              return (
                <div
                  key={opt.skillId}
                  className={`agent-drawer-opt${checked ? " is-checked" : ""}`}
                >
                  <label className="agent-drawer-opt-check">
                    <input
                      type="checkbox"
                      aria-label={opt.displayName}
                      checked={checked}
                      disabled={readOnly || (!checked && content.skillVersions.length >= 64)}
                      onChange={(event) => {
                        if (event.target.checked) {
                          const firstVer = opt.versions[0];
                          if (firstVer !== undefined) {
                            change("skillVersions", [
                              ...content.skillVersions,
                              { skillId: opt.skillId, version: firstVer },
                            ]);
                          }
                        } else {
                          change(
                            "skillVersions",
                            content.skillVersions.filter((entry) => entry.skillId !== opt.skillId),
                          );
                        }
                      }}
                    />
                  </label>
                  <div className="agent-drawer-opt-body">
                    <strong>{opt.displayName}</strong>
                    {opt.description && <span className="agent-muted-text">{opt.description}</span>}
                    <span className="mono agent-muted-text">
                      <Identifier value={opt.skillId} />
                    </span>
                    {!versionAvailable && (
                      <span className="agent-tag is-warn">{t("pinnedVersionUnavailable")}</span>
                    )}
                  </div>
                  <div className="agent-drawer-opt-select">
                    <AdminDropdownSelect
                      ariaLabel={t("versionOfSkill", opt.displayName)}
                      value={currentVersion}
                      options={versionOptions}
                      disabled={readOnly || !checked}
                      onChange={(nextVersion) =>
                        change(
                          "skillVersions",
                          content.skillVersions.map((entry) =>
                            entry.skillId === opt.skillId
                              ? { ...entry, version: nextVersion }
                              : entry,
                          ),
                        )
                      }
                    />
                  </div>
                </div>
              );
            })
          )}
          <p className="agent-muted-text">{t("skillLimitNote")}</p>
          <label className={`agent-drawer-opt${content.includeTenantSkills ? " is-checked" : ""}`}>
            <input
              type="checkbox"
              checked={content.includeTenantSkills}
              disabled={readOnly}
              onChange={(event) => change("includeTenantSkills", event.target.checked)}
            />
            <div>
              <strong>{t("useWorkspaceSkills")}</strong>
              <span className="agent-muted-text">{t("useWorkspaceSkillsHint")}</span>
            </div>
          </label>
          {skillApi && !readOnly && (
            <div>
              <button
                type="button"
                className="admin-btn admin-btn-outline admin-btn-sm"
                onClick={() => setSkillUploadOpen(true)}
              >
                {t("uploadNewSkill")}
              </button>
            </div>
          )}
        </div>
      );
    } else if (activePanel === "qs") {
      title = t("suggestedQuestions");
      countLabel = t("questionCountTag", nonEmptyQuestions.length);
      body = (
        <div className="agent-drawer-stack">
          {questionItems.map((item, index) => (
            <div key={item.id} className="agent-question-drawer-row">
              <input
                type="text"
                className="admin-input"
                aria-label={t("suggestedQuestionN", index + 1)}
                value={item.text}
                readOnly={readOnly}
                placeholder={t("suggestedQuestionPlaceholder2")}
                onChange={(event) =>
                  updateQuestionItems((current) =>
                    current.map((entry) =>
                      entry.id === item.id ? { ...entry, text: event.target.value } : entry,
                    ),
                  )
                }
              />
              {!readOnly && (
                <button
                  type="button"
                  className="agent-icon-btn"
                  aria-label={t("remove")}
                  onClick={() =>
                    updateQuestionItems((current) =>
                      current.filter((entry) => entry.id !== item.id),
                    )
                  }
                >
                  <CloseOutlined aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
          <div className="agent-drawer-inline-actions">
            {!readOnly && (
              <button
                type="button"
                className="admin-btn admin-btn-outline admin-btn-sm"
                disabled={questionItems.length >= 12}
                onClick={() =>
                  updateQuestionItems((current) => [
                    ...current,
                    { id: crypto.randomUUID(), text: "" },
                  ])
                }
              >
                <span>{t("addQuestion")}</span>
              </button>
            )}
            <span className="agent-muted-text">{t("maxSuggestedQuestionsHint")}</span>
          </div>
        </div>
      );
    } else if (activePanel === "memory") {
      title = t("longTermMemory");
      body = (
        <div className="agent-drawer-stack">
          {memoryInert && (
            <div className="agent-drawer-banner">
              <span className="agent-tag">
                {t(
                  content.memory.mode === "platform_default"
                    ? "agentMemoryFollowingOff"
                    : "memoryInertTitle",
                )}
              </span>
              {onOpenMemorySettings && (
                <button
                  type="button"
                  className="admin-btn admin-btn-outline admin-btn-sm"
                  onClick={() => {
                    onOpenPanel(null);
                    onOpenMemorySettings();
                  }}
                >
                  {t("navMemory")}
                </button>
              )}
            </div>
          )}
          {(
            [
              ["platform_default", t("followPlatformSetting")],
              ["enabled", t("enable")],
              ["disabled", t(t === zh ? "close" : "notEnabledOption")],
            ] as const
          ).map(([modeKey, label]) => {
            const checked =
              modeKey === "platform_default"
                ? content.memory.mode === "platform_default"
                : content.memory.mode === "configured" &&
                  content.memory.longTermEnabled === (modeKey === "enabled");
            return (
              <label key={modeKey} className={`agent-drawer-opt${checked ? " is-checked" : ""}`}>
                <input
                  type="radio"
                  name="agent-memory-mode"
                  checked={checked}
                  disabled={readOnly}
                  onChange={() =>
                    change(
                      "memory",
                      modeKey === "platform_default"
                        ? { mode: "platform_default" }
                        : { mode: "configured", longTermEnabled: modeKey === "enabled" },
                    )
                  }
                />
                <div>
                  <strong>{label}</strong>
                </div>
              </label>
            );
          })}
        </div>
      );
    } else if (activePanel === "sandbox") {
      title = t("sandboxLabel");
      const minMemoryMb = sandboxBrowserStatus?.minMemoryMb ?? 2048;
      body = (
        <div className="agent-drawer-stack">
          <h4 className="agent-drawer-heading">{t("sandboxIdleBehavior2")}</h4>
          <label
            className={`agent-drawer-opt${content.sandboxIdleAction === "pause" ? " is-checked" : ""}`}
          >
            <input
              type="radio"
              name="agent-sandbox-idle"
              checked={content.sandboxIdleAction === "pause"}
              disabled={readOnly}
              onChange={() => change("sandboxIdleAction", "pause")}
            />
            <div>
              <strong>{t("idlePauseShort")}</strong>
              <span className="agent-muted-text">{t("idlePauseHint")}</span>
            </div>
          </label>
          <label
            className={`agent-drawer-opt${content.sandboxIdleAction === "kill" ? " is-checked" : ""}`}
          >
            <input
              type="radio"
              name="agent-sandbox-idle"
              checked={content.sandboxIdleAction === "kill"}
              disabled={readOnly}
              onChange={() => change("sandboxIdleAction", "kill")}
            />
            <div>
              <strong>{t("idleDestroyShort")}</strong>
              <span className="agent-muted-text">{t("idleDestroyHint")}</span>
            </div>
          </label>

          <h4 className="agent-drawer-heading">{t("sandboxBrowser")}</h4>
          <label className={`agent-drawer-opt${browserEnabled ? " is-checked" : ""}`}>
            <input
              type="checkbox"
              aria-label={t("enableSandboxBrowser")}
              checked={browserEnabled}
              disabled={readOnly}
              onChange={(event) => toggleBrowserEnabled(event.target.checked)}
            />
            <div>
              <strong>
                {t("enableSandboxBrowser")}{" "}
                {browserEnabled && (
                  <span className="agent-tag">
                    {t("sandboxMemoryMin", Math.round(minMemoryMb / 1024))}
                  </span>
                )}
              </strong>
              <span className="agent-muted-text">{t("browserEnabledNote")}</span>
            </div>
          </label>

          {browserEnabled && browserPlatformToolsMissing && (
            <AgentNotice
              tone="blocking"
              title={t("browserToolsNotEnabledInPlatform")}
              actions={
                onOpenRuntimeSettings
                  ? [
                      {
                        label: t("navRunSettings"),
                        onClick: () => {
                          onOpenPanel(null);
                          onOpenRuntimeSettings();
                        },
                      },
                    ]
                  : []
              }
            >
              {t("browserNeedsPlatformTools")}
            </AgentNotice>
          )}
          {browserEnabled && !browserPlatformToolsMissing && browserConfiguredToolsMissing && (
            <AgentNotice
              tone="blocking"
              title={t("browserNeedsBuiltinTools")}
              actions={
                !readOnly
                  ? [
                      {
                        label: t("addRequiredTools"),
                        primary: true,
                        onClick: () =>
                          updateWorkspace((prev) => ({
                            ...prev,
                            content: {
                              ...prev.content,
                              tools: ensureBrowserBuiltinTools(prev.content.tools),
                            },
                          })),
                      },
                    ]
                  : []
              }
            >
              {t("explicitToolsMissingRequired")}
            </AgentNotice>
          )}
          {browserEnabled &&
            sandboxBrowserStatus &&
            (sandboxBrowserStatus.status === "ready" ? (
              <Alert
                type="success"
                showIcon
                title={t("browserTemplateReady")}
                description={sandboxBrowserSummary(sandboxBrowserStatus, t)}
              />
            ) : (
              <AgentNotice
                tone="inert"
                title={
                  sandboxBrowserStatus.status === "missing_template"
                    ? t("browserTemplateMissing")
                    : sandboxBrowserStatus.status === "unverified"
                      ? t("browserTemplateUnverified")
                      : t("noManagedTemplatePublished")
                }
                actions={
                  onOpenSandboxSettings
                    ? [
                        {
                          label: t("goToSandboxService"),
                          onClick: () => {
                            onOpenPanel(null);
                            onOpenSandboxSettings();
                          },
                        },
                      ]
                    : []
                }
              >
                {sandboxBrowserSummary(sandboxBrowserStatus, t)}
              </AgentNotice>
            ))}
        </div>
      );
    } else if (activePanel === "harness") {
      title = t("harnessPrompt");
      const harnessBytes = utf8ByteLength(harness.text);
      const canReset = !readOnly && (harnessIsCustom || harness.text !== defaultHarnessPrompt);
      body = (
        <div className="agent-drawer-stack">
          <div className="agent-drawer-lab">
            <span className="agent-tag">
              {harnessIsCustom ? t("harnessCustomTag") : t("platformDefault")}
            </span>
            {!readOnly && (
              <button
                type="button"
                className="admin-btn admin-btn-outline admin-btn-sm"
                disabled={!canReset}
                onClick={() =>
                  updateWorkspace((prev) => ({
                    ...prev,
                    harness: resetHarnessDraftState(defaultHarnessPrompt),
                  }))
                }
              >
                {t("restoreDefault")}
              </button>
            )}
          </div>
          <textarea
            className="agent-f-textarea"
            aria-label={t("harnessPrompt")}
            rows={14}
            readOnly={readOnly}
            value={harness.text}
            onChange={(event) =>
              updateWorkspace((prev) => ({
                ...prev,
                harness: updateHarnessDraftText(event.target.value),
              }))
            }
          />
          <div className="agent-drawer-lab">
            <span className="mono agent-muted-text">
              {t(
                "bytes",
                harnessBytes.toLocaleString(localeOf(t)),
                AGENT_HARNESS_PROMPT_MAX_BYTES.toLocaleString(localeOf(t)),
              )}
            </span>
            {harnessError && <Typography.Text type="danger">{harnessError}</Typography.Text>}
          </div>
        </div>
      );
    } else if (activePanel === "welcome") {
      title = t("welcomeMessage");
      body = (
        <div className="agent-drawer-stack">
          <textarea
            className="agent-f-textarea"
            aria-label={t("welcomeMessage")}
            rows={4}
            maxLength={2048}
            readOnly={readOnly}
            value={content.welcomeMessage ?? ""}
            onChange={(event) => change("welcomeMessage", event.target.value)}
          />
          <p className="agent-muted-text">{t("welcomeMessageApiOnlyHint")}</p>
        </div>
      );
    } else if (activePanel === "calling") {
      title = t("toolCallingMode");
      const currentMode = configured?.toolCallingMode ?? "native";
      body = (
        <div className="agent-drawer-stack">
          {ptcConflict && configured && (
            <AgentNotice
              tone="blocking"
              title={t(
                readOnly ? "agentPtcConflict" : "ptcConflictTitle",
                configured.clientTools.length,
              )}
              actions={
                readOnly
                  ? []
                  : [
                      {
                        label: t("switchToNative"),
                        onClick: () =>
                          change("tools", { ...configured, toolCallingMode: "native" }),
                      },
                      {
                        label: t("removeClientToolsAction"),
                        onClick: () => {
                          updateWorkspace((prev) => ({
                            ...prev,
                            content: {
                              ...prev.content,
                              tools: { ...configured, clientTools: [] },
                            },
                            clientToolSchemaDrafts: [],
                            clientToolRowIds: [],
                          }));
                          setExpandedClientTools(new Set());
                        },
                      },
                    ]
              }
            />
          )}
          <label className={`agent-drawer-opt${currentMode === "native" ? " is-checked" : ""}`}>
            <input
              type="radio"
              name="agent-calling-mode"
              checked={currentMode === "native"}
              disabled={readOnly}
              onChange={() =>
                updateWorkspace((prev) => ({
                  ...prev,
                  content: {
                    ...prev.content,
                    tools: {
                      ...ensureConfiguredTools(prev.content.tools),
                      toolCallingMode: "native",
                    },
                  },
                }))
              }
            />
            <div>
              <strong>{t("nativeToolCalling")}</strong>
            </div>
          </label>
          <label className={`agent-drawer-opt${currentMode === "ptc" ? " is-checked" : ""}`}>
            <input
              type="radio"
              name="agent-calling-mode"
              checked={currentMode === "ptc"}
              disabled={readOnly}
              onChange={() =>
                updateWorkspace((prev) => ({
                  ...prev,
                  content: {
                    ...prev.content,
                    tools: { ...ensureConfiguredTools(prev.content.tools), toolCallingMode: "ptc" },
                  },
                }))
              }
            />
            <div>
              <strong>{t("programmaticToolCallingPtc")}</strong>
              <span className="agent-muted-text">{t("ptcNoClientTools")}</span>
            </div>
          </label>
        </div>
      );
    } else if (activePanel === "client") {
      title = t("clientTools");
      const clientTools = configured?.clientTools ?? [];
      countLabel = t("selectedCount", clientTools.length);
      body = (
        <div className="agent-drawer-stack">
          <p className="agent-muted-text">{t("clientToolsLimit")}</p>
          {clientTools.map((tool, index) => {
            const rowId = clientToolRowIds[index] ?? String(index);
            const isOpen = expandedClientTools.has(rowId);
            const schemaError = validateClientToolSchemaDraft(
              clientToolSchemaDrafts[index] ?? "",
              t,
            );
            return (
              <div key={rowId} className="agent-client-tool-card">
                <div className="agent-client-tool-head">
                  <button
                    type="button"
                    className="agent-client-tool-toggle"
                    aria-expanded={isOpen}
                    onClick={() =>
                      setExpandedClientTools((prev) => {
                        const next = new Set(prev);
                        if (next.has(rowId)) next.delete(rowId);
                        else next.add(rowId);
                        return next;
                      })
                    }
                  >
                    <strong className="mono">{tool.name || t("unnamedClientTool")}</strong>
                    <Tag color={schemaError ? "error" : "success"}>
                      {schemaError ? t("schemaNeedsFixing") : t("schemaValid")}
                    </Tag>
                  </button>
                  {!readOnly && (
                    <Button size="small" danger type="text" onClick={() => removeClientTool(index)}>
                      {t("removeClientTool")}
                    </Button>
                  )}
                </div>
                {isOpen && configured && (
                  <div className="agent-client-tool-body">
                    <div className="agent-field">
                      <label htmlFor={`${formId}-ct-name-${rowId}`}>{t("toolName")}</label>
                      <Input
                        id={`${formId}-ct-name-${rowId}`}
                        aria-label={t("clientToolName")}
                        value={tool.name}
                        maxLength={100}
                        disabled={readOnly}
                        onChange={(event) =>
                          change("tools", {
                            ...configured,
                            clientTools: configured.clientTools.map((item, i) =>
                              i === index ? { ...item, name: event.target.value } : item,
                            ),
                          })
                        }
                      />
                    </div>
                    <div className="agent-field">
                      <label htmlFor={`${formId}-ct-timeout-${rowId}`}>
                        {t("waitTimeoutDefault")}
                      </label>
                      <Input
                        id={`${formId}-ct-timeout-${rowId}`}
                        aria-label={t("clientToolWaitTimeout")}
                        type="number"
                        min={1000}
                        max={86400000}
                        disabled={readOnly}
                        value={tool.waitTimeoutMs ?? ""}
                        onChange={(event) =>
                          change("tools", {
                            ...configured,
                            clientTools: configured.clientTools.map((item, i) =>
                              i === index
                                ? event.target.value === ""
                                  ? (() => {
                                      const { waitTimeoutMs: _ignored, ...rest } = item;
                                      return rest;
                                    })()
                                  : { ...item, waitTimeoutMs: Number(event.target.value) }
                                : item,
                            ),
                          })
                        }
                      />
                    </div>
                    <div className="agent-field">
                      <label htmlFor={`${formId}-ct-desc-${rowId}`}>{t("toolDescription")}</label>
                      <Input
                        id={`${formId}-ct-desc-${rowId}`}
                        aria-label={t("clientToolDescription")}
                        value={tool.description}
                        maxLength={1000}
                        disabled={readOnly}
                        onChange={(event) =>
                          change("tools", {
                            ...configured,
                            clientTools: configured.clientTools.map((item, i) =>
                              i === index ? { ...item, description: event.target.value } : item,
                            ),
                          })
                        }
                      />
                    </div>
                    <div className="agent-field">
                      <label htmlFor={`${formId}-ct-schema-${rowId}`}>
                        {t("parameterSchemaJson")}
                      </label>
                      <Input.TextArea
                        id={`${formId}-ct-schema-${rowId}`}
                        aria-label={t("clientToolParameterSchema")}
                        rows={4}
                        disabled={readOnly}
                        status={schemaError ? "error" : ""}
                        value={clientToolSchemaDrafts[index] ?? ""}
                        onChange={(event) =>
                          updateWorkspace((prev) => ({
                            ...prev,
                            clientToolSchemaDrafts: prev.clientToolSchemaDrafts.map((s, i) =>
                              i === index ? event.target.value : s,
                            ),
                          }))
                        }
                      />
                      {schemaError && (
                        <Typography.Text type="danger">{schemaError}</Typography.Text>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {!readOnly && (
            <div>
              <button
                type="button"
                className="admin-btn admin-btn-outline admin-btn-sm"
                disabled={clientTools.length >= 64}
                onClick={addClientTool}
              >
                <span>{t("addClientTool")}</span>
              </button>
            </div>
          )}
        </div>
      );
    } else if (activePanel === "mocks") {
      title = t("mockToolsDrawerTitle");
      body = (
        <div className="agent-drawer-stack">
          <textarea
            className="agent-f-textarea mono"
            aria-label={t("mockToolResults")}
            rows={12}
            spellCheck={false}
            value={mocksJson}
            onChange={(event) => onChangeMocksJson(event.target.value)}
          />
          {!mocksValid && <Alert type="error" showIcon title={t("mockConfigInvalid")} />}
          {mockTools.length > 0 && (
            <div>
              <button
                type="button"
                className="admin-btn admin-btn-outline admin-btn-sm"
                onClick={() =>
                  onChangeMocksJson(
                    JSON.stringify(
                      Object.fromEntries(mockTools.map(({ key }) => [key, {}])),
                      null,
                      2,
                    ),
                  )
                }
              >
                {t("fillMockExample")}
              </button>
            </div>
          )}
        </div>
      );
    }

    return createPortal(
      <>
        <div className="agent-scrim" onClick={() => onOpenPanel(null)} aria-hidden="true" />
        <aside className="agent-drawer" role="dialog" aria-modal="true" aria-label={title}>
          <header className="agent-drawer-header">
            <h2>{title}</h2>
            {countLabel && <span className="agent-muted-text">{countLabel}</span>}
            <button
              ref={drawerCloseRef}
              type="button"
              className="agent-icon-btn"
              aria-label={t("close")}
              onClick={() => onOpenPanel(null)}
            >
              <CloseOutlined aria-hidden="true" />
            </button>
          </header>
          <div className="agent-drawer-body">{body}</div>
          <footer className="agent-drawer-footer">
            <span className="agent-muted-text">
              {activePanel === "mocks"
                ? ""
                : readOnly
                  ? t("drawerReadOnlyHint")
                  : t("drawerUnsavedHint")}
            </span>
            <button
              type="button"
              className="admin-btn admin-btn-primary"
              onClick={() => onOpenPanel(null)}
            >
              {t("doneAction")}
            </button>
          </footer>
        </aside>
      </>,
      document.body,
    );
  };

  return (
    <>
      <section className="agent-split-cfg" aria-label={t("configPaneAria")}>
        {readOnlyBanner}

        <div className="admin-card agent-cfg-block">
          <div className="agent-namerow">
            <AgentAvatar name={content.displayName || t("newAgentDefaultTitle")} size="lg" />
            <div className="agent-namerow-inputs">
              <input
                id={`${formId}-name`}
                type="text"
                className={`agent-name-input${missingName ? " is-error" : ""}`}
                aria-label={t("displayName")}
                placeholder={t("displayNamePlaceholder")}
                maxLength={200}
                value={content.displayName}
                readOnly={readOnly}
                aria-invalid={missingName}
                onChange={(event) => change("displayName", event.target.value)}
              />
              {missingName && (
                <Typography.Text type="danger" className="agent-inline-err">
                  {t("displayNameMissing")}
                </Typography.Text>
              )}
              <textarea
                id={`${formId}-desc`}
                className={`agent-desc-input${missingDescription ? " is-error" : ""}`}
                aria-label={t("description")}
                placeholder={t("descriptionPlaceholder")}
                maxLength={2048}
                rows={2}
                value={content.description}
                readOnly={readOnly}
                aria-invalid={missingDescription}
                onChange={(event) => change("description", event.target.value)}
              />
              {missingDescription && (
                <Typography.Text type="danger" className="agent-inline-err">
                  {t("descriptionMissing")}
                </Typography.Text>
              )}
            </div>
          </div>
        </div>

        <div className="admin-card agent-cfg-block">
          <div className="agent-model-row">
            <strong className="agent-model-label">{t("model")}</strong>
            <AdminDropdownSelect
              ariaLabel={t("model")}
              value={selectedModelKey}
              options={modelDropdownOptions}
              disabled={readOnly}
              onChange={(nextKey) => {
                if (outdatedPinnedModel && nextKey === selectedModelKey) {
                  change("model", outdatedPinnedModel);
                  return;
                }
                change("model", pinnedModels.get(nextKey) ?? { mode: "platform_default" });
              }}
            />
          </div>

          {outdatedPinnedModel && newerModelOption && (
            <Alert
              type="info"
              showIcon
              className="agent-cfg-inline-alert"
              title={t(
                "modelSnapshotStale",
                outdatedProviderName ?? outdatedPinnedModel.providerKey,
              )}
              action={
                !readOnly && (
                  <Button size="small" onClick={() => change("model", newerModelOption)}>
                    {t("updateToLatest")}
                  </Button>
                )
              }
            />
          )}
          {unavailableModel && (
            <div className="agent-cfg-inline-alert">
              <AgentNotice
                tone="blocking"
                title={t("pinnedModelGoneTitle", unavailableModel.modelId)}
                actions={[
                  ...(!readOnly
                    ? [
                        {
                          label: t("followDefaultModelAction"),
                          onClick: () => change("model", { mode: "platform_default" }),
                        },
                      ]
                    : []),
                  ...(onOpenModelSettings
                    ? [{ label: t("goToModelSettings"), onClick: onOpenModelSettings }]
                    : []),
                ]}
              >
                {t(readOnly ? "agentPinnedModelUnavailableReason" : "agentPinnedModelFix")}
              </AgentNotice>
            </div>
          )}

          <div className="agent-instr-lab">
            <label htmlFor={`${formId}-instr`}>
              <strong>{t("instructions")}</strong>
            </label>
            <small className="mono agent-muted-text">
              {t(
                "bytes",
                instructionBytes.toLocaleString(localeOf(t)),
                AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES.toLocaleString(localeOf(t)),
              )}
            </small>
          </div>
          <textarea
            id={`${formId}-instr`}
            className={`agent-f-textarea agent-instr-textarea${instructionsMessage ? " is-error" : ""}`}
            aria-label={t("agentInstructions")}
            placeholder={t("agentInstructionsPlaceholder")}
            value={content.operatorInstructions}
            readOnly={readOnly}
            aria-invalid={Boolean(instructionsMessage)}
            onChange={(event) => change("operatorInstructions", event.target.value)}
          />
          {instructionsMessage && (
            <Typography.Text type="danger" className="agent-inline-err">
              {instructionsMessage}
            </Typography.Text>
          )}
        </div>

        <div className="admin-card agent-cap-rows">
          <CapRow
            icon={<ToolOutlined />}
            label={t("builtinTools")}
            chips={
              <>
                <ChipSlice items={builtinSummaryChips} />
                {unavailableTools.length > 0 && (
                  <span className="agent-tag is-warn">
                    {t("unavailableItemsCount", unavailableTools.length)}
                  </span>
                )}
              </>
            }
            actionLabel={readOnly ? t("viewAction") : t("addSelectAction")}
            onClick={() => onOpenPanel("builtin")}
          />
          <CapRow
            icon={<ApiOutlined />}
            label={t("navExternalTools")}
            chips={
              <>
                <ChipSlice items={extSummaryChips} />
                {unavailableExternalTools.length > 0 && (
                  <span className="agent-tag is-warn">
                    {t("unavailableItemsCount", unavailableExternalTools.length)}
                  </span>
                )}
              </>
            }
            actionLabel={readOnly ? t("viewAction") : t("addSelectAction")}
            onClick={() => onOpenPanel("ext")}
          />
          <CapRow
            icon={<StarOutlined />}
            label="Skill"
            chips={
              <>
                <ChipSlice items={skillSummaryChips} />
                {staleSkillCount > 0 && (
                  <span className="agent-tag is-warn">
                    {t("unavailableItemsCount", staleSkillCount)}
                  </span>
                )}
              </>
            }
            actionLabel={readOnly ? t("viewAction") : t("addSelectAction")}
            onClick={() => onOpenPanel("skill")}
          />
          <CapRow
            icon={<MessageOutlined />}
            label={t("suggestedQuestions")}
            chips={
              nonEmptyQuestions.length > 0 ? (
                <>
                  <span className="agent-tag">
                    {t("questionCountTag", nonEmptyQuestions.length)}
                  </span>
                  <span className="agent-cap-preview" title={nonEmptyQuestions[0]}>
                    {nonEmptyQuestions[0]}
                  </span>
                </>
              ) : null
            }
            actionLabel={readOnly ? t("viewAction") : t("editAction")}
            onClick={() => onOpenPanel("qs")}
          />
          <CapRow
            icon={<DatabaseOutlined />}
            label={t("longTermMemory")}
            chips={
              <>
                {content.memory.mode === "platform_default" ? (
                  <span className="agent-tag">{t("followPlatformShort")}</span>
                ) : content.memory.longTermEnabled ? (
                  <span className="agent-tag is-ok">{t("enable")}</span>
                ) : (
                  <span className="agent-tag">{t(t === zh ? "close" : "notEnabledOption")}</span>
                )}
                {memoryInert && <span className="agent-tag">{t("memoryPlatformOffInert")}</span>}
              </>
            }
            actionLabel={readOnly ? t("viewAction") : t("setupAction")}
            onClick={() => onOpenPanel("memory")}
          />
          <CapRow
            icon={<CodeSandboxOutlined />}
            label={t("sandboxLabel")}
            chips={
              <>
                <span className="agent-tag">
                  {content.sandboxIdleAction === "pause" ? t("idlePauseTag") : t("idleDestroyTag")}
                </span>
                {browserEnabled && <span className="agent-tag">{t("browserTag")}</span>}
                {browserNeedsAttention && (
                  <span className="agent-tag is-warn">{t("needsFixTag")}</span>
                )}
              </>
            }
            actionLabel={readOnly ? t("viewAction") : t("setupAction")}
            onClick={() => onOpenPanel("sandbox")}
          />
        </div>

        <details
          className="admin-card agent-adv-card"
          open={Boolean(harnessError || ptcConflict || clientToolSchemaInvalid) || undefined}
        >
          <summary className="agent-adv-summary">{t("advancedSettings")}</summary>
          <div className="agent-cap-rows">
            <CapRow
              icon={<SettingOutlined />}
              label={t("harnessPrompt")}
              chips={
                <>
                  <span className="agent-tag">
                    {harnessIsCustom ? t("harnessCustomTag") : t("platformDefault")}
                  </span>
                  {harnessError && <span className="agent-tag is-warn">{t("needsFixTag")}</span>}
                </>
              }
              actionLabel={readOnly ? t("viewAction") : t("editAction")}
              onClick={() => onOpenPanel("harness")}
            />
            <CapRow
              icon={<MessageOutlined />}
              label={t("welcomeMessage")}
              chips={
                content.welcomeMessage?.trim() ? (
                  <span className="agent-cap-preview" title={content.welcomeMessage}>
                    {content.welcomeMessage}
                  </span>
                ) : null
              }
              actionLabel={readOnly ? t("viewAction") : t("editAction")}
              onClick={() => onOpenPanel("welcome")}
            />
            <CapRow
              icon={<ToolOutlined />}
              label={t("toolCallingMode")}
              chips={
                <>
                  <span className="agent-tag">
                    {configured?.toolCallingMode === "ptc"
                      ? t("programmaticToolCallingPtc")
                      : t("nativeToolCallingPlain")}
                  </span>
                  {ptcConflict && <span className="agent-tag is-warn">{t("ptcConflictTag")}</span>}
                </>
              }
              actionLabel={readOnly ? t("viewAction") : t("setupAction")}
              onClick={() => onOpenPanel("calling")}
            />
            <CapRow
              icon={<ApiOutlined />}
              label={t("clientTools")}
              chips={
                configured && configured.clientTools.length > 0 ? (
                  <>
                    <span className="agent-tag">
                      {t("clientToolCountTag", configured.clientTools.length)}
                    </span>
                    {clientToolSchemaInvalid && (
                      <span className="agent-tag is-warn">{t("needsFixTag")}</span>
                    )}
                  </>
                ) : null
              }
              actionLabel={readOnly ? t("viewAction") : t("addAction")}
              onClick={() => onOpenPanel("client")}
            />
          </div>
        </details>
      </section>

      {renderDrawer()}

      {skillApi && !readOnly && (
        <InlineSkillUploadModal
          open={skillUploadOpen}
          api={skillApi}
          onClose={() => setSkillUploadOpen(false)}
          onPublished={handleInlineSkillPublished}
        />
      )}
    </>
  );
}
