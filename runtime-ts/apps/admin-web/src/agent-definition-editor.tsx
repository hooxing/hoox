import { Identifier } from "./identifier.js";
import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { localeOf, legacy, type AdminTranslate, zh, useAdminCopy } from "./i18n/copy.js";
import { adminRuntimeTools } from "./runtime-tool-catalog.js";
import {
  type AdminAgentDefinitionList,
  AGENT_HARNESS_PROMPT_MAX_BYTES,
  AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES,
  type AgentPinnedModelReferenceDto,
  type AgentRevisionContentDto,
  type WebToolsConfiguration,
} from "@hoox/protocol";
import { Alert, Button, Card, Input, Space, Switch, Tag, Typography } from "antd";
import { type FormEvent, useId, useMemo, useState } from "react";
import {
  type AgentDraftWorkspace,
  createAgentDraftWorkspace,
  HARNESS_SHORT_HINT,
  type HarnessDraftState,
  resetHarnessDraftState,
  resolveHarnessPromptForSave,
  updateHarnessDraftText,
  utf8ByteLength,
  validateHarnessPromptInput,
  validateOperatorInstructionsInput,
} from "./agent-harness.js";
import { AgentSkillSelector } from "./agent-skill-selector.js";
import type { SkillAdminApiContract } from "./api.js";
import { type InlinePublishedSkill, InlineSkillUploadModal } from "./inline-skill-upload-modal.js";
import {
  formatPriceCompact,
  formatTokenCompact,
  type PinnedModelCatalogEntry,
} from "./model-config-helpers.js";
import type { SkillOptionWithOptionalLabels } from "./skill-version-format.js";
import {
  countBuiltinToolAvailability,
  formatBuiltinToolsLegend,
  formatWebToolsActiveSummary,
  WEB_TOOL_CATALOG,
  type WebToolCatalogItem,
  webFetchModeLabel,
  webProviderDisplayName,
} from "./web-tools-helpers.js";

const lines = (text: string) =>
  text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);

const TOOL_GROUP_ORDER = [
  legacy("filesAndCommands"),
  legacy("tasksAndDelivery"),
  legacy("agentCollaboration"),
] as const;

