import { message, useWorkspaceCopy, type Message } from "./i18n/copy.js";
import { X } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { apiErrorCopy, ApiError, type PersonalPersonalization } from "./api.js";

export interface PersonalizationApi {
  getPersonalPersonalization(): Promise<PersonalPersonalization>;
  updatePersonalPersonalization(input: {
    readonly content: string;
    readonly applyToTeamTasks: boolean;
    readonly expectedVersion: number;
  }): Promise<PersonalPersonalization>;
}

export const PERSONALIZATION_MAX_CHARACTERS = 2_000;
export const PERSONALIZATION_MAX_BYTES = 8 * 1_024;

export function personalizationSize(content: string) {
  return Object.freeze({
    characters: Array.from(content).length,
    bytes: new TextEncoder().encode(content).byteLength,
  });
}

/** 字符数与 UTF-8 字节数任一超限即拒绝保存；个人与团队偏好共用同一上限。 */
export function isPersonalizationTooLarge(size: ReturnType<typeof personalizationSize>): boolean {
  return size.characters > PERSONALIZATION_MAX_CHARACTERS || size.bytes > PERSONALIZATION_MAX_BYTES;
}

export function PersonalizationDialog({
  api,
  hasTeams,
  onClose,
}: {
  readonly api: PersonalizationApi;
  readonly hasTeams: boolean;
  readonly onClose: () => void;
}) {
  const { t, text } = useWorkspaceCopy();
  const [setting, setSetting] = useState<PersonalPersonalization>();
  const [content, setContent] = useState("");
  const [applyToTeamTasks, setApplyToTeamTasks] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Message>();
  const [saved, setSaved] = useState(false);
  const [conflict, setConflict] = useState(false);
  const dialogRef = useRef<HTMLElement>(null);
  const size = personalizationSize(content);
  const tooLarge = isPersonalizationTooLarge(size);

  useEffect(() => {
    const previousFocus = document.activeElement;
    dialogRef.current?.focus();
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, []);

  useEffect(() => {
    let stopped = false;
    void api
      .getPersonalPersonalization()
      .then((value) => {
        if (stopped) return;
        setSetting(value);
        setContent(value.content);
        setApplyToTeamTasks(value.applyToTeamTasks);
      })
      .catch((reason: unknown) => {
        if (!stopped) setError(apiErrorCopy(reason, "loadPersonalizationError"));
      });
    return () => {
      stopped = true;
    };
  }, [api]);

  // 只在用户明确要求时用服务端内容覆盖当前输入。
  const reload = async () => {
    try {
      const value = await api.getPersonalPersonalization();
      setSetting(value);
      setContent(value.content);
      setApplyToTeamTasks(value.applyToTeamTasks);
      setConflict(false);
      setError(undefined);
    } catch (reason) {
      setError(apiErrorCopy(reason, "loadPersonalizationError"));
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (setting === undefined || saving || tooLarge) return;
    setSaving(true);
    setSaved(false);
    try {
      const value = await api.updatePersonalPersonalization({
        content,
        applyToTeamTasks,
        expectedVersion: setting.version,
      });
      setSetting(value);
      setContent(value.content);
      setApplyToTeamTasks(value.applyToTeamTasks);
      setError(undefined);
      setConflict(false);
      setSaved(true);
    } catch (reason) {
      const conflicted = reason instanceof ApiError && reason.status === 409;
      setConflict(conflicted);
      setError(
        conflicted
          ? message("personalizationConflict")
          : apiErrorCopy(reason, "savePersonalizationError"),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="skill-center-backdrop">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="personalization-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="personalization-title"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            onClose();
          }
          if (event.key === "Tab") {
            const controls = [
              ...event.currentTarget.querySelectorAll<HTMLElement>(
                "button:not(:disabled), textarea:not(:disabled), input:not(:disabled)",
              ),
            ];
            const first = controls[0];
            const last = controls.at(-1);
            if (
              event.shiftKey &&
              (document.activeElement === first || document.activeElement === event.currentTarget)
            ) {
              event.preventDefault();
              last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first?.focus();
            }
          }
        }}
      >
        <header className="skill-center-header">
          <div>
            <h2 id="personalization-title">{t("personalization")}</h2>
            <p>{t("personalizationDescription")}</p>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label={t("closePersonalization")}
          >
            <X size={18} />
          </button>
        </header>
        {error !== undefined && (
          <div className="skill-center-error" role="alert">
            {text(error)}
            {conflict && (
              <button
                type="button"
                className="personalization-reload"
                onClick={() => void reload()}
              >
                {t("personalizationReload")}
              </button>
            )}
          </div>
        )}
        {setting === undefined ? (
          <p className="personalization-loading">{t("loadingPersonalization")}</p>
        ) : (
          <form onSubmit={(event) => void save(event)}>
            <label className="personalization-field">
              <strong>{t("customInstructions")}</strong>
              <span>{t("customInstructionsHint")}</span>
              <textarea
                value={content}
                rows={11}
                placeholder={t("customInstructionsPlaceholder")}
                onChange={(event) => {
                  setContent(event.target.value);
                  setSaved(false);
                }}
              />
            </label>
            <div className={`personalization-count ${tooLarge ? "invalid" : ""}`}>
              {t("characterCountLimit", size.characters, PERSONALIZATION_MAX_CHARACTERS)}
              {size.bytes > PERSONALIZATION_MAX_BYTES &&
                t("utf8LimitDetails", PERSONALIZATION_MAX_BYTES)}
            </div>
            {hasTeams && (
              <label className="personalization-team-toggle">
                <span className="personalization-team-copy">
                  <span className="personalization-team-title">
                    <strong>{t("applyToTeamTasks")}</strong>
                    <small className="personalization-team-state">
                      {applyToTeamTasks ? t("on") : t("off")}
                    </small>
                  </span>
                  <small>{t("applyToTeamTasksDescription")}</small>
                </span>
                <span className="personalization-switch">
                  <input
                    type="checkbox"
                    aria-label={t("applyToTeamTasks")}
                    checked={applyToTeamTasks}
                    onChange={(event) => {
                      setApplyToTeamTasks(event.target.checked);
                      setSaved(false);
                    }}
                  />
                  <span className="personalization-switch-track" aria-hidden="true" />
                </span>
              </label>
            )}
            <footer>
              <span className="personalization-saved" role="status">
                {saved ? t("personalizationSaved") : ""}
              </span>
              <button type="button" onClick={onClose}>
                {t("cancel")}
              </button>
              <button type="submit" disabled={saving || tooLarge}>
                {saving ? t("saving") : t("save")}
              </button>
            </footer>
          </form>
        )}
      </section>
    </div>
  );
}
