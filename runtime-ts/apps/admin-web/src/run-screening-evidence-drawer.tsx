import type {
  RunScreeningCategory,
  RunScreeningDetail,
  RunScreeningResultPage,
  RunScreeningLabel,
} from "@hoox/protocol";
import { Alert, Button, Drawer, Select, Space, Spin } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { adminErrorMessage } from "./admin-error-message.js";
import { localeOf, useAdminCopy } from "./i18n/copy.js";
import type { RunDetailDto, RunExplorerApiContract } from "./run-explorer-api.js";
import type { RunScreeningApiContract } from "./run-screening-api.js";
import {
  RunScreeningAssessmentDetails,
  RunScreeningMetricsPanel,
} from "./run-screening-metrics.js";
import {
  formatScreeningConfidence,
  isIssueCategory,
  RUN_SCREENING_CATEGORIES,
  screeningCategoryLabel,
  screeningCategoryTone,
  screeningLabelsForCategory,
  screeningReasonTextLocalized,
  screeningSourceLabel,
  screeningStatusText,
  screeningSubLabel,
} from "./run-screening-catalog.js";
import { runUserName } from "./workspace-label.js";

export interface RunScreeningEvidenceDrawerProps {
  readonly open: boolean;
  readonly tenantId: string | undefined;
  readonly runId: string | undefined;
  readonly snapshot?: RunScreeningResultPage["items"][number]["snapshot"] | undefined;
  readonly initialScreening?: RunScreeningDetail | undefined;
  readonly initialEvidence?: RunScreeningDetail["evidence"] | undefined;
  readonly runApi: RunExplorerApiContract;
  readonly screeningApi: RunScreeningApiContract;
  readonly agentNameById?: ReadonlyMap<string, string> | undefined;
  readonly hasPrev?: boolean;
  readonly hasNext?: boolean;
  readonly onPrev?: () => void;
  readonly onNext?: () => void;
  readonly onClose: () => void;
  readonly onOpenFullRun?: ((tenantId: string, runId: string) => void) | undefined;
  readonly onOpenAgent?: ((definitionId: string) => void) | undefined;
  readonly onOpenSandboxes?: (() => void) | undefined;
  readonly onOpenSkills?: (() => void) | undefined;
  readonly onAddToSuite?: ((tenantId: string, runId: string) => void) | undefined;
  readonly onReviewed?:
    | ((tenantId: string, runId: string, detail: RunScreeningDetail) => void)
    | undefined;
}

