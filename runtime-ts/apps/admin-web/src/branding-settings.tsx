import { PageAction } from "./platform-page.js";
import {
  DEFAULT_BRANDING,
  MAX_BRAND_LOGO_BYTES,
  normalizeBranding,
  validateBrandLogo,
  type BrandConfiguration,
  type SaveBrandingRequest,
} from "@hoox/protocol";
import { brandingTokens, useBranding } from "@hoox/ui-theme/branding";
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { AdminControlApi } from "./control-api.js";
import { HOOX_APP_ICON_PATH } from "./brand.js";
import type { UserAppBoundAgentSummary } from "./user-app-api.js";

const defaultApi = new AdminControlApi();
type BrandingApi = Pick<AdminControlApi, "getBranding" | "saveBranding">;
export function BrandingSettings({
  api = defaultApi,
  boundAgent,
}: {
  readonly api?: BrandingApi;
  readonly boundAgent?: UserAppBoundAgentSummary | undefined;
}) {
  const { update, defaultTokens } = useBranding();
  const [draft, setDraft] = useState<BrandConfiguration>(() => normalizeBranding(DEFAULT_BRANDING));
  const [generation, setGeneration] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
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
        if (active) setMessage("无法读取品牌设置，只有平台管理员可以管理品牌。请刷新后重试。");
      });
    return () => {
      active = false;
    };
  }, [api]);
  const validate = () => {
    try {
      const configuration = normalizeBranding(draft);
      setPreview(configuration);
      setMessage("");
      return configuration;
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "品牌设置无效");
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
      setMessage("品牌设置已保存。其他页面刷新后生效。");
    } catch (reason) {
      setMessage(
        reason instanceof Error ? reason.message : "保存失败，请重试；若存在并发更新，请刷新页面。",
      );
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
      setMessage("Logo 仅支持不超过 48 KiB 的 PNG、JPEG、WebP；不支持 SVG。");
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
      setMessage("Logo 读取失败或文件类型与内容不符。");
    }
  };
  return (
    <section className="branding-settings admin-card" aria-label="品牌设置">
      <h2 className="admin-section-title">品牌设置</h2>
      <p>产品名称、标志和主色适用于所有空间。</p>
      {message && <p role="status">{message}</p>}
      <form id="brand-settings-form" onSubmit={(event) => void save(event)}>
        <fieldset disabled={busy || generation === undefined}>
          <label>
            产品名
            <input
              value={draft.productName}
              maxLength={60}
              required
              onChange={(event) => setDraft({ ...draft, productName: event.target.value })}
            />
          </label>
          <div className="brand-logo-setting">
            <strong>产品标志</strong>
            <div className="branding-actions">
              <img src={draft.logoDataUrl ?? HOOX_APP_ICON_PATH} alt="当前 Logo" />
              <button type="button" onClick={() => logoInput.current?.click()}>
                更换 Logo
              </button>
              <button
                type="button"
                className="text-button"
                onClick={() => setDraft({ ...draft, logoDataUrl: null })}
              >
                使用默认 Logo
              </button>
            </div>
            <input
              hidden
              type="file"
              aria-label="更换 Logo"
              ref={logoInput}
              accept="image/png,image/jpeg,image/webp"
              onChange={(event) => void upload(event.target.files?.[0])}
            />
            <small>PNG、JPEG 或 WebP，最大 48 KiB。</small>
          </div>
          <label>
            主题主色
            <input
              aria-label="主题主色"
              placeholder="留空使用默认主色"
              value={draft.primaryColor ?? ""}
              maxLength={7}
              onChange={(event) => setDraft({ ...draft, primaryColor: event.target.value || null })}
            />
            <small>使用六位十六进制色值；留空使用默认主色。</small>
          </label>
          <details>
            <summary>页脚链接（最多 5 个，仅 HTTPS / mailto）</summary>
            {draft.footerLinks
              .map((link, index) => ({ link, index, key: linkIds.current[index] }))
              .map(({ link, index, key }) => (
                <div className="branding-link-row" key={key}>
                  <label>
                    链接文字 {index + 1}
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
                    链接地址 {index + 1}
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
                    删除链接 {index + 1}
                  </button>
                </div>
              ))}
            <button
              type="button"
              disabled={draft.footerLinks.length >= 5}
              onClick={() => {
                linkIds.current.push(crypto.randomUUID());
                setDraft({ ...draft, footerLinks: [...draft.footerLinks, { text: "", url: "" }] });
              }}
            >
              添加页脚链接
            </button>
          </details>
          <div className="branding-actions">
            <button type="button" onClick={validate}>
              预览
            </button>
            <button
              type="button"
              onClick={() => {
                linkIds.current = [];
                setDraft(normalizeBranding(DEFAULT_BRANDING));
                setPreview(undefined);
                setMessage("已恢复默认草稿，保存后生效。");
              }}
            >
              恢复默认
            </button>
            <PageAction>
              <button
                form="brand-settings-form"
                disabled={busy || generation === undefined}
                className="primary-button"
                type="submit"
              >
                {busy ? "正在保存…" : "保存品牌设置"}
              </button>
            </PageAction>
          </div>
        </fieldset>
      </form>
      {preview && (
        <section
          className="branding-preview"
          aria-label="品牌预览"
          style={
            (preview.primaryColor === null
              ? defaultTokens
              : brandingTokens(preview.primaryColor)) as CSSProperties
          }
        >
          <img src={preview.logoDataUrl ?? HOOX_APP_ICON_PATH} alt="Logo 预览" />
          <h2>{preview.productName}</h2>
          {boundAgent && (
            <div className="branding-preview-agent">
              <strong>{boundAgent.displayName}</strong>
              {(boundAgent.welcomeMessage ?? boundAgent.description) && (
                <p>{boundAgent.welcomeMessage ?? boundAgent.description}</p>
              )}
            </div>
          )}
          <button type="button">主色按钮预览</button>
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
    </section>
  );
}
