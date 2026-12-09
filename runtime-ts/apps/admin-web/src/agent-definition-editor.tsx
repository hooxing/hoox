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

const TOOL_GROUP_ORDER = ["文件与命令", "任务与交付", "智能体协作"] as const;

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
  const title = displayName.trim() || "未命名 Agent";
  const summary = description.trim() || "填写简介后将在此展示";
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
    <section className="agent-wb-preview" aria-label="工作台展示预览">
      <div className="agent-wb-header">
        <div className="agent-avatar-box">{avatarText}</div>
        <div className="agent-wb-meta">
          <strong>{title}</strong>
          <span>{summary}</span>
        </div>
      </div>
      <div className="agent-wb-welcome">{welcome ? welcome : "（尚未填写欢迎语）"}</div>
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
  const fieldId = useId();
  const statusId = `${fieldId}-status`;
  const [open, setOpen] = useState(defaultOpen);
  const effective = resolveHarnessPromptForSave(harness);
  const isCustom = effective !== undefined;
  const errorMessage = validateHarnessPromptInput(harness);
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
            <strong>基础运行规则（Harness Prompt）</strong>
            <span className="agent-harness-hint">{HARNESS_SHORT_HINT}</span>
            <Tag color={isCustom ? "processing" : "default"}>{isCustom ? "自定义" : "默认"}</Tag>
          </span>
          <span className="agent-harness-chevron">{open ? "收起 ▴" : "展开编辑 ▾"}</span>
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
            恢复默认
          </Button>
        )}
      </div>
      {open && (
        <div className="agent-harness-body">
          <label className="agent-field" htmlFor={fieldId}>
            <span className="sr-only">基础运行规则（Harness Prompt）</span>
            <Input.TextArea
              id={fieldId}
              aria-label="基础运行规则（Harness Prompt）"
              rows={8}
              value={harness.text}
              disabled={readOnly}
              status={errorMessage ? "error" : ""}
              aria-invalid={Boolean(errorMessage)}
              aria-describedby={statusId}
              placeholder="留空或点击「恢复默认」将使用平台默认 Harness 正文"
              onChange={(event) => onChangeText(event.target.value)}
            />
          </label>
          <div id={statusId} className="agent-harness-footer" role="status">
            <span className="agent-mono">
              {bytes.toLocaleString()} / {AGENT_HARNESS_PROMPT_MAX_BYTES.toLocaleString()} 字节
            </span>
            <span>
              {errorMessage ? (
                <Typography.Text type="danger">{errorMessage}</Typography.Text>
              ) : isCustom ? (
                "保存时将显式固定该 Harness 正文"
              ) : (
                "当前使用平台默认（保存时省略该字段）"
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

function validateClientToolSchemaDraft(raw: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "客户端工具参数 Schema 必须是有效 JSON 对象。";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return "客户端工具参数 Schema 必须是有效 JSON 对象。";
  }
  if (
    "type" in parsed &&
    parsed.type === "object" &&
    "additionalProperties" in parsed &&
    parsed.additionalProperties !== false
  ) {
    return "对象 Schema 必须声明 additionalProperties: false。";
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
            <strong>沙箱浏览器能力</strong>
            {browserEnabled ? (
              <>
                <Tag color="processing">内置 browser Skill</Tag>
                <Tag>沙箱内存 ≥ {Math.round(minMemoryMb / 1024)} GiB</Tag>
              </>
            ) : (
              <Tag>未启用</Tag>
            )}
          </div>
          <div className="agent-muted-text">
            启用后自动挂载内置 <code>browser</code> Skill，允许在隔离沙箱内通过{" "}
            <code>agent-browser</code> 与无界面 Chromium
            打开网页、读取快照、点击填表、截图查图与下载文件。
          </div>
        </div>
        <Switch
          aria-label="启用沙箱浏览器"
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
              <strong>内置 Skill：browser</strong>
              <span className="agent-muted-text">
                自动加入可用技能清单，支持 <code>/browser</code> 显式调用
              </span>
            </div>
            <div className="agent-browser-meta-list">
              <span>临时 Profile 隔离</span>
              <span>单任务 ≤ 15 步</span>
              <span>网页内容视为不可信数据</span>
            </div>
          </div>

          {platformMissingRequired && (
            <Alert
              type="error"
              showIcon
              title="平台运行设置未开启 exec_command 或 skill 工具"
              description="沙箱浏览器依赖 exec_command 执行 agent-browser 并通过 skill 加载内置规范，请先在「运行设置」中开启这两个工具。"
            />
          )}

          {!platformMissingRequired && configuredMissingRequired && (
            <Alert
              type="warning"
              showIcon
              title="启用浏览器能力必须同时勾选 exec_command 和 skill 内置工具"
              description="当前显式工具清单缺少必需内置工具，保存前请先补齐。"
              action={
                !readOnly ? (
                  <Button
                    size="small"
                    type="primary"
                    htmlType="button"
                    onClick={onFixRequiredTools}
                  >
                    一键补齐必需工具
                  </Button>
                ) : undefined
              }
            />
          )}

          {!platformMissingRequired && !configuredMissingRequired && configuredMissingRead && (
            <Alert
              type="info"
              showIcon
              title="建议同时勾选 read 内置工具"
              description="勾选 read 后，Agent 可在浏览器截图落盘后直接查看图片内容。"
              action={
                !readOnly ? (
                  <Button size="small" htmlType="button" onClick={onFixRequiredTools}>
                    顺便勾选 read
                  </Button>
                ) : undefined
              }
            />
          )}

          {sandboxBrowserStatus?.status === "ready" && (
            <Alert
              type="success"
              showIcon
              title="沙箱浏览器模板已就绪"
              description={sandboxBrowserStatus.summary}
            />
          )}

          {sandboxBrowserStatus?.status === "missing_template" && (
            <Alert
              type="warning"
              showIcon
              title="当前生效的沙箱模板未带浏览器，发布前请先配置浏览器版模板"
              description={sandboxBrowserStatus.summary}
              action={
                onOpenSandboxSettings ? (
                  <Button size="small" htmlType="button" onClick={onOpenSandboxSettings}>
                    前往沙箱服务
                  </Button>
                ) : undefined
              }
            />
          )}

          {sandboxBrowserStatus?.status === "unverified" && (
            <Alert
              type="warning"
              showIcon
              title="浏览器沙箱模板尚未通过校验"
              description={sandboxBrowserStatus.summary}
              action={
                onOpenSandboxSettings ? (
                  <Button size="small" htmlType="button" onClick={onOpenSandboxSettings}>
                    前往沙箱服务探测
                  </Button>
                ) : undefined
              }
            />
          )}

          {sandboxBrowserStatus?.status === "unmanaged" && (
            <Alert
              type="info"
              showIcon
              title="当前未发布托管沙箱模板"
              description={sandboxBrowserStatus.summary}
              action={
                onOpenSandboxSettings ? (
                  <Button size="small" htmlType="button" onClick={onOpenSandboxSettings}>
                    配置沙箱服务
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
  const [error, setError] = useState<string>();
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
  const instructionError = validateOperatorInstructionsInput(content.operatorInstructions);
  const instructionsMessage =
    instructionError ?? (submitted && missingInstructions ? "请填写 Agent 指令。" : undefined);
  const harnessError = validateHarnessPromptInput(harness);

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
        if (meta.supportsImages) metaParts.push("图片");
        if (meta.inputPricePerMillion !== undefined) {
          metaParts.push(formatPriceCompact(meta.inputPricePerMillion, meta.currency ?? "USD"));
        }
        optionLabel = `${meta.modelName}（${metaParts.join(" · ")}）`;
      }
      group.items.push({ key, model, label: optionLabel });
    }
    return [...groups.values()];
  }, [pinnedModels, pinnedCatalogByKey]);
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
          {unavailableModel.modelId} · {unavailableModel.providerKey}（不可用）
        </option>
      )}
      {outdatedPinnedModel && (
        <option value={selectedModelKey}>
          {outdatedPinnedModel.modelId} · {outdatedProviderName ?? outdatedPinnedModel.providerKey}
          （当前沿用旧配置）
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
      items: adminRuntimeTools.filter(
        (tool) => tool.group === group && (allowedSet.has(tool.name) || selectedSet.has(tool.name)),
      ),
    })).filter((entry) => entry.items.length > 0);
  }, [builtinToolLimit, configured?.builtinTools]);

  const visibleWebTools = useMemo(() => {
    const allowedSet = new Set(builtinToolLimit);
    const selectedSet = new Set(configured?.builtinTools ?? []);
    return WEB_TOOL_CATALOG.filter(
      (tool) => allowedSet.has(tool.name) || selectedSet.has(tool.name),
    );
  }, [builtinToolLimit, configured?.builtinTools]);

  const builtinCounts = useMemo(
    () =>
      countBuiltinToolAvailability(
        builtinToolLimit,
        configured?.builtinTools,
        webToolsConfiguration,
      ),
    [builtinToolLimit, configured?.builtinTools, webToolsConfiguration],
  );
  const builtinToolsLegend = formatBuiltinToolsLegend(builtinCounts);

  const renderPlatformDefaultWebToolsNotice = () => {
    if (webToolsConfiguration === undefined) return null;
    if (!webToolsConfiguration.enabled) {
      return (
        <Alert
          className="agent-web-tools-alert"
          type="warning"
          showIcon
          title="平台尚未启用网页工具"
          description="当前 Agent 跟随平台默认工具；在平台开启网页工具后将自动获得网页搜索与网页抓取能力，也可切换「显式选择工具」单独预选。"
          action={
            onOpenWebTools ? (
              <Button size="small" type="primary" htmlType="button" onClick={onOpenWebTools}>
                前往配置网页工具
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
            <strong>网页工具</strong>
            <Tag color="success">平台已启用</Tag>
            {webToolsConfiguration.searchProvider === null && <Tag>仅网页抓取</Tag>}
          </div>
          <span>
            当前跟随平台默认：{formatWebToolsActiveSummary(webToolsConfiguration)}
            ；如需为本 Agent 单独开启或关闭，请切换至「显式选择工具」。
          </span>
        </div>
        {onOpenWebTools && (
          <Button size="small" htmlType="button" onClick={onOpenWebTools}>
            配置网页工具
          </Button>
        )}
      </div>
    );
  };

  const describeWebToolTile = (tool: WebToolCatalogItem, allowed: boolean): string => {
    if (!allowed) return "平台已禁用";
    if (webToolsConfiguration === undefined) return tool.description;
    if (!webToolsConfiguration.enabled) return `${tool.description}（平台未启用，可预选）`;
    if (tool.name === "web_search") {
      return webToolsConfiguration.searchProvider === null
        ? "平台未选搜索供应商，暂不生效（可预选）"
        : `${tool.description}当前供应商：${webProviderDisplayName(webToolsConfiguration.searchProvider)}。`;
    }
    return `${tool.description}当前方式：${webFetchModeLabel(webToolsConfiguration.fetchProvider)}。`;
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
            <span className="agent-tool-group-title">网页工具</span>
            {platformDisabled ? (
              <Tag color="warning">平台未启用</Tag>
            ) : webToolsConfiguration?.enabled === true ? (
              <>
                <Tag color="success">平台已启用</Tag>
                {missingSearchProvider ? (
                  <Tag>未选搜索供应商</Tag>
                ) : (
                  <span className="agent-muted-text">
                    {formatWebToolsActiveSummary(webToolsConfiguration)}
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
              配置网页工具 →
            </Button>
          )}
        </div>
        {platformDisabled && (
          <Alert
            className="agent-web-tools-alert"
            type="warning"
            showIcon
            title="平台尚未启用网页工具"
            description="可先为当前 Agent 预选网页工具；在平台开启网页工具前，对话不会装配 web_search 或 web_fetch。"
            action={
              onOpenWebTools ? (
                <Button size="small" type="primary" htmlType="button" onClick={onOpenWebTools}>
                  前往配置网页工具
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
            title="平台尚未选择搜索供应商"
            description={`当前仅「读取网页（web_fetch）」可用（${webFetchModeLabel(webToolsConfiguration.fetchProvider)}）；可预选「搜索网页（web_search）」，配置搜索供应商后生效。`}
            action={
              onOpenWebTools ? (
                <Button size="small" htmlType="button" onClick={onOpenWebTools}>
                  前往配置网页工具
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
      if (unavailableModel) throw new Error("当前固定模型不可用，请重新选择。");
      const suggestedQuestions =
        mode === "config" || mode === "tools" || mode === "create"
          ? questionItems.map((item) => item.text.trim()).filter(Boolean)
          : lines(questionsText);
      if (
        suggestedQuestions.length > 12 ||
        suggestedQuestions.some((item) => utf8ByteLength(item) > 500)
      ) {
        throw new Error("最多填写 12 条建议问题，每条不超过 500 字节。");
      }
      if (unavailableTools.length > 0) throw new Error("请移除平台已禁用的内置工具。");
      if (unavailableExternalTools.length > 0) throw new Error("请移除已不可选的外部工具版本。");
      if (
        content.skillVersions.some(
          (item) =>
            !effectiveSkillOptions.some(
              (option) => option.skillId === item.skillId && option.versions.includes(item.version),
            ),
        )
      ) {
        throw new Error("请重新选择或移除已不可选的 Skill 版本。");
      }
      if (Array.from(versionNotes).length > 2000) throw new Error("版本说明不得超过 2000 字符。");
      if (ptcConflict) throw new Error("客户端工具需要 native 工具调用模式。");
      if (browserPlatformToolsMissing) {
        throw new Error("启用沙箱浏览器能力需要平台运行设置开启 exec_command 和 skill 工具。");
      }
      if (browserConfiguredToolsMissing) {
        throw new Error("启用沙箱浏览器能力时，内置工具必须包含 exec_command 和 skill。");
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
                  throw new Error("客户端工具参数 Schema 必须是有效 JSON 对象。");
                }
                if (
                  typeof inputSchema !== "object" ||
                  inputSchema === null ||
                  Array.isArray(inputSchema)
                ) {
                  throw new Error("客户端工具参数 Schema 必须是有效 JSON 对象。");
                }
                return { ...tool, inputSchema: inputSchema as Record<string, unknown> };
              }),
            };
      const payload = buildContentForSave(content, harness, suggestedQuestions, tools);
      await onSave(payload, versionNotes);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法保存草稿，请重试。");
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
      { label: "显示名称", ok: !missingName, err: false },
      { label: "简介", ok: !missingDescription, err: false },
      {
        label: "Agent 指令",
        ok: !missingInstructions && !instructionError,
        err: Boolean(instructionError),
      },
      ...(harnessError ? [{ label: "基础运行规则（Harness Prompt）", ok: false, err: true }] : []),
    ];
    const readyCount = checks.filter((item) => item.ok).length;
    const allReady = readyCount === checks.length;
    const capabilitySummary = configured
      ? `当前装配：${builtinCounts.effectiveSelected} 项内置工具${builtinCounts.preselectedInactive > 0 ? `（另预选 ${builtinCounts.preselectedInactive} 项未生效）` : ""} · ${configured.externalTools.length} 项外部工具 · ${content.skillVersions.length} 个 Skill${browserEnabled ? " · 沙箱浏览器" : ""}`
      : `当前装配：平台默认工具（${builtinCounts.effectiveLimit} 项${builtinCounts.inactiveLimit > 0 ? `，${builtinCounts.inactiveLimit} 项网页工具未生效` : ""}） · ${content.skillVersions.length} 个 Skill${browserEnabled ? " · 沙箱浏览器" : ""}`;
    return (
      <>
        <form className="agent-create-grid" noValidate onSubmit={(event) => void submit(event)}>
          <div className="agent-col-stack">
            <Card id="create-sec-display" title="01 · 展示信息">
              <div className="agent-fields">
                <label className="agent-field" htmlFor={`${formId}-display-name`}>
                  <span>显示名称（必填）</span>
                  <Input
                    id={`${formId}-display-name`}
                    value={content.displayName}
                    maxLength={200}
                    required
                    placeholder="例如：研发值班排障助手"
                    onChange={(event) => change("displayName", event.target.value)}
                    status={nameError ? "error" : ""}
                    aria-invalid={nameError}
                    aria-describedby={nameError ? `${formId}-display-name-error` : undefined}
                  />
                  {nameError && (
                    <Typography.Text type="danger" id={`${formId}-display-name-error`}>
                      请填写显示名称。
                    </Typography.Text>
                  )}
                </label>
                <label className="agent-field" htmlFor={`${formId}-description`}>
                  <span>简介（必填）</span>
                  <Input.TextArea
                    id={`${formId}-description`}
                    rows={2}
                    value={content.description}
                    maxLength={2048}
                    required
                    placeholder="说明这个 Agent 面向哪类业务与职责边界"
                    onChange={(event) => change("description", event.target.value)}
                    status={descriptionError ? "error" : ""}
                    aria-invalid={descriptionError}
                    aria-describedby={descriptionError ? `${formId}-description-error` : undefined}
                  />
                  {descriptionError && (
                    <Typography.Text type="danger" id={`${formId}-description-error`}>
                      请填写简介。
                    </Typography.Text>
                  )}
                </label>
                <label className="agent-field" htmlFor={`${formId}-welcome`}>
                  <span>欢迎语（可选）</span>
                  <Input.TextArea
                    id={`${formId}-welcome`}
                    rows={2}
                    value={content.welcomeMessage ?? ""}
                    maxLength={2048}
                    placeholder="用户在工作台选中此 Agent 时看到的引导问候"
                    onChange={(event) => change("welcomeMessage", event.target.value)}
                  />
                </label>
                <div className="agent-field">
                  <div className="agent-field-header-row">
                    <span>建议问题（可选，最多 12 条）</span>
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
                      + 添加问题
                    </Button>
                  </div>
                  {questionItems.length === 0 ? (
                    <Typography.Text type="secondary">
                      可添加常见业务问题，供成员在工作台一键发起会话。
                    </Typography.Text>
                  ) : (
                    <div className="agent-question-list">
                      {questionItems.map((item, index) => (
                        <div key={item.id} className="agent-question-row">
                          <Input
                            aria-label={`建议问题 ${index + 1}`}
                            value={item.text}
                            placeholder="输入用户可一键发起的示例问题"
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
                            移除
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
              title="02 · 指令"
              extra={
                <span className="agent-mono agent-muted-text">
                  {instructionBytes.toLocaleString()} /{" "}
                  {AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES.toLocaleString()} 字节
                </span>
              }
            >
              <div className="agent-fields">
                <label className="agent-field" htmlFor={`${formId}-instructions`}>
                  <span>Agent 指令（必填）</span>
                  <Input.TextArea
                    id={`${formId}-instructions`}
                    rows={8}
                    required
                    value={content.operatorInstructions}
                    placeholder="定义角色定位、语言、业务口径与拒答边界。不得包含 {{...}} 或 ${...} 模板变量。"
                    aria-describedby={instructionsHelpId}
                    aria-invalid={Boolean(instructionsMessage)}
                    status={instructionsMessage ? "error" : ""}
                    onChange={(event) => change("operatorInstructions", event.target.value)}
                  />
                  <span id={instructionsHelpId} role="status" className="agent-field-status">
                    {instructionBytes.toLocaleString()} /{" "}
                    {AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES.toLocaleString()} 字节
                    {instructionsMessage
                      ? ` · ${instructionsMessage}`
                      : " · 可在此直接约定语言与业务边界"}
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

            <Card id="create-sec-model" title="03 · 模型与执行">
              <div className="agent-fields">
                <div className="agent-field-grid-2">
                  <label className="agent-field">
                    <span>模型</span>
                    <select
                      value={selectedModelKey}
                      onChange={(event) => selectPinnedModel(event.target.value)}
                    >
                      <option value="platform_default">
                        {defaultModelSummary
                          ? `跟随平台默认（当前：${defaultModelSummary}）`
                          : "跟随平台默认"}
                      </option>
                      {renderPinnedModelOptions()}
                    </select>
                  </label>
                  <label className="agent-field">
                    <span>沙箱空闲策略</span>
                    <select
                      value={content.sandboxIdleAction}
                      onChange={(event) =>
                        change(
                          "sandboxIdleAction",
                          event.target.value === "kill" ? "kill" : "pause",
                        )
                      }
                    >
                      <option value="pause">暂停（保留文件，恢复更快）</option>
                      <option value="kill">销毁（释放资源，下次重新创建）</option>
                    </select>
                  </label>
                </div>
                <div className="agent-field-grid-2">
                  <label className="agent-field">
                    <span>长期记忆</span>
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
                      <option value="platform_default">跟随平台设置</option>
                      <option value="enabled">启用（受平台记忆服务开关约束）</option>
                      <option value="disabled">关闭</option>
                    </select>
                  </label>
                  {defaultModelSummary && (
                    <div className="agent-field">
                      <span>当前平台默认模型</span>
                      <div className="agent-default-summary-box">{defaultModelSummary}</div>
                    </div>
                  )}
                </div>
              </div>
            </Card>

            <Card
              id="create-sec-tools"
              title="04 · 工具与 Skill"
              extra={
                <Tag color="blue">
                  {configured
                    ? `显式选择 · ${builtinCounts.effectiveSelected + configured.externalTools.length + configured.clientTools.length} 项工具${builtinCounts.preselectedInactive > 0 ? `（另预选 ${builtinCounts.preselectedInactive} 项未生效）` : ""}`
                    : `跟随平台默认（${builtinCounts.effectiveLimit} 项内置工具）`}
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
                    <strong>跟随平台运行设置</strong>
                    <span>自动沿用「运行设置」与「网页工具」的平台配置。</span>
                  </button>
                  <button
                    type="button"
                    className={`agent-choice-card${content.tools.mode === "configured" ? " is-selected" : ""}`}
                    onClick={() => switchToolsMode("configured")}
                  >
                    <strong>显式选择工具</strong>
                    <span>
                      以平台启用项为起点，按需裁剪内置工具、网页工具、外部 MCP 工具或客户端工具。
                    </span>
                  </button>
                </div>

                {content.tools.mode === "platform_default" && (
                  <>
                    <div className="agent-default-summary-box">
                      当前跟随平台默认启用{" "}
                      <strong>{builtinCounts.effectiveLimit} 项内置工具</strong>
                      {builtinCounts.inactiveLimit > 0
                        ? `（${builtinCounts.inactiveLimit} 项网页工具当前未生效）`
                        : ""}
                      ；如需单独勾选网页工具、收紧权限或挂载外部 MCP
                      工具，可切换为「显式选择工具」。
                    </div>
                    {renderPlatformDefaultWebToolsNotice()}
                  </>
                )}

                {configured && (
                  <>
                    <fieldset className="agent-tool-section">
                      <legend>{builtinToolsLegend}</legend>
                      {visibleBuiltinGroups.length === 0 && visibleWebTools.length === 0 ? (
                        <Typography.Text type="secondary">平台未启用内置工具。</Typography.Text>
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
                                        <small>{allowed ? tool.description : "平台已禁用"}</small>
                                      </span>
                                    </label>
                                  );
                                })}
                              </div>
                            );
                            if (group === "智能体协作") {
                              return (
                                <details key={group} className="agent-collapsible-block">
                                  <summary>
                                    <span>
                                      {group}（{items.length} 项，已选 {selectedInGroup} 项）
                                    </span>
                                    <span className="agent-muted-text">按需展开勾选 ▾</span>
                                  </summary>
                                  <div className="agent-collapsible-body">{renderTiles()}</div>
                                </details>
                              );
                            }
                            return (
                              <div key={group} className="agent-tool-group">
                                <div className="agent-tool-group-title">{group}</div>
                                {renderTiles()}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </fieldset>

                    <fieldset className="agent-tool-section">
                      <legend>
                        已发布外部工具（MCP，已选 {configured.externalTools.length} 项）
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
                            暂无可选的已发布外部工具；可稍后在「外部工具」页发布 MCP 批次。
                          </Typography.Text>
                        )}
                      </div>
                    </fieldset>

                    <details className="agent-collapsible-block">
                      <summary>
                        <span>高级工具设置：调用模式与客户端工具（SDK 回调）</span>
                        <span className="agent-muted-text">
                          {configured.toolCallingMode === "ptc" ? "程序化调用" : "原生调用"} ·{" "}
                          {configured.clientTools.length} 个客户端工具 ▾
                        </span>
                      </summary>
                      <div className="agent-collapsible-body agent-fields">
                        <label className="agent-field">
                          <span>工具调用模式</span>
                          <select
                            value={configured.toolCallingMode}
                            onChange={(event) =>
                              change("tools", {
                                ...configured,
                                toolCallingMode: event.target.value === "ptc" ? "ptc" : "native",
                              })
                            }
                          >
                            <option value="native">原生工具调用（推荐）</option>
                            <option value="ptc">程序化工具调用（PTC，不与客户端工具共用）</option>
                          </select>
                        </label>
                        {ptcConflict && (
                          <Alert
                            type="error"
                            showIcon
                            title="首版不支持 PTC 模式与客户端工具同时启用，请改用原生工具调用或移除客户端工具。"
                          />
                        )}
                        <div className="agent-field-header-row">
                          <span>客户端工具（最多 64 个）</span>
                          <Button
                            size="small"
                            htmlType="button"
                            disabled={configured.clientTools.length >= 64}
                            onClick={addClientTool}
                          >
                            + 添加客户端工具
                          </Button>
                        </div>
                        {configured.clientTools.map((tool, index) => {
                          const rowId = clientToolRowIds[index] ?? String(index);
                          const schemaError = validateClientToolSchemaDraft(
                            clientToolSchemaDrafts[index] ?? "",
                          );
                          return (
                            <div key={rowId} className="agent-client-tool-card">
                              <div className="agent-client-tool-body">
                                <div className="agent-field-grid-2">
                                  <div className="agent-field">
                                    <span>工具名称</span>
                                    <Input
                                      aria-label="客户端工具名称"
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
                                    <span>等待时限（毫秒，可选）</span>
                                    <Input
                                      aria-label="客户端工具等待时限"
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
                                  <span>描述</span>
                                  <Input
                                    aria-label="客户端工具描述"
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
                                  <span>参数 Schema（JSON）</span>
                                  <Input.TextArea
                                    aria-label="客户端工具参数 Schema"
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
                                    移除客户端工具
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
                    <strong>自带 Skill（最多 64 个）</strong>
                    {skillApi !== undefined && (
                      <Button
                        size="small"
                        type="primary"
                        htmlType="button"
                        onClick={() => setSkillUploadOpen(true)}
                      >
                        + 上传新 Skill
                      </Button>
                    )}
                  </div>
                  <div className="agent-toggle-line">
                    <div>
                      <strong>使用空间已安装 Skill</strong>
                      <div className="agent-muted-text">
                        开启后合并空间已安装的 Skill；同名冲突时以本 Agent 自带版本优先。
                      </div>
                    </div>
                    <Switch
                      aria-label="使用空间已安装 Skill"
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

            <Card id="create-sec-notes" title="05 · 版本说明">
              <div className="agent-fields">
                <div className="agent-field-grid-2">
                  <label className="agent-field" htmlFor={`${formId}-version-notes`}>
                    <span>版本说明（可选，最多 2000 字符）</span>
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
                      placeholder="记录本次配置要点，仅供后台管理，不发送给模型"
                    />
                  </label>
                </div>
                <Typography.Text type="secondary">
                  发布后所有有效 API Key 均可调用此
                  Agent；如需交付给自带用户端（/app），可在详情页或「用户端设置」中一键绑定。
                </Typography.Text>
              </div>
            </Card>

            {error && <Alert type="error" showIcon title={error} />}
          </div>

          <aside className="agent-sticky-aside">
            <Card
              title="创建就绪检查"
              extra={
                <span className="agent-muted-text">
                  {readyCount} / {checks.length} 已就绪
                </span>
              }
            >
              <nav className="agent-create-anchor-nav" aria-label="配置分区跳转">
                <a href="#create-sec-display">01 展示</a>
                <a href="#create-sec-instructions">02 指令</a>
                <a href="#create-sec-model">03 模型</a>
                <a href="#create-sec-tools">04 工具与 Skill</a>
                <a href="#create-sec-notes">05 版本说明</a>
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
                      {item.err ? "需修正" : item.ok ? "已就绪" : "待填写"}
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
                  {allReady ? "保存为第 1 版草稿" : "保存新草稿"}
                </Button>
                <Button block onClick={onCancel} disabled={saving}>
                  取消
                </Button>
                <Typography.Text type="secondary" style={{ fontSize: 12, textAlign: "center" }}>
                  草稿仅对管理员可见，发布后才对工作台与 API 生效。
                </Typography.Text>
              </div>
            </Card>

            <Card title="工作台展示预览">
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
        <aside className="agent-section-rail" aria-label="配置分区导航">
          <a className="agent-rail-link" href="#agent-sec-display">
            <span>
              <span className="agent-rail-num">01</span>展示信息
            </span>
          </a>
          <a className="agent-rail-link" href="#agent-sec-instructions">
            <span>
              <span className="agent-rail-num">02</span>指令
            </span>
          </a>
          <a className="agent-rail-link" href="#agent-sec-model">
            <span>
              <span className="agent-rail-num">03</span>模型
            </span>
          </a>
          <a className="agent-rail-link" href="#agent-sec-runtime">
            <span>
              <span className="agent-rail-num">04</span>执行与记忆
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
                工具与 Skill →
              </button>
            </>
          )}
        </aside>

        <div className="agent-col-stack">
          <Card id="agent-sec-display" title="01 · 展示信息">
            <div className="agent-display-split">
              <div className="agent-fields">
                <label className="agent-field" htmlFor={`${formId}-display-name`}>
                  <span>显示名称（必填）</span>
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
                  {nameError && <Typography.Text type="danger">请填写显示名称。</Typography.Text>}
                </label>
                <label className="agent-field" htmlFor={`${formId}-description`}>
                  <span>简介（必填）</span>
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
                    <Typography.Text type="danger">请填写简介。</Typography.Text>
                  )}
                </label>
                <label className="agent-field" htmlFor={`${formId}-welcome`}>
                  <span>欢迎语</span>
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
                    <span>建议问题（最多 12 条，每条 ≤ 500 字节）</span>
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
                        + 添加问题
                      </Button>
                    )}
                  </div>
                  {questionItems.length === 0 ? (
                    <Typography.Text type="secondary">尚未配置建议问题。</Typography.Text>
                  ) : (
                    <div className="agent-question-list">
                      {questionItems.map((item, index) => (
                        <div key={item.id} className="agent-question-row">
                          <Input
                            aria-label={`建议问题 ${index + 1}`}
                            value={item.text}
                            disabled={readOnly}
                            placeholder="输入终端用户可一键发起的示例问题"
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
                              移除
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

          <Card id="agent-sec-instructions" title="02 · 指令">
            <div className="agent-fields">
              <div className="agent-field">
                <div className="agent-field-header-row">
                  <label htmlFor={`${formId}-instructions`}>
                    <strong>Agent 指令（必填）</strong>
                  </label>
                  <span className="agent-muted-text">可在此直接约定语言、语气与业务边界</span>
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
                        {instructionBytes.toLocaleString()} /{" "}
                        {AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES.toLocaleString()} 字节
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
                        <Typography.Text type="success">校验通过</Typography.Text>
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
            title="03 · 模型"
            extra={<span className="mc-tag mc-tag-brand">所有供应商已启用模型均可发布</span>}
          >
            <div className="agent-fields">
              <label className="agent-field">
                <span className="agent-field-header-row">
                  <span>使用模型</span>
                  <Typography.Text type="secondary">
                    {content.model.mode === "pinned" ? "当前：指定模型" : "当前：跟随平台默认"}
                  </Typography.Text>
                </span>
                <select
                  aria-label="模型"
                  value={selectedModelKey}
                  disabled={readOnly}
                  onChange={(event) => selectPinnedModel(event.target.value)}
                >
                  <option value="platform_default">
                    {defaultModelSummary
                      ? `跟随平台默认（当前：${defaultModelSummary}）`
                      : "跟随平台默认"}
                  </option>
                  {renderPinnedModelOptions()}
                </select>
                <Typography.Text type="secondary">
                  下拉框按供应商分组展示最新配置中的全部已启用模型；数据库内部仍记录不可变快照以保证历史运行可追溯。
                </Typography.Text>
              </label>
              {outdatedPinnedModel && newerModelOption && (
                <Alert
                  type="info"
                  showIcon
                  title={`提示：${outdatedProviderName ?? outdatedPinnedModel.providerKey} 的密钥或模型参数刚刚更新，当前 Agent 仍使用上一份快照。`}
                  action={
                    !readOnly && (
                      <Button size="small" onClick={() => change("model", newerModelOption)}>
                        更新到最新
                      </Button>
                    )
                  }
                />
              )}
              {unavailableModel && (
                <Alert
                  type="warning"
                  showIcon
                  title="当前固定模型已不可用，请重新选择可用模型或切回跟随平台默认。"
                />
              )}
            </div>
          </Card>

          <Card id="agent-sec-runtime" title="04 · 执行与记忆">
            <div className="agent-fields">
              <div className="agent-field">
                <span>Sandbox 空闲策略</span>
                <div className="agent-choice-grid">
                  <button
                    type="button"
                    disabled={readOnly}
                    className={`agent-choice-card${content.sandboxIdleAction === "pause" ? " is-selected" : ""}`}
                    onClick={() => change("sandboxIdleAction", "pause")}
                  >
                    <strong>暂停（pause）</strong>
                    <span>保留沙箱工作区状态，受平台沙箱保留策略约束。</span>
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    className={`agent-choice-card${content.sandboxIdleAction === "kill" ? " is-selected" : ""}`}
                    onClick={() => change("sandboxIdleAction", "kill")}
                  >
                    <strong>销毁（kill）</strong>
                    <span>任务结束后立即释放沙箱，不保留工作区。</span>
                  </button>
                </div>
              </div>

              <div className="agent-field">
                <span>沙箱浏览器</span>
                {browserCapabilitySection}
              </div>

              <div className="agent-field">
                <span>长期记忆</span>
                <div className="agent-choice-grid-3">
                  <button
                    type="button"
                    disabled={readOnly}
                    className={`agent-choice-card${content.memory.mode === "platform_default" ? " is-selected" : ""}`}
                    onClick={() => change("memory", { mode: "platform_default" })}
                  >
                    <strong>跟随平台设置</strong>
                    <span>与「记忆服务」全局开关一致。</span>
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    className={`agent-choice-card${content.memory.mode === "configured" && content.memory.longTermEnabled ? " is-selected" : ""}`}
                    onClick={() => change("memory", { mode: "configured", longTermEnabled: true })}
                  >
                    <strong>启用</strong>
                    <span>受平台记忆配置约束。</span>
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    className={`agent-choice-card${content.memory.mode === "configured" && !content.memory.longTermEnabled ? " is-selected" : ""}`}
                    onClick={() => change("memory", { mode: "configured", longTermEnabled: false })}
                  >
                    <strong>关闭</strong>
                    <span>不读取也不写入长期记忆。</span>
                  </button>
                </div>
              </div>
            </div>
          </Card>

          {error && <Alert type="error" showIcon title={error} />}

          {!readOnly && (
            <section className="agent-save-dock" aria-label="保存新草稿操作栏">
              <div className="agent-save-dock-left">
                <Tag color="processing">
                  {nextRevisionNumber
                    ? `编辑中 · 将保存为第 ${nextRevisionNumber} 版草稿`
                    : "编辑中 · 将保存为新草稿"}
                </Tag>
                <Input
                  aria-label="版本说明（可选，最多 2000 字符）"
                  maxLength={2000}
                  value={versionNotes}
                  onChange={(event) =>
                    updateWorkspace((previous) => ({
                      ...previous,
                      versionNotes: event.target.value,
                    }))
                  }
                  placeholder="版本说明（可选，≤2000 字符，仅供后台管理，不发送给模型）"
                  style={{ maxWidth: 420 }}
                />
              </div>
              <Space>
                <Button onClick={onCancel} disabled={saving}>
                  取消
                </Button>
                <Button type="primary" htmlType="submit" loading={saving} disabled={submitBlocked}>
                  保存新草稿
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
          title="工具配置"
          extra={
            <Tag>
              {content.tools.mode === "platform_default"
                ? "跟随平台设置"
                : builtinCounts.preselectedInactive > 0
                  ? `已生效 ${totalEffectiveTools} 项工具（另预选 ${builtinCounts.preselectedInactive} 项）`
                  : `已选 ${totalEffectiveTools} 项工具`}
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
                <strong>跟随平台运行设置</strong>
                <span>沿用「运行设置」与「网页工具」中的平台配置和调用模式。</span>
              </button>
              <button
                type="button"
                disabled={readOnly}
                className={`agent-choice-card${content.tools.mode === "configured" ? " is-selected" : ""}`}
                onClick={() => switchToolsMode("configured")}
              >
                <strong>显式选择工具</strong>
                <span>
                  在平台内置工具上限内裁剪（含网页工具），并按需勾选外部工具与声明客户端工具。
                </span>
              </button>
            </div>

            {content.tools.mode === "platform_default" && renderPlatformDefaultWebToolsNotice()}

            {configured && (
              <>
                <div className="agent-field">
                  <div className="agent-field-header-row">
                    <span>工具调用模式</span>
                    <span className="agent-muted-text">客户端工具需要原生工具调用模式</span>
                  </div>
                  <div className="agent-choice-grid">
                    <button
                      type="button"
                      disabled={readOnly}
                      className={`agent-choice-card${configured.toolCallingMode === "native" ? " is-selected" : ""}`}
                      onClick={() => change("tools", { ...configured, toolCallingMode: "native" })}
                    >
                      <strong>原生工具调用（native）</strong>
                      <span>兼容内置工具、外部工具与客户端工具。</span>
                    </button>
                    <button
                      type="button"
                      disabled={readOnly}
                      className={`agent-choice-card${configured.toolCallingMode === "ptc" ? " is-selected" : ""}`}
                      onClick={() => change("tools", { ...configured, toolCallingMode: "ptc" })}
                    >
                      <strong>程序化工具调用（ptc）</strong>
                      <span>首版不支持与客户端工具同时启用。</span>
                    </button>
                  </div>
                  {ptcConflict && (
                    <Alert
                      type="error"
                      showIcon
                      title="首版不支持 PTC 模式与客户端工具同时启用，请改用原生工具调用或移除客户端工具。"
                      action={
                        !readOnly ? (
                          <Button
                            size="small"
                            onClick={() =>
                              change("tools", { ...configured, toolCallingMode: "native" })
                            }
                          >
                            切回原生调用
                          </Button>
                        ) : undefined
                      }
                    />
                  )}
                </div>

                <fieldset className="agent-tool-section">
                  <legend>{builtinToolsLegend}</legend>
                  {visibleBuiltinGroups.length === 0 && visibleWebTools.length === 0 ? (
                    <Typography.Text type="secondary">平台未启用内置工具。</Typography.Text>
                  ) : (
                    <div className="agent-tool-groups">
                      {renderWebToolsGroup(readOnly)}
                      {visibleBuiltinGroups.map(({ group, items }) => (
                        <div key={group} className="agent-tool-group">
                          <div className="agent-tool-group-title">{group}</div>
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
                                    <small>{allowed ? tool.description : "平台已禁用"}</small>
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
                  <legend>已发布外部工具（已选 {configured.externalTools.length} 项）</legend>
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
                          <code className="agent-mono agent-muted-text">{tool.toolVersionId}</code>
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
                          <span>已不可选版本：{tool.versionId}（可能已撤销）</span>
                        </span>
                        <Tag color="error">已不可选</Tag>
                      </label>
                    ))}
                    {externalToolOptions.length === 0 && unavailableExternalTools.length === 0 && (
                      <Typography.Text type="secondary">暂无可选的已发布外部工具。</Typography.Text>
                    )}
                  </div>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    HTTP 工具尚不能发布或加入 Agent。管理员可在「外部工具」页预览端点声明或 OpenAPI
                    片段。
                  </Typography.Text>
                </fieldset>

                <fieldset className="agent-tool-section">
                  <div className="agent-field-header-row">
                    <legend style={{ margin: 0 }}>客户端工具（最多 64 个）</legend>
                    {!readOnly && (
                      <Button
                        size="small"
                        htmlType="button"
                        disabled={configured.clientTools.length >= 64}
                        onClick={addClientTool}
                      >
                        + 添加客户端工具
                      </Button>
                    )}
                  </div>
                  {configured.clientTools.length === 0 ? (
                    <Typography.Text type="secondary">暂未声明客户端工具。</Typography.Text>
                  ) : (
                    <div className="agent-client-tool-list">
                      {configured.clientTools.map((tool, index) => {
                        const rowId = clientToolRowIds[index] ?? String(index);
                        const isOpen = expandedClientTools.has(rowId);
                        const schemaError = validateClientToolSchemaDraft(
                          clientToolSchemaDrafts[index] ?? "",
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
                                  {tool.name || "未命名客户端工具"}
                                </strong>
                                <Tag color={schemaError ? "error" : "success"}>
                                  {schemaError ? "Schema 需修正" : "Schema 有效"}
                                </Tag>
                                <span className="agent-muted-text agent-mono">
                                  等待时限：{(tool.waitTimeoutMs ?? 300_000).toLocaleString()} ms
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
                                  {isOpen ? "收起" : "展开"}
                                </Button>
                                {!readOnly && (
                                  <Button
                                    size="small"
                                    danger
                                    type="text"
                                    htmlType="button"
                                    onClick={() => removeClientTool(index)}
                                  >
                                    移除客户端工具
                                  </Button>
                                )}
                              </Space>
                            </div>
                            {isOpen && (
                              <div className="agent-client-tool-body">
                                <div className="agent-field-grid-2">
                                  <div className="agent-field">
                                    <span>工具名称</span>
                                    <Input
                                      aria-label="客户端工具名称"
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
                                    <span>等待时限（毫秒，可选；默认 300000）</span>
                                    <Input
                                      aria-label="客户端工具等待时限"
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
                                  <span>描述</span>
                                  <Input
                                    aria-label="客户端工具描述"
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
                                  <span>参数 Schema（JSON）</span>
                                  <Input.TextArea
                                    aria-label="客户端工具参数 Schema"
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
          title="沙箱浏览器"
          extra={
            <Tag color={browserEnabled ? "success" : "default"}>
              {browserEnabled ? "已启用" : "可选能力"}
            </Tag>
          }
        >
          {browserCapabilitySection}
        </Card>

        <Card
          title="自带 Skill"
          extra={
            <Space size={8}>
              <Tag>已选 {content.skillVersions.length} / 64</Tag>
              {!readOnly && skillApi !== undefined && (
                <Button
                  size="small"
                  type="primary"
                  htmlType="button"
                  onClick={() => setSkillUploadOpen(true)}
                >
                  + 上传新 Skill
                </Button>
              )}
            </Space>
          }
        >
          <div className="agent-fields">
            <div className="agent-toggle-line">
              <div>
                <strong>使用空间已安装 Skill</strong>
                <div className="agent-muted-text">
                  开启后合并空间已安装的 Skill；同名冲突时以本 Agent 自带版本优先。
                </div>
              </div>
              <Switch
                aria-label="使用空间已安装 Skill"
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
          <section className="agent-save-dock" aria-label="保存新草稿操作栏">
            <div className="agent-save-dock-left">
              <Tag color="processing">
                {nextRevisionNumber
                  ? `编辑中 · 将保存为第 ${nextRevisionNumber} 版草稿`
                  : "编辑中 · 将保存为新草稿"}
              </Tag>
              <Input
                aria-label="版本说明（可选，最多 2000 字符）"
                maxLength={2000}
                value={versionNotes}
                onChange={(event) =>
                  updateWorkspace((previous) => ({
                    ...previous,
                    versionNotes: event.target.value,
                  }))
                }
                placeholder="版本说明（可选，≤2000 字符，仅供后台管理，不发送给模型）"
                style={{ maxWidth: 420 }}
              />
            </div>
            <Space>
              <Button onClick={onCancel} disabled={saving}>
                取消
              </Button>
              <Button
                type="primary"
                htmlType="submit"
                loading={saving}
                disabled={submitBlocked || ptcConflict}
              >
                保存新草稿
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
      <Card title="展示信息">
        <div className="agent-fields">
          <label className="agent-field" htmlFor={`${formId}-display-name`}>
            <span>显示名称（必填）</span>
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
                请填写显示名称。
              </Typography.Text>
            )}
          </label>
          <label className="agent-field" htmlFor={`${formId}-description`}>
            <span>简介（必填）</span>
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
                请填写简介。
              </Typography.Text>
            )}
          </label>
          <label className="agent-field" htmlFor={`${formId}-welcome`}>
            <span>欢迎语</span>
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
            <span>建议问题（每行一条）</span>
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
      <Card title="指令与模型">
        <div className="agent-fields">
          <label className="agent-field" htmlFor={`${formId}-instructions`}>
            <span>Agent 指令（必填）</span>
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
              {instructionBytes.toLocaleString()} /{" "}
              {AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES.toLocaleString()} 字节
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
            <span>模型</span>
            <select
              value={selectedModelKey}
              disabled={readOnly}
              onChange={(event) => selectPinnedModel(event.target.value)}
            >
              <option value="platform_default">跟随平台默认</option>
              {renderPinnedModelOptions()}
            </select>
          </label>
          {outdatedPinnedModel && newerModelOption && (
            <Alert
              type="info"
              showIcon
              title={`提示：${outdatedProviderName ?? outdatedPinnedModel.providerKey} 的密钥或模型参数刚刚更新，当前 Agent 仍使用上一份快照。`}
              action={
                !readOnly && (
                  <Button size="small" onClick={() => change("model", newerModelOption)}>
                    更新到最新
                  </Button>
                )
              }
            />
          )}
          <Typography.Text type="secondary">
            可跟随平台默认，或固定到任意已保存供应商的启用模型。固定后不随平台默认模型切换。
          </Typography.Text>
        </div>
      </Card>
      <Card title="工具与 Skill">
        <div className="agent-fields">
          <label className="agent-field">
            <span>工具配置</span>
            <select
              value={content.tools.mode}
              disabled={readOnly}
              onChange={(event) =>
                switchToolsMode(
                  event.target.value === "configured" ? "configured" : "platform_default",
                )
              }
            >
              <option value="platform_default">跟随平台运行设置</option>
              <option value="configured">显式选择工具</option>
            </select>
          </label>
          {content.tools.mode === "platform_default" && renderPlatformDefaultWebToolsNotice()}
          {configured && (
            <>
              <fieldset className="agent-tool-list">
                <legend>内置工具</legend>
                {visibleWebTools.length > 0 && webToolsConfiguration?.enabled === false && (
                  <Alert
                    className="agent-web-tools-alert"
                    type="warning"
                    showIcon
                    title="平台尚未启用网页工具"
                    description="可先为当前 Agent 预选网页工具；在平台开启网页工具前，对话不会装配 web_search 或 web_fetch。"
                    action={
                      onOpenWebTools ? (
                        <Button
                          size="small"
                          type="primary"
                          htmlType="button"
                          onClick={onOpenWebTools}
                        >
                          前往配置网页工具
                        </Button>
                      ) : undefined
                    }
                  />
                )}
                {[
                  ...visibleWebTools,
                  ...adminRuntimeTools.filter(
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
                    {!builtinToolLimit.includes(tool.name) && "（平台已禁用）"}
                  </label>
                ))}
                {builtinToolLimit.length === 0 && unavailableTools.length === 0 && (
                  <Typography.Text type="secondary">平台未启用内置工具。</Typography.Text>
                )}
              </fieldset>
              <label className="agent-field">
                <span>工具调用模式</span>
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
                  <option value="native">原生工具调用</option>
                  <option value="ptc">程序化工具调用</option>
                </select>
              </label>
              <fieldset className="agent-tool-list">
                <legend>客户端工具</legend>
                {configured.clientTools.map((tool, index) => (
                  <div className="agent-fields" key={clientToolRowIds[index]}>
                    <div className="agent-field">
                      <span>工具名称</span>
                      <Input
                        aria-label="客户端工具名称"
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
                      <span>描述</span>
                      <Input
                        aria-label="客户端工具描述"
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
                      <span>参数 Schema（JSON）</span>
                      <Input.TextArea
                        aria-label="客户端工具参数 Schema"
                        rows={4}
                        disabled={readOnly}
                        value={clientToolSchemaDrafts[index] ?? ""}
                        onChange={(event) => updateClientToolSchemaDraft(index, event.target.value)}
                      />
                    </div>
                    <div className="agent-field">
                      <span>等待时限（毫秒，可选；默认 300000）</span>
                      <Input
                        aria-label="客户端工具等待时限"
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
                      移除客户端工具
                    </Button>
                  </div>
                ))}
                <Button
                  htmlType="button"
                  disabled={readOnly || configured.clientTools.length >= 64}
                  onClick={addClientTool}
                >
                  添加客户端工具
                </Button>
                {ptcConflict && (
                  <Typography.Text type="danger">
                    首版不支持 PTC 模式与客户端工具同时启用，请改用原生工具调用。
                  </Typography.Text>
                )}
              </fieldset>
            </>
          )}
          {configured && (
            <fieldset className="agent-tool-list">
              <legend>已发布外部工具</legend>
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
                  已不可选版本：{tool.versionId}（可能已撤销）
                </label>
              ))}
              {externalToolOptions.length === 0 && unavailableExternalTools.length === 0 && (
                <Typography.Text type="secondary">暂无可选的已发布外部工具。</Typography.Text>
              )}
            </fieldset>
          )}
          <Typography.Text type="secondary">
            HTTP 工具尚不能发布或加入 Agent。管理员可在「外部工具」页预览端点声明或 OpenAPI 片段。
          </Typography.Text>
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
            />{" "}
            使用空间已安装 Skill
          </label>
        </div>
      </Card>
      <Card title="执行设置">
        <div className="agent-fields">
          {browserCapabilitySection}
          <label className="agent-field">
            <span>Sandbox 空闲策略</span>
            <select
              value={content.sandboxIdleAction}
              disabled={readOnly}
              onChange={(event) =>
                change("sandboxIdleAction", event.target.value === "kill" ? "kill" : "pause")
              }
            >
              <option value="pause">暂停</option>
              <option value="kill">销毁</option>
            </select>
          </label>
          <label className="agent-field">
            <span>长期记忆</span>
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
              <option value="platform_default">跟随平台设置</option>
              <option value="enabled">启用（受平台设置约束）</option>
              <option value="disabled">关闭</option>
            </select>
          </label>
        </div>
      </Card>
      <Card title="版本说明">
        <label className="agent-field" htmlFor={`${formId}-version-notes`}>
          <span>版本说明（可选，最多 2000 字符）</span>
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
            placeholder="这次改了什么？这个版本有什么特点？"
          />
        </label>
        <Typography.Text type="secondary">
          仅供后台管理，发布后不可修改，不会发送给模型。
        </Typography.Text>
      </Card>
      {error && <Alert type="error" showIcon title={error} />}
      {!readOnly && (
        <Space>
          <Button type="primary" htmlType="submit" loading={saving} disabled={submitBlocked}>
            保存新草稿
          </Button>
          <Button onClick={onCancel} disabled={saving}>
            取消
          </Button>
        </Space>
      )}
    </form>
  );
}
