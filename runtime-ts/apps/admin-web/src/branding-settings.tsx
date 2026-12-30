import {
  type BrandConfiguration,
  DEFAULT_BRANDING,
  MAX_BRAND_LOGO_BYTES,
  normalizeBranding,
  type SaveBrandingRequest,
  validateBrandLogo,
} from "@hoox/protocol";
import { brandingTokens, useBranding } from "@hoox/ui-theme/branding";
import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from "react";
import { HOOX_APP_ICON_PATH } from "./brand.js";
import { AdminControlApi } from "./control-api.js";
import { useAdminCopy } from "./i18n/copy.js";
import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { PageAction } from "./platform-page.js";

const defaultApi = new AdminControlApi();
type BrandingApi = Pick<AdminControlApi, "getBranding" | "saveBranding">;
export function BrandingSettings({ api = defaultApi }: { readonly api?: BrandingApi }) {
  const { t } = useAdminCopy();
  const { update, defaultTokens } = useBranding();
  const [draft, setDraft] = useState<BrandConfiguration>(() => normalizeBranding(DEFAULT_BRANDING));
  const [generation, setGeneration] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useAdminNotice("");
  const [preview, setPreview] = useState<BrandConfiguration>();
  const pending = useRef<SaveBrandingRequest | undefined>(undefined);
  const logoInput = useRef<HTMLInputElement>(null);
  const linkIds = useRef<string[]>([]);
  useEffect(() => {
    let active = true;
    void api
      .getBranding()
      .then((value) => {
        if (!active) return;
        linkIds.current = value.configuration.footerLinks.map(() => crypto.randomUUID());
        setDraft(normalizeBranding(value.configuration));
        setGeneration(value.generation);
      })
      .catch(() => {
        if (active) setMessage(adminNotice("brandingLoadError"));
      });
    return () => {
      active = false;
    };
  }, [api, setMessage]);
  const validate = () => {
    try {
      const configuration = normalizeBranding(draft);
      setPreview(configuration);
      setMessage("");
      return configuration;
    } catch (reason) {
      setMessage(errorNotice(reason, adminNotice("brandingInvalid")));
      return undefined;
    }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const configuration = validate();
    if (!configuration || generation === undefined || busy) return;
    const previous = pending.current;
    const request =
      previous &&
      previous.expectedGeneration === generation &&
      JSON.stringify(previous.configuration) === JSON.stringify(configuration)
        ? previous
        : { expectedGeneration: generation, requestId: crypto.randomUUID(), configuration };
    pending.current = request;
    setBusy(true);
    try {
      const result = await api.saveBranding(request);
      const saved = normalizeBranding(result.configuration);
      setDraft(saved);
      setGeneration(result.generation);
      update(saved);
      pending.current = undefined;
      setMessage(adminNotice("brandingSaved"));
    } catch (reason) {
      setMessage(errorNotice(reason, adminNotice("brandingSaveError")));
    } finally {
      setBusy(false);
    }
  };
  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (
      file.size > MAX_BRAND_LOGO_BYTES ||
      !["image/png", "image/jpeg", "image/webp"].includes(file.type)
    ) {
      setMessage(adminNotice("logoFormatLimit"));
      return;
    }
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
          typeof reader.result === "string"
            ? resolve(reader.result)
            : reject(new Error("LOGO_READ_FAILED"));
        reader.onerror = () => reject(new Error("LOGO_READ_FAILED"));
        reader.readAsDataURL(file);
      });
      validateBrandLogo(dataUrl);
      setDraft((current) => ({ ...current, logoDataUrl: dataUrl }));
      setMessage("");
    } catch {
      setMessage(adminNotice("logoReadError"));
    }
  };
  return (
    <section className="branding-settings admin-card user-app-card" aria-label={t("brandSettings")}>
      <div className="user-app-card-head">
        <div>
          <h2 className="admin-section-title">{t("brandSettings")}</h2>
          <p className="user-app-card-sub">{t("brandSettingsHint")}</p>
        </div>
      </div>
      <div className="user-app-card-body">
        {message && <p role="status">{message}</p>}
        <form id="brand-settings-form" onSubmit={(event) => void save(event)}>
          <fieldset disabled={busy || generation === undefined}>
            <label>
              {t("productName")}
              <input
                value={draft.productName}
                maxLength={60}
                required
                onChange={(event) => setDraft({ ...draft, productName: event.target.value })}
              />
            </label>
            <div className="brand-logo-setting">
              <strong>{t("productLogo")}</strong>
              <div className="branding-actions">
                <img src={draft.logoDataUrl ?? HOOX_APP_ICON_PATH} alt={t("currentLogo")} />
                <button type="button" onClick={() => logoInput.current?.click()}>
                  {t("replaceLogo")}
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setDraft({ ...draft, logoDataUrl: null })}
                >
                  {t("useDefaultLogo")}
                </button>
              </div>
              <input
                hidden
                type="file"
                aria-label={t("replaceLogo")}
                ref={logoInput}
                accept="image/png,image/jpeg,image/webp"
                onChange={(event) => void upload(event.target.files?.[0])}
              />
              <small>{t("logoFileHint")}</small>
            </div>
            <label>
              {t("themeAccentColor")}
              <input
                aria-label={t("themeAccentColor")}
                placeholder={t("accentColorPlaceholder")}
                value={draft.primaryColor ?? ""}
                maxLength={7}
                onChange={(event) =>
                  setDraft({ ...draft, primaryColor: event.target.value || null })
                }
              />
              <small>{t("accentColorHint")}</small>
            </label>
            <details>
              <summary>{t("footerLinksLimit")}</summary>
              {draft.footerLinks
                .map((link, index) => ({ link, index, key: linkIds.current[index] }))
                .map(({ link, index, key }) => (
                  <div className="branding-link-row" key={key}>
                    <label>
                      {t("linkTextN", index + 1)}
                      <input
                        maxLength={60}
                        value={link.text}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            footerLinks: draft.footerLinks.map((entry, ordinal) =>
                              ordinal === index ? { ...entry, text: event.target.value } : entry,
                            ),
                          })
                        }
                      />
                    </label>
                    <label>
                      {t("linkUrlN", index + 1)}
                      <input
                        maxLength={2048}
                        value={link.url}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            footerLinks: draft.footerLinks.map((entry, ordinal) =>
                              ordinal === index ? { ...entry, url: event.target.value } : entry,
                            ),
                          })
                        }
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        linkIds.current.splice(index, 1);
                        setDraft({
                          ...draft,
                          footerLinks: draft.footerLinks.filter(
                            (_entry, ordinal) => ordinal !== index,
                          ),
                        });
                      }}
                    >
                      {t("deleteLinkN", index + 1)}
                    </button>
                  </div>
                ))}
              <button
                type="button"
                disabled={draft.footerLinks.length >= 5}
                onClick={() => {
                  linkIds.current.push(crypto.randomUUID());
                  setDraft({
                    ...draft,
                    footerLinks: [...draft.footerLinks, { text: "", url: "" }],
                  });
                }}
              >
                {t("addFooterLink")}
              </button>
            </details>
            <div className="branding-actions">
              <button type="button" onClick={validate}>
                {t("preview")}
              </button>
              <button
                type="button"
                onClick={() => {
                  linkIds.current = [];
                  setDraft(normalizeBranding(DEFAULT_BRANDING));
                  setPreview(undefined);
                  setMessage(adminNotice("defaultsRestoredUnsaved"));
                }}
              >
                {t("restoreDefault")}
              </button>
              <PageAction>
                <button
                  form="brand-settings-form"
                  disabled={busy || generation === undefined}
                  className="primary-button"
                  type="submit"
                >
                  {busy ? t("saving") : t("saveBrandSettings")}
                </button>
              </PageAction>
            </div>
          </fieldset>
        </form>
        {preview && (
          <section
            className="branding-preview"
            aria-label={t("brandPreview")}
            style={
              (preview.primaryColor === null
                ? defaultTokens
                : brandingTokens(preview.primaryColor)) as CSSProperties
            }
          >
            <img src={preview.logoDataUrl ?? HOOX_APP_ICON_PATH} alt={t("logoPreview")} />
            <h2>{preview.productName}</h2>
            <button type="button">{t("accentButtonPreview")}</button>
            {preview.footerLinks.map((link) => (
              <a
                key={`${link.text}:${link.url}`}
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {link.text}
              </a>
            ))}
          </section>
        )}
      </div>
    </section>
  );
}
