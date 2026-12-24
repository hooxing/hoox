import { useWorkspaceCopy, type Message } from "./i18n/copy.js";
import { Check, LoaderCircle, Search, ShieldCheck, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  apiErrorCopy,
  type RuntimeApi,
  type SkillCatalogItem,
  type SkillInstallation,
} from "./api.js";

export interface SkillCenterDialogProps {
  readonly api: SkillCenterApi;
  readonly onClose: () => void;
  readonly scopeName?: string;
  readonly readOnly?: boolean;
}

export type SkillCenterApi = Pick<
  RuntimeApi,
  "listSkills" | "listInstalledSkills" | "installSkill" | "setSkillEnabled" | "uninstallSkill"
>;

const SHORT_VERSION_PATTERN = /^v?\d+(?:\.\d+){0,2}$/iu;

function displaySkillVersion(version: string, versionLabel?: string): string {
  const explicit = versionLabel?.trim();
  if (explicit) return explicit;
  const raw = version.trim();
  if (SHORT_VERSION_PATTERN.test(raw)) return raw;
  if (raw.startsWith("upload-")) {
    const suffix = raw.slice("upload-".length);
    return suffix.length > 8 ? `upload-${suffix.slice(0, 8)}…` : raw;
  }
  return raw.length > 12 ? `${raw.slice(0, 10)}…` : raw;
}