export function RunScreeningEvidenceDrawer({
  open,
  tenantId,
  runId,
  initialScreening,
  snapshot,
  initialEvidence,
  runApi,
  screeningApi,
  agentNameById,
  hasPrev = false,
  hasNext = false,
  onPrev,
  onNext,
  onClose,
  onOpenFullRun,
  onOpenAgent,
  onOpenSandboxes,
  onOpenSkills,
  onAddToSuite,
  onReviewed,
}: RunScreeningEvidenceDrawerProps) {
  const { t } = useAdminCopy();
  const locale = localeOf(t);

  const [detail, setDetail] = useState<RunDetailDto>();
  const [screening, setScreening] = useState<RunScreeningDetail | undefined>(initialScreening);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  const [reviewCategory, setReviewCategory] = useState<RunScreeningCategory>("tool");
  const [reviewLabel, setReviewLabel] = useState<RunScreeningLabel | undefined>(undefined);
  const [reviewEvidenceKey, setReviewEvidenceKey] = useState<string | undefined>(undefined);
  const [savingReview, setSavingReview] = useState(false);
  const [reviewNotice, setReviewNotice] = useState<string>();
  const [focusedEvidence, setFocusedEvidence] = useState<RunScreeningDetail["evidence"]>();

  const pinnedRef = useRef<HTMLElement | null>(null);
  const evidenceRequest = useRef(0);

  useEffect(() => {
    if (!open || !tenantId || !runId) return;
    let active = true;
    evidenceRequest.current += 1;
    setLoading(true);
    setError(undefined);
    setReviewNotice(undefined);
    setFocusedEvidence(initialEvidence);
    setScreening(initialScreening);
    const loadRun = async () => {
      try {
        const loaded = await runApi.readRunContent(tenantId, runId, initialEvidence?.attemptId);
        if (!active) return;
        setDetail(loaded);
        const resolved = snapshot ? initialScreening : (loaded.run.screening ?? initialScreening);
        setScreening(resolved);
        const initialCat = resolved?.category ?? "other";
        setReviewCategory(initialCat);
        const validLabels = screeningLabelsForCategory(initialCat);
        setReviewLabel(
          resolved?.label && validLabels.includes(resolved.label) ? resolved.label : undefined,
        );
        setReviewEvidenceKey(
          resolved?.evidence
            ? `${resolved.evidence.attemptId}:${resolved.evidence.sequence}`
            : undefined,
        );
      } catch (caught) {
        if (!active) return;
        // 若无正文权限，退回读取结构详情以仍可查看事件大纲与归因摘要。
        try {
          const fallback = await runApi.getRun(tenantId, runId);
          if (!active) return;
          setDetail(fallback);
          const resolved = snapshot
            ? initialScreening
            : (fallback.run.screening ?? initialScreening);
          setScreening(resolved);
          const initialCat = resolved?.category ?? "other";
          setReviewCategory(initialCat);
          setReviewLabel(resolved?.label);
        } catch {
          if (active) setError(adminErrorMessage(caught, t));
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void loadRun();
    return () => {
      active = false;
      evidenceRequest.current += 1;
    };
  }, [initialEvidence, initialScreening, open, runApi, runId, snapshot, t, tenantId]);

  const availableLabels = useMemo(
    () => screeningLabelsForCategory(reviewCategory),
    [reviewCategory],
  );

  const timelineRecords = detail?.timeline.records ?? [];
  const attemptId = detail?.attemptId ?? detail?.run.latestAttemptId;

  const evidenceOptions = useMemo(() => {
    if (!attemptId) return [];
    return timelineRecords.map((rec) => ({
      value: `${attemptId}:${rec.sequence}`,
      label: `#${rec.sequence} · ${rec.summary || rec.event}`,
    }));
  }, [attemptId, timelineRecords]);

  async function handleSaveReview() {
    if (!tenantId || !runId) return;
    setSavingReview(true);
    setError(undefined);
    setReviewNotice(undefined);
    try {
      let evidence: { attemptId: string; sequence: number } | undefined;
      if (reviewEvidenceKey) {
        const sep = reviewEvidenceKey.lastIndexOf(":");
        if (sep > 0) {
          const parsedAttempt = reviewEvidenceKey.slice(0, sep);
          const parsedSeq = Number(reviewEvidenceKey.slice(sep + 1));
          if (parsedAttempt && Number.isInteger(parsedSeq) && parsedSeq >= 0) {
            evidence = { attemptId: parsedAttempt, sequence: parsedSeq };
          }
        }
      }
      const updated = await screeningApi.reviewRun(tenantId, runId, {
        category: reviewCategory,
        ...(reviewLabel ? { label: reviewLabel } : {}),
        ...(evidence ? { evidence } : {}),
      });
      setScreening(updated);
      setReviewNotice(t("screeningReviewSaved"));
      onReviewed?.(tenantId, runId, updated);
    } catch (caught) {
      setError(adminErrorMessage(caught, t));
    } finally {
      setSavingReview(false);
    }
  }

  const run = detail?.run;
  const agentName =
    run?.agentDisplayName ??
    (run?.agentDefinitionId ? agentNameById?.get(run.agentDefinitionId) : undefined);
  const userLabel = runUserName(run, t) ?? run?.userEmail;
  const createdLabel = run?.createdAt
    ? new Date(run.createdAt).toLocaleString(locale, { hour12: false })
    : undefined;
  const category = screening?.category;
  const categoryTone = screeningCategoryTone(category);
  const sourceLabel = screeningSourceLabel(screening?.source, t);
  const confText = formatScreeningConfidence(screening);
  const pinned = focusedEvidence ?? screening?.evidence;
  const pinnedSeq = pinned?.attemptId === attemptId ? pinned?.sequence : undefined;

  useEffect(() => {
    if (!open || loading || !attemptId || pinnedSeq === undefined) return;
    pinnedRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }, [loading, open, pinnedSeq, attemptId]);

  async function jump(anchor: NonNullable<RunScreeningDetail["evidence"]>) {
    if (!tenantId || !runId) return;
    const requestId = ++evidenceRequest.current;
    setError(undefined);
    if (
      anchor.attemptId === attemptId &&
      timelineRecords.some(
        (record) => record.sequence <= anchor.sequence && record.endSequence >= anchor.sequence,
      )
    ) {
      setFocusedEvidence({ ...anchor });
      if (pinnedSeq === anchor.sequence)
        pinnedRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
      return;
    }
    try {
      const next = await runApi.readRunContent(tenantId, runId, anchor.attemptId);
      if (evidenceRequest.current !== requestId) return;
      if (
        !next.timeline.records.some(
          (record) => record.sequence <= anchor.sequence && record.endSequence >= anchor.sequence,
        )
      ) {
        setError(t("screeningMetricEvidenceUnavailable"));
        return;
      }
      setDetail(next);
      setFocusedEvidence(anchor);
    } catch {
      if (evidenceRequest.current === requestId) setError(t("screeningMetricEvidenceUnavailable"));
    }
  }

  const fixAction = (() => {
    if (category === "sandbox" && onOpenSandboxes) {
      return { label: t("screeningOpenSandbox"), onClick: onOpenSandboxes };
    }
    if (category === "skill" && onOpenSkills && !run?.agentDefinitionId) {
      return { label: t("screeningOpenSkills"), onClick: onOpenSkills };
    }
    if (run?.agentDefinitionId && onOpenAgent) {
      return {
        label: t("screeningEditAgent"),
        onClick: () => onOpenAgent(run.agentDefinitionId ?? ""),
      };
    }
    return undefined;
  })();

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t("screeningEvidenceDrawerTitle")}
      size="large"
      destroyOnHidden
      extra={
        tenantId && runId && onOpenFullRun ? (
          <Button size="small" onClick={() => onOpenFullRun(tenantId, runId)}>
            {t("screeningOpenFullRun")} ↗
          </Button>
        ) : null
      }
      footer={
        <div className="screening-drawer-foot">
          <Space>
            {onPrev && (
              <Button size="small" disabled={!hasPrev} onClick={onPrev}>
                ← {t("screeningPrevItem")}
              </Button>
            )}
            {onNext && (
              <Button size="small" disabled={!hasNext} onClick={onNext}>
                {t("screeningNextItem")} →
              </Button>
            )}
          </Space>
          <Space wrap>
            {fixAction && <Button onClick={fixAction.onClick}>{fixAction.label} ↗</Button>}
            {tenantId && runId && onAddToSuite && (
              <Button type="primary" onClick={() => onAddToSuite(tenantId, runId)}>
                {t("screeningAddToSuite")}
              </Button>
            )}
          </Space>
        </div>
      }
    >
      {loading ? (
        <div className="eval-redesign-state">
          <Spin />
        </div>
      ) : (
        <div className="screening-drawer-stack">
          {(agentName || userLabel || createdLabel) && (
            <div className="screening-cell-meta">
              {agentName && <strong>{agentName}</strong>}
              {userLabel && <span>{userLabel}</span>}
              {createdLabel && <span>{createdLabel}</span>}
            </div>
          )}

          {error && <Alert type="error" showIcon title={error} />}
          {reviewNotice && <Alert type="success" showIcon title={reviewNotice} />}

          {screening && (
            <section
              className={`screening-verdict-banner${isIssueCategory(category) ? "" : " is-clean"}`}
            >
              <div className="screening-verdict-head">
                <div className="screening-diag-head">
                  <span className={`screening-pill is-${categoryTone}`}>
                    {category
                      ? screeningCategoryLabel(category, t)
                      : screeningStatusText(screening.status, t)}
                  </span>
                  {screening.label && (
                    <span className="screening-sub-tag">
                      {screeningSubLabel(screening.label, t)}
                    </span>
                  )}
                  {sourceLabel && <span className="screening-pill is-muted">{sourceLabel}</span>}
                </div>
                {confText && (
                  <span className="screening-conf">
                    {t("screeningCategoryConfidence", confText)}
                  </span>
                )}
              </div>

              {screeningReasonTextLocalized(screening, t) && (
                <p className="screening-verdict-reason">
                  {screeningReasonTextLocalized(screening, t)}
                </p>
              )}
              {screening.providerError && (
                <p className="screening-form-hint">
                  {t("screeningProviderHttpStatus", screening.providerError.httpStatus)}
                  {[
                    screening.providerError.code,
                    screening.providerError.status,
                    screening.providerError.type,
                  ]
                    .filter(
                      (field, index, fields) =>
                        field !== undefined && fields.indexOf(field) === index,
                    )
                    .map((field) => (
                      <span key={field}> · {field}</span>
                    ))}
                </p>
              )}

              {screening.candidates && screening.candidates.length > 0 && (
                <div className="screening-candidates">
                  <span>{t("screeningCandidatesLabel")}</span>
                  {screening.candidates.slice(0, 4).map((cand) => (
                    <span key={cand.category} className="screening-candidate-chip">
                      {screeningCategoryLabel(cand.category, t)}{" "}
                      {Math.round(cand.probability * 100)}%
                    </span>
                  ))}
                </div>
              )}
            </section>
          )}

          {snapshot && (
            <section className="screening-review-card">
              <strong>{t("screeningSnapshot")}</strong>
              <p className="screening-form-hint">
                {t(
                  snapshot.profile.mode === "full"
                    ? "screeningContextFull"
                    : "screeningContextSummary",
                )}
                {" · "}
                {t("screeningSnapshotTokens", snapshot.inputTokens, snapshot.retries)}
                {" · "}
                {t(
                  snapshot.profile.redact
                    ? "screeningSnapshotRedacted"
                    : "screeningSnapshotUnredacted",
                )}
                {" · "}
                {t(
                  snapshot.profile.includeFiles
                    ? "screeningSnapshotFilesOn"
                    : "screeningSnapshotFilesOff",
                )}
                {" · "}
                {new Date(snapshot.finishedAt).toLocaleString(locale)}
                {snapshot.reused && <> · {t("screeningSnapshotReused")}</>}
              </p>
            </section>
          )}
          {screening?.metrics && (
            <RunScreeningMetricsPanel
              metrics={screening.metrics}
              assessment={screening.assessment}
              onJump={(anchor) => void jump(anchor)}
            />
          )}
          {screening?.assessment && (
            <RunScreeningAssessmentDetails
              assessment={screening.assessment}
              onJump={(anchor) => void jump(anchor)}
            />
          )}
          <section className="screening-review-card" hidden={snapshot !== undefined}>
            <div className="screening-auto-row">
              <strong>{t("screeningReviewHeading")}</strong>
              <Button
                size="small"
                loading={savingReview}
                disabled={!tenantId || !runId}
                onClick={() => void handleSaveReview()}
              >
                {t("screeningReviewSaveBtn")}
              </Button>
            </div>
            <div className="screening-review-grid">
              <div className="screening-form-field">
                <span className="screening-form-label">{t("screeningReviewCategoryField")}</span>
                <Select
                  value={reviewCategory}
                  virtual={false}
                  onChange={(nextCat: RunScreeningCategory) => {
                    setReviewCategory(nextCat);
                    const allowed = screeningLabelsForCategory(nextCat);
                    if (reviewLabel && !allowed.includes(reviewLabel)) setReviewLabel(undefined);
                  }}
                  options={RUN_SCREENING_CATEGORIES.map((cat) => ({
                    value: cat,
                    label: screeningCategoryLabel(cat, t),
                  }))}
                />
              </div>
              <div className="screening-form-field">
                <span className="screening-form-label">{t("screeningReviewLabelField")}</span>
                <Select
                  allowClear
                  virtual={false}
                  placeholder={t("screeningReviewLabelNone")}
                  value={reviewLabel ?? null}
                  disabled={availableLabels.length === 0}
                  onChange={(nextLabel: RunScreeningLabel | null) =>
                    setReviewLabel(nextLabel ?? undefined)
                  }
                  options={availableLabels.map((lbl) => ({
                    value: lbl,
                    label: screeningSubLabel(lbl, t),
                  }))}
                />
              </div>
            </div>
            {evidenceOptions.length > 0 && (
              <div className="screening-form-field">
                <span className="screening-form-label">{t("screeningReviewEvidenceField")}</span>
                <Select
                  allowClear
                  virtual={false}
                  placeholder={t("screeningReviewEvidenceKeep")}
                  value={reviewEvidenceKey ?? null}
                  onChange={(val: string | null) => setReviewEvidenceKey(val ?? undefined)}
                  options={evidenceOptions}
                />
              </div>
            )}
          </section>

          <section className="screening-drawer-stack">
            <strong>{t("screeningTraceSectionTitle")}</strong>
            {run?.userInput &&
              !(
                timelineRecords[0] &&
                (timelineRecords[0].kind === "user" ||
                  timelineRecords[0].detail?.text === run.userInput ||
                  timelineRecords[0].summary === run.userInput)
              ) && (
                <article className="screening-trace-item">
                  <div className="screening-trace-item-head">
                    <strong>{t("question")}</strong>
                  </div>
                  <p className="screening-verdict-reason">{run.userInput}</p>
                </article>
              )}
            {timelineRecords.length === 0 ? (
              <p className="screening-form-hint">{t("screeningTraceEmpty")}</p>
            ) : (
              <div className="screening-trace-list">
                {timelineRecords.map((record) => {
                  const isPinned =
                    pinnedSeq !== undefined &&
                    pinnedSeq >= record.sequence &&
                    pinnedSeq <= record.endSequence;
                  const textContent =
                    typeof record.detail?.text === "string" ? record.detail.text : undefined;
                  return (
                    <article
                      key={record.id}
                      ref={isPinned ? pinnedRef : undefined}
                      className={`screening-trace-item${isPinned ? " is-pinned" : ""}`}
                    >
                      <div className="screening-trace-item-head">
                        <strong>
                          #{record.sequence} · {record.summary || record.event}
                        </strong>
                        {isPinned && (
                          <span className="screening-pinned-badge">
                            {t("screeningEvidencePinnedBadge")}
                          </span>
                        )}
                      </div>
                      {textContent ? (
                        <p className="screening-verdict-reason">{textContent}</p>
                      ) : record.detail ? (
                        <pre className="screening-trace-pre">
                          {JSON.stringify(record.detail, null, 2)}
                        </pre>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}
