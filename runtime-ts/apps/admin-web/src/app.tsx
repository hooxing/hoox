import {
  AppstoreAddOutlined,
  BarChartOutlined,
  ClusterOutlined,
  ContainerOutlined,
  ExperimentOutlined,
  ExportOutlined,
  GlobalOutlined,
  IdcardOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  ShareAltOutlined,
  StopOutlined,
  ToolOutlined,
} from "@ant-design/icons";
import type { SkillPlatformRole, SkillPublicationStatus } from "@hoox/protocol";
import { BrandLogo, useBranding } from "@hoox/ui-theme/branding";
import { ThemeLanguageSwitch } from "@hoox/ui-theme/theme";
import { UserAvatar } from "@hoox/ui-theme/user-avatar";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConfigProviderProps, MenuProps } from "antd";
import { Alert, App as AntApp, Button, ConfigProvider, Layout, Menu, Spin, Tooltip } from "antd";
import { default as enUS } from "antd/es/locale/en_US.js";
import { default as zhCN } from "antd/es/locale/zh_CN.js";
import {
  createContext,
  type FormEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  createBrowserRouter,
  createMemoryRouter,
  Navigate,
  NavLink,
  Outlet,
  Route,
  RouterProvider,
  Routes,
  useBlocker,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { AdminAccessTokensPage } from "./admin-access-tokens.js";
import { ADMIN_OPERATION_FAILED_MESSAGE, adminErrorMessage } from "./admin-error-message.js";
import { readAdminAccessToken, storeAdminSession } from "./admin-session.js";
import {
  type AdminThemeMode,
  adminBrandColors,
  buildAntdThemeConfig,
  type ThemePreference,
  useAdminTheme,
} from "./admin-theme.js";
import { AgentBreadcrumbTarget, AgentDefinitionsPage } from "./agent-definitions.js";
import type { AgentOnboardingApi } from "./agent-next-step.js";
import { AgentRunsTab, useRunsBack } from "./agent-runs-tab.js";
import {
  agentPath,
  agentRunPath,
  type RunBackState,
  runBackLabel,
  writeRunsView,
} from "./agent-runs-view.js";
import { AgentWorkspaceShellContext, type LeaveGuardFn } from "./agent-workspace-shell.js";
import {
  AdminApiError,
  type CreateSkillSubmissionInput,
  filesToRequests,
  isWriteDiscarded,
  resolvePackagePath,
  SkillAdminApi,
  type SkillAdminApiContract,
  type SkillNamespaceDto,
  type SkillSubmissionViewDto,
} from "./api.js";
import { HOOX_APP_ICON_PATH } from "./brand.js";
import {
  type AdminControlAccess,
  type AdminControlActor,
  AdminControlApi,
  type AdminControlApiContract,
  type AgentDefinitionApiContract,
  resolveAdminActorDisplayName,
} from "./control-api.js";
import { AdminControlConsole } from "./control-console.js";
import {
  type EvaluationView,
  isEvaluationSubview,
  readEvaluationView,
  writeEvaluationView,
} from "./evaluation-agent-tab.js";
import { EvaluationLaunchPage } from "./evaluation-launch-page.js";
import {
  defaultEvaluationRedesignApi,
  type EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import {
  evaluationRedesignKey,
  useEvaluationSessionIdentity,
} from "./evaluation-redesign-session.js";
import { EvaluationSuiteDetailPage } from "./evaluation-suite-detail-page.js";
import { EvaluationSuitesPage } from "./evaluation-suites-page.js";
import { baselineFirst } from "./evaluation-view-shared.js";
import { ExternalToolsPage } from "./external-tools.js";
import { HttpToolsPage } from "./http-tools.js";
import { type AdminTranslate, legacy, localeOf, useAdminCopy, zh } from "./i18n/copy.js";
import { UserName } from "./identifier.js";
import { InstallationProgress } from "./installation-progress.js";
import type { IntegrationApi } from "./integration-api.js";
import { IntegrationApiKeysPage } from "./integration-api-keys.js";
import { IntegrationWebhooksPage } from "./integration-webhooks.js";
import { buildPinnedModelCatalog } from "./model-config-helpers.js";
import { PlatformBuildInfo } from "./platform-build-info.js";
import { PlaygroundPage } from "./playground.js";
import { RunExplorerApi, type RunExplorerApiContract } from "./run-explorer-api.js";
import { defaultRunScreeningApi, type RunScreeningApiContract } from "./run-screening-api.js";
import { RunScreeningDetailPage } from "./run-screening-pages.js";
import { RunScreeningSettingsPage } from "./run-screening-settings-page.js";
import { RunTrace } from "./run-trace.js";
import { RuntimeConfigTransfer } from "./runtime-config-transfer.js";
import { SandboxConfigurationPanel } from "./sandbox-configuration-panel.js";
import { adminBasePath, adminSignInPath } from "./site-route.js";
import {
  extractSkillMetadataPrefill,
  SkillMetadataError,
  safeSourceUrl,
  skillMetadataLabels,
} from "./skill-metadata.js";
import { resolveSkillSubmissionVersionLabel } from "./skill-version-format.js";
import {
  createDegradedUserAppSettings,
  type UpdateUserAppSettingsInput,
  type UserAppSettingsDto,
  userAppHref,
} from "./user-app-api.js";
import { UserAppSettingsPage, type UserAppSettingsTab } from "./user-app-settings.js";
import { WebToolsWorkspace } from "./web-tools-workspace.js";
import { WorkspacePageHead } from "./workspace-page-head.js";

const defaultApi = new SkillAdminApi();
const defaultRunApi = new RunExplorerApi();
const defaultManagementApi = new AdminControlApi();
const maxSubmissionFiles = 256;

export function browserRouterBasename(baseUrl: string, t: AdminTranslate = zh): string | undefined {
  if (baseUrl === "/") return undefined;
  if (!baseUrl.startsWith("/") || !baseUrl.endsWith("/")) {
    throw new TypeError(t("adminBaseUrlInvalid"));
  }
  return baseUrl.slice(0, -1);
}

const statusLabels = (
  t: AdminTranslate = zh,
): Readonly<Record<SkillPublicationStatus, string>> => ({
  draft: t("pendingPublish"),
  submitted: t("pendingPublish"),
  approved: t("pendingPublish"),
  rejected: t("rejected"),
  published: t("published"),
  revoked: t("unpublished"),
});

type CreateFormState = Omit<CreateSkillSubmissionInput, "files" | "version" | "licenseSpdx">;

const emptyCreateForm: CreateFormState = {
  canonicalKey: "",
  displayName: "",
  publisher: "",
  description: "",
  sourceUrl: "",
  sourceRevision: "",
};

function prepareCreateMetadata(form: CreateFormState): CreateFormState {
  const { compatibility, sourceUrl, sourceRevision, ...required } = form;
  const normalizedCompatibility = compatibility?.trim();
  const normalizedSourceUrl = sourceUrl?.trim();
  const normalizedSourceRevision = sourceRevision?.trim();
  return {
    ...required,
    ...(normalizedCompatibility === undefined || normalizedCompatibility.length === 0
      ? {}
      : { compatibility: normalizedCompatibility }),
    ...(normalizedSourceUrl === undefined || normalizedSourceUrl.length === 0
      ? {}
      : { sourceUrl: normalizedSourceUrl }),
    ...(normalizedSourceRevision === undefined || normalizedSourceRevision.length === 0
      ? {}
      : { sourceRevision: normalizedSourceRevision }),
  };
}

function presentError(reason: unknown): AdminApiError {
  return reason instanceof AdminApiError
    ? reason
    : new AdminApiError(ADMIN_OPERATION_FAILED_MESSAGE, 0, true);
}

function formatDate(value: string, t: AdminTranslate): string {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : date.toLocaleString(localeOf(t), { hour12: false });
}

export function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}

function displayDigest(value: string): string {
  return value.length > 20 ? `${value.slice(0, 12)}…${value.slice(-8)}` : value;
}

export function mergeSelectedFiles(
  current: readonly File[],
  incoming: readonly File[],
): readonly File[] {
  const byPath = new Map(current.map((file) => [resolvePackagePath(file), file]));
  for (const file of incoming) byPath.set(resolvePackagePath(file), file);
  return [...byPath.values()];
}

function ErrorBanner({ error, onDismiss }: { error: AdminApiError; onDismiss: () => void }) {
  const { t } = useAdminCopy();
  if (isWriteDiscarded(error)) return null;
  return (
    <div className="error-banner" role="alert">
      <span>
        <strong>{t("actionNotCompleted")}</strong>
        {adminErrorMessage(error, t)}
      </span>
      <button type="button" className="quiet-button" onClick={onDismiss}>
        {t("close")}
      </button>
    </div>
  );
}

function SubmissionList({
  items,
  selectedId,
  loading,
  hasMore,
  onSelect,
  onLoadMore,
}: {
  readonly items: readonly SkillSubmissionViewDto[];
  readonly selectedId: string | undefined;
  readonly loading: boolean;
  readonly hasMore: boolean;
  readonly onSelect: (submissionId: string) => void;
  readonly onLoadMore: () => void;
}) {
  const { t } = useAdminCopy();
  return (
    <aside className="submission-list" aria-label={t("publishRequestList")}>
      <div className="panel-heading">
        <div>
          <h2>{t("skillList")}</h2>
        </div>
        <span className="count">{items.length}</span>
      </div>
      {loading && items.length === 0 ? (
        <p className="empty-state">{t("loadingSkills")}</p>
      ) : items.length === 0 ? (
        <p className="empty-state">{t("noSkillsUploaded")}</p>
      ) : (
        <div className="submission-items">
          {items.map((submission) => (
            <button
              type="button"
              key={submission.submissionId}
              className={
                submission.submissionId === selectedId ? "submission selected" : "submission"
              }
              aria-pressed={submission.submissionId === selectedId}
              onClick={() => onSelect(submission.submissionId)}
            >
              <span className="submission-title" title={submission.displayName}>
                {submission.displayName}
              </span>
              <span className="submission-key">
                {resolveSkillSubmissionVersionLabel(submission)}
              </span>
              <span className={`status status-${submission.status}`}>
                {statusLabels(t)[submission.status]}
              </span>
            </button>
          ))}
        </div>
      )}
      {hasMore && (
        <button type="button" className="load-more" disabled={loading} onClick={onLoadMore}>
          {loading ? t("loading") : t("loadMore")}
        </button>
      )}
    </aside>
  );
}

function CreateSubmissionForm({
  api,
  namespaces,
  replacing,
  onCancelReplacement,
  onCreated,
  onError,
}: {
  readonly api: SkillAdminApiContract;
  readonly namespaces: readonly string[];
  readonly replacing?: SkillSubmissionViewDto | undefined;
  readonly onCancelReplacement: () => void;
  readonly onCreated: (submission: SkillSubmissionViewDto) => void;
  readonly onError: (error: AdminApiError) => void;
}) {
  const { t } = useAdminCopy();
  const [form, setForm] = useState<CreateFormState>(() =>
    replacing === undefined
      ? emptyCreateForm
      : {
          canonicalKey: replacing.canonicalKey,
          displayName: replacing.displayName,
          publisher: replacing.publisher,
          description: replacing.description,
          compatibility: replacing.compatibility,
          sourceUrl: replacing.sourceUrl,
          sourceRevision: replacing.sourceRevision,
        },
  );
  const touchedFieldsRef = useRef<Set<keyof CreateFormState>>(new Set());
  const [files, setFiles] = useState<readonly File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [metadataFeedback, setMetadataFeedback] = useState<
    | Readonly<{ kind: "success" | "notice"; message: (translate: AdminTranslate) => string }>
    | undefined
  >();

  useEffect(() => {
    let active = true;
    if (files.length === 0) {
      setMetadataFeedback(undefined);
      return () => {
        active = false;
      };
    }
    void extractSkillMetadataPrefill(files)
      .then((prefill) => {
        if (!active) return;
        if (prefill.recognizedLabels.length === 0) {
          setMetadataFeedback({
            kind: "notice",
            message: (translate) => translate("skillMdNoMetadata"),
          });
          return;
        }
        setForm((current) => {
          const next = { ...current };
          for (const [field, value] of Object.entries(prefill.values) as [
            keyof CreateFormState,
            string | undefined,
          ][]) {
            if (value === undefined) continue;
            // 绝不覆盖用户已经手动编辑过的字段（例如显示名称、简介）。
            if (touchedFieldsRef.current.has(field)) continue;
            next[field] = value;
          }
          if (replacing !== undefined) {
            next.canonicalKey = replacing.canonicalKey;
            next.publisher = replacing.publisher;
          }
          return next;
        });
        setMetadataFeedback({
          kind: "success",
          message: (translate) =>
            translate("skillMdAutoFilled", skillMetadataLabels(prefill, translate)),
        });
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setMetadataFeedback({
          kind: "notice",
          message: (translate) =>
            translate(reason instanceof SkillMetadataError ? reason.copyKey : "skillMdParseError"),
        });
      });
    return () => {
      active = false;
    };
  }, [files, replacing]);

  const update = (field: keyof CreateFormState, value: string) => {
    touchedFieldsRef.current.add(field);
    setForm((current) => ({ ...current, [field]: value }));
  };
  const appendFiles = (incoming: FileList | null) => {
    if (incoming === null) return;
    setFiles((current) => mergeSelectedFiles(current, [...incoming]));
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (files.length === 0) {
      onError(new AdminApiError(t("selectAtLeastOneFile"), 400, false));
      return;
    }
    if (files.length > maxSubmissionFiles) {
      onError(new AdminApiError(t("fileCountLimit", maxSubmissionFiles), 400, false));
      return;
    }
    setSubmitting(true);
    try {
      const preparedFiles = await filesToRequests(files);
      const submission = await api.createSubmission({
        ...prepareCreateMetadata(form),
        files: [...preparedFiles],
      });
      touchedFieldsRef.current.clear();
      setForm(emptyCreateForm);
      setFiles([]);
      onCreated(submission);
    } catch (reason) {
      onError(presentError(reason));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="create-panel" aria-label={t("uploadSkillPackage")}>
      <h2>{replacing ? t("uploadUpdateFor", replacing.displayName) : t("skillPackageInfo")}</h2>
      <form className="create-form" onSubmit={(event) => void submit(event)}>
        <div className="form-grid">
          <label>
            {t("canonicalKey")}
            <input
              required
              readOnly={replacing !== undefined}
              maxLength={128}
              pattern="[a-z0-9][a-z0-9._-]{0,127}"
              placeholder={
                namespaces[0] === undefined ? "code-review" : `${namespaces[0]}.code-review`
              }
              value={form.canonicalKey}
              onChange={(event) => update("canonicalKey", event.target.value)}
            />
          </label>
          <label>
            {t("displayName")}
            <input
              required
              maxLength={200}
              value={form.displayName}
              onChange={(event) => update("displayName", event.target.value)}
            />
          </label>
          <label>
            {t("publisher")}
            <input
              required
              maxLength={200}
              value={form.publisher}
              readOnly={replacing !== undefined}
              onChange={(event) => update("publisher", event.target.value)}
            />
          </label>
          <label className="wide-field">
            {t("toolDescription")}
            <textarea
              required
              maxLength={2048}
              rows={3}
              value={form.description}
              onChange={(event) => update("description", event.target.value)}
            />
          </label>
        </div>
        <details className="advanced-metadata">
          <summary>{t("advancedProvenance")}</summary>
          <div className="form-grid">
            <label className="wide-field">
              {t("upstreamRepoUrl")}
              <input
                type="url"
                maxLength={2048}
                placeholder="https://github.com/owner/repository"
                value={form.sourceUrl ?? ""}
                onChange={(event) => update("sourceUrl", event.target.value)}
              />
            </label>
            <label>
              {t("upstreamCommitOrVersion")}
              <input
                maxLength={200}
                placeholder={t("commitShaOrTag")}
                value={form.sourceRevision ?? ""}
                onChange={(event) => update("sourceRevision", event.target.value)}
              />
            </label>
          </div>
        </details>
        <fieldset className="file-picker">
          <legend>{t("skillPackageFiles")}</legend>
          <p>{t("skillFilesHint")}</p>
          <div className="file-picker-actions">
            <label className="file-button">
              {t("selectFiles")}
              <input type="file" multiple onChange={(event) => appendFiles(event.target.files)} />
            </label>
            <label className="file-button secondary">
              {t("selectDirectory")}
              <input
                ref={(node) => {
                  node?.setAttribute("webkitdirectory", "");
                }}
                type="file"
                multiple
                onChange={(event) => appendFiles(event.target.files)}
              />
            </label>
            {files.length > 0 && (
              <button type="button" className="quiet-button" onClick={() => setFiles([])}>
                {t("clear")}
              </button>
            )}
          </div>
          <div className="selected-files" aria-live="polite">
            {files.length === 0
              ? t("noFilesSelected")
              : t(
                  "filesSelectedSize",
                  files.length,
                  formatBytes(files.reduce((sum, file) => sum + file.size, 0)),
                )}
          </div>
          {metadataFeedback !== undefined && (
            <div
              className={`metadata-feedback metadata-feedback-${metadataFeedback.kind}`}
              role="status"
            >
              {metadataFeedback.message(t)}
            </div>
          )}
          {files.length > 0 && (
            <ul className="selected-file-list">
              {files.slice(0, 8).map((file) => (
                <li key={resolvePackagePath(file)}>{resolvePackagePath(file)}</li>
              ))}
              {files.length > 8 && <li>{t("moreFiles", files.length - 8)}</li>}
            </ul>
          )}
        </fieldset>
        <div className="form-actions">
          <button type="submit" className="quiet-button" disabled={submitting}>
            {submitting ? t("uploadingAndValidating") : t("uploadAndPreview")}
          </button>
          {replacing !== undefined && (
            <button
              type="button"
              className="quiet-button"
              onClick={onCancelReplacement}
              disabled={submitting}
            >
              {t("cancelUpdate")}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

function StatusActions({
  submission,
  busy,
  onPublish,
  onRevoke,
  onReplace,
}: {
  readonly submission: SkillSubmissionViewDto;
  readonly busy: boolean;
  readonly onPublish: () => void;
  readonly onRevoke: (publication: NonNullable<SkillSubmissionViewDto["currentPublished"]>) => void;
  readonly onReplace: () => void;
}) {
  const { t } = useAdminCopy();
  const [confirmingRevoke, setConfirmingRevoke] = useState(false);
  const published =
    submission.currentPublished ??
    (submission.status === "published"
      ? { submissionId: submission.submissionId, versionToken: submission.versionToken }
      : undefined);
  const revokingCurrentUpload = published?.submissionId === submission.submissionId;

  return (
    <section className="action-panel" aria-label={t("statusActions")}>
      <div>
        <h3>{t("availableActions")}</h3>
      </div>
      {["draft", "submitted", "approved"].includes(submission.status) && (
        <div className="publish-actions">
          <p>
            {submission.currentPublished === undefined
              ? t("afterPublishUsersCanInstall")
              : t("publishedStaysNewInstalls")}
          </p>
          <button type="button" className="quiet-button" disabled={busy} onClick={onPublish}>
            {t("publishSkill")}
          </button>
        </div>
      )}
      {published !== undefined && (
        <div className="review-actions">
          {confirmingRevoke ? (
            <div role="alert" aria-label={t("unpublishConfirmTitle")}>
              <p>
                {t("unpublishConsequence")}
                {revokingCurrentUpload ? "" : t("uploadStaysUnpublished")}
              </p>
              <button
                type="button"
                className="danger-button"
                disabled={busy}
                onClick={() => onRevoke(published)}
              >
                {t("confirmUnpublish")}
              </button>
              <button
                type="button"
                className="quiet-button"
                disabled={busy}
                onClick={() => setConfirmingRevoke(false)}
              >
                {t("cancel")}
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="danger-button"
              disabled={busy}
              onClick={() => setConfirmingRevoke(true)}
            >
              {revokingCurrentUpload ? t("unpublishSkill") : t("unpublishCurrentlyPublished")}
            </button>
          )}
        </div>
      )}
      {(submission.status === "rejected" || submission.status === "revoked") && (
        <p className="terminal-note">{t("packageUnpublishedHint")}</p>
      )}
      <button type="button" className="quiet-button" disabled={busy} onClick={onReplace}>
        {t("uploadUpdate")}
      </button>
      {busy && <span className="working-note">{t("saving")}</span>}
    </section>
  );
}

function SubmissionDetail({
  submission,
  busy,
  onPublish,
  onRevoke,
  onReplace,
}: {
  readonly submission: SkillSubmissionViewDto;
  readonly busy: boolean;
  readonly onPublish: () => void;
  readonly onRevoke: (publication: NonNullable<SkillSubmissionViewDto["currentPublished"]>) => void;
  readonly onReplace: () => void;
}) {
  const { t } = useAdminCopy();
  const sourceUrl = safeSourceUrl(submission.sourceUrl);
  const versionDisplay = resolveSkillSubmissionVersionLabel(submission);
  return (
    <article className="detail-panel">
      <header className="detail-header">
        <div>
          <span className="eyebrow">
            {submission.canonicalKey} · {versionDisplay}
          </span>
          <h2 className="admin-section-title">{submission.displayName}</h2>
          <p>{submission.publisher}</p>
        </div>
        <span className={`status large status-${submission.status}`}>
          {statusLabels(t)[submission.status]}
        </span>
      </header>

      <section className="summary-card" aria-label={t("requestSummary")}>
        <div className="summary-description">
          <span className="eyebrow">{t("summary")}</span>
          <p>{submission.description}</p>
        </div>
        <dl className="summary-grid">
          <div>
            <dt>{t("files")}</dt>
            <dd>{submission.fileCount}</dd>
          </div>
          <div>
            <dt>{t("packageSize")}</dt>
            <dd>{formatBytes(submission.totalBytes)}</dd>
          </div>
          <div>
            <dt>{t("securityStatus")}</dt>
            <dd>{t("restricted")}</dd>
          </div>
        </dl>
      </section>

      {submission.rejectionReason !== undefined && (
        <section className="reason-card" aria-label={t("rejectionReason")}>
          <strong>{t("rejectionReason")}</strong>
          <p>{submission.rejectionReason}</p>
        </section>
      )}

      <details className="metadata-card" aria-label={t("requestMetadata")}>
        <summary>{t("versionAndSource")}</summary>
        <dl className="metadata-grid">
          <div>
            <dt>{t("formatCompatibility")}</dt>
            <dd>{submission.compatibility}</dd>
          </div>
          <div>
            <dt>{t("version")}</dt>
            <dd title={submission.version}>{versionDisplay}</dd>
          </div>
          <div>
            <dt>{t("upstreamCommitOrVersion")}</dt>
            <dd>{submission.sourceRevision || t("notDeclared")}</dd>
          </div>
          <div>
            <dt>{t("sourceUrl")}</dt>
            <dd>
              {submission.sourceUrl.length === 0 ? (
                t("notDeclared")
              ) : sourceUrl === undefined ? (
                submission.sourceUrl
              ) : (
                <a href={sourceUrl} target="_blank" rel="noreferrer">
                  {submission.sourceUrl}
                </a>
              )}
            </dd>
          </div>
          <div>
            <dt>{t("packageDigest")}</dt>
            <dd title={submission.packageDigest}>{displayDigest(submission.packageDigest)}</dd>
          </div>
          <div>
            <dt>{t("entryDigest")}</dt>
            <dd title={submission.entrypointDigest}>
              {displayDigest(submission.entrypointDigest)}
            </dd>
          </div>
          <div>
            <dt>{t("createdAt")}</dt>
            <dd>{formatDate(submission.createdAt, t)}</dd>
          </div>
          <div>
            <dt>{t("updatedTime")}</dt>
            <dd>{formatDate(submission.updatedAt, t)}</dd>
          </div>
        </dl>
      </details>

      <section className="entrypoint-card" aria-label="SKILL.md">
        <div className="section-heading">
          <h3>SKILL.md</h3>
          <span>
            {formatBytes(new TextEncoder().encode(submission.entrypointMarkdown).byteLength)}
          </span>
        </div>
        <pre>{submission.entrypointMarkdown}</pre>
      </section>

      <section className="files-card" aria-label={t("fileList")}>
        <div className="section-heading">
          <h3>{t("fileList")}</h3>
          <span>{t("itemCount", submission.files.length)}</span>
        </div>
        <div className="file-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>{t("path")}</th>
                <th>{t("mediaType")}</th>
                <th>{t("size")}</th>
                <th>{t("summary")}</th>
              </tr>
            </thead>
            <tbody>
              {submission.files.map((file) => (
                <tr key={file.path}>
                  <td>{file.path}</td>
                  <td>{file.mediaType}</td>
                  <td>{formatBytes(file.sizeBytes)}</td>
                  <td title={file.contentDigest}>{displayDigest(file.contentDigest)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <StatusActions
        submission={submission}
        busy={busy}
        onPublish={onPublish}
        onRevoke={onRevoke}
        onReplace={onReplace}
      />
    </article>
  );
}

export function SkillConsole({
  apiClient = defaultApi,
  actor,
}: {
  readonly apiClient?: SkillAdminApiContract;
  readonly actor?: AdminControlActor | undefined;
}) {
  const { t } = useAdminCopy();
  const [submissions, setSubmissions] = useState<readonly SkillSubmissionViewDto[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [selected, setSelected] = useState<SkillSubmissionViewDto>();
  const [nextCursor, setNextCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [error, setError] = useState<AdminApiError>();
  const [uploadOpen, setUploadOpen] = useState(false);
  const [replacing, setReplacing] = useState<SkillSubmissionViewDto>();
  const [publicationAccess, setPublicationAccess] =
    useState<Readonly<{ role: SkillPlatformRole; namespaces: readonly string[] }>>();
  const [managedNamespaces, setManagedNamespaces] = useState<readonly SkillNamespaceDto[]>([]);
  const [newNamespace, setNewNamespace] = useState("");
  const [publisherUserId, setPublisherUserId] = useState("");

  const loadFirstPage = useCallback(async () => {
    setLoading(true);
    try {
      const page = await apiClient.listSubmissions();
      setSubmissions(page.items);
      setNextCursor(page.nextCursor);
      setSelectedId((current) =>
        current !== undefined && page.items.some((item) => item.submissionId === current)
          ? current
          : page.items[0]?.submissionId,
      );
      setError(undefined);
    } catch (reason) {
      setError(presentError(reason));
    } finally {
      setLoading(false);
    }
  }, [apiClient]);

  useEffect(() => {
    void loadFirstPage();
  }, [loadFirstPage]);

  const loadNamespaceAccess = useCallback(async () => {
    if (apiClient.getPublicationAccess === undefined) return;
    try {
      const access = await apiClient.getPublicationAccess();
      setPublicationAccess(access);
      if (access.role === "admin" && apiClient.listNamespaces !== undefined) {
        setManagedNamespaces(await apiClient.listNamespaces());
      }
    } catch {
      setPublicationAccess(undefined);
    }
  }, [apiClient]);

  useEffect(() => {
    void loadNamespaceAccess();
  }, [loadNamespaceAccess]);

  useEffect(() => {
    if (selectedId === undefined) {
      setSelected(undefined);
      return;
    }
    let active = true;
    setDetailLoading(true);
    void apiClient
      .getSubmission(selectedId)
      .then((submission) => {
        if (!active) return;
        setSelected(submission);
        setSubmissions((current) =>
          current.map((item) =>
            item.submissionId === submission.submissionId ? submission : item,
          ),
        );
        setError(undefined);
      })
      .catch((reason: unknown) => {
        if (active) setError(presentError(reason));
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiClient, selectedId]);

  const updateSubmission = useCallback((submission: SkillSubmissionViewDto) => {
    setSelected(submission);
    setSubmissions((current) => [
      submission,
      ...current.filter((item) => item.canonicalKey !== submission.canonicalKey),
    ]);
  }, []);

  const runTransition = async (operation: () => Promise<SkillSubmissionViewDto>) => {
    setActionLoading(true);
    try {
      updateSubmission(await operation());
      setError(undefined);
    } catch (reason) {
      setError(presentError(reason));
    } finally {
      setActionLoading(false);
    }
  };

  const selectedSummary = useMemo(
    () => submissions.find((item) => item.submissionId === selectedId),
    [selectedId, submissions],
  );
  const current = selected?.submissionId === selectedId ? selected : selectedSummary;

  return (
    <main className="admin-page agent-page-wide workspace-page skill-page">
      <WorkspacePageHead
        title={publicationAccess?.role === "publisher" ? t("skillSelfPublishing") : t("skills")}
        description={
          publicationAccess?.role === "publisher"
            ? t(
                "publishableNamespaces",
                publicationAccess.namespaces.join("、") || t("noAccessGranted"),
              )
            : undefined
        }
        actions={
          <>
            <Button onClick={() => void loadFirstPage()}>{t("refreshList")}</Button>
            <Button
              type="primary"
              aria-expanded={uploadOpen}
              aria-controls="skill-upload-panel"
              onClick={() => setUploadOpen(!uploadOpen)}
            >
              {uploadOpen ? t("collapseUploadForm") : t("uploadSkillPackage")}
            </Button>
          </>
        }
      />
      {error !== undefined && <ErrorBanner error={error} onDismiss={() => setError(undefined)} />}

      <div id="skill-upload-panel" hidden={!uploadOpen}>
        <CreateSubmissionForm
          key={replacing?.submissionId ?? "new-skill"}
          api={apiClient}
          namespaces={publicationAccess?.namespaces ?? []}
          replacing={replacing}
          onCancelReplacement={() => {
            setReplacing(undefined);
            setUploadOpen(false);
          }}
          onCreated={(submission) => {
            updateSubmission(submission);
            setSelectedId(submission.submissionId);
            setReplacing(undefined);
            setUploadOpen(false);
          }}
          onError={setError}
        />
      </div>

      <div className="workspace-grid">
        <SubmissionList
          items={submissions}
          selectedId={selectedId}
          loading={loading}
          hasMore={nextCursor !== undefined}
          onSelect={setSelectedId}
          onLoadMore={() => {
            if (nextCursor === undefined || loading) return;
            setLoading(true);
            void apiClient
              .listSubmissions(nextCursor)
              .then((page) => {
                setSubmissions((current) => {
                  const byId = new Map(current.map((item) => [item.canonicalKey, item]));
                  for (const item of page.items) byId.set(item.canonicalKey, item);
                  return [...byId.values()];
                });
                setNextCursor(page.nextCursor);
              })
              .catch((reason: unknown) => setError(presentError(reason)))
              .finally(() => setLoading(false));
          }}
        />
        <section className="detail-region" aria-live="polite">
          {detailLoading && current === undefined ? (
            <p className="empty-state large">{t("loadingRequestDetails")}</p>
          ) : current === undefined ? (
            <div className="empty-detail">
              <span aria-hidden="true">◇</span>
              <h2 className="admin-section-title">{t("selectASkill")}</h2>
              <p>{t("uploadPreviewPublishHint")}</p>
            </div>
          ) : (
            <SubmissionDetail
              key={current.submissionId}
              submission={current}
              busy={actionLoading}
              onPublish={() =>
                void runTransition(() =>
                  apiClient.publishSubmission(current.submissionId, {
                    expectedVersionToken: current.versionToken,
                    recommended: true,
                  }),
                )
              }
              onRevoke={(publication) =>
                void runTransition(async () => {
                  const revoked = await apiClient.revokeSubmission(publication.submissionId, {
                    expectedVersionToken: publication.versionToken,
                  });
                  if (publication.submissionId === current.submissionId) return revoked;
                  const { currentPublished: _previous, ...upload } = current;
                  return {
                    ...upload,
                    ...(revoked.currentPublished === undefined
                      ? {}
                      : { currentPublished: revoked.currentPublished }),
                  };
                })
              }
              onReplace={() => {
                setReplacing(current);
                setUploadOpen(true);
                document
                  .getElementById("skill-upload-panel")
                  ?.parentElement?.scrollIntoView?.({ block: "start" });
              }}
            />
          )}
        </section>
      </div>
      {publicationAccess?.role === "admin" && apiClient.createNamespace !== undefined && (
        <details className="skill-access admin-card" aria-label={t("skillNamespaceAndPublishers")}>
          <summary>{t("namespaceAndPublishers")}</summary>
          <form
            className="control-form create-form"
            onSubmit={(event) => {
              event.preventDefault();
              void apiClient
                .createNamespace?.(newNamespace)
                .then(() => {
                  setNewNamespace("");
                  return loadNamespaceAccess();
                })
                .catch((reason: unknown) => setError(presentError(reason)));
            }}
          >
            <label>
              {t("newNamespace")}
              <input
                required
                maxLength={63}
                pattern="[a-z0-9][a-z0-9_-]{0,62}"
                value={newNamespace}
                onChange={(event) => setNewNamespace(event.target.value)}
              />
            </label>
            <Button htmlType="submit">{t("createNamespace")}</Button>
          </form>
          {managedNamespaces.map((namespace) => (
            <section
              key={namespace.namespace}
              aria-label={t("publishersOfNamespace", namespace.namespace)}
            >
              <h3>{namespace.namespace}</h3>
              {namespace.publishers.map((publisher) => (
                <p key={publisher.userId} className="skill-publisher">
                  <UserName userId={publisher.userId} name={publisher.displayName} actor={actor} />
                  <Button
                    onClick={() =>
                      void apiClient
                        .revokeNamespace?.(namespace.namespace, publisher.userId)
                        .then(loadNamespaceAccess)
                        .catch((reason: unknown) => setError(presentError(reason)))
                    }
                  >
                    {t("revokeAccess")}
                  </Button>
                </p>
              ))}
              <form
                className="control-form create-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void apiClient
                    .grantNamespace?.(namespace.namespace, publisherUserId)
                    .then(() => {
                      setPublisherUserId("");
                      return loadNamespaceAccess();
                    })
                    .catch((reason: unknown) => setError(presentError(reason)));
                }}
              >
                <label>
                  {t("publisherUserId")}
                  <input
                    required
                    maxLength={128}
                    value={publisherUserId}
                    onChange={(event) => setPublisherUserId(event.target.value)}
                  />
                </label>
                <Button htmlType="submit">{t("grantPublishAccess")}</Button>
              </form>
            </section>
          ))}
        </details>
      )}
    </main>
  );
}

const { Content, Header, Sider } = Layout;

/** 展示装配（示例后台）只开放部分页面；真实管理台不传入。 */
export interface AdminShowcase {
  readonly available: (pathname: string) => boolean;
  /** 菜单项默认落点没有开放时改用的落点。 */
  readonly menuTargets: Readonly<Record<string, string>>;
  /** 页内链接指向未开放页面时显示的内容。 */
  readonly unavailablePage: ReactNode;
  /** 替换页头的用户端入口。 */
  readonly headerActions: ReactNode;
}

function filterNavigation(
  items: NonNullable<MenuProps["items"]>,
  showcase: AdminShowcase,
): NonNullable<MenuProps["items"]> {
  return items.flatMap((item) => {
    if (item === null) return [];
    if ("children" in item && item.children) {
      const children = filterNavigation(item.children, showcase);
      return children.length > 0 ? [{ ...item, children }] : [];
    }
    const key = String(item.key);
    return showcase.available(showcase.menuTargets[key] ?? key) ? [item] : [];
  });
}

const PLATFORM_SUBMENU_KEY = "platform-management";

const PLATFORM_MENU_KEYS = new Set([
  "/models",
  "/external-tools",
  "/settings",
  "/operations",
  "/run-screening",
  "/access-tokens",
]);

function buildAdminNavigation(
  controlAccess: boolean,
  publicationAccess: boolean,
  userAppEnabled: boolean,
  t: AdminTranslate = zh,
): NonNullable<MenuProps["items"]> {
  if (!controlAccess) {
    return publicationAccess
      ? [{ key: "/skills", icon: <AppstoreAddOutlined aria-hidden="true" />, label: t("skills") }]
      : [];
  }
  return [
    { key: "/agent-definitions", icon: <RobotOutlined aria-hidden="true" />, label: "Agent" },
    {
      key: "/evaluations",
      icon: <ExperimentOutlined aria-hidden="true" />,
      label: t("navEvaluationsTop"),
      ...{ "aria-label": t("navEvaluationsTop") },
    },
    {
      key: "/user-app",
      icon: <GlobalOutlined aria-hidden="true" />,
      label: (
        <span className="platform-nav-user-app-label">
          <span>{t("navUserApp")}</span>
          <span className={`platform-nav-pill ${userAppEnabled ? "is-on" : "is-off"}`}>
            {userAppEnabled ? t("statusOn") : t("statusOff")}
          </span>
        </span>
      ),
    },
    {
      key: "/integrations",
      icon: <ShareAltOutlined aria-hidden="true" />,
      label: t("apiAccessTitle"),
    },
    {
      key: PLATFORM_SUBMENU_KEY,
      icon: <SettingOutlined aria-hidden="true" />,
      label: t("navPlatform"),
      children: [
        { key: "/models", icon: <ClusterOutlined aria-hidden="true" />, label: t("navModelGroup") },
        {
          key: "/external-tools",
          icon: <ToolOutlined aria-hidden="true" />,
          label: t("navToolsAndSkills"),
        },
        {
          key: "/settings",
          icon: <ContainerOutlined aria-hidden="true" />,
          label: t("navRuntimeEnvironment"),
        },
        {
          key: "/operations",
          icon: <BarChartOutlined aria-hidden="true" />,
          label: t("navOperations"),
        },
        {
          key: "/run-screening",
          icon: <SafetyCertificateOutlined aria-hidden="true" />,
          label: t("screeningNavSettings"),
        },
        {
          key: "/access-tokens",
          icon: <IdcardOutlined aria-hidden="true" />,
          label: t("navAdminCredentials"),
        },
      ],
    },
  ];
}

const pageTitles = (t: AdminTranslate = zh): Readonly<Record<string, string>> => ({
  "/user-app": t("navUserApp"),
  "/operations": t("navOperations"),
  "/external-tools": t("navExternalTools"),
  "/web-tools": t("webTools"),
  "/integrations": t("apiAccessTitle"),
  "/playground": "Playground",
  "/evaluations": t("evaluationSuites"),
  "/agent-definitions": t("agents"),
  "/runs": t("runsTab"),
  "/run-screening": t("screeningSettingsTitle"),
  "/access-tokens": t("adminAccessTokens"),
  "/models": t("navModels"),
  "/memory": t("navMemory"),
  "/sandboxes": t("navSandboxes"),
  "/skills": t("skills"),
  "/settings": t("navRunSettings"),
  "/runtime-config": t("transferTab"),
});

/** 菜单与页头按一级路径匹配；Run 详情与评测子路由归属其列表菜单项。 */
function pageKey(pathname: string): string {
  return `/${pathname.split("/")[1] ?? ""}`;
}

function menuKey(pathname: string, controlAccess: boolean): string {
  const page = pageKey(pathname);
  if (page === "/playground" || page === "/runs") return "/agent-definitions";
  if (page === "/memory" || page === "/sandboxes" || page === "/runtime-config") return "/settings";
  if (page === "/web-tools" || (page === "/skills" && controlAccess)) return "/external-tools";
  return page;
}

function LegacyAdminRoute({ to, tab }: { to: string; tab?: string }) {
  const { search, hash } = useLocation();
  const params = new URLSearchParams(search);
  if (tab !== undefined) params.set("tab", tab);
  return <Navigate to={{ pathname: to, search: params.toString(), hash }} replace />;
}

function PlatformContent({
  showcase,
  isAgentWorkspace = false,
  children,
}: {
  readonly showcase: AdminShowcase | undefined;
  readonly isAgentWorkspace?: boolean | undefined;
  readonly children: ReactNode;
}) {
  const { pathname } = useLocation();
  const unavailable = showcase !== undefined && pathname !== "/" && !showcase.available(pathname);
  return (
    <Content className={`platform-content${isAgentWorkspace ? " is-agent-workspace" : ""}`}>
      {unavailable ? showcase.unavailablePage : children}
    </Content>
  );
}

const ShowcaseContext = createContext<AdminShowcase | undefined>(undefined);

function AdminSectionNav({
  label,
  links,
}: {
  label: string;
  links: ReadonlyArray<readonly [path: string, label: string]>;
}) {
  const { search } = useLocation();
  const showcase = useContext(ShowcaseContext);
  const visible = showcase ? links.filter(([path]) => showcase.available(path)) : links;
  return (
    <nav className="admin-section-nav" aria-label={label}>
      {visible.map(([path, title]) => (
        <NavLink
          key={path}
          to={{ pathname: path, search: search === "?setup=1" ? search : "" }}
          end={
            path !== "/external-tools" || links.some(([href]) => href === "/external-tools/http")
          }
        >
          {title}
        </NavLink>
      ))}
    </nav>
  );
}

function AdminSectionLayout(props: Parameters<typeof AdminSectionNav>[0]) {
  return (
    <>
      <AdminSectionNav {...props} />
      <Outlet />
    </>
  );
}

const agentEvaluationPath = (definitionId: string, view: EvaluationView = {}) =>
  `/agent-definitions/${encodeURIComponent(definitionId)}?${writeEvaluationView(view)}`;

const suitePath = (suiteId: string, rest = "") =>
  `/evaluations/${encodeURIComponent(suiteId)}${rest}`;

/** 进入 Agent「评测」页签时带上来处，页签顶栏据此返回。 */
function evaluationEntry(view: EvaluationView, backTo: string, backLabel: string) {
  return { backTo, backLabel, entry: evaluationEntryKey(view) };
}

const evaluationEntryKey = (view: EvaluationView) =>
  `${view.run ?? ""}|${view.compare?.join(",") ?? ""}`;

function EvaluationSuitesListRoute({
  api,
  agents,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: AgentDefinitionApiContract;
}) {
  const { t } = useAdminCopy();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const definitionId = searchParams.get("definitionId");
  if (definitionId) {
    const revisionId = searchParams.get("revisionId") ?? undefined;
    return <Navigate to={agentEvaluationPath(definitionId, { revisionId })} replace />;
  }
  return (
    <EvaluationSuitesPage
      api={api}
      agents={agents}
      {...(searchParams.get("includeArchived") === "1" ? { initialIncludeArchived: true } : {})}
      onOpenSuite={(suiteId, tab) =>
        navigate(suitePath(suiteId, tab === "records" ? "/records" : ""))
      }
      onOpenLaunch={(suiteId) =>
        navigate(suiteId ? suitePath(suiteId, "/launch") : "/evaluations/launch")
      }
      onOpenAgent={(id, suiteId) => {
        const view = { suiteId };
        navigate(agentEvaluationPath(id, view), {
          state: evaluationEntry(view, "/evaluations", t("evaluationSuites")),
        });
      }}
    />
  );
}

/** 旧结果矩阵网址 `?batchIds=`：一个批次到那次评测，两个到对比，更多到 Agent 评测记录。 */
function LegacyBatchesRoute({
  api,
  agents,
  suiteId,
  batchIds,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: AgentDefinitionApiContract;
  readonly suiteId: string;
  readonly batchIds: readonly string[];
}) {
  const { t } = useAdminCopy();
  const { session } = useEvaluationSessionIdentity(api);
  const batches = useQuery({
    queryKey: evaluationRedesignKey(session, "legacy-batches", batchIds.join(",")),
    queryFn: async () => {
      const found = await Promise.all(batchIds.slice(0, 2).map((id) => api.getBatch(suiteId, id)));
      return Promise.all(
        found.map(async (batch) => {
          // 版本号只用来定基线，读不到时按时间排。
          const versions = await agents
            .listAgentRevisions(batch.target.definitionId)
            .catch(() => undefined);
          const version = versions?.items.find((item) => item.id === batch.target.revisionId);
          return { ...batch, revision: version?.revision };
        }),
      );
    },
    gcTime: 0,
    retry: false,
  });
  if (batches.isError) return <Navigate to={suitePath(suiteId, "/records")} replace />;
  if (!batches.data) return <Spin aria-label={t("loading")} />;
  const [base, other] = [...batches.data].sort(baselineFirst);
  if (!base) return <Navigate to={suitePath(suiteId)} replace />;
  const view: EvaluationView =
    batchIds.length === 1
      ? { suiteId, run: base.batchId }
      : batchIds.length === 2 && other
        ? { suiteId, compare: [base.batchId, other.batchId] }
        : { suiteId, highlight: batchIds };
  return <Navigate to={agentEvaluationPath((other ?? base).target.definitionId, view)} replace />;
}

function EvaluationSuiteDetailRoute({
  api,
  agents,
  tab,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: AgentDefinitionApiContract;
  readonly tab: "cases" | "records";
}) {
  const { t } = useAdminCopy();
  const navigate = useNavigate();
  const { suiteId } = useParams();
  const [searchParams] = useSearchParams();
  if (suiteId === undefined) return <Navigate to="/evaluations" replace />;
  const batchIds = searchParams.get("batchIds")?.split(",").filter(Boolean) ?? [];
  if (batchIds.length > 0) {
    return <LegacyBatchesRoute api={api} agents={agents} suiteId={suiteId} batchIds={batchIds} />;
  }
  const definitionId = searchParams.get("definitionId");
  if (definitionId) {
    return <Navigate to={agentEvaluationPath(definitionId, { suiteId })} replace />;
  }
  const openAgent = (id: string, view: EvaluationView) =>
    navigate(agentEvaluationPath(id, view), {
      state: evaluationEntry(view, suitePath(suiteId, "/records"), t("evrBackToRecords")),
    });
  return (
    <EvaluationSuiteDetailPage
      key={suiteId}
      api={api}
      agents={agents}
      suiteId={suiteId}
      tab={tab}
      onBack={() => navigate("/evaluations")}
      onOpenLaunch={(id) => navigate(suitePath(id, "/launch"))}
      onOpenAgent={(id) => openAgent(id, { suiteId })}
      onCompare={(id, compare) => openAgent(id, { suiteId, compare })}
      onOpenRun={(tenantId, runId) =>
        navigate(runPath(tenantId, runId), { state: { runBack: t("evrBackToRun") } })
      }
      onTabChange={(next) =>
        navigate(suitePath(suiteId, next === "records" ? "/records" : ""), { replace: true })
      }
    />
  );
}

function EvaluationLaunchRoute({
  api,
  agents,
  controlApi,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: AgentDefinitionApiContract;
  readonly controlApi: AdminControlApiContract;
}) {
  const navigate = useNavigate();
  const { suiteId } = useParams();
  const [searchParams] = useSearchParams();
  const definitionId = searchParams.get("definitionId") ?? undefined;
  const revisionId = searchParams.get("revisionId") ?? undefined;
  const back = suiteId ? suitePath(suiteId) : "/evaluations";
  const loadPinnedModelCatalog =
    typeof controlApi.listModelProviders === "function"
      ? async () => {
          try {
            return buildPinnedModelCatalog(await controlApi.listModelProviders());
          } catch {
            return [];
          }
        }
      : undefined;
  return (
    <EvaluationLaunchPage
      api={api}
      agents={agents}
      loadPinnedModelCatalog={loadPinnedModelCatalog}
      {...(suiteId === undefined ? {} : { initialSuiteId: suiteId })}
      {...(definitionId === undefined
        ? {}
        : {
            initialTarget: {
              definitionId,
              ...(revisionId === undefined ? {} : { revisionId }),
            },
          })}
      onBack={() => navigate(back)}
      onLaunched={(launchedSuiteId, batchIds, definitionIds) => {
        const [only] = definitionIds;
        navigate(
          only !== undefined && definitionIds.length === 1
            ? agentEvaluationPath(only, { suiteId: launchedSuiteId, highlight: batchIds })
            : suitePath(launchedSuiteId, "/records"),
        );
      }}
      onOpenSuite={(id) => navigate(suitePath(id))}
    />
  );
}

const runPath = (tenantId: string, runId: string) =>
  `/runs/${encodeURIComponent(tenantId)}/${encodeURIComponent(runId)}`;

/** 旧筛查批次网址：批次限定了 Agent 时转到该 Agent 的运行记录，否则原地显示。 */
function LegacyScreeningBatchRoute({
  screeningApi,
  runApi,
  agentApi,
  evaluationApi,
  tenantApi,
  canPublishSkills,
}: {
  readonly screeningApi: RunScreeningApiContract;
  readonly runApi: RunExplorerApiContract;
  readonly agentApi: AgentDefinitionApiContract;
  readonly evaluationApi: EvaluationRedesignApiContract;
  readonly tenantApi?: Pick<IntegrationApi, "listTenants"> | undefined;
  readonly canPublishSkills: boolean;
}) {
  const { t } = useAdminCopy();
  const navigate = useNavigate();
  const { tenantId, batchId, groupId } = useParams();
  const target = useMemo(
    () =>
      groupId !== undefined
        ? { groupId }
        : tenantId !== undefined && batchId !== undefined
          ? { tenantId, batchId }
          : undefined,
    [batchId, groupId, tenantId],
  );
  const [owner, setOwner] = useState<{ readonly id: string | undefined }>();
  useEffect(() => {
    if (!target) return;
    let active = true;
    void (
      target.groupId !== undefined
        ? screeningApi.getGroup(target.groupId)
        : screeningApi.getBatch(target.tenantId, target.batchId)
    )
      .then((batch) => {
        if (active) setOwner({ id: batch.scope.agentDefinitionIds?.[0] });
      })
      // 读不到时原地显示，由详情页说明原因。
      .catch(() => {
        if (active) setOwner({ id: undefined });
      });
    return () => {
      active = false;
    };
  }, [screeningApi, target]);

  if (target === undefined) return <Navigate to="/agent-definitions" replace />;
  if (!owner) return <Spin aria-label={t("loading")} />;
  if (owner.id) {
    const search = writeRunsView(new URLSearchParams(), { screening: true, batch: target });
    return <Navigate to={`${agentPath(owner.id)}?${search}`} replace />;
  }
  return (
    <RunScreeningDetailPage
      key={groupId ?? `${tenantId}/${batchId}`}
      {...target}
      onOpenGroup={(next) => navigate(`/evaluations/screening/groups/${encodeURIComponent(next)}`)}
      screeningApi={screeningApi}
      runApi={runApi}
      agentApi={agentApi}
      evaluationApi={evaluationApi}
      {...(tenantApi === undefined ? {} : { tenantApi })}
      parent={{ label: t("backToAgentList"), onBack: () => navigate("/agent-definitions") }}
      onOpenRun={(tid, rid) =>
        navigate(runPath(tid, rid), { state: { runBack: t("runsBackToScreening") } })
      }
      onOpenAgent={(defId) => navigate(agentPath(defId))}
      onOpenSettings={() => navigate("/run-screening")}
      onOpenSuite={(id) => navigate(`/evaluations/${encodeURIComponent(id)}/cases`)}
      onOpenSandboxes={() => navigate("/sandboxes")}
      {...(canPublishSkills ? { onOpenSkills: () => navigate("/skills") } : {})}
    />
  );
}

/** 旧运行记录列表网址：带 Agent 时转到它的运行记录，保留其余筛选。 */
function LegacyRunsRoute() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const definitionId = params.get("agentDefinitionId");
  if (!definitionId) return <Navigate replace to="/agent-definitions" />;
  params.delete("agentDefinitionId");
  params.set("tab", "runs");
  return <Navigate replace to={`${agentPath(definitionId)}?${params}`} />;
}

/**
 * 只知道运行、不知道 Agent 的入口都走这里：读到所属 Agent 就转过去，
 * 没有所属 Agent 的运行原地显示详情。
 */
function RunOwnerRoute({
  api,
  agentApi,
  modelProviderApi,
  screeningApi,
  evaluationApi,
  canPublishSkills,
}: {
  readonly api: RunExplorerApiContract;
  readonly agentApi: AgentDefinitionApiContract;
  readonly modelProviderApi?:
    | Partial<Pick<AdminControlApiContract, "listModelProviders">>
    | undefined;
  readonly screeningApi: RunScreeningApiContract;
  readonly evaluationApi: EvaluationRedesignApiContract;
  readonly canPublishSkills: boolean;
}) {
  const navigate = useNavigate();
  const { t } = useAdminCopy();
  const { search, state } = useLocation();
  const { tenantId, runId } = useParams();
  const [owner, setOwner] = useState<{ readonly key: string; readonly id: string | undefined }>();
  const key = `${tenantId}/${runId}`;
  useEffect(() => {
    if (tenantId === undefined || runId === undefined) return;
    let active = true;
    const settle = (id: string | undefined) => {
      if (active) setOwner({ key: `${tenantId}/${runId}`, id });
    };
    void api
      .getRun(tenantId, runId)
      .then((detail) => settle(detail.run.agentDefinitionId ?? undefined))
      // 读不到时原地显示，由详情页说明原因。
      .catch(() => settle(undefined));
    return () => {
      active = false;
    };
  }, [api, runId, tenantId]);

  if (tenantId === undefined || runId === undefined) {
    return <Navigate to="/agent-definitions" replace />;
  }
  if (owner?.key !== key) return <Spin aria-label={t("loading")} />;
  if (owner.id) {
    return (
      <Navigate
        replace
        to={agentRunPath(owner.id, tenantId, runId, new URLSearchParams(search))}
        state={state}
      />
    );
  }
  const backLabel = runBackLabel(state);
  return (
    <RunTrace
      key={key}
      api={api}
      agentApi={agentApi}
      modelProviderApi={modelProviderApi}
      screeningApi={screeningApi}
      evaluationApi={evaluationApi}
      tenantId={tenantId}
      runId={runId}
      onBack={() => (backLabel ? navigate(-1) : navigate("/agent-definitions"))}
      backLabel={backLabel ?? t("backToAgentList")}
      onOpenAgent={(definitionId) => navigate(agentPath(definitionId))}
      onOpenSuite={(id) => navigate(`/evaluations/${encodeURIComponent(id)}/cases`)}
      onOpenSandboxes={() => navigate("/sandboxes")}
      {...(canPublishSkills ? { onOpenSkills: () => navigate("/skills") } : {})}
    />
  );
}

function UserAppSettingsRoute({
  controlApi,
  agentApi,
  userAppSettings,
  onUserAppChanged,
}: {
  readonly controlApi: AdminControlApiContract;
  readonly agentApi: AgentDefinitionApiContract;
  readonly userAppSettings?: UserAppSettingsDto | undefined;
  readonly onUserAppChanged: (next: UserAppSettingsDto) => void;
}) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab");
  const bindingTarget = searchParams.get("bind");
  const bindingRevision = searchParams.get("revision");
  const bindingGeneration = searchParams.get("generation");
  const initialTab: UserAppSettingsTab =
    rawTab === "auth" || rawTab === "features" || rawTab === "branding" ? rawTab : "binding";
  return (
    <UserAppSettingsPage
      controlApi={controlApi}
      agentApi={agentApi}
      initialTab={initialTab}
      userAppSettings={userAppSettings}
      {...(bindingTarget && bindingRevision && bindingGeneration
        ? {
            bindingProposal: {
              definitionId: bindingTarget,
              revisionId: bindingRevision,
              generation: bindingGeneration,
            },
          }
        : {})}
      onDismissBindingProposal={() => {
        const next = new URLSearchParams(searchParams);
        next.delete("bind");
        next.delete("revision");
        next.delete("generation");
        setSearchParams(next, { replace: true });
      }}
      onUserAppChanged={onUserAppChanged}
      onTabChange={(tab) => {
        const next = new URLSearchParams(searchParams);
        if (tab === "binding") next.delete("tab");
        else next.set("tab", tab);
        setSearchParams(next, { replace: true });
      }}
      onOpenAgent={(definitionId) =>
        navigate(`/agent-definitions/${encodeURIComponent(definitionId)}`)
      }
    />
  );
}

function AgentDefinitionsRoute({
  api,
  playgroundRunApi,
  kind,
  onboardingApi,
  evaluationRedesignApi,
  controlApi,
  skillApi,
  canPublishSkills,
  userAppSettings,
  onUpdateUserApp,
  runs,
}: {
  /** 「运行记录」页签用的接口；只有详情页需要。 */
  readonly runs?:
    | {
        readonly api: RunExplorerApiContract;
        readonly screeningApi: RunScreeningApiContract;
        readonly tenantApi?: Pick<IntegrationApi, "listTenants"> | undefined;
      }
    | undefined;
  readonly api: AgentDefinitionApiContract;
  readonly playgroundRunApi?: RunExplorerApiContract | undefined;
  readonly kind: "list" | "create" | "detail";
  readonly onboardingApi?: AgentOnboardingApi;
  readonly evaluationRedesignApi: EvaluationRedesignApiContract;
  readonly controlApi: AdminControlApiContract;
  readonly skillApi?: SkillAdminApiContract | undefined;
  readonly canPublishSkills?: boolean | undefined;
  readonly userAppSettings?: UserAppSettingsDto | undefined;
  readonly onUpdateUserApp?:
    | ((input: UpdateUserAppSettingsInput) => Promise<UserAppSettingsDto>)
    | undefined;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { definitionId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const runsBack = useRunsBack();
  const { t } = useAdminCopy();
  const base = "/agent-definitions";
  if (kind === "detail" && definitionId === undefined) return <Navigate to={base} replace />;
  const rawTab = searchParams.get("tab");
  const initialTab =
    rawTab === "overview" ||
    rawTab === "config" ||
    rawTab === "verify" ||
    rawTab === "runs" ||
    rawTab === "delivery" ||
    rawTab === "tools" ||
    rawTab === "versions" ||
    rawTab === "evaluations"
      ? rawTab
      : undefined;
  const initialRevisionId = searchParams.get("revisionId") ?? undefined;
  const initialOpenRestore = searchParams.get("action") === "restore";
  const cliPublicationId = searchParams.get("confirmPublication");
  const loadPlatformDefaults =
    typeof controlApi.overview === "function"
      ? async () => {
          const overview = await controlApi.overview();
          const model = overview.activeModel?.configuration;
          return {
            modelSummary: model ? `${model.displayName} / ${model.defaultModelId}` : undefined,
            memoryEnabled:
              overview.activeMemory?.configuration.enabled ?? (model ? false : undefined),
          };
        }
      : undefined;
  const loadPinnedModelCatalog =
    typeof controlApi.listModelProviders === "function"
      ? async () => {
          try {
            return buildPinnedModelCatalog(await controlApi.listModelProviders());
          } catch {
            return [];
          }
        }
      : undefined;
  const loadWebToolsConfiguration =
    typeof controlApi.getWebToolsConfiguration === "function"
      ? async () => {
          try {
            return await controlApi.getWebToolsConfiguration?.();
          } catch {
            return undefined;
          }
        }
      : undefined;
  const evaluationView = readEvaluationView(searchParams);
  const entry = location.state as ReturnType<typeof evaluationEntry> | null;
  const atEntry =
    !isEvaluationSubview(evaluationView) || entry?.entry === evaluationEntryKey(evaluationView);
  const evaluationNav =
    definitionId === undefined
      ? undefined
      : {
          view: evaluationView,
          onView: (view: EvaluationView, options?: { readonly replace?: boolean }) =>
            navigate(agentEvaluationPath(definitionId, view), {
              replace: options?.replace === true,
              state: location.state,
            }),
          back:
            entry?.backTo && atEntry
              ? { label: entry.backLabel, onClick: () => navigate(entry.backTo) }
              : undefined,
          onOpenAgent: (id: string, view: EvaluationView) =>
            navigate(agentEvaluationPath(id, view)),
        };
  return (
    <AgentDefinitionsPage
      api={api}
      onboardingApi={onboardingApi}
      destination={
        kind === "detail"
          ? {
              kind,
              id: definitionId ?? "",
              ...(initialTab ? { initialTab } : {}),
              ...(initialRevisionId ? { initialRevisionId } : {}),
              ...(initialOpenRestore ? { initialOpenRestore: true } : {}),
              ...(cliPublicationId
                ? {
                    cliPublication: {
                      id: cliPublicationId,
                      close: () => {
                        const next = new URLSearchParams(searchParams);
                        next.delete("confirmPublication");
                        setSearchParams(next, { replace: true });
                      },
                    },
                  }
                : {}),
            }
          : { kind }
      }
      evaluationRedesignApi={evaluationRedesignApi}
      evaluationNav={evaluationNav}
      runsNav={
        runs === undefined || definitionId === undefined
          ? undefined
          : {
              back: runsBack,
              render: (agent) => (
                <AgentRunsTab
                  key={definitionId}
                  api={runs.api}
                  screeningApi={runs.screeningApi}
                  tenantApi={runs.tenantApi}
                  agentApi={api}
                  modelProviderApi={controlApi}
                  evaluationApi={evaluationRedesignApi}
                  definitionId={definitionId}
                  canPublishSkills={canPublishSkills === true}
                  {...agent}
                />
              ),
            }
      }
      onTabChange={(tab) => {
        if (kind !== "detail") return;
        // 换页签或重点「运行记录」都回到页签顶层，运行详情的来处随之作废。
        const next = writeRunsView(searchParams, { screening: false });
        next.set("tab", tab);
        const { runBack: _stale, ...state } = (location.state ?? {}) as RunBackState;
        setSearchParams(next, { replace: true, state });
      }}
      loadPlatformDefaults={loadPlatformDefaults}
      loadPinnedModelCatalog={loadPinnedModelCatalog}
      loadWebToolsConfiguration={loadWebToolsConfiguration}
      userAppSettings={userAppSettings}
      onUpdateUserApp={onUpdateUserApp}
      onOpenUserAppSettings={() => navigate("/user-app")}
      onOpenWebTools={() => navigate("/web-tools")}
      onOpenSandboxSettings={() => navigate("/sandboxes")}
      configurationLinks={{
        memory: () => navigate("/memory"),
        models: () => navigate("/models"),
        runtime: () => navigate("/settings"),
        externalTools: () => navigate("/external-tools"),
        ...(canPublishSkills ? { skills: () => navigate("/skills") } : {}),
      }}
      {...(canPublishSkills && skillApi !== undefined ? { skillApi } : {})}
      onBack={() => navigate(base)}
      onOpen={(id, options) => {
        if (id === undefined) {
          navigate(`${base}/draft/new`);
          return;
        }
        const params = new URLSearchParams();
        if (options?.tab) params.set("tab", options.tab);
        if (options?.action) params.set("action", options.action);
        const query = params.toString();
        navigate(`${base}/${encodeURIComponent(id)}${query ? `?${query}` : ""}`);
      }}
      playgroundRunApi={playgroundRunApi}
      onOpenApiKeys={() => navigate("/integrations")}
      onOpenSuite={(suiteId) => navigate(suitePath(suiteId))}
      onOpenSuiteRecords={(suiteId) => navigate(suitePath(suiteId, "/records"), { replace: true })}
      onOpenRun={(tenantId, runId) => {
        const runBack = t(
          evaluationView.caseId !== undefined && initialTab === "verify"
            ? "evrBackToRun"
            : initialTab === "verify"
              ? "runsBackToEvaluation"
              : "runsBackToConversation",
        );
        // 对比页里的运行可能属于别的 Agent；其余都是本 Agent 的，直接打开才不丢试跑对话。
        const own =
          definitionId !== undefined && !(initialTab === "verify" && evaluationView.compare);
        navigate(
          own
            ? agentRunPath(definitionId, tenantId, runId, searchParams)
            : runPath(tenantId, runId),
          { state: { runBack } },
        );
      }}
    />
  );
}

function AdminPlatform({
  apiClient,
  controlApi,
  runApi,
  agentApi,
  evaluationRedesignApi,
  runScreeningApi,
  tenantApi,
  themeMode,
  themePreference,
  onChooseTheme,
  onLogout,
  showcase,
}: {
  readonly apiClient: SkillAdminApiContract;
  readonly controlApi?: AdminControlApiContract;
  readonly runApi: RunExplorerApiContract;
  readonly agentApi: AgentDefinitionApiContract;
  readonly evaluationRedesignApi: EvaluationRedesignApiContract;
  readonly runScreeningApi: RunScreeningApiContract;
  readonly tenantApi?: Pick<IntegrationApi, "listTenants">;
  readonly themeMode: AdminThemeMode;
  readonly themePreference: ThemePreference;
  readonly onChooseTheme: (choice: ThemePreference) => void;
  /** 仅真实管理台提供；注入客户端的测试与嵌入场景不渲染退出入口。 */
  readonly onLogout?: () => void;
  readonly showcase?: AdminShowcase;
}) {
  const { t } = useAdminCopy();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [collapsed, setCollapsed] = useState(false);
  const activeControlApi = controlApi ?? defaultManagementApi;
  const [access, setAccess] = useState<AdminControlAccess>();
  const controlAccess = access?.allowed === true;
  const [publicationAccess, setPublicationAccess] = useState(false);
  const [permissionError, setPermissionError] = useState(false);
  const [permissionsReady, setPermissionsReady] = useState(false);
  const [permissionRetry, setPermissionRetry] = useState(0);
  const userAppQuery = useQuery({
    queryKey: ["admin-user-app-settings"],
    enabled: controlAccess && typeof activeControlApi.getUserAppSettings === "function",
    queryFn: () =>
      typeof activeControlApi.getUserAppSettings === "function"
        ? activeControlApi.getUserAppSettings()
        : Promise.resolve(createDegradedUserAppSettings()),
    staleTime: 15_000,
    retry: false,
  });
  const userAppSettings = userAppQuery.data;
  const userAppEnabled = userAppSettings?.enabled ?? true;
  const handleUserAppChanged = useCallback(
    (next: UserAppSettingsDto) => {
      queryClient.setQueryData(["admin-user-app-settings"], next);
    },
    [queryClient],
  );
  const updateUserApp = useMemo(() => {
    const updater = activeControlApi.updateUserAppSettings;
    if (typeof updater !== "function") return undefined;
    return async (input: UpdateUserAppSettingsInput) => {
      const updated = await updater.call(activeControlApi, input);
      queryClient.setQueryData(["admin-user-app-settings"], updated);
      return updated;
    };
  }, [activeControlApi, queryClient]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: permissionRetry 是权限查询失败后的显式重试触发器。
  useEffect(() => {
    let active = true;
    setPermissionsReady(false);
    setPermissionError(false);
    const denied = (reason: unknown) => reason instanceof AdminApiError && reason.status === 404;
    void Promise.all([
      activeControlApi.getControlAccess(),
      apiClient.getPublicationAccess === undefined
        ? Promise.resolve(false)
        : apiClient.getPublicationAccess().then(
            () => true,
            (reason: unknown) => {
              if (denied(reason)) return false;
              throw reason;
            },
          ),
    ])
      .then(([access, hasPublicationAccess]) => {
        if (!active) return;
        setAccess(access);
        setPublicationAccess(hasPublicationAccess);
        setPermissionsReady(true);
      })
      .catch(() => {
        if (!active) return;
        setPermissionError(true);
        setPermissionsReady(true);
      });
    return () => {
      active = false;
    };
  }, [activeControlApi, apiClient, permissionRetry]);
  const activeKey = menuKey(location.pathname, controlAccess);
  const { configuration: branding } = useBranding();
  const pageTitle = pageTitles(t)[pageKey(location.pathname)] ?? t("agents");
  const [breadcrumbTarget, setBreadcrumbTarget] = useState<HTMLDivElement | null>(null);
  const [workspaceHeaderSlot, setWorkspaceHeaderSlot] = useState<HTMLDivElement | null>(null);
  const leaveGuardRef = useRef<LeaveGuardFn | null>(null);
  const registerLeaveGuard = useCallback((guard: LeaveGuardFn | null) => {
    leaveGuardRef.current = guard;
  }, []);
  const navigateGuarded = useCallback((action: () => void) => {
    if (leaveGuardRef.current?.(action)) return;
    action();
  }, []);
  // 浏览器后退/前进与站内任意路由跳转统一走同一离开确认，避免绕过未保存保护。
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (
      currentLocation.pathname === nextLocation.pathname &&
      currentLocation.search === nextLocation.search
    ) {
      return false;
    }
    // Agent 页内换页签、打开运行时页面不卸载，草稿还在；换查看的版本才需要确认。
    if (
      currentLocation.pathname === nextLocation.pathname &&
      /^\/agent-definitions\/[^/]+$/.test(currentLocation.pathname)
    ) {
      const revision = new URLSearchParams(nextLocation.search).get("revisionId");
      if (
        revision === null ||
        revision === new URLSearchParams(currentLocation.search).get("revisionId")
      )
        return false;
    }
    return leaveGuardRef.current !== null;
  });
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    const guard = leaveGuardRef.current;
    if (!guard) {
      blocker.proceed();
      return;
    }
    guard(
      () => blocker.proceed(),
      () => blocker.reset(),
    );
  }, [blocker]);
  const isAgentWorkspace =
    /^\/agent-definitions\/[^/]+\/?$/u.test(location.pathname) ||
    location.pathname === "/agent-definitions/draft/new";
  const [narrowForAgentWorkspace, setNarrowForAgentWorkspace] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 1500,
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleResize = () => setNarrowForAgentWorkspace(window.innerWidth < 1500);
    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);
  const effectiveCollapsed = collapsed || (isAgentWorkspace && narrowForAgentWorkspace);
  const customName = branding.productName !== "Hoox";

  const themeSwitchNode = useMemo(
    () => (
      <div className="agent-topbar-shell-right">
        <ThemeLanguageSwitch
          preference={themePreference}
          onChoose={onChooseTheme}
          toggleClassName="platform-theme-toggle"
        />
        {showcase?.headerActions}
      </div>
    ),
    [onChooseTheme, showcase?.headerActions, themePreference],
  );
  const workspaceShellValue = useMemo(
    () => ({
      headerSlot: isAgentWorkspace ? workspaceHeaderSlot : null,
      themeSwitchNode,
      registerLeaveGuard,
    }),
    [isAgentWorkspace, registerLeaveGuard, themeSwitchNode, workspaceHeaderSlot],
  );

  const [openKeys, setOpenKeys] = useState<string[]>(() =>
    PLATFORM_MENU_KEYS.has(activeKey) ? [PLATFORM_SUBMENU_KEY] : [],
  );

  useEffect(() => {
    if (PLATFORM_MENU_KEYS.has(activeKey)) {
      setOpenKeys((current) =>
        current.includes(PLATFORM_SUBMENU_KEY) ? current : [...current, PLATFORM_SUBMENU_KEY],
      );
    }
  }, [activeKey]);

  useEffect(() => {
    document.title = t("pageTitleAdmin", pageTitle, branding.productName);
  }, [branding.productName, pageTitle, t]);

  if (!permissionsReady) {
    return (
      <main className="admin-login-required" aria-live="polite">
        {t("checkingAdminPermissions")}
      </main>
    );
  }

  if (permissionError) {
    return (
      <main className="admin-login-required" role="alert">
        <p>{t("adminPermissionsUnconfirmed")}</p>
        <Button onClick={() => setPermissionRetry((value) => value + 1)}>
          {t("retryPermissionCheck")}
        </Button>
      </main>
    );
  }

  if (!controlAccess && !publicationAccess) {
    return (
      <main className="admin-login-required" role="alert">
        {t("noAdminAccess")}
        {onLogout !== undefined && (
          <button type="button" className="installation-logout" onClick={onLogout}>
            {t("signOut")}
          </button>
        )}
      </main>
    );
  }

  const navigation = buildAdminNavigation(controlAccess, publicationAccess, userAppEnabled, t);
  const allowedNavigation = showcase ? filterNavigation(navigation, showcase) : navigation;
  const fallbackPath = controlAccess ? "/agent-definitions" : "/skills";
  const actorDisplayName = resolveAdminActorDisplayName(access?.actor, t("administrator"));
  const actorRoleLabel = controlAccess ? t("platformAdmin") : t("skillPublisher");
  const operationsNav = (
    <AdminSectionNav
      label={t("navOperations")}
      links={[
        ["/operations", t("operationsMetrics")],
        ["/operations/users", t("operationsUsers")],
        ["/operations/audit", t("operationsAudit")],
      ]}
    />
  );
  const integrationsNav = (
    <AdminSectionNav
      label={t("apiAccessTitle")}
      links={[
        ["/integrations", t("apiKeysTitle")],
        ["/integrations/webhooks", t("webhooksTitle")],
      ]}
    />
  );

  return (
    <Layout
      className={`platform-admin-shell${isAgentWorkspace ? " is-agent-workspace-shell" : ""}`}
    >
      <Sider
        className="platform-sider"
        width={232}
        collapsedWidth={64}
        collapsed={effectiveCollapsed}
        breakpoint="lg"
        trigger={null}
        onBreakpoint={setCollapsed}
      >
        <button
          type="button"
          className="platform-logo"
          aria-label={t("backToAdminHome")}
          onClick={() => navigateGuarded(() => navigate(fallbackPath))}
        >
          {/* 按形态换元素：新图加载完之前，浏览器不会把横版字标裁进图标框。 */}
          <BrandLogo
            key={effectiveCollapsed ? "mark" : "wordmark"}
            showName={false}
            className={
              effectiveCollapsed || customName || branding.logoDataUrl
                ? "platform-logo-mark"
                : "platform-wordmark"
            }
            src={
              effectiveCollapsed || customName
                ? HOOX_APP_ICON_PATH
                : `${adminBasePath}brand/hoox-horizontal${themeMode === "dark" ? "-reversed" : ""}.svg`
            }
            alt=""
            aria-hidden="true"
          />
          {!effectiveCollapsed && (
            <span className="platform-logo-copy">
              {customName && <strong>{branding.productName}</strong>}
              {!branding.productName.endsWith(legacy("adminConsoleName")) && (
                <small>{t("adminConsoleName")}</small>
              )}
            </span>
          )}
        </button>
        <Menu
          className="platform-menu"
          mode="inline"
          items={allowedNavigation}
          selectedKeys={[activeKey]}
          {...(effectiveCollapsed ? {} : { openKeys })}
          onOpenChange={(keys) => setOpenKeys(keys)}
          onClick={({ key }) => {
            const pathname =
              showcase?.menuTargets[key] ??
              (key === "/external-tools" && publicationAccess ? "/skills" : key);
            navigateGuarded(() =>
              navigate({ pathname, search: location.search === "?setup=1" ? "?setup=1" : "" }),
            );
          }}
        />
        <div className="platform-sider-footer">
          <PlatformBuildInfo
            collapsed={effectiveCollapsed}
            releaseId={controlAccess ? access.demoReleaseId : undefined}
          />
        </div>
      </Sider>
      <Layout className="platform-main-layout">
        {isAgentWorkspace ? (
          <div ref={setWorkspaceHeaderSlot} className="agent-workspace-header-host" />
        ) : (
          <Header className="platform-header">
            <div className="platform-header-leading">
              <Tooltip title={collapsed ? t("expandNavigation") : t("collapseNavigation")}>
                <Button
                  type="text"
                  className="platform-collapse-button"
                  aria-label={collapsed ? t("expandNavigation") : t("collapseNavigation")}
                  icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
                  onClick={() => setCollapsed((value) => !value)}
                />
              </Tooltip>
              <div className="platform-page-context">
                <strong className="workspace-breadcrumb-fallback">{pageTitle}</strong>
                <div ref={setBreadcrumbTarget} className="platform-breadcrumb" />
              </div>
            </div>
            <div className="platform-header-actions">
              <ThemeLanguageSwitch
                preference={themePreference}
                onChoose={onChooseTheme}
                toggleClassName="platform-theme-toggle"
              />
              {showcase ? (
                showcase.headerActions
              ) : userAppEnabled ? (
                <a
                  className="platform-workbench-link"
                  href={userAppHref()}
                  aria-label={t("openUserApp")}
                  title={t("goToUserAppPath")}
                >
                  <span>{t("openUserApp")}</span>
                  <ExportOutlined aria-hidden="true" />
                </a>
              ) : (
                <button
                  type="button"
                  className="platform-workbench-link is-disabled"
                  onClick={() => navigate("/user-app")}
                  aria-label={t("userAppIsOff")}
                  title={t("userAppOffReturns404")}
                >
                  <span>{t("userAppIsOff")}</span>
                  <StopOutlined className="platform-workbench-off-icon" aria-hidden="true" />
                </button>
              )}
              <span className="platform-operator" title={access?.actor?.email}>
                <UserAvatar
                  userId={access?.actor?.userId}
                  displayName={actorDisplayName}
                  className="platform-operator-avatar"
                />
                <span>
                  <strong>{actorDisplayName}</strong>
                  <small>{actorRoleLabel}</small>
                </span>
              </span>
              {onLogout !== undefined && (
                <button
                  type="button"
                  className="installation-logout"
                  aria-label={t("signOut")}
                  onClick={onLogout}
                >
                  <LogoutOutlined aria-hidden="true" />
                  <span>{t("signOut")}</span>
                </button>
              )}
            </div>
          </Header>
        )}
        <PlatformContent showcase={showcase} isAgentWorkspace={isAgentWorkspace}>
          <AgentBreadcrumbTarget.Provider value={breadcrumbTarget}>
            <AgentWorkspaceShellContext.Provider value={workspaceShellValue}>
              <Routes>
                {controlAccess && (
                  <>
                    <Route path="/start" element={<LegacyAdminRoute to="/agent-definitions" />} />
                    <Route
                      path="/user-app"
                      element={
                        <UserAppSettingsRoute
                          controlApi={activeControlApi}
                          agentApi={agentApi}
                          userAppSettings={userAppSettings}
                          onUserAppChanged={handleUserAppChanged}
                        />
                      }
                    />
                    <Route
                      path="/branding"
                      element={<LegacyAdminRoute to="/user-app" tab="branding" />}
                    />
                    <Route
                      path="/identity"
                      element={<LegacyAdminRoute to="/user-app" tab="auth" />}
                    />
                    <Route
                      path="/access-tokens"
                      element={<AdminAccessTokensPage api={defaultManagementApi} />}
                    />
                    <Route
                      path="/integration-api-keys"
                      element={<LegacyAdminRoute to="/integrations" />}
                    />
                    <Route
                      path="/integration-webhooks"
                      element={<LegacyAdminRoute to="/integrations/webhooks" />}
                    />
                    <Route
                      path="/integrations"
                      element={<IntegrationApiKeysPage navigation={integrationsNav} />}
                    />
                    <Route
                      path="/integrations/webhooks"
                      element={<IntegrationWebhooksPage navigation={integrationsNav} />}
                    />
                    <Route path="/overview" element={<LegacyAdminRoute to="/operations" />} />
                    <Route path="/analytics" element={<LegacyAdminRoute to="/operations" />} />
                    <Route path="/users" element={<LegacyAdminRoute to="/operations/users" />} />
                    <Route path="/audits" element={<LegacyAdminRoute to="/operations/audit" />} />
                    <Route
                      path="/operations"
                      element={
                        <AdminControlConsole
                          view="operations"
                          navigation={operationsNav}
                          onNavigate={(path) => navigate(path)}
                          api={activeControlApi}
                          actor={access.actor}
                        />
                      }
                    />
                    <Route
                      path="/operations/users"
                      element={
                        <AdminControlConsole
                          view="users"
                          navigation={operationsNav}
                          api={activeControlApi}
                        />
                      }
                    />
                    <Route
                      path="/operations/audit"
                      element={
                        <AdminControlConsole
                          view="audits"
                          navigation={operationsNav}
                          api={activeControlApi}
                          actor={access.actor}
                        />
                      }
                    />
                    <Route
                      path="/models"
                      element={
                        <AdminControlConsole
                          view="models"
                          credentialTarget={location.search}
                          {...(controlApi === undefined ? {} : { api: controlApi })}
                        />
                      }
                    />
                    <Route
                      element={
                        <AdminSectionLayout
                          label={t("navToolsAndSkills")}
                          links={[
                            ...(publicationAccess ? [["/skills", t("skills")] as const] : []),
                            ["/web-tools", t("webTools")],
                            ["/external-tools", t("navMcp")],
                            ...(access.canManageHttpTools
                              ? [["/external-tools/http", t("httpTools")] as const]
                              : []),
                          ]}
                        />
                      }
                    >
                      {publicationAccess && (
                        <Route
                          path="/skills"
                          element={<SkillConsole apiClient={apiClient} actor={access.actor} />}
                        />
                      )}
                      <Route
                        path="/web-tools"
                        element={<WebToolsWorkspace api={activeControlApi} />}
                      />
                      <Route
                        path="/external-tools"
                        element={<ExternalToolsPage api={defaultManagementApi} />}
                      />
                      <Route
                        path="/external-tools/http-preview"
                        element={
                          access.canManageHttpTools ? (
                            <Navigate replace to="/external-tools/http" />
                          ) : (
                            <ExternalToolsPage api={defaultManagementApi} httpPreview />
                          )
                        }
                      />
                      <Route
                        path="/external-tools/http"
                        element={
                          access.canManageHttpTools ? (
                            <HttpToolsPage
                              api={defaultManagementApi}
                              actorId={access.actor?.userId}
                            />
                          ) : (
                            <Alert type="warning" title={t("httpAccess")} />
                          )
                        }
                      />
                    </Route>
                    <Route
                      path="/agent-definitions"
                      element={
                        <AgentDefinitionsRoute
                          api={agentApi}
                          kind="list"
                          onboardingApi={{ control: activeControlApi, runs: runApi }}
                          evaluationRedesignApi={evaluationRedesignApi}
                          controlApi={activeControlApi}
                          skillApi={apiClient}
                          canPublishSkills={publicationAccess}
                          userAppSettings={userAppSettings}
                          onUpdateUserApp={updateUserApp}
                        />
                      }
                    />
                    <Route
                      path="/agent-definitions/draft/new"
                      element={
                        <AgentDefinitionsRoute
                          api={agentApi}
                          kind="create"
                          playgroundRunApi={runApi}
                          evaluationRedesignApi={evaluationRedesignApi}
                          controlApi={activeControlApi}
                          skillApi={apiClient}
                          canPublishSkills={publicationAccess}
                          userAppSettings={userAppSettings}
                          onUpdateUserApp={updateUserApp}
                        />
                      }
                    />
                    <Route
                      path="/agent-definitions/:definitionId"
                      element={
                        <AgentDefinitionsRoute
                          api={agentApi}
                          kind="detail"
                          playgroundRunApi={runApi}
                          evaluationRedesignApi={evaluationRedesignApi}
                          controlApi={activeControlApi}
                          skillApi={apiClient}
                          canPublishSkills={publicationAccess}
                          userAppSettings={userAppSettings}
                          onUpdateUserApp={updateUserApp}
                          runs={{ api: runApi, screeningApi: runScreeningApi, tenantApi }}
                        />
                      }
                    />
                    <Route
                      path="/evaluations"
                      element={
                        <EvaluationSuitesListRoute api={evaluationRedesignApi} agents={agentApi} />
                      }
                    />
                    <Route
                      path="/evaluations/screening"
                      element={<Navigate replace to="/agent-definitions" />}
                    />
                    <Route
                      path="/evaluations/screening/groups/:groupId"
                      element={
                        <LegacyScreeningBatchRoute
                          screeningApi={runScreeningApi}
                          runApi={runApi}
                          agentApi={agentApi}
                          evaluationApi={evaluationRedesignApi}
                          tenantApi={tenantApi}
                          canPublishSkills={publicationAccess}
                        />
                      }
                    />
                    <Route
                      path="/evaluations/screening/:tenantId/:batchId"
                      element={
                        <LegacyScreeningBatchRoute
                          screeningApi={runScreeningApi}
                          runApi={runApi}
                          agentApi={agentApi}
                          evaluationApi={evaluationRedesignApi}
                          tenantApi={tenantApi}
                          canPublishSkills={publicationAccess}
                        />
                      }
                    />
                    <Route
                      path="/evaluations/launch"
                      element={
                        <EvaluationLaunchRoute
                          api={evaluationRedesignApi}
                          agents={agentApi}
                          controlApi={activeControlApi}
                        />
                      }
                    />
                    <Route
                      path="/evaluations/:suiteId"
                      element={
                        <EvaluationSuiteDetailRoute
                          api={evaluationRedesignApi}
                          agents={agentApi}
                          tab="cases"
                        />
                      }
                    />
                    <Route
                      path="/evaluations/:suiteId/cases"
                      element={
                        <EvaluationSuiteDetailRoute
                          api={evaluationRedesignApi}
                          agents={agentApi}
                          tab="cases"
                        />
                      }
                    />
                    <Route
                      path="/evaluations/:suiteId/records"
                      element={
                        <EvaluationSuiteDetailRoute
                          api={evaluationRedesignApi}
                          agents={agentApi}
                          tab="records"
                        />
                      }
                    />
                    <Route
                      path="/evaluations/:suiteId/launch"
                      element={
                        <EvaluationLaunchRoute
                          api={evaluationRedesignApi}
                          agents={agentApi}
                          controlApi={activeControlApi}
                        />
                      }
                    />
                    <Route
                      path="/playground"
                      element={<PlaygroundPage agentApi={agentApi} runApi={runApi} />}
                    />
                    <Route path="/runs" element={<LegacyRunsRoute />} />
                    <Route
                      path="/runs/:tenantId/:runId"
                      element={
                        <RunOwnerRoute
                          api={runApi}
                          agentApi={agentApi}
                          modelProviderApi={activeControlApi}
                          screeningApi={runScreeningApi}
                          evaluationApi={evaluationRedesignApi}
                          canPublishSkills={publicationAccess}
                        />
                      }
                    />
                    <Route
                      path="/run-screening"
                      element={
                        <RunScreeningSettingsPage api={runScreeningApi} agentApi={agentApi} />
                      }
                    />
                    <Route
                      element={
                        <AdminSectionLayout
                          label={t("navRuntimeEnvironment")}
                          links={[
                            ["/settings", t("navExecutionPolicy")],
                            ["/sandboxes", t("navSandboxes")],
                            ["/memory", t("navMemory")],
                            ...(access.canTransferRuntimeConfig
                              ? [["/runtime-config", t("transferTab")] as const]
                              : []),
                          ]}
                        />
                      }
                    >
                      <Route
                        path="/settings"
                        element={<AdminControlConsole view="settings" api={activeControlApi} />}
                      />
                      {access.canTransferRuntimeConfig && (
                        <Route
                          path="/runtime-config"
                          element={<RuntimeConfigTransfer api={activeControlApi} />}
                        />
                      )}
                      <Route path="/sandboxes" element={<SandboxConfigurationPanel />} />
                      <Route
                        path="/memory"
                        element={<AdminControlConsole view="memory" api={activeControlApi} />}
                      />
                    </Route>
                  </>
                )}
                {!controlAccess && publicationAccess && (
                  <Route path="/skills" element={<SkillConsole apiClient={apiClient} />} />
                )}
                <Route path="*" element={<LegacyAdminRoute to={fallbackPath} />} />
              </Routes>
            </AgentWorkspaceShellContext.Provider>
          </AgentBreadcrumbTarget.Provider>
        </PlatformContent>
      </Layout>
    </Layout>
  );
}

export function App({
  apiClient,
  controlApi,
  runApi,
  agentApi,
  evaluationRedesignApi,
  runScreeningApi,
  tenantApi,
  initialPath,
  showcase,
}: {
  readonly apiClient?: SkillAdminApiContract;
  readonly controlApi?: AdminControlApiContract;
  readonly runApi?: RunExplorerApiContract;
  readonly agentApi?: AgentDefinitionApiContract;
  readonly evaluationRedesignApi?: EvaluationRedesignApiContract;
  readonly runScreeningApi?: RunScreeningApiContract;
  readonly tenantApi?: Pick<IntegrationApi, "listTenants">;
  /** 仅用于注入客户端的内存路由（测试与嵌入）；真实管理台以浏览器地址为准。 */
  readonly initialPath?: string;
  readonly showcase?: AdminShowcase;
}) {
  const { t, locale } = useAdminCopy();
  const { configuration: branding } = useBranding();
  const { preference: themePreference, mode: themeMode, choose: chooseTheme } = useAdminTheme();
  useEffect(() => {
    if (!branding.primaryColor) return;
    const colors = adminBrandColors(branding.primaryColor);
    const style = document.documentElement.style;
    const tokens = {
      "--color-primary": colors.colorPrimary,
      "--color-primary-hover": colors.colorPrimaryHover,
      "--color-on-primary": colors.colorOnPrimary,
    };
    for (const [name, value] of Object.entries(tokens)) style.setProperty(name, value);
    return () => {
      for (const name of Object.keys(tokens)) style.removeProperty(name);
    };
  }, [branding.primaryColor]);
  const antdTheme = useMemo(
    () => buildAntdThemeConfig(themeMode, branding.primaryColor),
    [themeMode, branding.primaryColor],
  );
  const queryClient = useMemo(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            refetchOnWindowFocus: false,
            staleTime: 10_000,
          },
          mutations: { retry: false },
        },
      }),
    [],
  );
  const logout = () => {
    void (async () => {
      const token = readAdminAccessToken();
      try {
        const response = await fetch("/api/v1/auth/logout", {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        });
        if (!response.ok && response.status !== 401) throw new Error("LOGOUT_FAILED");
        queryClient.clear();
        storeAdminSession();
        window.location.reload();
      } catch {
        window.alert(t("signOutError"));
      }
    })();
  };
  const platform = (
    <ConfigProvider
      locale={
        (locale === "en" ? enUS : zhCN) as unknown as NonNullable<ConfigProviderProps["locale"]>
      }
      theme={antdTheme}
      button={{ autoInsertSpace: false }}
    >
      <AntApp>
        <QueryClientProvider client={queryClient}>
          {typeof window !== "undefined" &&
            new URLSearchParams(window.location.search).get("setup") === "1" && (
              <InstallationProgress />
            )}
          <AdminPlatform
            {...(showcase === undefined ? {} : { showcase })}
            apiClient={apiClient ?? defaultApi}
            {...(controlApi === undefined ? {} : { controlApi })}
            runApi={runApi ?? defaultRunApi}
            agentApi={agentApi ?? defaultManagementApi}
            evaluationRedesignApi={evaluationRedesignApi ?? defaultEvaluationRedesignApi}
            runScreeningApi={runScreeningApi ?? defaultRunScreeningApi}
            {...(tenantApi === undefined ? {} : { tenantApi })}
            themeMode={themeMode}
            onChooseTheme={chooseTheme}
            themePreference={themePreference}
            {...(apiClient === undefined && controlApi === undefined && showcase === undefined
              ? { onLogout: logout }
              : {})}
          />
        </QueryClientProvider>
      </AntApp>
    </ConfigProvider>
  );

  const basename = browserRouterBasename(adminBasePath, t);

  if (apiClient === undefined && controlApi === undefined && readAdminAccessToken() === undefined) {
    return (
      <main className="admin-login-required" aria-label={t("adminSignInNoticeAria")}>
        <section>
          <p className="eyebrow">{branding.productName} Admin</p>
          <h1>{t("signInToAdminConsole", branding.productName)}</h1>
          <a href={adminSignInPath}>{t("goToAdminSignIn")}</a>
        </section>
      </main>
    );
  }

  // 注入客户端时使用内存路由，隔离测试与嵌入场景的全局地址；真实管理台使用浏览器地址形成可复制入口。
  // 使用数据路由器（createMemoryRouter / createBrowserRouter）使 useBlocker 能统一拦截浏览器后退/前进。
  return (
    <PlatformRouter
      useMemory={apiClient !== undefined || controlApi !== undefined}
      basename={basename}
      initialPath={initialPath}
      showcase={showcase}
    >
      {platform}
    </PlatformRouter>
  );
}

const PlatformRenderContext = createContext<ReactNode>(null);

function PlatformRouteSlot() {
  return useContext(PlatformRenderContext);
}

function PlatformRouter({
  useMemory,
  basename,
  initialPath,
  showcase,
  children,
}: {
  readonly useMemory: boolean;
  readonly basename: string | undefined;
  readonly initialPath: string | undefined;
  readonly showcase: AdminShowcase | undefined;
  readonly children: ReactNode;
}) {
  const router = useMemo(() => {
    const routes = [{ path: "*", element: <PlatformRouteSlot /> }];
    return useMemory
      ? createMemoryRouter(routes, { initialEntries: [initialPath ?? "/"] })
      : createBrowserRouter(routes, basename === undefined ? undefined : { basename });
  }, [basename, initialPath, useMemory]);

  const content = useMemory ? (
    children
  ) : (
    <ShowcaseContext.Provider value={showcase}>{children}</ShowcaseContext.Provider>
  );

  return (
    <PlatformRenderContext.Provider value={content}>
      <RouterProvider router={router} />
    </PlatformRenderContext.Provider>
  );
}