export function AgentWorkbenchPreview({
  displayName,
  description,
  welcomeMessage,
  suggestedQuestions,
}: {
  readonly displayName: string;
  readonly description: string;
  readonly welcomeMessage?: string | undefined;
  readonly suggestedQuestions?: readonly string[] | undefined;
}) {
  const { t } = useAdminCopy();
  const title = displayName.trim() || t("unnamedAgent");
  const summary = description.trim() || t("previewDescriptionHint");
  const welcome = welcomeMessage?.trim();
  const questions = (suggestedQuestions ?? []).filter((item) => item.trim().length > 0);
  const avatarText = Array.from(title)[0] ?? "A";
  const seenCounts = new Map<string, number>();
  const keyedQuestions = questions.slice(0, 6).map((question) => {
    const count = (seenCounts.get(question) ?? 0) + 1;
    seenCounts.set(question, count);
    return { key: `${question}\u0000${count}`, question };
  });
  return (
    <section className="agent-wb-preview" aria-label={t("workspaceShowPreview")}>
      <div className="agent-wb-header">
        <div className="agent-avatar-box">{avatarText}</div>
        <div className="agent-wb-meta">
          <strong>{title}</strong>
          <span>{summary}</span>
        </div>
      </div>
      <div className="agent-wb-welcome">{welcome ? welcome : t("noWelcomeMessage")}</div>
      {keyedQuestions.length > 0 && (
        <div className="agent-wb-questions">
          {keyedQuestions.map(({ key, question }) => (
            <div key={key} className="agent-wb-question-item">
              <span>{question}</span>
              <span aria-hidden="true">→</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function AgentHarnessPromptEditor({
  harness,
  defaultHarnessPrompt,
  readOnly,
  defaultOpen,
  onChangeText,
  onReset,
}: {
  readonly harness: HarnessDraftState;
  readonly defaultHarnessPrompt: string;
  readonly readOnly: boolean;
  readonly defaultOpen: boolean;
  readonly onChangeText: (nextText: string) => void;
  readonly onReset: () => void;
}) {
  const { t } = useAdminCopy();
  const fieldId = useId();
  const statusId = `${fieldId}-status`;
  const [open, setOpen] = useState(defaultOpen);
  const effective = resolveHarnessPromptForSave(harness);
  const isCustom = effective !== undefined;
  const errorMessage = validateHarnessPromptInput(harness, t);
  const bytes = utf8ByteLength(harness.text);
  const canReset = !readOnly && (isCustom || harness.text !== defaultHarnessPrompt);

  return (
    <div
      className={`agent-harness-box${open ? " is-open" : ""}${errorMessage ? " has-error" : ""}`}
    >
      <div className="agent-harness-summary">
        <button
          type="button"
          className="agent-harness-toggle"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        >
          <span className="agent-harness-title-wrap">
            <strong>{t("harnessPrompt")}</strong>
            <span className="agent-harness-hint">{HARNESS_SHORT_HINT(t)}</span>
            <Tag color={isCustom ? "processing" : "default"}>
              {isCustom ? t("custom") : t("default")}
            </Tag>
          </span>
          <span className="agent-harness-chevron">{open ? t("putItAway") : t("expandEdit")}</span>
        </button>
        {!readOnly && (
          <Button
            size="small"
            htmlType="button"
            disabled={!canReset}
            onClick={() => {
              onReset();
            }}
          >
            {t("restoreDefault")}
          </Button>
        )}
      </div>
      {open && (
        <div className="agent-harness-body">
          <label className="agent-field" htmlFor={fieldId}>
            <span className="sr-only">{t("harnessPrompt")}</span>
            <Input.TextArea
              id={fieldId}
              aria-label={t("harnessPrompt")}
              rows={8}
              value={harness.text}
              disabled={readOnly}
              status={errorMessage ? "error" : ""}
              aria-invalid={Boolean(errorMessage)}
              aria-describedby={statusId}
              placeholder={t("harnessDefaultHint")}
              onChange={(event) => onChangeText(event.target.value)}
            />
          </label>
          <div id={statusId} className="agent-harness-footer" role="status">
            <span className="agent-mono">
              {t(
                "bytes",
                bytes.toLocaleString(localeOf(t)),
                AGENT_HARNESS_PROMPT_MAX_BYTES.toLocaleString(localeOf(t)),
              )}
            </span>
            <span>
              {errorMessage ? (
                <Typography.Text type="danger">{errorMessage}</Typography.Text>
              ) : isCustom ? (
                t("harnessPinned")
              ) : (
                t("harnessPlatformDefault")
              )}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

const initialContent: AgentRevisionContentDto = {
  displayName: "",
  description: "",
  suggestedQuestions: [],
  operatorInstructions: "",
  model: { mode: "platform_default" },
  tools: { mode: "platform_default" },
  skillVersions: [],
  includeTenantSkills: true,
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

function buildContentForSave(
  content: AgentRevisionContentDto,
  harness: HarnessDraftState,
  suggestedQuestions: string[],
  tools: AgentRevisionContentDto["tools"],
): AgentRevisionContentDto {
  const { harnessPrompt: _ignored, ...rest } = content;
  const resolvedHarness = resolveHarnessPromptForSave(harness);
  return {
    ...rest,
    ...(resolvedHarness === undefined ? {} : { harnessPrompt: resolvedHarness }),
    tools,
    suggestedQuestions,
  };
}

export type AgentEditorMode = "full" | "config" | "tools" | "create";

type SandboxBrowserStatus = NonNullable<AdminAgentDefinitionList["sandboxBrowserStatus"]>;

export function sandboxBrowserSummary(status: SandboxBrowserStatus, t: AdminTranslate): string {
  if (t === zh) return status.summary;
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

function AgentBrowserCapabilitySection({
  browserEnabled,
  tools,
  builtinToolLimit,
  sandboxBrowserStatus,
  readOnly,
  onToggle,
  onFixRequiredTools,
  onOpenSandboxSettings,
}: {
  readonly browserEnabled: boolean;
  readonly tools: AgentRevisionContentDto["tools"];
  readonly builtinToolLimit: readonly string[];
  readonly sandboxBrowserStatus?: SandboxBrowserStatus | undefined;
  readonly readOnly: boolean;
  readonly onToggle: (checked: boolean) => void;
  readonly onFixRequiredTools: () => void;
  readonly onOpenSandboxSettings?: (() => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const platformMissingRequired =
    !builtinToolLimit.includes("exec_command") || !builtinToolLimit.includes("skill");
  const configuredMissingRequired =
    tools.mode === "configured" &&
    (!tools.builtinTools.includes("exec_command") || !tools.builtinTools.includes("skill"));
  const configuredMissingRead =
    tools.mode === "configured" &&
    builtinToolLimit.includes("read") &&
    !tools.builtinTools.includes("read");
  const minMemoryMb = sandboxBrowserStatus?.minMemoryMb ?? 2048;

  return (
    <div className={`agent-browser-box${browserEnabled ? " is-enabled" : ""}`}>
      <div className="agent-browser-head">
        <div className="agent-browser-head-copy">
          <div className="agent-browser-title-row">
            <strong>{t("sandboxBrowserCapability")}</strong>
            {browserEnabled ? (
              <>
                <Tag color="processing">{t("builtinBrowserSkill")}</Tag>
                <Tag>{t("sandboxMemoryMin", Math.round(minMemoryMb / 1024))}</Tag>
              </>
            ) : (
              <Tag>{t("notEnabled")}</Tag>
            )}
          </div>
          <div className="agent-muted-text">
            {t("browserEnabledNote1")}
            <code>browser</code>
            {t("browserEnabledNote2", " ")}
            <code>agent-browser</code>
            {t("browserEnabledNote3")}
          </div>
        </div>
        <Switch
          aria-label={t("enableSandboxBrowser")}
          checked={browserEnabled}
          disabled={readOnly}
          onChange={onToggle}
        />
      </div>

      {browserEnabled && (
        <div className="agent-browser-details">
          <div className="agent-browser-skill-chip">
            <div className="agent-browser-skill-chip-main">
              <span className="agent-browser-skill-dot" aria-hidden="true" />
              <strong>{t("builtinSkillBrowser")}</strong>
              <span className="agent-muted-text">
                {t("browserSkillAuto1")}
                <code>/browser</code>
                {t("browserSkillAuto2")}
              </span>
            </div>
            <div className="agent-browser-meta-list">
              <span>{t("browserTempProfile")}</span>
              <span>{t("browserStepLimit")}</span>
              <span>{t("browserUntrustedContent")}</span>
            </div>
          </div>

          {platformMissingRequired && (
            <Alert
              type="error"
              showIcon
              title={t("browserToolsNotEnabledInPlatform")}
              description={t("browserNeedsPlatformTools")}
            />
          )}

          {!platformMissingRequired && configuredMissingRequired && (
            <Alert
              type="warning"
              showIcon
              title={t("browserNeedsBuiltinTools")}
              description={t("explicitToolsMissingRequired")}
              action={
                !readOnly ? (
                  <Button
                    size="small"
                    type="primary"
                    htmlType="button"
                    onClick={onFixRequiredTools}
                  >
                    {t("addRequiredTools")}
                  </Button>
                ) : undefined
              }
            />
          )}

          {!platformMissingRequired && !configuredMissingRequired && configuredMissingRead && (
            <Alert
              type="info"
              showIcon
              title={t("suggestSelectRead")}
              description={t("selectReadReason")}
              action={
                !readOnly ? (
                  <Button size="small" htmlType="button" onClick={onFixRequiredTools}>
                    {t("alsoSelectRead")}
                  </Button>
                ) : undefined
              }
            />
          )}

          {sandboxBrowserStatus?.status === "ready" && (
            <Alert
              type="success"
              showIcon
              title={t("browserTemplateReady")}
              description={sandboxBrowserSummary(sandboxBrowserStatus, t)}
            />
          )}

          {sandboxBrowserStatus?.status === "missing_template" && (
            <Alert
              type="warning"
              showIcon
              title={t("browserTemplateMissing")}
              description={sandboxBrowserSummary(sandboxBrowserStatus, t)}
              action={
                onOpenSandboxSettings ? (
                  <Button size="small" htmlType="button" onClick={onOpenSandboxSettings}>
                    {t("goToSandboxService")}
                  </Button>
                ) : undefined
              }
            />
          )}

          {sandboxBrowserStatus?.status === "unverified" && (
            <Alert
              type="warning"
              showIcon
              title={t("browserTemplateUnverified")}
              description={sandboxBrowserSummary(sandboxBrowserStatus, t)}
              action={
                onOpenSandboxSettings ? (
                  <Button size="small" htmlType="button" onClick={onOpenSandboxSettings}>
                    {t("goToSandboxServiceChecks")}
                  </Button>
                ) : undefined
              }
            />
          )}

          {sandboxBrowserStatus?.status === "unmanaged" && (
            <Alert
              type="info"
              showIcon
              title={t("noManagedTemplatePublished")}
              description={sandboxBrowserSummary(sandboxBrowserStatus, t)}
              action={
                onOpenSandboxSettings ? (
                  <Button size="small" htmlType="button" onClick={onOpenSandboxSettings}>
                    {t("configureSandboxService")}
                  </Button>
                ) : undefined
              }
            />
          )}
        </div>
      )}
    </div>
  );
}

export function AgentDefinitionEditor({
  initial,
  defaultHarnessPrompt = "",
  defaultModelSummary,
  builtinToolLimit,
  sandboxBrowserStatus,
  pinnedModelOptions,
  pinnedModelCatalog,
  webToolsConfiguration,
  onOpenWebTools,
  externalToolOptions = [],
  skillOptions = [],
  skillApi,
  onSkillPublished,
  saving,
  writeDisabled = false,
  mode = "full",
  readOnly = false,
  nextRevisionNumber,
  controlledWorkspace,
  onControlledWorkspaceChange,
  onNavigateTools,
  onOpenSandboxSettings,
  onSave,
  onCancel,
}: {
  readonly initial?: AgentRevisionContentDto;
  readonly defaultHarnessPrompt?: string | undefined;
  readonly defaultModelSummary?: string | undefined;
  readonly builtinToolLimit: readonly string[];
  readonly sandboxBrowserStatus?: SandboxBrowserStatus | undefined;
  readonly pinnedModelOptions: readonly AgentPinnedModelReferenceDto[];
  readonly pinnedModelCatalog?: readonly PinnedModelCatalogEntry[] | undefined;
  readonly webToolsConfiguration?: WebToolsConfiguration | undefined;
  readonly onOpenWebTools?: (() => void) | undefined;
  readonly externalToolOptions?: Readonly<AdminAgentDefinitionList["externalToolOptions"]>;
  readonly skillOptions?: Readonly<AdminAgentDefinitionList["skillOptions"]>;
  readonly skillApi?: SkillAdminApiContract | undefined;
  readonly onSkillPublished?: ((skill: InlinePublishedSkill) => void) | undefined;
  readonly saving: boolean;
  readonly writeDisabled?: boolean | undefined;
  readonly mode?: AgentEditorMode | undefined;
  readonly readOnly?: boolean | undefined;
  readonly nextRevisionNumber?: number | undefined;
  readonly controlledWorkspace?: AgentDraftWorkspace | undefined;
  readonly onControlledWorkspaceChange?: ((next: AgentDraftWorkspace) => void) | undefined;
  readonly onNavigateTools?: (() => void) | undefined;
  readonly onOpenSandboxSettings?: (() => void) | undefined;
  readonly onSave: (content: AgentRevisionContentDto, versionNotes?: string) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const { t } = useAdminCopy();
  const formId = useId();
  const [localWorkspace, setLocalWorkspace] = useState<AgentDraftWorkspace>(() =>
    createAgentDraftWorkspace(initial ?? initialContent, defaultHarnessPrompt),
  );
  const [skillUploadOpen, setSkillUploadOpen] = useState(false);
  const [inlineUploadedSkills, setInlineUploadedSkills] = useState<
    readonly SkillOptionWithOptionalLabels[]
  >([]);
  const workspace = controlledWorkspace ?? localWorkspace;
  const updateWorkspace = (updater: (previous: AgentDraftWorkspace) => AgentDraftWorkspace) => {
    const next = updater(workspace);
    if (onControlledWorkspaceChange) {
      onControlledWorkspaceChange(next);
    } else {
      setLocalWorkspace(next);
    }
  };

  const {
    content,
    harness,
    questionItems,
    questionsText,
    clientToolSchemaDrafts,
    clientToolRowIds,
    versionNotes,
  } = workspace;

  const [expandedClientTools, setExpandedClientTools] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [error, setError] = useAdminNotice();
  const [submitted, setSubmitted] = useState(false);

  const effectiveSkillOptions = useMemo(() => {
    if (inlineUploadedSkills.length === 0) return skillOptions;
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
    return [...merged.values()] as unknown as AdminAgentDefinitionList["skillOptions"];
  }, [inlineUploadedSkills, skillOptions]);

  const missingName = !content.displayName.trim();
  const missingDescription = !content.description.trim();
  const missingInstructions = !content.operatorInstructions.trim();
  const nameError = submitted && missingName;
  const descriptionError = submitted && missingDescription;
  const instructionsHelpId = `${formId}-instructions-status`;
  const instructionBytes = utf8ByteLength(content.operatorInstructions);
  const instructionError = validateOperatorInstructionsInput(content.operatorInstructions, t);
  const instructionsMessage =
    instructionError ??
    (submitted && missingInstructions ? t("agentInstructionsMissing") : undefined);
  const harnessError = validateHarnessPromptInput(harness, t);

  const latestPinnedModelOptions = useMemo(() => {
    const latestRevisionByProvider = new Map<string, number>();
    for (const model of pinnedModelOptions) {
      const current = latestRevisionByProvider.get(model.providerKey);
      if (current === undefined || model.providerRevision > current) {
        latestRevisionByProvider.set(model.providerKey, model.providerRevision);
      }
    }
    return pinnedModelOptions.filter(
      (model) => model.providerRevision === latestRevisionByProvider.get(model.providerKey),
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
  const groupedPinnedModels = useMemo(() => {
    const groups = new Map<
      string,
      {
        readonly providerKey: string;
        readonly label: string;
        readonly items: {
          readonly key: string;
          readonly model: AgentPinnedModelReferenceDto;
          readonly label: string;
        }[];
      }
    >();
    for (const [key, model] of pinnedModels) {
      const meta = pinnedCatalogByKey.get(key);
      const groupLabel = meta?.providerDisplayName ?? model.providerKey;
      let group = groups.get(model.providerKey);
      if (group === undefined) {
        group = { providerKey: model.providerKey, label: groupLabel, items: [] };
        groups.set(model.providerKey, group);
      }
      let optionLabel = `${model.modelId} · ${model.providerKey}`;
      if (meta !== undefined) {
        const metaParts = [formatTokenCompact(meta.contextWindow)];
        if (meta.supportsImages) metaParts.push(t("image"));
        if (meta.inputPricePerMillion !== undefined) {
          metaParts.push(formatPriceCompact(meta.inputPricePerMillion, meta.currency ?? "USD"));
        }
        optionLabel = `${meta.modelName}（${metaParts.join(" · ")}）`;
      }
      group.items.push({ key, model, label: optionLabel });
    }
    return [...groups.values()];
  }, [pinnedModels, pinnedCatalogByKey, t]);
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
    currentPinnedModel !== undefined &&
    !pinnedModels.has(selectedModelKey) &&
    newerModelOption === undefined
      ? currentPinnedModel
      : undefined;
  const selectPinnedModel = (nextValue: string) => {
    if (outdatedPinnedModel && nextValue === selectedModelKey) {
      change("model", outdatedPinnedModel);
      return;
    }
    change("model", pinnedModels.get(nextValue) ?? { mode: "platform_default" });
  };
  const renderPinnedModelOptions = () => (
    <>
      {unavailableModel && (
        <option value={selectedModelKey} disabled>
          {t("modelOptionUnavailable", unavailableModel.modelId, unavailableModel.providerKey)}
        </option>
      )}
      {outdatedPinnedModel && (
        <option value={selectedModelKey}>
          {outdatedPinnedModel.modelId} · {outdatedProviderName ?? outdatedPinnedModel.providerKey}
          {t("usingPreviousConfig")}
        </option>
      )}
      {groupedPinnedModels.map((group) => (
        <optgroup key={group.providerKey} label={group.label}>
          {group.items.map((item) => (
            <option key={item.key} value={item.key}>
              {item.label}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
  const configured = content.tools.mode === "configured" ? content.tools : undefined;
  const unavailableTools =
    configured?.builtinTools.filter((tool) => !builtinToolLimit.includes(tool)) ?? [];
  const unavailableExternalTools =
    configured?.externalTools.filter(
      (tool) => !externalToolOptions.some((option) => option.toolVersionId === tool.versionId),
    ) ?? [];
  const ptcConflict = Boolean(
    configured && configured.toolCallingMode === "ptc" && configured.clientTools.length > 0,
  );
  const browserEnabled = content.browserEnabled === true;
  const browserPlatformToolsMissing =
    browserEnabled &&
    (!builtinToolLimit.includes("exec_command") || !builtinToolLimit.includes("skill"));
  const browserConfiguredToolsMissing =
    browserEnabled &&
    configured !== undefined &&
    (!configured.builtinTools.includes("exec_command") ||
      !configured.builtinTools.includes("skill"));
  const browserPrerequisiteBlocked = browserPlatformToolsMissing || browserConfiguredToolsMissing;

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
    updateWorkspace((previous) => {
      const nextContent: AgentRevisionContentDto = {
        ...previous.content,
        tools: checked ? ensureBrowserBuiltinTools(previous.content.tools) : previous.content.tools,
      };
      if (checked) {
        return { ...previous, content: { ...nextContent, browserEnabled: true } };
      }
      if (initial?.browserEnabled === undefined) {
        const { browserEnabled: _removed, ...withoutBrowser } = nextContent;
        return { ...previous, content: withoutBrowser };
      }
      return { ...previous, content: { ...nextContent, browserEnabled: false } };
    });
  }

  function fixBrowserRequiredTools() {
    updateWorkspace((previous) => ({
      ...previous,
      content: {
        ...previous.content,
        tools: ensureBrowserBuiltinTools(previous.content.tools),
      },
    }));
  }

  const browserCapabilitySection = (
    <AgentBrowserCapabilitySection
      browserEnabled={browserEnabled}
      tools={content.tools}
      builtinToolLimit={builtinToolLimit}
      sandboxBrowserStatus={sandboxBrowserStatus}
      readOnly={readOnly}
      onToggle={toggleBrowserEnabled}
      onFixRequiredTools={fixBrowserRequiredTools}
      onOpenSandboxSettings={onOpenSandboxSettings}
    />
  );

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

  const builtinCounts = useMemo(
    () =>
      countBuiltinToolAvailability(
        builtinToolLimit,
        configured?.builtinTools,
        webToolsConfiguration,
      ),
    [builtinToolLimit, configured?.builtinTools, webToolsConfiguration],
  );
  const builtinToolsLegend = formatBuiltinToolsLegend(builtinCounts, t);

  const renderPlatformDefaultWebToolsNotice = () => {
    if (webToolsConfiguration === undefined) return null;
    if (!webToolsConfiguration.enabled) {
      return (
        <Alert
          className="agent-web-tools-alert"
          type="warning"
          showIcon
          title={t("webToolsNotEnabledOnPlatform")}
          description={t("webToolsFollowPlatformHint")}
          action={
            onOpenWebTools ? (
              <Button size="small" type="primary" htmlType="button" onClick={onOpenWebTools}>
                {t("goToWebToolsSettings")}
              </Button>
            ) : undefined
          }
        />
      );
    }
    return (
      <div className="agent-web-tools-default-bar">
        <div className="agent-web-tools-default-copy">
          <div className="agent-web-tools-head-meta">
            <strong>{t("webTools")}</strong>
            <Tag color="success">{t("enabledOnPlatform")}</Tag>
            {webToolsConfiguration.searchProvider === null && <Tag>{t("webFetchOnly")}</Tag>}
          </div>
          <span>
            {t("webToolsFollowingDefault", formatWebToolsActiveSummary(webToolsConfiguration, t))}
          </span>
        </div>
        {onOpenWebTools && (
          <Button size="small" htmlType="button" onClick={onOpenWebTools}>
            {t("configureWebTools")}
          </Button>
        )}
      </div>
    );
  };

  const describeWebToolTile = (tool: WebToolCatalogItem, allowed: boolean): string => {
    if (!allowed) return t("disabledOnPlatform");
    if (webToolsConfiguration === undefined) return tool.description;
    if (!webToolsConfiguration.enabled) return t("webToolPreselectable", tool.description);
    if (tool.name === "web_search") {
      return webToolsConfiguration.searchProvider === null
        ? t("noSearchProviderPreselectable")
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

  const renderWebToolsGroup = (groupReadOnly: boolean) => {
    if (!configured || visibleWebTools.length === 0) return null;
    const platformDisabled = webToolsConfiguration?.enabled === false;
    const missingSearchProvider =
      webToolsConfiguration?.enabled === true && webToolsConfiguration.searchProvider === null;
    return (
      <div className="agent-tool-group agent-web-tools-group">
        <div className="agent-web-tools-head">
          <div className="agent-web-tools-head-meta">
            <span className="agent-tool-group-title">{t("webTools")}</span>
            {platformDisabled ? (
              <Tag color="warning">{t("notEnabledOnPlatform")}</Tag>
            ) : webToolsConfiguration?.enabled === true ? (
              <>
                <Tag color="success">{t("enabledOnPlatform")}</Tag>
                {missingSearchProvider ? (
                  <Tag>{t("noSearchProviderSelected")}</Tag>
                ) : (
                  <span className="agent-muted-text">
                    {formatWebToolsActiveSummary(webToolsConfiguration, t)}
                  </span>
                )}
              </>
            ) : null}
          </div>
          {!platformDisabled && !missingSearchProvider && onOpenWebTools && (
            <Button
              size="small"
              type="link"
              className="agent-web-tools-link"
              htmlType="button"
              onClick={onOpenWebTools}
            >
              {t("configureWebToolsArrow")}
            </Button>
          )}
        </div>
        {platformDisabled && (
          <Alert
            className="agent-web-tools-alert"
            type="warning"
            showIcon
            title={t("webToolsNotEnabledOnPlatform")}
            description={t("webToolsPreselectHint")}
            action={
              onOpenWebTools ? (
                <Button size="small" type="primary" htmlType="button" onClick={onOpenWebTools}>
                  {t("goToWebToolsSettings")}
                </Button>
              ) : undefined
            }
          />
        )}
        {missingSearchProvider && (
          <Alert
            className="agent-web-tools-alert"
            type="info"
            showIcon
            title={t("platformNoSearchProvider")}
            description={t(
              "onlyFetchAvailable",
              webFetchModeLabel(webToolsConfiguration.fetchProvider, t),
            )}
            action={
              onOpenWebTools ? (
                <Button size="small" htmlType="button" onClick={onOpenWebTools}>
                  {t("goToWebToolsSettings")}
                </Button>
              ) : undefined
            }
          />
        )}
        <div className="agent-tool-tile-grid">
          {visibleWebTools.map((tool) => {
            const checked = configured.builtinTools.includes(tool.name);
            const allowed = builtinToolLimit.includes(tool.name);
            const tileDisabled = groupReadOnly || (!allowed && !checked);
            return (
              <label
                key={tool.name}
                className={`agent-tool-tile${checked ? " is-checked" : ""}${!allowed ? " is-disabled-limit" : ""}${platformDisabled ? " is-web-disabled" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={tileDisabled}
                  onChange={(event) =>
                    change("tools", {
                      ...configured,
                      builtinTools: event.target.checked
                        ? [...configured.builtinTools, tool.name]
                        : configured.builtinTools.filter((name) => name !== tool.name),
                    })
                  }
                />
                <span className="agent-tool-tile-body">
                  <strong>
                    {tool.label} <code className="agent-tool-code">{tool.name}</code>
                  </strong>
                  <small>{describeWebToolTile(tool, allowed)}</small>
                </span>
              </label>
            );
          })}
        </div>
      </div>
    );
  };

  function change<K extends keyof AgentRevisionContentDto>(
    field: K,
    value: AgentRevisionContentDto[K],
  ) {
    updateWorkspace((previous) => ({
      ...previous,
      content: { ...previous.content, [field]: value },
    }));
  }

  function switchToolsMode(nextMode: "platform_default" | "configured") {
    const tools: AgentRevisionContentDto["tools"] =
      nextMode !== "configured"
        ? { mode: "platform_default" }
        : initial?.tools.mode === "configured"
          ? initial.tools
          : {
              mode: "configured",
              // 切到显式选择工具时，默认以平台当前启用的内置工具作为勾选起点，无需从 0 逐个全选。
              builtinTools: [...builtinToolLimit],
              externalTools: [],
              clientTools: [],
              toolCallingMode: "native",
            };
    const definitions = tools.mode === "configured" ? tools.clientTools : [];
    updateWorkspace((previous) => ({
      ...previous,
      content: { ...previous.content, tools },
      clientToolSchemaDrafts: definitions.map((t) => JSON.stringify(t.inputSchema, null, 2)),
      clientToolRowIds: definitions.map(() => crypto.randomUUID()),
    }));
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
    updateWorkspace((previous) => {
      const existing = previous.content.skillVersions.some(
        (item) => item.skillId === published.skillId,
      );
      const nextSkillVersions = existing
        ? previous.content.skillVersions.map((item) =>
            item.skillId === published.skillId
              ? { skillId: published.skillId, version: published.version }
              : item,
          )
        : previous.content.skillVersions.length < 64
          ? [
              ...previous.content.skillVersions,
              { skillId: published.skillId, version: published.version },
            ]
          : previous.content.skillVersions;
      return {
        ...previous,
        content: {
          ...previous.content,
          skillVersions: nextSkillVersions,
        },
      };
    });
    onSkillPublished?.(published);
  }

  function addClientTool() {
    if (!configured || configured.clientTools.length >= 64) return;
    const rowId = crypto.randomUUID();
    const defaultSchema = { type: "object", properties: {}, additionalProperties: false };
    updateWorkspace((previous) => {
      if (previous.content.tools.mode !== "configured") return previous;
      return {
        ...previous,
        content: {
          ...previous.content,
          tools: {
            ...previous.content.tools,
            clientTools: [
              ...previous.content.tools.clientTools,
              {
                name: "",
                description: "",
                inputSchema: defaultSchema,
              },
            ],
          },
        },
        clientToolSchemaDrafts: [
          ...previous.clientToolSchemaDrafts,
          JSON.stringify(defaultSchema, null, 2),
        ],
        clientToolRowIds: [...previous.clientToolRowIds, rowId],
      };
    });
    setExpandedClientTools((previous) => new Set([...previous, rowId]));
  }

  function removeClientTool(index: number) {
    if (!configured) return;
    const removedId = clientToolRowIds[index];
    updateWorkspace((previous) => {
      if (previous.content.tools.mode !== "configured") return previous;
      return {
        ...previous,
        content: {
          ...previous.content,
          tools: {
            ...previous.content.tools,
            clientTools: previous.content.tools.clientTools.filter(
              (_, itemIndex) => itemIndex !== index,
            ),
          },
        },
        clientToolSchemaDrafts: previous.clientToolSchemaDrafts.filter(
          (_, itemIndex) => itemIndex !== index,
        ),
        clientToolRowIds: previous.clientToolRowIds.filter((_, itemIndex) => itemIndex !== index),
      };
    });
    if (removedId) {
      setExpandedClientTools((previous) => {
        const next = new Set(previous);
        next.delete(removedId);
        return next;
      });
    }
  }

  function updateClientToolSchemaDraft(index: number, nextSchemaText: string) {
    updateWorkspace((previous) => ({
      ...previous,
      clientToolSchemaDrafts: previous.clientToolSchemaDrafts.map((schema, schemaIndex) =>
        schemaIndex === index ? nextSchemaText : schema,
      ),
    }));
  }

  function updateQuestionItems(
    updater: (
      current: AgentDraftWorkspace["questionItems"],
    ) => AgentDraftWorkspace["questionItems"],
  ) {
    updateWorkspace((previous) => {
      const nextItems = updater(previous.questionItems);
      return {
        ...previous,
        questionItems: nextItems,
        questionsText: nextItems.map((entry) => entry.text).join("\n"),
      };
    });
  }

  function updateQuestionsText(nextText: string) {
    updateWorkspace((previous) => ({
      ...previous,
      questionsText: nextText,
      questionItems: lines(nextText).map((text) => ({ id: crypto.randomUUID(), text })),
    }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || readOnly || writeDisabled) return;
    setError(undefined);
    setSubmitted(true);
    if (missingName || missingDescription || missingInstructions) return;
    try {
      if (instructionError) throw new Error(instructionError);
      if (harnessError) throw new Error(harnessError);
      if (unavailableModel) throw new Error(t("pinnedModelUnavailable"));
      const suggestedQuestions =
        mode === "config" || mode === "tools" || mode === "create"
          ? questionItems.map((item) => item.text.trim()).filter(Boolean)
          : lines(questionsText);
      if (
        suggestedQuestions.length > 12 ||
        suggestedQuestions.some((item) => utf8ByteLength(item) > 500)
      ) {
        throw new Error(t("suggestionsLimit"));
      }
      if (unavailableTools.length > 0) throw new Error(t("removeDisabledBuiltinTools"));
      if (unavailableExternalTools.length > 0) throw new Error(t("removeUnavailableExternalTools"));
      if (
        content.skillVersions.some(
          (item) =>
            !effectiveSkillOptions.some(
              (option) => option.skillId === item.skillId && option.versions.includes(item.version),
            ),
        )
      ) {
        throw new Error(t("selectOrRemoveSkillVersion"));
      }
      if (Array.from(versionNotes).length > 2000) throw new Error(t("versionNoteTooLong"));
      if (ptcConflict) throw new Error(t("clientToolsNeedNativeCalling"));
      if (browserPlatformToolsMissing) {
        throw new Error(t("browserNeedsPlatformRunSettings"));
      }
      if (browserConfiguredToolsMissing) {
        throw new Error(t("browserNeedsBuiltinToolsSelected"));
      }
      const tools =
        content.tools.mode !== "configured"
          ? content.tools
          : {
              ...content.tools,
              clientTools: content.tools.clientTools.map((tool, index) => {
                let inputSchema: unknown;
                try {
                  inputSchema = JSON.parse(clientToolSchemaDrafts[index] ?? "");
                } catch {
                  throw new Error(t("clientToolSchemaInvalid"));
                }
                if (
                  typeof inputSchema !== "object" ||
                  inputSchema === null ||
                  Array.isArray(inputSchema)
                ) {
                  throw new Error(t("clientToolSchemaInvalid"));
                }
                return { ...tool, inputSchema: inputSchema as Record<string, unknown> };
              }),
            };
      const payload = buildContentForSave(content, harness, suggestedQuestions, tools);
      await onSave(payload, versionNotes);
    } catch (reason) {
      setError(errorNotice(reason, adminNotice("draftSaveError")));
    }
  }

  const submitBlocked = Boolean(
    instructionError || harnessError || ptcConflict || browserPrerequisiteBlocked || writeDisabled,
  );

  const canInlineUploadSkill = skillApi !== undefined && !readOnly;
  const skillUploadModal = canInlineUploadSkill ? (
    <InlineSkillUploadModal
      open={skillUploadOpen}
      api={skillApi}
      onClose={() => setSkillUploadOpen(false)}
      onPublished={handleInlineSkillPublished}
    />
  ) : null;

  if (mode === "create") {
    const checks = [
      { label: t("displayName"), ok: !missingName, err: false },
      { label: t("description"), ok: !missingDescription, err: false },
      {
        label: t("agentInstructions"),
        ok: !missingInstructions && !instructionError,
        err: Boolean(instructionError),
      },
      ...(harnessError ? [{ label: t("harnessPrompt"), ok: false, err: true }] : []),
    ];
    const readyCount = checks.filter((item) => item.ok).length;
    const allReady = readyCount === checks.length;
    const capabilitySummary = configured
      ? t(
          "currentAssembly",
          builtinCounts.effectiveSelected,
          builtinCounts.preselectedInactive > 0
            ? t("unappliedToolSelection", builtinCounts.preselectedInactive)
            : "",
          configured.externalTools.length,
          content.skillVersions.length,
          browserEnabled ? t("browserSuffix") : "",
        )
      : t(
          "currentAssemblyPlatformDefault",
          builtinCounts.effectiveLimit,
          builtinCounts.inactiveLimit > 0 ? t("inactiveWebTools", builtinCounts.inactiveLimit) : "",
          content.skillVersions.length,
          browserEnabled ? t("browserSuffix") : "",
        );
    return (
      <>
        <form className="agent-create-grid" noValidate onSubmit={(event) => void submit(event)}>
          <div className="agent-col-stack">
            <Card id="create-sec-display" title={t("sectionDisplayInfo")}>
              <div className="agent-fields">
                <label className="agent-field" htmlFor={`${formId}-display-name`}>
                  <span>{t("displayNameRequired")}</span>
                  <Input
                    id={`${formId}-display-name`}
                    value={content.displayName}
                    maxLength={200}
                    required
                    placeholder={t("displayNamePlaceholder")}
                    onChange={(event) => change("displayName", event.target.value)}
                    status={nameError ? "error" : ""}
                    aria-invalid={nameError}
                    aria-describedby={nameError ? `${formId}-display-name-error` : undefined}
                  />
                  {nameError && (
                    <Typography.Text type="danger" id={`${formId}-display-name-error`}>
                      {t("displayNameMissing")}
                    </Typography.Text>
                  )}
                </label>
                <label className="agent-field" htmlFor={`${formId}-description`}>
                  <span>{t("descriptionRequired")}</span>
                  <Input.TextArea
                    id={`${formId}-description`}
                    rows={2}
                    value={content.description}
                    maxLength={2048}
                    required
                    placeholder={t("descriptionPlaceholder")}
                    onChange={(event) => change("description", event.target.value)}
                    status={descriptionError ? "error" : ""}
                    aria-invalid={descriptionError}
                    aria-describedby={descriptionError ? `${formId}-description-error` : undefined}
                  />
                  {descriptionError && (
                    <Typography.Text type="danger" id={`${formId}-description-error`}>
                      {t("descriptionMissing")}
                    </Typography.Text>
                  )}
                </label>
                <label className="agent-field" htmlFor={`${formId}-welcome`}>
                  <span>{t("welcomeOptional")}</span>
                  <Input.TextArea
                    id={`${formId}-welcome`}
                    rows={2}
                    value={content.welcomeMessage ?? ""}
                    maxLength={2048}
                    placeholder={t("welcomeHint")}
                    onChange={(event) => change("welcomeMessage", event.target.value)}
                  />
                </label>
                <div className="agent-field">
                  <div className="agent-field-header-row">
                    <span>{t("suggestedQuestionsOptional")}</span>
                    <Button
                      size="small"
                      htmlType="button"
                      disabled={questionItems.length >= 12}
                      onClick={() =>
                        updateQuestionItems((current) => [
                          ...current,
                          { id: crypto.randomUUID(), text: "" },
                        ])
                      }
                    >
                      {t("addQuestion")}
                    </Button>
                  </div>
                  {questionItems.length === 0 ? (
                    <Typography.Text type="secondary">
                      {t("suggestedQuestionsHint")}
                    </Typography.Text>
                  ) : (
                    <div className="agent-question-list">
                      {questionItems.map((item, index) => (
                        <div key={item.id} className="agent-question-row">
                          <Input
                            aria-label={t("suggestedQuestionN", index + 1)}
                            value={item.text}
                            placeholder={t("suggestedQuestionPlaceholder")}
                            onChange={(event) =>
                              updateQuestionItems((current) =>
                                current.map((entry) =>
                                  entry.id === item.id
                                    ? { ...entry, text: event.target.value }
                                    : entry,
                                ),
                              )
                            }
                          />
                          <Button
                            size="small"
                            htmlType="button"
                            onClick={() =>
                              updateQuestionItems((current) =>
                                current.filter((entry) => entry.id !== item.id),
                              )
                            }
                          >
                            {t("remove")}
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </Card>

            <Card
              id="create-sec-instructions"
              title={t("sectionInstructions")}
              extra={
                <span className="agent-mono agent-muted-text">
                  {t(
                    "instructionBytes",
                    instructionBytes.toLocaleString(localeOf(t)),
                    " ",
                    AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES.toLocaleString(localeOf(t)),
                  )}
                </span>
              }
            >
              <div className="agent-fields">
                <label className="agent-field" htmlFor={`${formId}-instructions`}>
                  <span>{t("agentInstructionsLabelRequired")}</span>
                  <Input.TextArea
                    id={`${formId}-instructions`}
                    rows={8}
                    required
                    value={content.operatorInstructions}
                    placeholder={t("agentInstructionsHint")}
                    aria-describedby={instructionsHelpId}
                    aria-invalid={Boolean(instructionsMessage)}
                    status={instructionsMessage ? "error" : ""}
                    onChange={(event) => change("operatorInstructions", event.target.value)}
                  />
                  <span id={instructionsHelpId} role="status" className="agent-field-status">
                    {t(
                      "instructionBytes",
                      instructionBytes.toLocaleString(localeOf(t)),
                      " ",
                      AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES.toLocaleString(localeOf(t)),
                    )}
                    {instructionsMessage
                      ? ` · ${instructionsMessage}`
                      : t("instructionsInlineHint")}
                  </span>
                </label>

                <AgentHarnessPromptEditor
                  harness={harness}
                  defaultHarnessPrompt={defaultHarnessPrompt}
                  readOnly={false}
                  defaultOpen={false}
                  onChangeText={(nextText) =>
                    updateWorkspace((previous) => ({
                      ...previous,
                      harness: updateHarnessDraftText(nextText),
                    }))
                  }
                  onReset={() =>
                    updateWorkspace((previous) => ({
                      ...previous,
                      harness: resetHarnessDraftState(defaultHarnessPrompt),
                    }))
                  }
                />
              </div>
            </Card>

            <Card id="create-sec-model" title={t("sectionModelExecution")}>
              <div className="agent-fields">
                <div className="agent-field-grid-2">
                  <label className="agent-field">
                    <span>{t("model")}</span>
                    <select
                      value={selectedModelKey}
                      onChange={(event) => selectPinnedModel(event.target.value)}
                    >
                      <option value="platform_default">
                        {defaultModelSummary
                          ? t("platformDefaultCurrent", defaultModelSummary)
                          : t("platformDefault")}
                      </option>
                      {renderPinnedModelOptions()}
                    </select>
                  </label>
                  <label className="agent-field">
                    <span>{t("sandboxIdleBehavior")}</span>
                    <select
                      value={content.sandboxIdleAction}
                      onChange={(event) =>
                        change(
                          "sandboxIdleAction",
                          event.target.value === "kill" ? "kill" : "pause",
                        )
                      }
                    >
                      <option value="pause">{t("idlePause")}</option>
                      <option value="kill">{t("idleDestroy")}</option>
                    </select>
                  </label>
                </div>
                <div className="agent-field-grid-2">
                  <label className="agent-field">
                    <span>{t("longTermMemory")}</span>
                    <select
                      value={
                        content.memory.mode === "platform_default"
                          ? "platform_default"
                          : content.memory.longTermEnabled
                            ? "enabled"
                            : "disabled"
                      }
                      onChange={(event) =>
                        change(
                          "memory",
                          event.target.value === "platform_default"
                            ? { mode: "platform_default" }
                            : {
                                mode: "configured",
                                longTermEnabled: event.target.value === "enabled",
                              },
                        )
                      }
                    >
                      <option value="platform_default">{t("followPlatformSetting")}</option>
                      <option value="enabled">{t("memoryEnabled")}</option>
                      <option value="disabled">{t(t === zh ? "close" : "notEnabledOption")}</option>
                    </select>
                  </label>
                  {defaultModelSummary && (
                    <div className="agent-field">
                      <span>{t("currentPlatformDefaultModel")}</span>
                      <div className="agent-default-summary-box">{defaultModelSummary}</div>
                    </div>
                  )}
                </div>
              </div>
            </Card>

            <Card
              id="create-sec-tools"
              title={t("sectionToolsSkills")}
              extra={
                <Tag color="blue">
                  {configured
                    ? t(
                        "toolsExplicitSummary",
                        builtinCounts.effectiveSelected +
                          configured.externalTools.length +
                          configured.clientTools.length,
                        builtinCounts.preselectedInactive > 0
                          ? t("unappliedToolSelection", builtinCounts.preselectedInactive)
                          : "",
                      )
                    : t("toolsFollowDefaultSummary", builtinCounts.effectiveLimit)}
                </Tag>
              }
            >
              <div className="agent-fields">
                <div className="agent-choice-grid">
                  <button
                    type="button"
                    className={`agent-choice-card${content.tools.mode === "platform_default" ? " is-selected" : ""}`}
                    onClick={() => switchToolsMode("platform_default")}
                  >
                    <strong>{t("followRunSettings")}</strong>
                    <span>{t("followRunSettingsHint")}</span>
                  </button>
                  <button
                    type="button"
                    className={`agent-choice-card${content.tools.mode === "configured" ? " is-selected" : ""}`}
                    onClick={() => switchToolsMode("configured")}
                  >
                    <strong>{t("selectToolsExplicitly")}</strong>
                    <span>{t("selectToolsExplicitlyHint")}</span>
                  </button>
                </div>

                {content.tools.mode === "platform_default" && (
                  <>
                    <div className="agent-default-summary-box">
                      {t("followingPlatformEnabled", " ")}
                      <strong>{t("builtinToolCount", builtinCounts.effectiveLimit)}</strong>
                      {builtinCounts.inactiveLimit > 0
                        ? t("webToolsInactive", builtinCounts.inactiveLimit)
                        : ""}
                      {t("followingPlatformHint")}
                    </div>
                    {renderPlatformDefaultWebToolsNotice()}
                  </>
                )}

                {configured && (
                  <>
                    <fieldset className="agent-tool-section">
                      <legend>{builtinToolsLegend}</legend>
                      {visibleBuiltinGroups.length === 0 && visibleWebTools.length === 0 ? (
                        <Typography.Text type="secondary">
                          {t("noBuiltinToolsEnabled")}
                        </Typography.Text>
                      ) : (
                        <div className="agent-tool-groups">
                          {renderWebToolsGroup(false)}
                          {visibleBuiltinGroups.map(({ group, items }) => {
                            const selectedInGroup = items.filter((item) =>
                              configured.builtinTools.includes(item.name),
                            ).length;
                            const renderTiles = () => (
                              <div className="agent-tool-tile-grid">
                                {items.map((tool) => {
                                  const checked = configured.builtinTools.includes(tool.name);
                                  const allowed = builtinToolLimit.includes(tool.name);
                                  const tileDisabled = !allowed && !checked;
                                  return (
                                    <label
                                      key={tool.name}
                                      className={`agent-tool-tile${checked ? " is-checked" : ""}${!allowed ? " is-disabled-limit" : ""}`}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        disabled={tileDisabled}
                                        onChange={(event) =>
                                          change("tools", {
                                            ...configured,
                                            builtinTools: event.target.checked
                                              ? [...configured.builtinTools, tool.name]
                                              : configured.builtinTools.filter(
                                                  (name) => name !== tool.name,
                                                ),
                                          })
                                        }
                                      />
                                      <span className="agent-tool-tile-body">
                                        <strong>
                                          {tool.label}{" "}
                                          <code className="agent-tool-code">{tool.name}</code>
                                        </strong>
                                        <small>
                                          {allowed ? tool.description : t("disabledOnPlatform")}
                                        </small>
                                      </span>
                                    </label>
                                  );
                                })}
                              </div>
                            );
                            if (group === legacy("agentCollaboration")) {
                              return (
                                <details key={group} className="agent-collapsible-block">
                                  <summary>
                                    <span>
                                      {t("toolGroupSummary", group, items.length, selectedInGroup)}
                                    </span>
                                    <span className="agent-muted-text">{t("expandToSelect")}</span>
                                  </summary>
                                  <div className="agent-collapsible-body">{renderTiles()}</div>
                                </details>
                              );
                            }
                            return (
                              <div key={group} className="agent-tool-group">
                                <div className="agent-tool-group-title">
                                  {group === legacy("filesAndCommands")
                                    ? t("filesAndCommands")
                                    : group === legacy("tasksAndDelivery")
                                      ? t("tasksAndDelivery")
                                      : group}
                                </div>
                                {renderTiles()}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </fieldset>

                    <fieldset className="agent-tool-section">
                      <legend>
                        {t("publishedExternalTools", configured.externalTools.length)}
                      </legend>
                      <div className="agent-ext-list">
                        {externalToolOptions.map((tool) => {
                          const selected = configured.externalTools.some(
                            (item) => item.versionId === tool.toolVersionId,
                          );
                          return (
                            <label
                              key={tool.toolVersionId}
                              className={`agent-ext-row${selected ? " is-checked" : ""}`}
                            >
                              <span className="agent-ext-left">
                                <input
                                  type="checkbox"
                                  checked={selected}
                                  onChange={(event) =>
                                    change("tools", {
                                      ...configured,
                                      externalTools: event.target.checked
                                        ? [
                                            ...configured.externalTools,
                                            { kind: tool.source, versionId: tool.toolVersionId },
                                          ]
                                        : configured.externalTools.filter(
                                            (item) => item.versionId !== tool.toolVersionId,
                                          ),
                                    })
                                  }
                                />
                                <span>
                                  <strong>
                                    {tool.modelToolName} · {tool.batchName}
                                  </strong>
                                  {tool.description && (
                                    <span className="agent-ext-desc">{tool.description}</span>
                                  )}
                                </span>
                              </span>
                              <code className="agent-mono agent-muted-text">
                                {tool.toolVersionId}
                              </code>
                            </label>
                          );
                        })}
                        {externalToolOptions.length === 0 && (
                          <Typography.Text type="secondary">
                            {t("noPublishedExternalTools")}
                          </Typography.Text>
                        )}
                      </div>
                    </fieldset>

                    <details className="agent-collapsible-block">
                      <summary>
                        <span>{t("advancedToolSettings")}</span>
                        <span className="agent-muted-text">
                          {configured.toolCallingMode === "ptc"
                            ? t("programmaticCalling")
                            : t("nativeCalling")}
                          {t("clientToolCountSuffix", " ", configured.clientTools.length)}
                        </span>
                      </summary>
                      <div className="agent-collapsible-body agent-fields">
                        <label className="agent-field">
                          <span>{t("toolCallingMode")}</span>
                          <select
                            value={configured.toolCallingMode}
                            onChange={(event) =>
                              change("tools", {
                                ...configured,
                                toolCallingMode: event.target.value === "ptc" ? "ptc" : "native",
                              })
                            }
                          >
                            <option value="native">{t("nativeCallingRecommended")}</option>
                            <option value="ptc">{t("programmaticCallingOption")}</option>
                          </select>
                        </label>
                        {ptcConflict && (
                          <Alert type="error" showIcon title={t("ptcWithClientToolsUnsupported")} />
                        )}
                        <div className="agent-field-header-row">
                          <span>{t("clientToolsLimit")}</span>
                          <Button
                            size="small"
                            htmlType="button"
                            disabled={configured.clientTools.length >= 64}
                            onClick={addClientTool}
                          >
                            {t("addClientTool")}
                          </Button>
                        </div>
                        {configured.clientTools.map((tool, index) => {
                          const rowId = clientToolRowIds[index] ?? String(index);
                          const schemaError = validateClientToolSchemaDraft(
                            clientToolSchemaDrafts[index] ?? "",
                            t,
                          );
                          return (
                            <div key={rowId} className="agent-client-tool-card">
                              <div className="agent-client-tool-body">
                                <div className="agent-field-grid-2">
                                  <div className="agent-field">
                                    <span>{t("toolName")}</span>
                                    <Input
                                      aria-label={t("clientToolName")}
                                      value={tool.name}
                                      maxLength={100}
                                      onChange={(event) =>
                                        change("tools", {
                                          ...configured,
                                          clientTools: configured.clientTools.map(
                                            (item, itemIndex) =>
                                              itemIndex === index
                                                ? { ...item, name: event.target.value }
                                                : item,
                                          ),
                                        })
                                      }
                                    />
                                  </div>
                                  <div className="agent-field">
                                    <span>{t("waitTimeoutMs")}</span>
                                    <Input
                                      aria-label={t("clientToolWaitTimeout")}
                                      type="number"
                                      min={1000}
                                      max={86400000}
                                      value={tool.waitTimeoutMs ?? ""}
                                      onChange={(event) =>
                                        change("tools", {
                                          ...configured,
                                          clientTools: configured.clientTools.map(
                                            (item, itemIndex) =>
                                              itemIndex === index
                                                ? event.target.value === ""
                                                  ? (() => {
                                                      const {
                                                        waitTimeoutMs: _waitTimeoutMs,
                                                        ...rest
                                                      } = item;
                                                      return rest;
                                                    })()
                                                  : {
                                                      ...item,
                                                      waitTimeoutMs: Number(event.target.value),
                                                    }
                                                : item,
                                          ),
                                        })
                                      }
                                    />
                                  </div>
                                </div>
                                <div className="agent-field">
                                  <span>{t("toolDescription")}</span>
                                  <Input
                                    aria-label={t("clientToolDescription")}
                                    value={tool.description}
                                    maxLength={1000}
                                    onChange={(event) =>
                                      change("tools", {
                                        ...configured,
                                        clientTools: configured.clientTools.map(
                                          (item, itemIndex) =>
                                            itemIndex === index
                                              ? { ...item, description: event.target.value }
                                              : item,
                                        ),
                                      })
                                    }
                                  />
                                </div>
                                <div className="agent-field">
                                  <span>{t("parameterSchemaJson")}</span>
                                  <Input.TextArea
                                    aria-label={t("clientToolParameterSchema")}
                                    rows={3}
                                    status={schemaError ? "error" : ""}
                                    value={clientToolSchemaDrafts[index] ?? ""}
                                    onChange={(event) =>
                                      updateClientToolSchemaDraft(index, event.target.value)
                                    }
                                  />
                                  {schemaError && (
                                    <Typography.Text type="danger">{schemaError}</Typography.Text>
                                  )}
                                </div>
                                <div>
                                  <Button
                                    size="small"
                                    danger
                                    type="text"
                                    htmlType="button"
                                    onClick={() => removeClientTool(index)}
                                  >
                                    {t("removeClientTool")}
                                  </Button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </details>
                  </>
                )}

                <div className="agent-skill-create-divider">{browserCapabilitySection}</div>

                <div className="agent-skill-create-divider">
                  <div className="agent-field-header-row">
                    <strong>{t("bundledSkillsLimit")}</strong>
                    {skillApi !== undefined && (
                      <Button
                        size="small"
                        type="primary"
                        htmlType="button"
                        onClick={() => setSkillUploadOpen(true)}
                      >
                        {t("uploadNewSkill")}
                      </Button>
                    )}
                  </div>
                  <div className="agent-toggle-line">
                    <div>
                      <strong>{t("useWorkspaceSkills")}</strong>
                      <div className="agent-muted-text">{t("useWorkspaceSkillsHint")}</div>
                    </div>
                    <Switch
                      aria-label={t("useWorkspaceSkills")}
                      checked={content.includeTenantSkills}
                      onChange={(checked) => change("includeTenantSkills", checked)}
                    />
                  </div>
                  <AgentSkillSelector
                    options={effectiveSkillOptions}
                    value={content.skillVersions}
                    hideLegend
                    allowInlineUpload={canInlineUploadSkill}
                    onChange={(value) => change("skillVersions", value)}
                  />
                </div>
              </div>
            </Card>

            <Card id="create-sec-notes" title={t("sectionVersionNote")}>
              <div className="agent-fields">
                <div className="agent-field-grid-2">
                  <label className="agent-field" htmlFor={`${formId}-version-notes`}>
                    <span>{t("versionNoteOptional")}</span>
                    <Input
                      id={`${formId}-version-notes`}
                      maxLength={2000}
                      value={versionNotes}
                      onChange={(event) =>
                        updateWorkspace((previous) => ({
                          ...previous,
                          versionNotes: event.target.value,
                        }))
                      }
                      placeholder={t("versionNoteHint")}
                    />
                  </label>
                </div>
                <Typography.Text type="secondary">{t("publishHint")}</Typography.Text>
              </div>
            </Card>

            {error && <Alert type="error" showIcon title={error} />}
          </div>

          <aside className="agent-sticky-aside">
            <Card
              title={t("creationReadiness")}
              extra={
                <span className="agent-muted-text">
                  {t("readyCount", readyCount, checks.length)}
                </span>
              }
            >
              <nav className="agent-create-anchor-nav" aria-label={t("jumpToSection")}>
                <a href="#create-sec-display">{t("sectionNavDisplay")}</a>
                <a href="#create-sec-instructions">{t("sectionNavInstructions")}</a>
                <a href="#create-sec-model">{t("sectionNavModel")}</a>
                <a href="#create-sec-tools">{t("sectionNavTools")}</a>
                <a href="#create-sec-notes">{t("sectionNavVersionNote")}</a>
              </nav>
              <ul className="agent-check-list">
                {checks.map((item) => (
                  <li key={item.label} className="agent-check-item">
                    <span className="agent-check-label">
                      <span
                        className={`agent-check-dot ${item.err ? "is-err" : item.ok ? "is-ok" : "is-pend"}`}
                      />
                      <span>{item.label}</span>
                    </span>
                    <span
                      className={`agent-check-status ${item.err ? "is-err" : item.ok ? "is-ok" : "is-pend"}`}
                    >
                      {item.err ? t("needsFixing") : item.ok ? t("ready") : t("toFillIn")}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="agent-default-summary-box" style={{ marginBottom: 12 }}>
                {capabilitySummary}
              </div>
              <div className="agent-create-submit-box">
                <Button
                  type="primary"
                  htmlType="submit"
                  block
                  loading={saving}
                  disabled={submitBlocked}
                >
                  {allReady ? t("saveAsDraftV1") : t("saveNewDraft")}
                </Button>
                <Button block onClick={onCancel} disabled={saving}>
                  {t("cancel")}
                </Button>
                <Typography.Text type="secondary" style={{ fontSize: 12, textAlign: "center" }}>
                  {t("draftVisibilityHint")}
                </Typography.Text>
              </div>
            </Card>

            <Card title={t("workspaceShowPreview")}>
              <AgentWorkbenchPreview
                displayName={content.displayName}
                description={content.description}
                welcomeMessage={content.welcomeMessage}
                suggestedQuestions={questionItems.map((item) => item.text)}
              />
            </Card>
          </aside>
        </form>
        {skillUploadModal}
      </>
    );
  }

  if (mode === "config") {
    const bytePercent = Math.min(
      100,
      Math.round((instructionBytes / AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES) * 100),
    );
    return (
      <form className="agent-config-layout" noValidate onSubmit={(event) => void submit(event)}>
        <aside className="agent-section-rail" aria-label={t("sectionNavLabel")}>
          <a className="agent-rail-link" href="#agent-sec-display">
            <span>
              <span className="agent-rail-num">01</span>
              {t("displayInfo")}
            </span>
          </a>
          <a className="agent-rail-link" href="#agent-sec-instructions">
            <span>
              <span className="agent-rail-num">02</span>
              {t("instructions")}
            </span>
          </a>
          <a className="agent-rail-link" href="#agent-sec-model">
            <span>
              <span className="agent-rail-num">03</span>
              {t("model")}
            </span>
          </a>
          <a className="agent-rail-link" href="#agent-sec-runtime">
            <span>
              <span className="agent-rail-num">04</span>
              {t("executionAndMemory")}
            </span>
          </a>
          {onNavigateTools && (
            <>
              <div className="agent-rail-sep" />
              <button
                type="button"
                className="agent-rail-link agent-rail-jump"
                onClick={onNavigateTools}
              >
                {t("toolsAndSkillsArrow")}
              </button>
            </>
          )}
        </aside>

        <div className="agent-col-stack">
          <Card id="agent-sec-display" title={t("sectionDisplayInfo")}>
            <div className="agent-display-split">
              <div className="agent-fields">
                <label className="agent-field" htmlFor={`${formId}-display-name`}>
                  <span>{t("displayNameRequired")}</span>
                  <Input
                    id={`${formId}-display-name`}
                    value={content.displayName}
                    maxLength={200}
                    required
                    disabled={readOnly}
                    onChange={(event) => change("displayName", event.target.value)}
                    status={nameError ? "error" : ""}
                    aria-invalid={nameError}
                  />
                  {nameError && (
                    <Typography.Text type="danger">{t("displayNameMissing")}</Typography.Text>
                  )}
                </label>
                <label className="agent-field" htmlFor={`${formId}-description`}>
                  <span>{t("descriptionRequired")}</span>
                  <Input.TextArea
                    id={`${formId}-description`}
                    rows={2}
                    value={content.description}
                    maxLength={2048}
                    required
                    disabled={readOnly}
                    onChange={(event) => change("description", event.target.value)}
                    status={descriptionError ? "error" : ""}
                    aria-invalid={descriptionError}
                  />
                  {descriptionError && (
                    <Typography.Text type="danger">{t("descriptionMissing")}</Typography.Text>
                  )}
                </label>
                <label className="agent-field" htmlFor={`${formId}-welcome`}>
                  <span>{t("welcomeMessage")}</span>
                  <Input.TextArea
                    id={`${formId}-welcome`}
                    rows={2}
                    value={content.welcomeMessage ?? ""}
                    maxLength={2048}
                    disabled={readOnly}
                    onChange={(event) => change("welcomeMessage", event.target.value)}
                  />
                </label>
                <div className="agent-field">
                  <div className="agent-field-header-row">
                    <span>{t("suggestedQuestionsLimits")}</span>
                    {!readOnly && (
                      <Button
                        size="small"
                        htmlType="button"
                        disabled={questionItems.length >= 12}
                        onClick={() =>
                          updateQuestionItems((current) => [
                            ...current,
                            { id: crypto.randomUUID(), text: "" },
                          ])
                        }
                      >
                        {t("addQuestion")}
                      </Button>
                    )}
                  </div>
                  {questionItems.length === 0 ? (
                    <Typography.Text type="secondary">{t("noSuggestedQuestions")}</Typography.Text>
                  ) : (
                    <div className="agent-question-list">
                      {questionItems.map((item, index) => (
                        <div key={item.id} className="agent-question-row">
                          <Input
                            aria-label={t("suggestedQuestionN", index + 1)}
                            value={item.text}
                            disabled={readOnly}
                            placeholder={t("suggestedQuestionPlaceholder2")}
                            onChange={(event) =>
                              updateQuestionItems((current) =>
                                current.map((entry) =>
                                  entry.id === item.id
                                    ? { ...entry, text: event.target.value }
                                    : entry,
                                ),
                              )
                            }
                          />
                          {!readOnly && (
                            <Button
                              size="small"
                              htmlType="button"
                              onClick={() =>
                                updateQuestionItems((current) =>
                                  current.filter((entry) => entry.id !== item.id),
                                )
                              }
                            >
                              {t("remove")}
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <AgentWorkbenchPreview
                displayName={content.displayName}
                description={content.description}
                welcomeMessage={content.welcomeMessage}
                suggestedQuestions={questionItems.map((item) => item.text)}
              />
            </div>
          </Card>

          <Card id="agent-sec-instructions" title={t("sectionInstructions")}>
            <div className="agent-fields">
              <div className="agent-field">
                <div className="agent-field-header-row">
                  <label htmlFor={`${formId}-instructions`}>
                    <strong>{t("agentInstructionsLabelRequired")}</strong>
                  </label>
                  <span className="agent-muted-text">{t("instructionsInlineHint2")}</span>
                </div>
                <div className={`agent-prompt-frame${instructionsMessage ? " is-error" : ""}`}>
                  <Input.TextArea
                    id={`${formId}-instructions`}
                    variant="borderless"
                    rows={10}
                    required
                    disabled={readOnly}
                    value={content.operatorInstructions}
                    aria-describedby={instructionsHelpId}
                    aria-invalid={Boolean(instructionsMessage)}
                    onChange={(event) => change("operatorInstructions", event.target.value)}
                  />
                  <div className="agent-prompt-footer" id={instructionsHelpId} role="status">
                    <div className="agent-byte-meter">
                      <span className="agent-mono">
                        {t(
                          "instructionBytes",
                          instructionBytes.toLocaleString(localeOf(t)),
                          " ",
                          AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES.toLocaleString(localeOf(t)),
                        )}
                      </span>
                      <div className="agent-byte-bar" aria-hidden="true">
                        <div
                          className={`agent-byte-fill${instructionBytes > AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES ? " is-over" : ""}`}
                          style={{ width: `${bytePercent}%` }}
                        />
                      </div>
                    </div>
                    <span>
                      {instructionsMessage ? (
                        <Typography.Text type="danger">{instructionsMessage}</Typography.Text>
                      ) : (
                        <Typography.Text type="success">{t("validationPassed")}</Typography.Text>
                      )}
                    </span>
                  </div>
                </div>
              </div>

              <AgentHarnessPromptEditor
                harness={harness}
                defaultHarnessPrompt={defaultHarnessPrompt}
                readOnly={readOnly}
                defaultOpen
                onChangeText={(nextText) =>
                  updateWorkspace((previous) => ({
                    ...previous,
                    harness: updateHarnessDraftText(nextText),
                  }))
                }
                onReset={() =>
                  updateWorkspace((previous) => ({
                    ...previous,
                    harness: resetHarnessDraftState(defaultHarnessPrompt),
                  }))
                }
              />
            </div>
          </Card>

          <Card
            id="agent-sec-model"
            title={t("sectionModel")}
            extra={<span className="mc-tag mc-tag-brand">{t("allEnabledModelsPublishable")}</span>}
          >
            <div className="agent-fields">
              <label className="agent-field">
                <span className="agent-field-header-row">
                  <span>{t("useModel")}</span>
                  <Typography.Text type="secondary">
                    {content.model.mode === "pinned"
                      ? t("currentPinnedModel")
                      : t("currentPlatformDefault")}
                  </Typography.Text>
                </span>
                <select
                  aria-label={t("model")}
                  value={selectedModelKey}
                  disabled={readOnly}
                  onChange={(event) => selectPinnedModel(event.target.value)}
                >
                  <option value="platform_default">
                    {defaultModelSummary
                      ? t("platformDefaultCurrent", defaultModelSummary)
                      : t("platformDefault")}
                  </option>
                  {renderPinnedModelOptions()}
                </select>
                <Typography.Text type="secondary">{t("modelListNote")}</Typography.Text>
              </label>
              {outdatedPinnedModel && newerModelOption && (
                <Alert
                  type="info"
                  showIcon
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
              {unavailableModel && <Alert type="warning" showIcon title={t("pinnedModelGone")} />}
            </div>
          </Card>

          <Card id="agent-sec-runtime" title={t("sectionExecutionMemory")}>
            <div className="agent-fields">
              <div className="agent-field">
                <span>{t("sandboxIdleBehavior2")}</span>
                <div className="agent-choice-grid">
                  <button
                    type="button"
                    disabled={readOnly}
                    className={`agent-choice-card${content.sandboxIdleAction === "pause" ? " is-selected" : ""}`}
                    onClick={() => change("sandboxIdleAction", "pause")}
                  >
                    <strong>{t("idlePauseShort")}</strong>
                    <span>{t("idlePauseHint")}</span>
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    className={`agent-choice-card${content.sandboxIdleAction === "kill" ? " is-selected" : ""}`}
                    onClick={() => change("sandboxIdleAction", "kill")}
                  >
                    <strong>{t("idleDestroyShort")}</strong>
                    <span>{t("idleDestroyHint")}</span>
                  </button>
                </div>
              </div>

              <div className="agent-field">
                <span>{t("sandboxBrowser")}</span>
                {browserCapabilitySection}
              </div>

              <div className="agent-field">
                <span>{t("longTermMemory")}</span>
                <div className="agent-choice-grid-3">
                  <button
                    type="button"
                    disabled={readOnly}
                    className={`agent-choice-card${content.memory.mode === "platform_default" ? " is-selected" : ""}`}
                    onClick={() => change("memory", { mode: "platform_default" })}
                  >
                    <strong>{t("followPlatformSetting")}</strong>
                    <span>{t("memoryMatchesGlobal")}</span>
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    className={`agent-choice-card${content.memory.mode === "configured" && content.memory.longTermEnabled ? " is-selected" : ""}`}
                    onClick={() => change("memory", { mode: "configured", longTermEnabled: true })}
                  >
                    <strong>{t("enable")}</strong>
                    <span>{t("memorySubjectToPlatform")}</span>
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    className={`agent-choice-card${content.memory.mode === "configured" && !content.memory.longTermEnabled ? " is-selected" : ""}`}
                    onClick={() => change("memory", { mode: "configured", longTermEnabled: false })}
                  >
                    <strong>{t(t === zh ? "close" : "notEnabledOption")}</strong>
                    <span>{t("memoryOffHint")}</span>
                  </button>
                </div>
              </div>
            </div>
          </Card>

          {error && <Alert type="error" showIcon title={error} />}

          {!readOnly && (
            <section className="agent-save-dock" aria-label={t("saveNewDraftBar")}>
              <div className="agent-save-dock-left">
                <Tag color="processing">
                  {nextRevisionNumber
                    ? t("editingSaveAsVersion", nextRevisionNumber)
                    : t("editingSaveAsNew")}
                </Tag>
                <Input
                  aria-label={t("versionNoteOptional")}
                  maxLength={2000}
                  value={versionNotes}
                  onChange={(event) =>
                    updateWorkspace((previous) => ({
                      ...previous,
                      versionNotes: event.target.value,
                    }))
                  }
                  placeholder={t("versionNoteInline")}
                  style={{ maxWidth: 420 }}
                />
              </div>
              <Space>
                <Button onClick={onCancel} disabled={saving}>
                  {t("cancel")}
                </Button>
                <Button type="primary" htmlType="submit" loading={saving} disabled={submitBlocked}>
                  {t("saveNewDraft")}
                </Button>
              </Space>
            </section>
          )}
        </div>
      </form>
    );
  }

  if (mode === "tools") {
    const totalEffectiveTools = configured
      ? builtinCounts.effectiveSelected +
        configured.externalTools.length +
        configured.clientTools.length
      : 0;
    return (
      <form className="agent-form" noValidate onSubmit={(event) => void submit(event)}>
        <Card
          title={t("toolConfiguration")}
          extra={
            <Tag>
              {content.tools.mode === "platform_default"
                ? t("followPlatformSetting")
                : builtinCounts.preselectedInactive > 0
                  ? t("toolsInEffect", totalEffectiveTools, builtinCounts.preselectedInactive)
                  : t("toolsSelected", totalEffectiveTools)}
            </Tag>
          }
        >
          <div className="agent-fields">
            <div className="agent-choice-grid">
              <button
                type="button"
                disabled={readOnly}
                className={`agent-choice-card${content.tools.mode === "platform_default" ? " is-selected" : ""}`}
                onClick={() => switchToolsMode("platform_default")}
              >
                <strong>{t("followRunSettings")}</strong>
                <span>{t("followRunSettingsHint2")}</span>
              </button>
              <button
                type="button"
                disabled={readOnly}
                className={`agent-choice-card${content.tools.mode === "configured" ? " is-selected" : ""}`}
                onClick={() => switchToolsMode("configured")}
              >
                <strong>{t("selectToolsExplicitly")}</strong>
                <span>{t("selectToolsExplicitlyHint2")}</span>
              </button>
            </div>

            {content.tools.mode === "platform_default" && renderPlatformDefaultWebToolsNotice()}

            {configured && (
              <>
                <div className="agent-field">
                  <div className="agent-field-header-row">
                    <span>{t("toolCallingMode")}</span>
                    <span className="agent-muted-text">{t("clientToolsNeedNative")}</span>
                  </div>
                  <div className="agent-choice-grid">
                    <button
                      type="button"
                      disabled={readOnly}
                      className={`agent-choice-card${configured.toolCallingMode === "native" ? " is-selected" : ""}`}
                      onClick={() => change("tools", { ...configured, toolCallingMode: "native" })}
                    >
                      <strong>{t("nativeToolCalling")}</strong>
                      <span>{t("nativeCallingCompat")}</span>
                    </button>
                    <button
                      type="button"
                      disabled={readOnly}
                      className={`agent-choice-card${configured.toolCallingMode === "ptc" ? " is-selected" : ""}`}
                      onClick={() => change("tools", { ...configured, toolCallingMode: "ptc" })}
                    >
                      <strong>{t("programmaticToolCallingPtc")}</strong>
                      <span>{t("ptcNoClientTools")}</span>
                    </button>
                  </div>
                  {ptcConflict && (
                    <Alert
                      type="error"
                      showIcon
                      title={t("ptcWithClientToolsUnsupported")}
                      action={
                        !readOnly ? (
                          <Button
                            size="small"
                            onClick={() =>
                              change("tools", { ...configured, toolCallingMode: "native" })
                            }
                          >
                            {t("switchToNative")}
                          </Button>
                        ) : undefined
                      }
                    />
                  )}
                </div>

                <fieldset className="agent-tool-section">
                  <legend>{builtinToolsLegend}</legend>
                  {visibleBuiltinGroups.length === 0 && visibleWebTools.length === 0 ? (
                    <Typography.Text type="secondary">{t("noBuiltinToolsEnabled")}</Typography.Text>
                  ) : (
                    <div className="agent-tool-groups">
                      {renderWebToolsGroup(readOnly)}
                      {visibleBuiltinGroups.map(({ group, items }) => (
                        <div key={group} className="agent-tool-group">
                          <div className="agent-tool-group-title">
                            {group === legacy("filesAndCommands")
                              ? t("filesAndCommands")
                              : group === legacy("tasksAndDelivery")
                                ? t("tasksAndDelivery")
                                : group}
                          </div>
                          <div className="agent-tool-tile-grid">
                            {items.map((tool) => {
                              const checked = configured.builtinTools.includes(tool.name);
                              const allowed = builtinToolLimit.includes(tool.name);
                              const tileDisabled = readOnly || (!allowed && !checked);
                              return (
                                <label
                                  key={tool.name}
                                  className={`agent-tool-tile${checked ? " is-checked" : ""}${!allowed ? " is-disabled-limit" : ""}`}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={tileDisabled}
                                    onChange={(event) =>
                                      change("tools", {
                                        ...configured,
                                        builtinTools: event.target.checked
                                          ? [...configured.builtinTools, tool.name]
                                          : configured.builtinTools.filter(
                                              (name) => name !== tool.name,
                                            ),
                                      })
                                    }
                                  />
                                  <span className="agent-tool-tile-body">
                                    <strong>
                                      {tool.label}{" "}
                                      <code className="agent-tool-code">{tool.name}</code>
                                    </strong>
                                    <small>
                                      {allowed ? tool.description : t("disabledOnPlatform")}
                                    </small>
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </fieldset>

                <fieldset className="agent-tool-section">
                  <legend>
                    {t("publishedExternalToolsSelected", configured.externalTools.length)}
                  </legend>
                  <div className="agent-ext-list">
                    {externalToolOptions.map((tool) => {
                      const selected = configured.externalTools.some(
                        (item) => item.versionId === tool.toolVersionId,
                      );
                      return (
                        <label
                          key={tool.toolVersionId}
                          className={`agent-ext-row${selected ? " is-checked" : ""}`}
                        >
                          <span className="agent-ext-left">
                            <input
                              type="checkbox"
                              checked={selected}
                              disabled={readOnly}
                              onChange={(event) =>
                                change("tools", {
                                  ...configured,
                                  externalTools: event.target.checked
                                    ? [
                                        ...configured.externalTools,
                                        { kind: tool.source, versionId: tool.toolVersionId },
                                      ]
                                    : configured.externalTools.filter(
                                        (item) => item.versionId !== tool.toolVersionId,
                                      ),
                                })
                              }
                            />
                            <span>
                              <strong>
                                {tool.modelToolName} · {tool.batchName}
                              </strong>
                              {tool.description && (
                                <span className="agent-ext-desc">{tool.description}</span>
                              )}
                            </span>
                          </span>
                          <code className="agent-mono agent-muted-text">
                            <Identifier value={tool.toolVersionId} />
                          </code>
                        </label>
                      );
                    })}
                    {unavailableExternalTools.map((tool) => (
                      <label key={tool.versionId} className="agent-ext-row is-revoked">
                        <span className="agent-ext-left">
                          <input
                            type="checkbox"
                            checked
                            disabled={readOnly}
                            onChange={() =>
                              change("tools", {
                                ...configured,
                                externalTools: configured.externalTools.filter(
                                  (selected) => selected.versionId !== tool.versionId,
                                ),
                              })
                            }
                          />
                          <span>{t("unavailableVersionRevoked", tool.versionId)}</span>
                        </span>
                        <Tag color="error">{t("unavailable")}</Tag>
                      </label>
                    ))}
                    {externalToolOptions.length === 0 && unavailableExternalTools.length === 0 && (
                      <Typography.Text type="secondary">
                        {t("noPublishedExternalToolsAvailable")}
                      </Typography.Text>
                    )}
                  </div>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t("httpToolsNotSupported")}
                  </Typography.Text>
                </fieldset>

                <fieldset className="agent-tool-section">
                  <div className="agent-field-header-row">
                    <legend style={{ margin: 0 }}>{t("clientToolsLimit")}</legend>
                    {!readOnly && (
                      <Button
                        size="small"
                        htmlType="button"
                        disabled={configured.clientTools.length >= 64}
                        onClick={addClientTool}
                      >
                        {t("addClientTool")}
                      </Button>
                    )}
                  </div>
                  {configured.clientTools.length === 0 ? (
                    <Typography.Text type="secondary">{t("noClientToolsDeclared")}</Typography.Text>
                  ) : (
                    <div className="agent-client-tool-list">
                      {configured.clientTools.map((tool, index) => {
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
                                  setExpandedClientTools((previous) => {
                                    const next = new Set(previous);
                                    if (next.has(rowId)) next.delete(rowId);
                                    else next.add(rowId);
                                    return next;
                                  })
                                }
                              >
                                <strong className="agent-mono">
                                  {tool.name || t("unnamedClientTool")}
                                </strong>
                                <Tag color={schemaError ? "error" : "success"}>
                                  {schemaError ? t("schemaNeedsFixing") : t("schemaValid")}
                                </Tag>
                                <span className="agent-muted-text agent-mono">
                                  {t("waitTimeoutColon")}
                                  {(tool.waitTimeoutMs ?? 300_000).toLocaleString(localeOf(t))} ms
                                </span>
                              </button>
                              <Space size={6}>
                                <Button
                                  size="small"
                                  htmlType="button"
                                  onClick={() =>
                                    setExpandedClientTools((previous) => {
                                      const next = new Set(previous);
                                      if (next.has(rowId)) next.delete(rowId);
                                      else next.add(rowId);
                                      return next;
                                    })
                                  }
                                >
                                  {isOpen ? t("collapse") : t("expand")}
                                </Button>
                                {!readOnly && (
                                  <Button
                                    size="small"
                                    danger
                                    type="text"
                                    htmlType="button"
                                    onClick={() => removeClientTool(index)}
                                  >
                                    {t("removeClientTool")}
                                  </Button>
                                )}
                              </Space>
                            </div>
                            {isOpen && (
                              <div className="agent-client-tool-body">
                                <div className="agent-field-grid-2">
                                  <div className="agent-field">
                                    <span>{t("toolName")}</span>
                                    <Input
                                      aria-label={t("clientToolName")}
                                      value={tool.name}
                                      maxLength={100}
                                      disabled={readOnly}
                                      onChange={(event) =>
                                        change("tools", {
                                          ...configured,
                                          clientTools: configured.clientTools.map(
                                            (item, itemIndex) =>
                                              itemIndex === index
                                                ? { ...item, name: event.target.value }
                                                : item,
                                          ),
                                        })
                                      }
                                    />
                                  </div>
                                  <div className="agent-field">
                                    <span>{t("waitTimeoutDefault")}</span>
                                    <Input
                                      aria-label={t("clientToolWaitTimeout")}
                                      type="number"
                                      min={1000}
                                      max={86400000}
                                      disabled={readOnly}
                                      value={tool.waitTimeoutMs ?? ""}
                                      onChange={(event) =>
                                        change("tools", {
                                          ...configured,
                                          clientTools: configured.clientTools.map(
                                            (item, itemIndex) =>
                                              itemIndex === index
                                                ? event.target.value === ""
                                                  ? (() => {
                                                      const {
                                                        waitTimeoutMs: _waitTimeoutMs,
                                                        ...rest
                                                      } = item;
                                                      return rest;
                                                    })()
                                                  : {
                                                      ...item,
                                                      waitTimeoutMs: Number(event.target.value),
                                                    }
                                                : item,
                                          ),
                                        })
                                      }
                                    />
                                  </div>
                                </div>
                                <div className="agent-field">
                                  <span>{t("toolDescription")}</span>
                                  <Input
                                    aria-label={t("clientToolDescription")}
                                    value={tool.description}
                                    maxLength={1000}
                                    disabled={readOnly}
                                    onChange={(event) =>
                                      change("tools", {
                                        ...configured,
                                        clientTools: configured.clientTools.map(
                                          (item, itemIndex) =>
                                            itemIndex === index
                                              ? { ...item, description: event.target.value }
                                              : item,
                                        ),
                                      })
                                    }
                                  />
                                </div>
                                <div className="agent-field">
                                  <span>{t("parameterSchemaJson")}</span>
                                  <Input.TextArea
                                    aria-label={t("clientToolParameterSchema")}
                                    rows={4}
                                    disabled={readOnly}
                                    status={schemaError ? "error" : ""}
                                    value={clientToolSchemaDrafts[index] ?? ""}
                                    onChange={(event) =>
                                      updateClientToolSchemaDraft(index, event.target.value)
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
                    </div>
                  )}
                </fieldset>
              </>
            )}
          </div>
        </Card>

        <Card
          title={t("sandboxBrowser")}
          extra={
            <Tag color={browserEnabled ? "success" : "default"}>
              {browserEnabled ? t("enabled") : t("optionalFeatures")}
            </Tag>
          }
        >
          {browserCapabilitySection}
        </Card>

        <Card
          title={t("bundledSkills")}
          extra={
            <Space size={8}>
              <Tag>{t("selectedOf64", content.skillVersions.length)}</Tag>
              {!readOnly && skillApi !== undefined && (
                <Button
                  size="small"
                  type="primary"
                  htmlType="button"
                  onClick={() => setSkillUploadOpen(true)}
                >
                  {t("uploadNewSkill")}
                </Button>
              )}
            </Space>
          }
        >
          <div className="agent-fields">
            <div className="agent-toggle-line">
              <div>
                <strong>{t("useWorkspaceSkills")}</strong>
                <div className="agent-muted-text">{t("useWorkspaceSkillsHint")}</div>
              </div>
              <Switch
                aria-label={t("useWorkspaceSkills")}
                checked={content.includeTenantSkills}
                disabled={readOnly}
                onChange={(checked) => change("includeTenantSkills", checked)}
              />
            </div>
            <AgentSkillSelector
              options={effectiveSkillOptions}
              value={content.skillVersions}
              disabled={readOnly}
              hideLegend
              allowInlineUpload={canInlineUploadSkill}
              onChange={(value) => change("skillVersions", value)}
            />
          </div>
        </Card>
        {skillUploadModal}

        {error && <Alert type="error" showIcon title={error} />}

        {!readOnly && (
          <section className="agent-save-dock" aria-label={t("saveNewDraftBar")}>
            <div className="agent-save-dock-left">
              <Tag color="processing">
                {nextRevisionNumber
                  ? t("editingSaveAsVersion", nextRevisionNumber)
                  : t("editingSaveAsNew")}
              </Tag>
              <Input
                aria-label={t("versionNoteOptional")}
                maxLength={2000}
                value={versionNotes}
                onChange={(event) =>
                  updateWorkspace((previous) => ({
                    ...previous,
                    versionNotes: event.target.value,
                  }))
                }
                placeholder={t("versionNoteInline")}
                style={{ maxWidth: 420 }}
              />
            </div>
            <Space>
              <Button onClick={onCancel} disabled={saving}>
                {t("cancel")}
              </Button>
              <Button
                type="primary"
                htmlType="submit"
                loading={saving}
                disabled={submitBlocked || ptcConflict}
              >
                {t("saveNewDraft")}
              </Button>
            </Space>
          </section>
        )}
      </form>
    );
  }

  // 默认 full 模式：单表单呈现完整字段，供独立编辑器复用与自动化测试验证。
  return (
    <form className="agent-form" noValidate onSubmit={(event) => void submit(event)}>
      <Card title={t("displayInfo")}>
        <div className="agent-fields">
          <label className="agent-field" htmlFor={`${formId}-display-name`}>
            <span>{t("displayNameRequired")}</span>
            <Input
              id={`${formId}-display-name`}
              value={content.displayName}
              maxLength={200}
              required
              disabled={readOnly}
              onChange={(event) => change("displayName", event.target.value)}
              status={nameError ? "error" : ""}
              aria-invalid={nameError}
              aria-describedby={nameError ? `${formId}-display-name-error` : undefined}
            />
            {nameError && (
              <Typography.Text type="danger" id={`${formId}-display-name-error`}>
                {t("displayNameMissing")}
              </Typography.Text>
            )}
          </label>
          <label className="agent-field" htmlFor={`${formId}-description`}>
            <span>{t("descriptionRequired")}</span>
            <Input.TextArea
              id={`${formId}-description`}
              rows={2}
              value={content.description}
              maxLength={2048}
              required
              disabled={readOnly}
              onChange={(event) => change("description", event.target.value)}
              status={descriptionError ? "error" : ""}
              aria-invalid={descriptionError}
              aria-describedby={descriptionError ? `${formId}-description-error` : undefined}
            />
            {descriptionError && (
              <Typography.Text type="danger" id={`${formId}-description-error`}>
                {t("descriptionMissing")}
              </Typography.Text>
            )}
          </label>
          <label className="agent-field" htmlFor={`${formId}-welcome`}>
            <span>{t("welcomeMessage")}</span>
            <Input.TextArea
              id={`${formId}-welcome`}
              rows={2}
              value={content.welcomeMessage ?? ""}
              maxLength={2048}
              disabled={readOnly}
              onChange={(event) => change("welcomeMessage", event.target.value)}
            />
          </label>
          <label className="agent-field" htmlFor={`${formId}-questions`}>
            <span>{t("suggestedQuestionsPerLine")}</span>
            <Input.TextArea
              id={`${formId}-questions`}
              rows={3}
              value={questionsText}
              disabled={readOnly}
              onChange={(event) => updateQuestionsText(event.target.value)}
            />
          </label>
        </div>
      </Card>
      <Card title={t("instructionsAndModel")}>
        <div className="agent-fields">
          <label className="agent-field" htmlFor={`${formId}-instructions`}>
            <span>{t("agentInstructionsLabelRequired")}</span>
            <Input.TextArea
              id={`${formId}-instructions`}
              rows={8}
              required
              disabled={readOnly}
              value={content.operatorInstructions}
              aria-describedby={instructionsHelpId}
              aria-invalid={Boolean(instructionsMessage)}
              status={instructionsMessage ? "error" : ""}
              onChange={(event) => change("operatorInstructions", event.target.value)}
            />
            <span id={instructionsHelpId} role="status">
              {t(
                "instructionBytes",
                instructionBytes.toLocaleString(localeOf(t)),
                " ",
                AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES.toLocaleString(localeOf(t)),
              )}
              {instructionsMessage ? ` · ${instructionsMessage}` : ""}
            </span>
          </label>
          <AgentHarnessPromptEditor
            harness={harness}
            defaultHarnessPrompt={defaultHarnessPrompt}
            readOnly={readOnly}
            defaultOpen
            onChangeText={(nextText) =>
              updateWorkspace((previous) => ({
                ...previous,
                harness: updateHarnessDraftText(nextText),
              }))
            }
            onReset={() =>
              updateWorkspace((previous) => ({
                ...previous,
                harness: resetHarnessDraftState(defaultHarnessPrompt),
              }))
            }
          />
          <label className="agent-field">
            <span>{t("model")}</span>
            <select
              value={selectedModelKey}
              disabled={readOnly}
              onChange={(event) => selectPinnedModel(event.target.value)}
            >
              <option value="platform_default">{t("platformDefault")}</option>
              {renderPinnedModelOptions()}
            </select>
          </label>
          {outdatedPinnedModel && newerModelOption && (
            <Alert
              type="info"
              showIcon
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
          <Typography.Text type="secondary">{t("modelFollowOrPin")}</Typography.Text>
        </div>
      </Card>
      <Card title={t("toolsAndSkills")}>
        <div className="agent-fields">
          <label className="agent-field">
            <span>{t("toolConfiguration")}</span>
            <select
              value={content.tools.mode}
              disabled={readOnly}
              onChange={(event) =>
                switchToolsMode(
                  event.target.value === "configured" ? "configured" : "platform_default",
                )
              }
            >
              <option value="platform_default">{t("followRunSettings")}</option>
              <option value="configured">{t("selectToolsExplicitly")}</option>
            </select>
          </label>
          {content.tools.mode === "platform_default" && renderPlatformDefaultWebToolsNotice()}
          {configured && (
            <>
              <fieldset className="agent-tool-list">
                <legend>{t("builtinTools")}</legend>
                {visibleWebTools.length > 0 && webToolsConfiguration?.enabled === false && (
                  <Alert
                    className="agent-web-tools-alert"
                    type="warning"
                    showIcon
                    title={t("webToolsNotEnabledOnPlatform")}
                    description={t("webToolsPreselectHint")}
                    action={
                      onOpenWebTools ? (
                        <Button
                          size="small"
                          type="primary"
                          htmlType="button"
                          onClick={onOpenWebTools}
                        >
                          {t("goToWebToolsSettings")}
                        </Button>
                      ) : undefined
                    }
                  />
                )}
                {[
                  ...visibleWebTools,
                  ...adminRuntimeTools(t).filter(
                    (tool) =>
                      builtinToolLimit.includes(tool.name) ||
                      configured.builtinTools.includes(tool.name),
                  ),
                ].map((tool) => (
                  <label key={tool.name}>
                    <input
                      type="checkbox"
                      checked={configured.builtinTools.includes(tool.name)}
                      onChange={(event) =>
                        change("tools", {
                          ...configured,
                          builtinTools: event.target.checked
                            ? [...configured.builtinTools, tool.name]
                            : configured.builtinTools.filter((name) => name !== tool.name),
                        })
                      }
                      disabled={
                        readOnly ||
                        (!builtinToolLimit.includes(tool.name) &&
                          !configured.builtinTools.includes(tool.name))
                      }
                    />
                    {tool.label}
                    {!builtinToolLimit.includes(tool.name) && t("disabledOnPlatformParen")}
                  </label>
                ))}
                {builtinToolLimit.length === 0 && unavailableTools.length === 0 && (
                  <Typography.Text type="secondary">{t("noBuiltinToolsEnabled")}</Typography.Text>
                )}
              </fieldset>
              <label className="agent-field">
                <span>{t("toolCallingMode")}</span>
                <select
                  value={configured.toolCallingMode}
                  disabled={readOnly}
                  onChange={(event) =>
                    change("tools", {
                      ...configured,
                      toolCallingMode: event.target.value === "ptc" ? "ptc" : "native",
                    })
                  }
                >
                  <option value="native">{t("nativeToolCallingPlain")}</option>
                  <option value="ptc">{t("programmaticToolCalling")}</option>
                </select>
              </label>
              <fieldset className="agent-tool-list">
                <legend>{t("clientTools")}</legend>
                {configured.clientTools.map((tool, index) => (
                  <div className="agent-fields" key={clientToolRowIds[index]}>
                    <div className="agent-field">
                      <span>{t("toolName")}</span>
                      <Input
                        aria-label={t("clientToolName")}
                        value={tool.name}
                        maxLength={100}
                        disabled={readOnly}
                        onChange={(event) =>
                          change("tools", {
                            ...configured,
                            clientTools: configured.clientTools.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, name: event.target.value } : item,
                            ),
                          })
                        }
                      />
                    </div>
                    <div className="agent-field">
                      <span>{t("toolDescription")}</span>
                      <Input
                        aria-label={t("clientToolDescription")}
                        value={tool.description}
                        maxLength={1000}
                        disabled={readOnly}
                        onChange={(event) =>
                          change("tools", {
                            ...configured,
                            clientTools: configured.clientTools.map((item, itemIndex) =>
                              itemIndex === index
                                ? { ...item, description: event.target.value }
                                : item,
                            ),
                          })
                        }
                      />
                    </div>
                    <div className="agent-field">
                      <span>{t("parameterSchemaJson")}</span>
                      <Input.TextArea
                        aria-label={t("clientToolParameterSchema")}
                        rows={4}
                        disabled={readOnly}
                        value={clientToolSchemaDrafts[index] ?? ""}
                        onChange={(event) => updateClientToolSchemaDraft(index, event.target.value)}
                      />
                    </div>
                    <div className="agent-field">
                      <span>{t("waitTimeoutDefault")}</span>
                      <Input
                        aria-label={t("clientToolWaitTimeout")}
                        type="number"
                        min={1000}
                        max={86400000}
                        disabled={readOnly}
                        value={tool.waitTimeoutMs ?? ""}
                        onChange={(event) =>
                          change("tools", {
                            ...configured,
                            clientTools: configured.clientTools.map((item, itemIndex) =>
                              itemIndex === index
                                ? event.target.value === ""
                                  ? (() => {
                                      const { waitTimeoutMs: _waitTimeoutMs, ...rest } = item;
                                      return rest;
                                    })()
                                  : { ...item, waitTimeoutMs: Number(event.target.value) }
                                : item,
                            ),
                          })
                        }
                      />
                    </div>
                    <Button
                      htmlType="button"
                      disabled={readOnly}
                      onClick={() => removeClientTool(index)}
                    >
                      {t("removeClientTool")}
                    </Button>
                  </div>
                ))}
                <Button
                  htmlType="button"
                  disabled={readOnly || configured.clientTools.length >= 64}
                  onClick={addClientTool}
                >
                  {t("addClientToolPlain")}
                </Button>
                {ptcConflict && (
                  <Typography.Text type="danger">
                    {t("ptcWithClientToolsUnsupported2")}
                  </Typography.Text>
                )}
              </fieldset>
            </>
          )}
          {configured && (
            <fieldset className="agent-tool-list">
              <legend>{t("publishedExternalToolsTitle")}</legend>
              {externalToolOptions.map((tool) => {
                const selected = configured.externalTools.some(
                  (item) => item.versionId === tool.toolVersionId,
                );
                return (
                  <label key={tool.toolVersionId}>
                    <input
                      type="checkbox"
                      checked={selected}
                      disabled={readOnly}
                      onChange={(event) =>
                        change("tools", {
                          ...configured,
                          externalTools: event.target.checked
                            ? [
                                ...configured.externalTools,
                                { kind: tool.source, versionId: tool.toolVersionId },
                              ]
                            : configured.externalTools.filter(
                                (item) => item.versionId !== tool.toolVersionId,
                              ),
                        })
                      }
                    />
                    {tool.modelToolName} · {tool.batchName} · {tool.toolVersionId}
                    {tool.description && (
                      <Typography.Text type="secondary"> — {tool.description}</Typography.Text>
                    )}
                  </label>
                );
              })}
              {unavailableExternalTools.map((tool) => (
                <label key={tool.versionId}>
                  <input
                    type="checkbox"
                    checked
                    disabled={readOnly}
                    onChange={() =>
                      change("tools", {
                        ...configured,
                        externalTools: configured.externalTools.filter(
                          (selected) => selected.versionId !== tool.versionId,
                        ),
                      })
                    }
                  />
                  {t("unavailableVersionRevoked", tool.versionId)}
                </label>
              ))}
              {externalToolOptions.length === 0 && unavailableExternalTools.length === 0 && (
                <Typography.Text type="secondary">
                  {t("noPublishedExternalToolsAvailable")}
                </Typography.Text>
              )}
            </fieldset>
          )}
          <Typography.Text type="secondary">{t("httpToolsNotSupported")}</Typography.Text>
          <AgentSkillSelector
            options={effectiveSkillOptions}
            value={content.skillVersions}
            disabled={readOnly}
            onChange={(value) => change("skillVersions", value)}
          />
          <label>
            <input
              type="checkbox"
              checked={content.includeTenantSkills}
              disabled={readOnly}
              onChange={(event) => change("includeTenantSkills", event.target.checked)}
            />
            {t("useWorkspaceSkillsLabel", " ")}
          </label>
        </div>
      </Card>
      <Card title={t("executionSettings")}>
        <div className="agent-fields">
          {browserCapabilitySection}
          <label className="agent-field">
            <span>{t("sandboxIdleBehavior2")}</span>
            <select
              value={content.sandboxIdleAction}
              disabled={readOnly}
              onChange={(event) =>
                change("sandboxIdleAction", event.target.value === "kill" ? "kill" : "pause")
              }
            >
              <option value="pause">{t("pause")}</option>
              <option value="kill">{t("destroy")}</option>
            </select>
          </label>
          <label className="agent-field">
            <span>{t("longTermMemory")}</span>
            <select
              value={
                content.memory.mode === "platform_default"
                  ? "platform_default"
                  : content.memory.longTermEnabled
                    ? "enabled"
                    : "disabled"
              }
              disabled={readOnly}
              onChange={(event) =>
                change(
                  "memory",
                  event.target.value === "platform_default"
                    ? { mode: "platform_default" }
                    : { mode: "configured", longTermEnabled: event.target.value === "enabled" },
                )
              }
            >
              <option value="platform_default">{t("followPlatformSetting")}</option>
              <option value="enabled">{t("enabledSubjectToPlatform")}</option>
              <option value="disabled">{t(t === zh ? "close" : "notEnabledOption")}</option>
            </select>
          </label>
        </div>
      </Card>
      <Card title={t("versionNote")}>
        <label className="agent-field" htmlFor={`${formId}-version-notes`}>
          <span>{t("versionNoteOptional")}</span>
          <Input.TextArea
            id={`${formId}-version-notes`}
            rows={4}
            maxLength={2000}
            showCount
            disabled={readOnly}
            value={versionNotes}
            onChange={(event) =>
              updateWorkspace((previous) => ({ ...previous, versionNotes: event.target.value }))
            }
            placeholder={t("versionNotePlaceholder")}
          />
        </label>
        <Typography.Text type="secondary">{t("versionNoteImmutable")}</Typography.Text>
      </Card>
      {error && <Alert type="error" showIcon title={error} />}
      {!readOnly && (
        <Space>
          <Button type="primary" htmlType="submit" loading={saving} disabled={submitBlocked}>
            {t("saveNewDraft")}
          </Button>
          <Button onClick={onCancel} disabled={saving}>
            {t("cancel")}
          </Button>
        </Space>
      )}
    </form>
  );
}
