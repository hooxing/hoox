import { localeOf, useAdminCopy } from "./i18n/copy.js";
import { useEffect, useState } from "react";
import { adminAuthorizationHeader } from "./admin-session.js";

type Artifact = { id: string; name: string; sizeBytes: number };

export function PlaygroundArtifacts({ threadId, runId }: { threadId: string; runId: string }) {
  const { t } = useAdminCopy();
  const [items, setItems] = useState<Artifact[]>([]);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const [downloadError, setDownloadError] = useState(false);
  const base = `/api/v1/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}/artifacts`;
  async function download(item: Artifact) {
    const authorization = adminAuthorizationHeader();
    setDownloadError(false);
    try {
      if (!authorization) throw new Error();
      const response = await fetch(`${base}/${encodeURIComponent(item.id)}/download`, {
        headers: { Authorization: authorization },
        credentials: "same-origin",
        redirect: "error",
        cache: "no-store",
      });
      if (!response.ok) throw new Error();
      const { data } = await response.json();
      const url = new URL(data.url);
      if (
        data.disposition !== "download" ||
        !["https:", "http:"].includes(url.protocol) ||
        adminAuthorizationHeader() !== authorization
      )
        throw new Error();
      const link = document.createElement("a");
      link.href = url.href;
      link.download = item.name;
      link.rel = "noreferrer noopener";
      link.referrerPolicy = "no-referrer";
      link.click();
    } catch {
      setDownloadError(true);
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: 重试仅刷新同一运行的产物。
  useEffect(() => {
    const controller = new AbortController();
    const read = async () => {
      const authorization = adminAuthorizationHeader();
      if (!authorization) throw new Error();
      const response = await fetch(base, {
        headers: { Authorization: authorization },
        signal: controller.signal,
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (!Array.isArray(result.data?.items)) throw new Error();
      if (!controller.signal.aborted) setItems(result.data.items);
    };
    setError(false);
    setItems([]);
    void read().catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [base, reload]);
  if (error)
    return (
      <p role="alert">
        {t("productReadingFailed", " ")}
        <button type="button" className="text-button" onClick={() => setReload((v) => v + 1)}>
          {t("retry")}
        </button>
      </p>
    );
  return items.length ? (
    <section className="playground-artifacts">
      <h3>{t("product")}</h3>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <strong>{item.name}</strong> ·{" "}
            {(item.sizeBytes < 1_000_000
              ? item.sizeBytes / 1000
              : item.sizeBytes / 1_000_000
            ).toLocaleString(localeOf(t), { maximumFractionDigits: 1 })}{" "}
            {item.sizeBytes < 1_000_000 ? "KB" : "MB"}{" "}
            <button type="button" className="text-button" onClick={() => void download(item)}>
              {t("download")}
            </button>
          </li>
        ))}
      </ul>
      {downloadError && <p role="alert">{t("failedToDownloadPleaseTry")}</p>}
    </section>
  ) : null;
}