export function SkillCenterDialog({
  api,
  onClose,
  scopeName,
  readOnly = false,
}: SkillCenterDialogProps) {
  const { t, text } = useWorkspaceCopy();
  const [skills, setSkills] = useState<readonly SkillCatalogItem[]>([]);
  const [installations, setInstallations] = useState<readonly SkillInstallation[]>([]);
  const [query, setQuery] = useState("");
  const [invocationNames, setInvocationNames] = useState<Readonly<Record<string, string>>>({});
  const [loading, setLoading] = useState(true);
  const [mutating, setMutating] = useState<string>();
  const [error, setError] = useState<Message>();

  const installedByKey = useMemo(
    () => new Map(installations.map((installation) => [installation.canonicalKey, installation])),
    [installations],
  );

  const load = useCallback(
    async (search: string) => {
      setLoading(true);
      setError(undefined);
      try {
        const [catalog, installed] = await Promise.all([
          api.listSkills(search),
          api.listInstalledSkills(),
        ]);
        setSkills(catalog.items);
        setInstallations(installed);
      } catch (reason) {
        setError(apiErrorCopy(reason, "skillsUnavailable"));
      } finally {
        setLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    void load("");
  }, [load]);

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    void load(query);
  };

  const install = async (skill: SkillCatalogItem) => {
    setMutating(skill.canonicalKey);
    setError(undefined);
    try {
      const installed = await api.installSkill(
        skill.canonicalKey,
        invocationNames[skill.canonicalKey] ?? skill.canonicalKey,
      );
      setInstallations((current) =>
        [...current.filter((item) => item.canonicalKey !== installed.canonicalKey), installed].sort(
          (left, right) => left.invocationName.localeCompare(right.invocationName),
        ),
      );
    } catch (reason) {
      setError(apiErrorCopy(reason, "installSkillError"));
    } finally {
      setMutating(undefined);
    }
  };

  const setEnabled = async (installation: SkillInstallation, enabled: boolean) => {
    setMutating(installation.canonicalKey);
    setError(undefined);
    try {
      const updated = await api.setSkillEnabled(installation, enabled);
      setInstallations((current) =>
        current.map((item) => (item.canonicalKey === updated.canonicalKey ? updated : item)),
      );
    } catch (reason) {
      setError(apiErrorCopy(reason, "updateSkillError"));
    } finally {
      setMutating(undefined);
    }
  };

  const uninstall = async (installation: SkillInstallation) => {
    setMutating(installation.canonicalKey);
    setError(undefined);
    try {
      await api.uninstallSkill(installation);
      setInstallations((current) =>
        current.filter((item) => item.canonicalKey !== installation.canonicalKey),
      );
    } catch (reason) {
      setError(apiErrorCopy(reason, "uninstallSkillError"));
    } finally {
      setMutating(undefined);
    }
  };

  return (
    <div className="skill-center-backdrop">
      <section
        className="skill-center-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="skill-center-title"
      >
        <header className="skill-center-header">
          <div>
            <h2 id="skill-center-title">
              {scopeName === undefined ? t("skillCenter") : t("namedWorkspaceSkills", scopeName)}
            </h2>
            <p>{readOnly ? t("teamSkillsDescription") : t("skillsDescription")}</p>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label={t("closeSkillCenter")}
          >
            <X size={18} />
          </button>
        </header>

        <form className="skill-search" onSubmit={submitSearch}>
          <Search size={17} aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("searchSkills")}
            aria-label={t("searchSkills")}
          />
          <button type="submit">{t("search")}</button>
        </form>

        {error !== undefined && (
          <div className="skill-center-error" role="alert">
            {text(error)}
          </div>
        )}

        <div className="skill-center-list">
          {loading ? (
            <div className="skill-center-empty">
              <LoaderCircle className="spin" size={20} />
              {t("loadingSkills")}
            </div>
          ) : skills.length === 0 ? (
            <div className="skill-center-empty">{t("noInstallableSkills")}</div>
          ) : (
            skills.map((skill) => {
              const installed = installedByKey.get(skill.canonicalKey);
              const busy = mutating === skill.canonicalKey;
              return (
                <article className="skill-card" key={skill.canonicalKey}>
                  <div className="skill-card-main">
                    <div className="skill-card-title">
                      <h3>{skill.displayName}</h3>
                      {skill.builtIn && <span className="skill-builtin">{t("builtInSkill")}</span>}
                      {skill.securityStatus === "verified" && (
                        <span className="skill-verified" title={t("verified")}>
                          <ShieldCheck size={15} />
                          {t("verifiedWithSpace")}
                        </span>
                      )}
                    </div>
                    <p>{skill.description}</p>
                    <small title={skill.recommendedVersion}>
                      {skill.publisher} ·{" "}
                      {displaySkillVersion(skill.recommendedVersion, skill.versionLabel)} ·{" "}
                      {skill.compatibility}
                    </small>
                    {skill.builtIn && (
                      <div className="skill-installation-meta">
                        <Check size={14} /> {t("builtInSkillReady")}
                      </div>
                    )}
                    {installed !== undefined && !skill.builtIn && (
                      <div className="skill-installation-meta">
                        <Check size={14} /> /{installed.invocationName} ·{" "}
                        {installed.status === "enabled" ? t("enabled") : t("disabled")}
                      </div>
                    )}
                    {installed === undefined && !readOnly && !skill.builtIn && (
                      <label className="skill-invocation-input">
                        <span>/</span>
                        <input
                          value={invocationNames[skill.canonicalKey] ?? skill.canonicalKey}
                          onChange={(event) =>
                            setInvocationNames((current) => ({
                              ...current,
                              [skill.canonicalKey]: event.target.value,
                            }))
                          }
                          aria-label={t("skillInvocationName", skill.displayName)}
                          maxLength={128}
                        />
                      </label>
                    )}
                  </div>
                  <div className="skill-card-actions">
                    {skill.builtIn ? (
                      // 自带技能不受个人安装与停用影响；以前装过的只保留卸载，用于清理记录。
                      installed !== undefined &&
                      !readOnly && (
                        <button
                          type="button"
                          className="danger-text"
                          disabled={busy}
                          onClick={() => void uninstall(installed)}
                        >
                          {t("uninstall")}
                        </button>
                      )
                    ) : readOnly ? (
                      <span>
                        {installed === undefined ? t("notInstalled") : t("availableToTeam")}
                      </span>
                    ) : installed === undefined ? (
                      <button type="button" disabled={busy} onClick={() => void install(skill)}>
                        {busy ? t("installing") : t("install")}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void setEnabled(installed, installed.status !== "enabled")}
                        >
                          {installed.status === "enabled" ? t("disable") : t("enable")}
                        </button>
                        <button
                          type="button"
                          className="danger-text"
                          disabled={busy}
                          onClick={() => void uninstall(installed)}
                        >
                          {t("uninstall")}
                        </button>
                      </>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
