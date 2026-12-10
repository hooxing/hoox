import { useEffect, useState } from "react";
import { adminAuthorizationHeader } from "./admin-session.js";

type Artifact = { id: string; name: string; sizeBytes: number };

export function PlaygroundArtifacts({ threadId, runId }: { threadId: string; runId: string }) {
  const [items, setItems] = useState<Artifact[]>([]);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 重试仅刷新同一运行的产物。
  useEffect(() => {
    const controller = new AbortController();
    const read = async () => {
      const authorization = adminAuthorizationHeader();
      if (!authorization) throw new Error();
      const url = `/api/v1/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}/artifacts`;
      const response = await fetch(url, {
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
  }, [threadId, runId, reload]);
  if (error)
    return (
      <p role="alert">
        产物读取失败。{" "}
        <button type="button" className="text-button" onClick={() => setReload((v) => v + 1)}>
          重试
        </button>
      </p>
    );
  return items.length ? (
    <section className="playground-artifacts">
      <h3>产物</h3>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <strong>{item.name}</strong> · {item.sizeBytes.toLocaleString()} 字节
          </li>
        ))}
      </ul>
    </section>
  ) : null;
}
