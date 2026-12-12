import {
  AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES,
  type AdminAgentDefinitionList,
  type AgentRevisionContentDto,
  type WebToolsConfiguration,
} from "@hoox/protocol";
import { Button, Card, Tag } from "antd";
import type { ReactNode } from "react";
import { utf8ByteLength } from "./agent-harness.js";
import { localeOf, useAdminCopy } from "./i18n/copy.js";
import { adminRuntimeTools } from "./runtime-tool-catalog.js";
import { resolveSkillOptionVersionLabel } from "./skill-version-format.js";
import { isWebToolPlatformEffective, WEB_TOOL_CATALOG } from "./web-tools-helpers.js";

function SummaryRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="agent-summary-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function AgentConfigurationSummary({
  content,
  toolsOnly,
  availabilityKnown,
  modelLabel,
  builtinToolLimit,
  webToolsConfiguration,
  externalToolOptions,
  skillOptions,
  effects,
  versions,
  onNavigateTools,
}: {
  readonly content: AgentRevisionContentDto;
  readonly toolsOnly: boolean;
  readonly availabilityKnown: boolean;
  readonly modelLabel: string;
  readonly builtinToolLimit: readonly string[];
  readonly webToolsConfiguration: WebToolsConfiguration | undefined;
  readonly externalToolOptions: Readonly<AdminAgentDefinitionList["externalToolOptions"]>;
  readonly skillOptions: Readonly<AdminAgentDefinitionList["skillOptions"]>;
  readonly effects: ReactNode;
  readonly versions: ReactNode;
  readonly onNavigateTools: (() => void) | undefined;
}) {
  const { t } = useAdminCopy();
  const { model, tools, memory } = content;
  const formatBytes = (value: string) => utf8ByteLength(value).toLocaleString(localeOf(t));
  const toolLabels = new Map(
    [...adminRuntimeTools(t), ...WEB_TOOL_CATALOG(t)].map((tool) => [
      tool.name as string,
      tool.label,
    ]),
  );
  const builtins = tools.mode === "configured" ? tools.builtinTools : builtinToolLimit;
  const questionOccurrences = new Map<string, number>();
  return (
    <div className="agent-summary-grid">
      <div className="agent-summary">
        {!toolsOnly && (
          <>
            <Card title={t("agentManagementInfo")}>
              <dl className="agent-summary-rows">
                <SummaryRow label={t("displayName")}>{content.displayName}</SummaryRow>
                <SummaryRow label={t("description")}>{content.description}</SummaryRow>
              </dl>
            </Card>
            <Card
              title={t("agentInstructions")}
              extra={
                <span className="agent-muted-text">
                  {t(
                    "bytes",
                    formatBytes(content.operatorInstructions),
                    AGENT_OPERATOR_INSTRUCTIONS_MAX_BYTES.toLocaleString(localeOf(t)),
                  )}
                </span>
              }
            >
              {content.operatorInstructions ? (
                <details className="agent-summary-instructions">
                  <summary>
                    <span className="agent-summary-instructions-preview" aria-hidden="true">
                      {content.operatorInstructions}
                    </span>
                    <span className="agent-summary-instructions-open">{t("viewFullText")}</span>
                    <span className="agent-summary-instructions-close">{t("collapse")}</span>
                  </summary>
                  <pre>{content.operatorInstructions}</pre>
                </details>
              ) : (
                t("noneYet")
              )}
            </Card>
            <Card title={t("model")}>
              <dl className="agent-summary-rows">
                <SummaryRow label={t("useModel")}>
                  {modelLabel} ·{" "}
                  {model.mode === "pinned" ? t("agentModelPinned") : t("platformDefault")}
                </SummaryRow>
              </dl>
            </Card>
          </>
        )}
        <Card
          title={t("toolsAndSkills")}
          extra={
            !toolsOnly &&
            onNavigateTools && (
              <Button
                className="agent-tools-jump"
                size="small"
                type="link"
                onClick={onNavigateTools}
              >
                {t("agentViewToolSettings")}
              </Button>
            )
          }
        >
          <dl className="agent-summary-rows">
            <SummaryRow label={t("builtinTools")}>
              {tools.mode === "platform_default" && <p>{t("followRunSettings")}</p>}
              {builtins.length === 0 ? (
                availabilityKnown ? (
                  t("noneYet")
                ) : null
              ) : (
                <div className="agent-summary-chips">
                  {builtins.map((name) => {
                    const available = !availabilityKnown || builtinToolLimit.includes(name);
                    const effective = isWebToolPlatformEffective(name, webToolsConfiguration);
                    return (
                      <Tag key={name} color={available ? "default" : "error"}>
                        {toolLabels.get(name) ?? name}
                        {!available
                          ? ` · ${t("disabledOnPlatform")}`
                          : !effective
                            ? ` · ${t("agentNotEffective")}`
                            : ""}
                      </Tag>
                    );
                  })}
                </div>
              )}
            </SummaryRow>
            <SummaryRow label={t("bundledSkills")}>
              {content.skillVersions.length === 0 ? (
                t("noneYet")
              ) : (
                <div className="agent-summary-chips">
                  {content.skillVersions.map((item) => {
                    const skill = skillOptions.find((option) => option.skillId === item.skillId);
                    const available = !availabilityKnown || skill?.versions.includes(item.version);
                    return (
                      <Tag key={item.skillId} color={available ? "default" : "error"}>
                        {skill?.displayName ?? item.skillId} ·{" "}
                        {resolveSkillOptionVersionLabel(skill, item.version)}
                        {!available && ` · ${t("unavailable")}`}
                      </Tag>
                    );
                  })}
                </div>
              )}
            </SummaryRow>
            <SummaryRow label={t("agentTenantSkills")}>
              {content.includeTenantSkills ? t("enabled") : t("notEnabled")}
            </SummaryRow>
            <SummaryRow label={t("navExternalTools")}>
              {tools.mode === "platform_default" || tools.externalTools.length === 0 ? (
                t("noneYet")
              ) : (
                <div className="agent-summary-chips">
                  {tools.externalTools.map((item) => {
                    const tool = externalToolOptions.find(
                      (option) => option.toolVersionId === item.versionId,
                    );
                    return (
                      <Tag
                        key={item.versionId}
                        color={tool || !availabilityKnown ? "default" : "error"}
                      >
                        {tool?.modelToolName ?? item.versionId}
                        {!tool && availabilityKnown && ` · ${t("unavailable")}`}
                      </Tag>
                    );
                  })}
                </div>
              )}
            </SummaryRow>
            <SummaryRow label={t("toolCallingMode")}>
              {tools.mode === "platform_default"
                ? t("followRunSettings")
                : tools.toolCallingMode === "ptc"
                  ? t("programmaticToolCallingPtc")
                  : t("nativeToolCallingPlain")}
            </SummaryRow>
            <SummaryRow label={t("clientTools")}>
              {tools.mode === "platform_default" || tools.clientTools.length === 0 ? (
                t("noneYet")
              ) : (
                <ul>
                  {tools.clientTools.map((tool) => (
                    <li key={tool.name}>
                      <details>
                        <summary>{tool.name}</summary>
                        <p>{tool.description}</p>
                        <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
                      </details>
                    </li>
                  ))}
                </ul>
              )}
            </SummaryRow>
          </dl>
        </Card>
        {!toolsOnly && (
          <>
            <Card title={t("suggestedQuestions")}>
              {content.suggestedQuestions.length === 0 ? (
                t("noSuggestedQuestions")
              ) : (
                <ol>
                  {content.suggestedQuestions.map((question) => {
                    const occurrence = (questionOccurrences.get(question) ?? 0) + 1;
                    questionOccurrences.set(question, occurrence);
                    return <li key={`${question}\u0000${occurrence}`}>{question}</li>;
                  })}
                </ol>
              )}
            </Card>
            <Card title={t("advancedSettings")}>
              <dl className="agent-summary-rows">
                <SummaryRow label="Harness">
                  {content.harnessPrompt === undefined ? (
                    t("harnessPlatformDefaultLabel")
                  ) : (
                    <details>
                      <summary>
                        {t("agentHarnessWithBytes", formatBytes(content.harnessPrompt))}
                      </summary>
                      <pre>{content.harnessPrompt}</pre>
                    </details>
                  )}
                </SummaryRow>
                <SummaryRow label={t("sandboxIdleBehavior")}>
                  {content.sandboxIdleAction === "pause" ? t("idlePause") : t("idleDestroy")}
                </SummaryRow>
                <SummaryRow label={t("sandboxBrowser")}>
                  {content.browserEnabled ? t("enabled") : t("notEnabled")}
                </SummaryRow>
                <SummaryRow label={t("longTermMemory")}>
                  {memory.mode === "platform_default"
                    ? t("followPlatformSetting")
                    : memory.longTermEnabled
                      ? t("enable")
                      : t("close")}
                </SummaryRow>
                {content.welcomeMessage && (
                  <SummaryRow label={t("welcomeMessage")}>{content.welcomeMessage}</SummaryRow>
                )}
              </dl>
            </Card>
          </>
        )}
      </div>
      <aside className="agent-summary">
        <Card title={t("agentEffectiveConfiguration")}>
          <div className="agent-summary">{effects}</div>
        </Card>
        {versions}
      </aside>
    </div>
  );
}
