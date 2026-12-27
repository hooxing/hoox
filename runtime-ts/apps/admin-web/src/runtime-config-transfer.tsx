import { RUNTIME_CONFIG_MAX_BYTES, type RuntimeConfigPreview } from "@hoox/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { AdminControlApiContract } from "./control-api.js";
import { AdminApiError } from "./api.js";
import { useAdminCopy, type AdminMessageKey } from "./i18n/copy.js";
import { WorkspacePageHead } from "./workspace-page-head.js";
import { webProviderDisplayName, formatWebToolsActiveSummary } from "./web-tools-helpers.js";

export function RuntimeConfigTransfer({ api }: { api: AdminControlApiContract }) {
  const { t } = useAdminCopy();
  const cache = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"export" | "preview" | "import">();
  const [notice, setNotice] = useState<AdminMessageKey>();
  const [selection, setSelection] = useState<{ file: string; preview: RuntimeConfigPreview }>();
  const preview = selection?.preview;
  const labels = {
    model: t("navModels"),
    title: t("titleModel"),
    memory: t("navMemory"),
    settings: t("navExecutionPolicy"),
    web: t("webTools"),
    routing: t("transferRouting"),
    cube: "CubeSandbox",
    e2b: "E2B",
    "tencent-ags": t("tencentAgs"),
    aliyun: t("aliyunSandbox"),
    deepseek: webProviderDisplayName("deepseek", t),
    baidu: webProviderDisplayName("baidu", t),
    tavily: webProviderDisplayName("tavily", t),
  };
  const actions = {
    add: t("transferAdd"),
    modify: t("transferModify"),
    same: t("unchanged"),
    credential: t("transferCredential"),
  };
  const changed = preview?.items.filter((i) => i.change !== "same") ?? [];
  const canApply = preview?.status === "ready" && preview.token && changed.length > 0;

  async function download() {
    if (!api.exportRuntimeConfig) return;
    setBusy("export");
    if (!selection) setNotice(undefined);
    try {
      const { file } = await api.exportRuntimeConfig();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([file], { type: "application/json" }));
      link.download = `hoox-runtime-config-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch {
      setSelection(undefined);
      setNotice("transferFailed");
    } finally {
      setBusy(undefined);
    }
  }

  async function upload(source: File) {
    if (!api.previewRuntimeConfig) return;
    setSelection(undefined);
    setNotice(undefined);
    if (source.size > RUNTIME_CONFIG_MAX_BYTES) {
      setNotice("transferTooLarge");
      return;
    }
    if (!source.size) {
      setNotice("transferBad");
      return;
    }
    setBusy("preview");
    try {
      const file = await source.text();
      const result = await api.previewRuntimeConfig(file);
      if (result.status === "invalid") setNotice("transferBad");
      else if (result.status === "version") setNotice("transferVersion");
      else {
        if (result.status === "keyMismatch") setNotice("transferMismatch");
        setSelection({ file, preview: result });
      }
    } catch {
      setNotice("transferFailed");
    } finally {
      setBusy(undefined);
    }
  }

  async function apply() {
    if (!api.importRuntimeConfig || !selection || !preview?.token || !canApply) return;
    setBusy("import");
    setNotice(undefined);
    try {
      await api.importRuntimeConfig({ file: selection.file, token: preview.token });
      setNotice("transferDone");
      void cache.invalidateQueries();
    } catch (error) {
      setNotice(
        error instanceof AdminApiError && error.status === 409
          ? "transferConflict"
          : error instanceof AdminApiError && [0, 500, 502, 504].includes(error.status)
            ? "transferUnknown"
            : "transferFailed",
      );
    } finally {
      setSelection(undefined);
      setBusy(undefined);
    }
  }

  return (
    <main className="admin-page agent-page-wide workspace-page runtime-transfer">
      <WorkspacePageHead
        title={t("transferTitle")}
        description={t("transferInfo")}
        actions={
          <button
            className="admin-btn admin-btn-outline"
            type="button"
            onClick={() => void download()}
            disabled={!!busy}
          >
            {t("transferExport")}
          </button>
        }
      />
      <section className="admin-card">
        <div className="admin-card-head">
          <h2>{t("transferPreview")}</h2>
          <input
            hidden
            ref={input}
            type="file"
            accept=".json,application/json"
            aria-label={t("transferChoose")}
            onChange={(event) => {
              const source = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (source) void upload(source);
            }}
          />
          <button
            type="button"
            className={preview ? "quiet-button" : "primary-button"}
            disabled={!!busy}
            onClick={() => input.current?.click()}
          >
            {busy === "preview" ? t("transferLoading") : t("transferChoose")}
          </button>
        </div>
        {notice && (
          <div
            className={
              notice === "transferDone" ? "workspace-page-meta" : "mc-inline-alert is-error"
            }
            role={notice === "transferDone" ? "status" : "alert"}
          >
            {t(notice)}
          </div>
        )}
        {!preview && !notice && (
          <>
            <p>{t("transferHint")}</p>
            <p className="workspace-page-meta">{t("transferScope")}</p>
          </>
        )}
        {preview && (
          <>
            <ul>
              {preview.items.map((item) => (
                <li key={item.kind}>
                  <strong>{labels[item.kind]}</strong>
                  <span>
                    {[
                      item.name,
                      item.models !== undefined && t("transferCount", item.models),
                      item.weight !== undefined && `${t("weight")} ${item.weight}`,
                      item.weighted !== undefined &&
                        t(item.weighted ? "byWeight" : "singleProvider"),
                      item.web && formatWebToolsActiveSummary(item.web, t),
                      item.concurrency &&
                        t("transferLimits", item.concurrency.worker, item.concurrency.user),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <span
                    className={
                      item.change === "credential"
                        ? "mc-field-error"
                        : item.change === "same"
                          ? "admin-pill admin-pill-muted"
                          : "admin-pill admin-pill-lime"
                    }
                  >
                    {actions[item.change]}
                  </span>
                </li>
              ))}
            </ul>
            {preview.status === "ready" && (
              <footer>
                <div className="workspace-page-meta">
                  {canApply ? t("transferReady") : t("transferSame")}{" "}
                  {changed.some((i) => i.kind === "routing") && t("transferSandbox")}
                </div>
                <button
                  className="quiet-button"
                  type="button"
                  disabled={!!busy}
                  onClick={() => setSelection(undefined)}
                >
                  {t("cancel")}
                </button>
                {canApply && (
                  <button
                    className="primary-button"
                    type="button"
                    disabled={!!busy}
                    onClick={() => void apply()}
                  >
                    {busy === "import" ? t("transferApplying") : t("transferApply")}
                  </button>
                )}
              </footer>
            )}
          </>
        )}
      </section>
    </main>
  );
}
