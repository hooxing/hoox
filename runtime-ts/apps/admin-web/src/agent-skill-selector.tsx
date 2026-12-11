import { Identifier } from "./identifier.js";
import { zh, useAdminCopy } from "./i18n/copy.js";
import type { AdminAgentDefinitionList, AgentRevisionContentDto } from "@hoox/protocol";
import { Button, Input, Typography } from "antd";
import { useId, useState } from "react";
import {
  resolveSkillOptionVersionLabel,
  type SkillOptionWithOptionalLabels,
} from "./skill-version-format.js";

export function AgentSkillSelector({
  options,
  value,
  onChange,
  disabled = false,
  hideLegend = false,
  allowInlineUpload = false,
}: {
  readonly options: Readonly<AdminAgentDefinitionList["skillOptions"]>;
  readonly value: AgentRevisionContentDto["skillVersions"];
  readonly onChange: (value: AgentRevisionContentDto["skillVersions"]) => void;
  readonly disabled?: boolean | undefined;
  readonly hideLegend?: boolean | undefined;
  readonly allowInlineUpload?: boolean | undefined;
}) {
  const { t } = useAdminCopy();
  const inputId = useId();
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase();
  const typedOptions = options as readonly SkillOptionWithOptionalLabels[];
  const matches = typedOptions.filter((option) =>
    `${option.displayName} ${option.description} ${option.skillId}`
      .toLocaleLowerCase()
      .includes(query),
  );
  return (
    <fieldset className="agent-tool-options agent-skill-fieldset">
      <legend className={hideLegend ? "sr-only" : undefined}>{t("bundledSkills")}</legend>
      <div className="agent-skill-split">
        <div className="agent-skill-pane">
          <div className="agent-skill-pane-head">
            <span>{t("availableSkills")}</span>
            {typedOptions.length > 0 && (
              <label className="agent-skill-search" htmlFor={inputId}>
                <span className="sr-only">{t("searchSkills")}</span>
                <Input
                  id={inputId}
                  size="small"
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={t("searchSkillsPlaceholder")}
                />
              </label>
            )}
          </div>
          {typedOptions.length === 0 ? (
            <div className="agent-skill-empty">
              <Typography.Text type="secondary">
                {allowInlineUpload ? t("noPublishedSkillsUpload") : t("noPublishedSkills")}
              </Typography.Text>
            </div>
          ) : matches.length === 0 ? (
            <div className="agent-skill-empty">
              <Typography.Text type="secondary">{t("noMatchingSkills")}</Typography.Text>
            </div>
          ) : (
            <ul className="agent-skill-list" aria-label={t("availableSkills")}>
              {matches.map((option) => {
                const added = value.some((item) => item.skillId === option.skillId);
                const latestVersion = option.versions[0];
                const latestLabel =
                  latestVersion === undefined
                    ? "—"
                    : resolveSkillOptionVersionLabel(option, latestVersion);
                return (
                  <li key={option.skillId} className="agent-skill-row">
                    <div className="agent-skill-row-info">
                      <strong>{option.displayName}</strong>
                      <span className="agent-skill-row-desc">{option.description}</span>
                      <span className="agent-skill-row-meta" title={latestVersion}>
                        <code>
                          <Identifier value={option.skillId} />
                        </code>
                        {t("latestSuffix", latestLabel)}
                      </span>
                    </div>
                    <Button
                      size="small"
                      disabled={disabled || value.length >= 64 || added}
                      onClick={() => {
                        const version = option.versions[0];
                        if (version !== undefined)
                          onChange([...value, { skillId: option.skillId, version }]);
                      }}
                    >
                      {added ? t("added") : t("addItem", option.displayName)}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="agent-skill-pane">
          <div className="agent-skill-pane-head">
            <span>{t("selectedSkillsCount", value.length)}</span>
            <span className="agent-skill-pane-sub">{t("pinnedExactVersion")}</span>
          </div>
          {value.length === 0 ? (
            <div className="agent-skill-empty">
              <Typography.Text type="secondary">{t("noBundledSkillsYet")}</Typography.Text>
            </div>
          ) : (
            <ul className="agent-skill-list" aria-label={t("selectedSkills")}>
              {value.map((item) => {
                const option = typedOptions.find((candidate) => candidate.skillId === item.skillId);
                const name =
                  option?.displayName ?? (t === zh ? item.skillId : t("unavailableSkillName"));
                const available = option?.versions.includes(item.version) ?? false;
                return (
                  <li
                    key={item.skillId}
                    className={`agent-skill-row${available ? "" : " is-unavailable"}`}
                  >
                    <div className="agent-skill-row-info">
                      <strong>{name}</strong>
                      {option && <p className="agent-skill-row-desc">{option.description}</p>}
                      <label className="agent-field agent-skill-version-field">
                        <span>{t("versionOfSkill", name)}</span>
                        <select
                          value={item.version}
                          disabled={disabled}
                          onChange={(event) =>
                            onChange(
                              value.map((selected) =>
                                selected.skillId === item.skillId
                                  ? { ...selected, version: event.target.value }
                                  : selected,
                              ),
                            )
                          }
                        >
                          {!available && (
                            <option value={item.version}>
                              {t(
                                "unavailableItem",
                                resolveSkillOptionVersionLabel(option, item.version),
                              )}
                            </option>
                          )}
                          {option?.versions.map((version, index) => (
                            <option key={version} value={version}>
                              {resolveSkillOptionVersionLabel(option, version)}
                              {index === 0 ? t("latestPublishedParen") : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                      {!available && (
                        <Typography.Text type="warning">
                          {t("pinnedVersionUnavailable")}
                        </Typography.Text>
                      )}
                    </div>
                    <Button
                      size="small"
                      danger
                      type="text"
                      disabled={disabled}
                      onClick={() =>
                        onChange(value.filter((selected) => selected.skillId !== item.skillId))
                      }
                    >
                      {t("removeItem", name)}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
      <Typography.Text type="secondary">{t("skillLimitNote")}</Typography.Text>
    </fieldset>
  );
}
