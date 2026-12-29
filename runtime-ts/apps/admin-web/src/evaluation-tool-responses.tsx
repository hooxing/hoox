import type { EvaluationToolResponse } from "@hoox/protocol";
import { useAdminCopy } from "./i18n/copy.js";

export function EvaluationToolResponses({
  responses,
}: {
  readonly responses: readonly EvaluationToolResponse[] | undefined;
}) {
  const { t } = useAdminCopy();
  if (!responses?.length) return null;
  return (
    <section className="eval-io-block" aria-label={t("configuredToolResponses")}>
      <div className="eval-io-head">{t("configuredToolResponses")}</div>
      {responses.map(({ toolName, status, body }) => (
        <div className="eval-io-body" key={toolName}>
          <strong>
            {toolName} · {status}
          </strong>
          <pre className="eval-json-pre eval-tool-response-body">
            {body || t("emptyToolResponseBody")}
          </pre>
        </div>
      ))}
    </section>
  );
}
