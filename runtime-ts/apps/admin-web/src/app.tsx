import { WorkspacePageHead } from "./workspace-page-head.js";
import {
  AppstoreAddOutlined,
  AuditOutlined,
  BarChartOutlined,
  BulbOutlined,
  ClusterOutlined,
  CompassOutlined,
  ContainerOutlined,
  ControlOutlined,
  DashboardOutlined,
  ExperimentOutlined,
  ExportOutlined,
  GlobalOutlined,
  IdcardOutlined,
  KeyOutlined,
  LineChartOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  PlayCircleOutlined,
  RobotOutlined,
  SearchOutlined,
  SettingOutlined,
  ShareAltOutlined,
  TeamOutlined,
  ToolOutlined,
} from "@ant-design/icons";
import type { SkillPlatformRole, SkillPublicationStatus } from "@hoox/protocol";
import { BrandLogo, useBranding } from "@hoox/ui-theme/branding";
import { UserAvatar } from "@hoox/ui-theme/user-avatar";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MenuProps } from "antd";
import { App as AntApp, Button, ConfigProvider, Layout, Menu, Tooltip } from "antd";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BrowserRouter,
  MemoryRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { AdminAccessTokensPage } from "./admin-access-tokens.js";
import { ADMIN_OPERATION_FAILED_MESSAGE } from "./admin-error-message.js";
import { readAdminAccessToken, storeAdminSession } from "./admin-session.js";
import {
  type AdminThemeMode,
  applyAdminThemeMode,
  adminBrandColors,
  buildAntdThemeConfig,
  readThemePreference,
  type ThemePreference,
  writeAdminThemeMode,
} from "./admin-theme.js";
import { AgentBreadcrumbTarget, AgentDefinitionsPage } from "./agent-definitions.js";
import { buildPinnedModelCatalog } from "./model-config-helpers.js";
import {
  AdminApiError,
  type CreateSkillSubmissionInput,
  filesToRequests,
  resolvePackagePath,
  SkillAdminApi,
  type SkillAdminApiContract,
  type SkillNamespaceDto,
  type SkillSubmissionViewDto,
} from "./api.js";
import { HOOX_APP_ICON_PATH } from "./brand.js";
import {
  type AdminControlAccess,
  AdminControlApi,
  type AdminControlApiContract,
  type AgentDefinitionApiContract,
  resolveAdminActorDisplayName,
} from "./control-api.js";
import { AdminControlConsole } from "./control-console.js";
import { EvaluationLaunchPage } from "./evaluation-launch-page.js";
import {
  defaultEvaluationRedesignApi,
  type EvaluationRedesignApiContract,
} from "./evaluation-redesign-api.js";
import { EvaluationSuiteDetailPage } from "./evaluation-suite-detail-page.js";
import { EvaluationSuitesPage } from "./evaluation-suites-page.js";
import { ExternalToolsPage } from "./external-tools.js";
import { InstallationProgress } from "./installation-progress.js";
import { IntegrationApiKeysPage } from "./integration-api-keys.js";
import { IntegrationWebhooksPage } from "./integration-webhooks.js";
import { PlatformBuildInfo } from "./platform-build-info.js";
import { PlaygroundPage } from "./playground.js";
import { RunExplorerDetail, RunExplorerList } from "./run-explorer.js";
import { RunExplorerApi, type RunExplorerApiContract } from "./run-explorer-api.js";
import { SandboxConfigurationPanel } from "./sandbox-configuration-panel.js";
import {
  extractSkillMetadataPrefill,
  safeSourceUrl,
  SkillMetadataError,
} from "./skill-metadata.js";
import { resolveSkillSubmissionVersionLabel } from "./skill-version-format.js";
import { AdminStartPage } from "./start-page.js";
import {
  createDegradedUserAppSettings,
  type UpdateUserAppSettingsInput,
  type UserAppSettingsDto,
} from "./user-app-api.js";
import { UserAppSettingsPage, type UserAppSettingsTab } from "./user-app-settings.js";
import { WebToolsWorkspace } from "./web-tools-workspace.js";

const defaultApi = new SkillAdminApi();
const defaultRunApi = new RunExplorerApi();
const defaultManagementApi = new AdminControlApi();
const maxSubmissionFiles = 256;

export function browserRouterBasename(baseUrl: string): string | undefined {
  if (baseUrl === "/") return undefined;
  if (!baseUrl.startsWith("/") || !baseUrl.endsWith("/")) {
    throw new TypeError("后台管理 base URL 必须是以斜杠包围的绝对路径");
  }
  return baseUrl.slice(0, -1);
}

const statusLabels: Readonly<Record<SkillPublicationStatus, string>> = {
  draft: "待发布",
  submitted: "待发布",
  approved: "待发布",
  rejected: "已驳回",
  published: "已发布",
  revoked: "已下架",
};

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

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "—" : date.toLocaleString("zh-CN", { hour12: false });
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
  return (
    <div className="error-banner" role="alert">
      <span>
        <strong>操作未完成</strong>
        {error.message}
      </span>
      <button type="button" className="quiet-button" onClick={onDismiss}>
        关闭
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
  return (
    <aside className="submission-list" aria-label="发布申请列表">
      <div className="panel-heading">
        <div>
          <h2>Skill 列表</h2>
        </div>
        <span className="count">{items.length}</span>
      </div>
      {loading && items.length === 0 ? (
        <p className="empty-state">正在加载技能…</p>
      ) : items.length === 0 ? (
        <p className="empty-state">尚未上传技能。</p>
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
              <span className="submission-title">{submission.displayName}</span>
              <span className="submission-key">
                {resolveSkillSubmissionVersionLabel(submission)}
              </span>
              <span className={`status status-${submission.status}`}>
                {statusLabels[submission.status]}
              </span>
            </button>
          ))}
        </div>
      )}
      {hasMore && (
        <button type="button" className="load-more" disabled={loading} onClick={onLoadMore}>
          {loading ? "加载中…" : "加载更多"}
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
    Readonly<{ kind: "success" | "notice"; message: string }> | undefined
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
            message: "已找到 SKILL.md，但没有可自动填写的标准元数据。",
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
          message: `已从 SKILL.md 自动填写：${prefill.recognizedLabels.join("、")}。请核对后提交。`,
        });
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setMetadataFeedback({
          kind: "notice",
          message:
            reason instanceof SkillMetadataError
              ? reason.message
              : "SKILL.md 元数据自动识别失败，请手动填写。",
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
      onError(new AdminApiError("请至少选择一个技能包文件。", 400, false));
      return;
    }
    if (files.length > maxSubmissionFiles) {
      onError(new AdminApiError(`文件数量不能超过 ${maxSubmissionFiles} 个。`, 400, false));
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
    <section className="create-panel" aria-label="上传技能包">
      <h2>{replacing ? `上传更新：${replacing.displayName}` : "技能包信息"}</h2>
      <form className="create-form" onSubmit={(event) => void submit(event)}>
        <div className="form-grid">
          <label>
            规范键（使用命名空间前缀）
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
            显示名称
            <input
              required
              maxLength={200}
              value={form.displayName}
              onChange={(event) => update("displayName", event.target.value)}
            />
          </label>
          <label>
            发布者
            <input
              required
              maxLength={200}
              value={form.publisher}
              readOnly={replacing !== undefined}
              onChange={(event) => update("publisher", event.target.value)}
            />
          </label>
          <label className="wide-field">
            描述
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
          <summary>高级溯源信息（可选）</summary>
          <p>从 Git 仓库导入时由系统记录；本地目录上传可以留空，实际文件身份由包摘要保证。</p>
          <div className="form-grid">
            <label className="wide-field">
              上游仓库地址
              <input
                type="url"
                maxLength={2048}
                placeholder="https://github.com/owner/repository"
                value={form.sourceUrl ?? ""}
                onChange={(event) => update("sourceUrl", event.target.value)}
              />
            </label>
            <label>
              上游提交/版本
              <input
                maxLength={200}
                placeholder="commit SHA 或 tag"
                value={form.sourceRevision ?? ""}
                onChange={(event) => update("sourceRevision", event.target.value)}
              />
            </label>
          </div>
        </details>
        <fieldset className="file-picker">
          <legend>技能包文件</legend>
          <p>选择多个文件或整个目录；目录上传会保留相对路径，并以 SKILL.md 作为入口。</p>
          <div className="file-picker-actions">
            <label className="file-button">
              选择多个文件
              <input type="file" multiple onChange={(event) => appendFiles(event.target.files)} />
            </label>
            <label className="file-button secondary">
              选择目录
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
                清空
              </button>
            )}
          </div>
          <div className="selected-files" aria-live="polite">
            {files.length === 0
              ? "尚未选择文件"
              : `已选择 ${files.length} 个文件，共 ${formatBytes(
                  files.reduce((sum, file) => sum + file.size, 0),
                )}`}
          </div>
          {metadataFeedback !== undefined && (
            <div
              className={`metadata-feedback metadata-feedback-${metadataFeedback.kind}`}
              role="status"
            >
              {metadataFeedback.message}
            </div>
          )}
          {files.length > 0 && (
            <ul className="selected-file-list">
              {files.slice(0, 8).map((file) => (
                <li key={resolvePackagePath(file)}>{resolvePackagePath(file)}</li>
              ))}
              {files.length > 8 && <li>另有 {files.length - 8} 个文件</li>}
            </ul>
          )}
        </fieldset>
        <div className="form-actions">
          <button type="submit" className="quiet-button" disabled={submitting}>
            {submitting ? "正在上传并校验…" : "上传并预览"}
          </button>
          {replacing !== undefined && (
            <button
              type="button"
              className="quiet-button"
              onClick={onCancelReplacement}
              disabled={submitting}
            >
              取消更新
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
  const [confirmingRevoke, setConfirmingRevoke] = useState(false);
  const published =
    submission.currentPublished ??
    (submission.status === "published"
      ? { submissionId: submission.submissionId, versionToken: submission.versionToken }
      : undefined);
  const revokingCurrentUpload = published?.submissionId === submission.submissionId;

  return (
    <section className="action-panel" aria-label="状态操作">
      <div>
        <span className="eyebrow">发布</span>
        <h3>可执行操作</h3>
      </div>
      {["draft", "submitted", "approved"].includes(submission.status) && (
        <div className="publish-actions">
          <p>
            当前上传内容尚未发布，文件校验已通过。
            {submission.currentPublished === undefined
              ? "发布后，用户可以安装此包。"
              : "已发布内容和已有安装继续有效；发布后，新安装使用此包。"}
          </p>
          <button type="button" className="quiet-button" disabled={busy} onClick={onPublish}>
            发布技能
          </button>
        </div>
      )}
      {published !== undefined && (
        <div className="review-actions">
          {confirmingRevoke ? (
            <div role="alert" aria-label="下架确认">
              <p>
                下架后将停止新安装，已安装的此包也无法继续执行。
                {revokingCurrentUpload ? "" : "当前上传内容保持未发布。"}确定下架？
              </p>
              <button
                type="button"
                className="danger-button"
                disabled={busy}
                onClick={() => onRevoke(published)}
              >
                确认下架
              </button>
              <button
                type="button"
                className="quiet-button"
                disabled={busy}
                onClick={() => setConfirmingRevoke(false)}
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="danger-button"
              disabled={busy}
              onClick={() => setConfirmingRevoke(true)}
            >
              {revokingCurrentUpload ? "下架技能" : "下架当前已发布内容"}
            </button>
          )}
        </div>
      )}
      {(submission.status === "rejected" || submission.status === "revoked") && (
        <p className="terminal-note">此包已停止发布。需要重新发布时，请上传更新。</p>
      )}
      <button type="button" className="quiet-button" disabled={busy} onClick={onReplace}>
        上传更新
      </button>
      {busy && <span className="working-note">正在保存…</span>}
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
          {statusLabels[submission.status]}
        </span>
      </header>

      <section className="summary-card" aria-label="申请摘要">
        <div className="summary-description">
          <span className="eyebrow">摘要</span>
          <p>{submission.description}</p>
        </div>
        <dl className="summary-grid">
          <div>
            <dt>文件</dt>
            <dd>{submission.fileCount}</dd>
          </div>
          <div>
            <dt>包大小</dt>
            <dd>{formatBytes(submission.totalBytes)}</dd>
          </div>
          <div>
            <dt>安全状态</dt>
            <dd>受限</dd>
          </div>
        </dl>
      </section>

      {submission.rejectionReason !== undefined && (
        <section className="reason-card" aria-label="驳回原因">
          <strong>驳回原因</strong>
          <p>{submission.rejectionReason}</p>
        </section>
      )}

      <details className="metadata-card" aria-label="申请元数据">
        <summary>版本与来源</summary>
        <dl className="metadata-grid">
          <div>
            <dt>格式兼容性</dt>
            <dd>{submission.compatibility}</dd>
          </div>
          <div>
            <dt>版本</dt>
            <dd title={submission.version}>{versionDisplay}</dd>
          </div>
          <div>
            <dt>上游提交/版本</dt>
            <dd>{submission.sourceRevision || "未声明"}</dd>
          </div>
          <div>
            <dt>来源地址</dt>
            <dd>
              {submission.sourceUrl.length === 0 ? (
                "未声明"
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
            <dt>包摘要</dt>
            <dd title={submission.packageDigest}>{displayDigest(submission.packageDigest)}</dd>
          </div>
          <div>
            <dt>入口摘要</dt>
            <dd title={submission.entrypointDigest}>
              {displayDigest(submission.entrypointDigest)}
            </dd>
          </div>
          <div>
            <dt>创建时间</dt>
            <dd>{formatDate(submission.createdAt)}</dd>
          </div>
          <div>
            <dt>更新时间</dt>
            <dd>{formatDate(submission.updatedAt)}</dd>
          </div>
        </dl>
      </details>

      <section className="entrypoint-card" aria-label="SKILL.md">
        <div className="section-heading">
          <div>
            <span className="eyebrow">入口文件</span>
            <h3>SKILL.md</h3>
          </div>
          <span>
            {formatBytes(new TextEncoder().encode(submission.entrypointMarkdown).byteLength)}
          </span>
        </div>
        <pre>{submission.entrypointMarkdown}</pre>
      </section>

      <section className="files-card" aria-label="文件清单">
        <div className="section-heading">
          <div>
            <span className="eyebrow">包内容</span>
            <h3>文件清单</h3>
          </div>
          <span>{submission.files.length} 项</span>
        </div>
        <div className="file-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>路径</th>
                <th>媒体类型</th>
                <th>大小</th>
                <th>摘要</th>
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
}: {
  readonly apiClient?: SkillAdminApiContract;
}) {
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
        title={publicationAccess?.role === "publisher" ? "Skill 自助发布" : "Skill 管理"}
        description={
          publicationAccess?.role === "publisher"
            ? `可发布命名空间：${publicationAccess.namespaces.join("、") || "暂无授权"}`
            : "查看技能包、核对版本并管理发布。"
        }
        actions={
          <>
            <Button onClick={() => void loadFirstPage()}>刷新列表</Button>
            <Button
              type="primary"
              aria-expanded={uploadOpen}
              aria-controls="skill-upload-panel"
              onClick={() => setUploadOpen(!uploadOpen)}
            >
              {uploadOpen ? "收起上传表单" : "上传技能包"}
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
            <p className="empty-state large">正在加载申请详情…</p>
          ) : current === undefined ? (
            <div className="empty-detail">
              <span aria-hidden="true">◇</span>
              <h2 className="admin-section-title">选择一个技能</h2>
              <p>上传技能包，检查预览后即可发布。</p>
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
        <details className="skill-access admin-card" aria-label="Skill 命名空间与发布者授权">
          <summary>命名空间与发布者</summary>
          <form
            className="create-form"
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
              新建命名空间
              <input
                required
                maxLength={63}
                pattern="[a-z0-9][a-z0-9_-]{0,62}"
                value={newNamespace}
                onChange={(event) => setNewNamespace(event.target.value)}
              />
            </label>
            <Button htmlType="submit">创建命名空间</Button>
          </form>
          {managedNamespaces.map((namespace) => (
            <section key={namespace.namespace} aria-label={`${namespace.namespace} 发布者`}>
              <h3>{namespace.namespace}</h3>
              {namespace.publishers.map((publisher) => (
                <p key={publisher.userId}>
                  {publisher.userId}{" "}
                  <Button
                    onClick={() =>
                      void apiClient
                        .revokeNamespace?.(namespace.namespace, publisher.userId)
                        .then(loadNamespaceAccess)
                        .catch((reason: unknown) => setError(presentError(reason)))
                    }
                  >
                    撤销授权
                  </Button>
                </p>
              ))}
              <form
                className="create-form"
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
                  发布者用户 ID
                  <input
                    required
                    maxLength={128}
                    value={publisherUserId}
                    onChange={(event) => setPublisherUserId(event.target.value)}
                  />
                </label>
                <Button htmlType="submit">授权发布</Button>
              </form>
            </section>
          ))}
        </details>
      )}
    </main>
  );
}

const { Content, Header, Sider } = Layout;

const PLATFORM_SUBMENU_KEY = "platform-management";

const platformNavigationItems: NonNullable<MenuProps["items"]> = [
  { key: "/overview", icon: <DashboardOutlined />, label: "概览驾驶舱" },
  { key: "/analytics", icon: <BarChartOutlined />, label: "数据运营" },
  { key: "/users", icon: <TeamOutlined />, label: "用户管理" },
  { key: "/memory", icon: <BulbOutlined />, label: "记忆服务" },
  { key: "/sandboxes", icon: <ContainerOutlined />, label: "沙箱服务" },
  { key: "/access-tokens", icon: <IdcardOutlined />, label: "后台访问令牌" },
  { key: "/settings", icon: <ControlOutlined />, label: "运行设置" },
  { key: "/audits", icon: <AuditOutlined />, label: "操作审计" },
];

const PLATFORM_MENU_KEYS = new Set(
  platformNavigationItems
    .map((item) => (item && "key" in item ? String(item.key) : ""))
    .filter(Boolean),
);

function buildAdminNavigation(
  controlAccess: boolean,
  publicationAccess: boolean,
  userAppEnabled: boolean,
): NonNullable<MenuProps["items"]> {
  if (!controlAccess) {
    return publicationAccess
      ? [{ key: "/skills", icon: <AppstoreAddOutlined />, label: "Skill 管理" }]
      : [];
  }
  return [
    {
      key: "/start",
      icon: <CompassOutlined />,
      label: "开始使用",
    },
    {
      type: "group",
      label: "构建",
      children: [
        { key: "/models", icon: <ClusterOutlined />, label: "模型服务" },
        { key: "/agent-definitions", icon: <RobotOutlined />, label: "Agent 管理" },
        ...(publicationAccess
          ? [{ key: "/skills", icon: <AppstoreAddOutlined />, label: "Skill 管理" }]
          : []),
        { key: "/web-tools", icon: <SearchOutlined />, label: "网页工具" },
        { key: "/external-tools", icon: <ToolOutlined />, label: "外部工具" },
      ],
    },
    {
      type: "group",
      label: "验证",
      children: [
        {
          key: "/evaluations",
          icon: <ExperimentOutlined aria-hidden="true" />,
          label: "评测",
          ...{ "aria-label": "评测" },
        },
        { key: "/playground", icon: <PlayCircleOutlined />, label: "Playground" },
      ],
    },
    {
      type: "group",
      label: "上线与运行",
      children: [
        {
          key: "/user-app",
          icon: <GlobalOutlined />,
          label: (
            <span className="platform-nav-user-app-label">
              <span>用户端</span>
              <span className={`platform-nav-pill ${userAppEnabled ? "is-on" : "is-off"}`}>
                {userAppEnabled ? "已开启" : "已关闭"}
              </span>
            </span>
          ),
        },
        { key: "/runs", icon: <LineChartOutlined />, label: "运行记录" },
        { key: "/integration-api-keys", icon: <KeyOutlined />, label: "API Key" },
        { key: "/integration-webhooks", icon: <ShareAltOutlined />, label: "Webhook" },
      ],
    },
    {
      key: PLATFORM_SUBMENU_KEY,
      icon: <SettingOutlined />,
      label: "平台管理",
      children: platformNavigationItems,
    },
  ];
}

const pageTitles: Readonly<Record<string, string>> = {
  "/start": "开始使用",
  "/user-app": "用户端",
  "/overview": "概览驾驶舱",
  "/analytics": "数据运营",
  "/external-tools": "外部工具",
  "/web-tools": "网页工具",
  "/integration-api-keys": "API Key",
  "/integration-webhooks": "Webhook",
  "/playground": "Playground",
  "/evaluations": "评测",
  "/agent-definitions": "Agent 管理",
  "/runs": "运行记录",
  "/users": "用户管理",
  "/access-tokens": "后台访问令牌",
  "/models": "模型服务",
  "/memory": "记忆服务",
  "/sandboxes": "沙箱服务",
  "/skills": "Skill 管理",
  "/audits": "操作审计",
  "/settings": "运行设置",
};

/** 菜单与页头按一级路径匹配；Run 详情与评测子路由归属其列表菜单项。 */
function navigationKey(pathname: string): string {
  if (pathname.startsWith("/external-tools/")) return "/external-tools";
  if (pathname.startsWith("/runs/")) return "/runs";
  if (pathname.startsWith("/agent-definitions/")) return "/agent-definitions";
  if (pathname.startsWith("/evaluations/")) return "/evaluations";
  return pathname;
}

function buildEvaluationContextQuery(options?: {
  readonly definitionId?: string | undefined;
  readonly revisionId?: string | undefined;
  readonly batchIds?: readonly string[] | undefined;
}): string {
  const query = new URLSearchParams();
  if (options?.definitionId) query.set("definitionId", options.definitionId);
  if (options?.revisionId) query.set("revisionId", options.revisionId);
  if (options?.batchIds && options.batchIds.length > 0) {
    query.set("batchIds", options.batchIds.join(","));
  }
  const encoded = query.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}

function EvaluationSuitesListRoute({
  api,
  agents,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: AgentDefinitionApiContract;
}) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialDefinitionId = searchParams.get("definitionId") ?? undefined;
  const initialRevisionId = searchParams.get("revisionId") ?? undefined;
  const initialIncludeArchived = searchParams.get("includeArchived") === "1";
  return (
    <EvaluationSuitesPage
      api={api}
      agents={agents}
      {...(initialDefinitionId === undefined ? {} : { initialDefinitionId })}
      {...(initialRevisionId === undefined ? {} : { initialRevisionId })}
      {...(initialIncludeArchived ? { initialIncludeArchived: true } : {})}
      onOpenSuite={(suiteId, tab, ctx) => {
        const query = buildEvaluationContextQuery(ctx);
        navigate(
          tab === "cases"
            ? `/evaluations/${encodeURIComponent(suiteId)}/cases${query}`
            : `/evaluations/${encodeURIComponent(suiteId)}${query}`,
        );
      }}
      onOpenLaunch={(suiteId, ctx) => {
        const query = buildEvaluationContextQuery(ctx);
        navigate(
          suiteId
            ? `/evaluations/${encodeURIComponent(suiteId)}/launch${query}`
            : `/evaluations/launch${query}`,
        );
      }}
      onOpenAgent={(definitionId) =>
        navigate(`/agent-definitions/${encodeURIComponent(definitionId)}`)
      }
    />
  );
}

function EvaluationSuiteDetailRoute({
  api,
  agents,
  defaultTab,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: AgentDefinitionApiContract;
  readonly defaultTab: "runs" | "cases";
}) {
  const navigate = useNavigate();
  const { suiteId } = useParams();
  const [searchParams] = useSearchParams();
  if (suiteId === undefined) return <Navigate to="/evaluations" replace />;
  const batchIdsParam = searchParams.get("batchIds");
  const initialBatchIds = batchIdsParam
    ? batchIdsParam
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    : undefined;
  const definitionId = searchParams.get("definitionId") ?? undefined;
  const revisionId = searchParams.get("revisionId") ?? undefined;
  const contextAgent = definitionId
    ? {
        definitionId,
        ...(revisionId ? { revisionId } : {}),
      }
    : undefined;
  const ctxQuery = buildEvaluationContextQuery(contextAgent);
  return (
    <EvaluationSuiteDetailPage
      key={`${suiteId}:${defaultTab}`}
      api={api}
      agents={agents}
      suiteId={suiteId}
      defaultTab={defaultTab}
      {...(initialBatchIds === undefined ? {} : { initialBatchIds })}
      {...(contextAgent === undefined ? {} : { contextAgent })}
      onBack={() => navigate(`/evaluations${ctxQuery}`)}
      onOpenLaunch={(id) => navigate(`/evaluations/${encodeURIComponent(id)}/launch${ctxQuery}`)}
      onOpenAgent={(defId) => navigate(`/agent-definitions/${encodeURIComponent(defId)}`)}
      onOpenRun={(tenantId, runId) =>
        navigate(`/runs/${encodeURIComponent(tenantId)}/${encodeURIComponent(runId)}`)
      }
      onTabChange={(tab) =>
        navigate(
          tab === "cases"
            ? `/evaluations/${encodeURIComponent(suiteId)}/cases${ctxQuery}`
            : `/evaluations/${encodeURIComponent(suiteId)}${ctxQuery}`,
          { replace: true },
        )
      }
    />
  );
}

function EvaluationLaunchRoute({
  api,
  agents,
}: {
  readonly api: EvaluationRedesignApiContract;
  readonly agents: AgentDefinitionApiContract;
}) {
  const navigate = useNavigate();
  const { suiteId } = useParams();
  const [searchParams] = useSearchParams();
  const definitionId = searchParams.get("definitionId") ?? undefined;
  const revisionId = searchParams.get("revisionId") ?? undefined;
  const ctxQuery = buildEvaluationContextQuery({ definitionId, revisionId });
  return (
    <EvaluationLaunchPage
      api={api}
      agents={agents}
      {...(suiteId === undefined ? {} : { initialSuiteId: suiteId })}
      {...(definitionId === undefined
        ? {}
        : {
            initialTarget: {
              definitionId,
              ...(revisionId === undefined ? {} : { revisionId }),
            },
          })}
      onBack={() =>
        navigate(
          suiteId
            ? `/evaluations/${encodeURIComponent(suiteId)}${ctxQuery}`
            : `/evaluations${ctxQuery}`,
        )
      }
      onLaunched={(launchedSuiteId, batchIds) => {
        const query = buildEvaluationContextQuery({ definitionId, revisionId, batchIds });
        navigate(`/evaluations/${encodeURIComponent(launchedSuiteId)}${query}`);
      }}
    />
  );
}

function RunExplorerListRoute({
  api,
  agentApi,
}: {
  readonly api: RunExplorerApiContract;
  readonly agentApi: AgentDefinitionApiContract;
}) {
  const navigate = useNavigate();
  return (
    <RunExplorerList
      api={api}
      agentApi={agentApi}
      onOpen={(run) =>
        navigate(`/runs/${encodeURIComponent(run.tenantId)}/${encodeURIComponent(run.runId)}`)
      }
    />
  );
}

function RunExplorerDetailRoute({
  api,
  agentApi,
}: {
  readonly api: RunExplorerApiContract;
  readonly agentApi: AgentDefinitionApiContract;
}) {
  const navigate = useNavigate();
  const { tenantId, runId } = useParams();
  if (tenantId === undefined || runId === undefined) return <Navigate to="/runs" replace />;
  return (
    <RunExplorerDetail
      key={`${tenantId}/${runId}`}
      api={api}
      agentApi={agentApi}
      tenantId={tenantId}
      runId={runId}
      onBack={() => navigate("/runs")}
      onOpenAgent={(definitionId, revisionId) => {
        const query = new URLSearchParams();
        if (revisionId) {
          query.set("tab", "versions");
          query.set("revisionId", revisionId);
        }
        const suffix = query.toString();
        navigate(
          `/agent-definitions/${encodeURIComponent(definitionId)}${suffix ? `?${suffix}` : ""}`,
        );
      }}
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
  const initialTab: UserAppSettingsTab =
    rawTab === "auth" || rawTab === "features" || rawTab === "branding" ? rawTab : "binding";
  return (
    <UserAppSettingsPage
      controlApi={controlApi}
      agentApi={agentApi}
      initialTab={initialTab}
      userAppSettings={userAppSettings}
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
      onOpenAgents={() => navigate("/agent-definitions")}
    />
  );
}

function AgentDefinitionsRoute({
  api,
  kind,
  evaluationRedesignApi,
  controlApi,
  skillApi,
  canPublishSkills,
  userAppSettings,
  onUpdateUserApp,
}: {
  readonly api: AgentDefinitionApiContract;
  readonly kind: "list" | "create" | "detail";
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
  const { definitionId } = useParams();
  const [searchParams] = useSearchParams();
  const base = "/agent-definitions";
  if (kind === "detail" && definitionId === undefined) return <Navigate to={base} replace />;
  const rawTab = searchParams.get("tab");
  const initialTab =
    rawTab === "overview" ||
    rawTab === "config" ||
    rawTab === "tools" ||
    rawTab === "versions" ||
    rawTab === "evaluations"
      ? rawTab
      : undefined;
  const initialRevisionId = searchParams.get("revisionId") ?? undefined;
  const initialOpenRestore = searchParams.get("action") === "restore";
  const loadAgentMetrics =
    typeof controlApi.agentMetrics === "function"
      ? (query: Parameters<AdminControlApiContract["agentMetrics"]>[0]) =>
          controlApi.agentMetrics(query)
      : undefined;
  const loadDefaultModelSummary =
    typeof controlApi.overview === "function"
      ? async () => {
          const overview = await controlApi.overview();
          if (!overview.activeModel) return undefined;
          return `${overview.activeModel.configuration.displayName} / ${overview.activeModel.configuration.defaultModelId}`;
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
  return (
    <AgentDefinitionsPage
      api={api}
      destination={
        kind === "detail"
          ? {
              kind,
              id: definitionId ?? "",
              ...(initialTab ? { initialTab } : {}),
              ...(initialRevisionId ? { initialRevisionId } : {}),
              ...(initialOpenRestore ? { initialOpenRestore: true } : {}),
            }
          : { kind }
      }
      evaluationRedesignApi={evaluationRedesignApi}
      loadAgentMetrics={loadAgentMetrics}
      loadDefaultModelSummary={loadDefaultModelSummary}
      loadPinnedModelCatalog={loadPinnedModelCatalog}
      loadWebToolsConfiguration={loadWebToolsConfiguration}
      userAppSettings={userAppSettings}
      onUpdateUserApp={onUpdateUserApp}
      onOpenUserAppSettings={() => navigate("/user-app")}
      onOpenWebTools={() => navigate("/web-tools")}
      onOpenSandboxSettings={() => navigate("/sandboxes")}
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
      onOpenPlayground={() => navigate("/playground")}
      onOpenSuite={(suiteId, options) => {
        const query = buildEvaluationContextQuery({
          definitionId: options?.definitionId,
          revisionId: options?.revisionId,
          batchIds: options?.batchIds,
        });
        navigate(
          options?.tab === "cases"
            ? `/evaluations/${encodeURIComponent(suiteId)}/cases${query}`
            : `/evaluations/${encodeURIComponent(suiteId)}${query}`,
        );
      }}
      onOpenEvaluations={(defId, revId) => {
        const query = buildEvaluationContextQuery({ definitionId: defId, revisionId: revId });
        navigate(`/evaluations${query}`);
      }}
      onOpenRun={(tenantId, runId) =>
        navigate(`/runs/${encodeURIComponent(tenantId)}/${encodeURIComponent(runId)}`)
      }
    />
  );
}

function AdminPlatform({
  apiClient,
  controlApi,
  runApi,
  agentApi,
  evaluationRedesignApi,
  themeMode,
  themePreference,
  onChooseTheme,
  onLogout,
}: {
  readonly apiClient: SkillAdminApiContract;
  readonly controlApi?: AdminControlApiContract;
  readonly runApi: RunExplorerApiContract;
  readonly agentApi: AgentDefinitionApiContract;
  readonly evaluationRedesignApi: EvaluationRedesignApiContract;
  readonly themeMode: AdminThemeMode;
  readonly themePreference: ThemePreference;
  readonly onChooseTheme: (choice: ThemePreference) => void;
  /** 仅真实管理台提供；注入客户端的测试与嵌入场景不渲染退出入口。 */
  readonly onLogout?: () => void;
}) {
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
  const activeKey = navigationKey(location.pathname);
  const { configuration: branding } = useBranding();
  const pageTitle = pageTitles[activeKey] ?? "开始使用";
  const [breadcrumbTarget, setBreadcrumbTarget] = useState<HTMLDivElement | null>(null);
  const agentDetail = /^\/agent-definitions\/[^/]+\/?$/u.test(location.pathname);
  const customName = branding.productName !== "Hoox";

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
    document.title = `${pageTitle} · ${branding.productName} 管理后台`;
  }, [branding.productName, pageTitle]);

  if (!permissionsReady) {
    return (
      <main className="admin-login-required" aria-live="polite">
        正在确认后台权限…
      </main>
    );
  }

  if (permissionError) {
    return (
      <main className="admin-login-required" role="alert">
        <p>无法确认后台权限，未加载管理功能。</p>
        <Button onClick={() => setPermissionRetry((value) => value + 1)}>重试权限查询</Button>
      </main>
    );
  }

  if (!controlAccess && !publicationAccess) {
    return (
      <main className="admin-login-required" role="alert">
        当前账号没有可用的后台管理权限。
        {onLogout !== undefined && (
          <button type="button" className="installation-logout" onClick={onLogout}>
            退出登录
          </button>
        )}
      </main>
    );
  }

  const allowedNavigation = buildAdminNavigation(controlAccess, publicationAccess, userAppEnabled);
  const fallbackPath = controlAccess ? "/start" : publicationAccess ? "/skills" : "/";
  const actorDisplayName = resolveAdminActorDisplayName(access?.actor);
  const actorRoleLabel = controlAccess ? "平台管理员" : "Skill 发布者";

  return (
    <Layout className="platform-admin-shell">
      <Sider
        className="platform-sider"
        width={232}
        collapsedWidth={72}
        collapsed={collapsed}
        breakpoint="lg"
        trigger={null}
        onBreakpoint={setCollapsed}
      >
        <button
          type="button"
          className="platform-logo"
          aria-label="返回管理后台首页"
          onClick={() => navigate(fallbackPath)}
        >
          <BrandLogo
            showName={false}
            className={
              collapsed || customName || branding.logoDataUrl
                ? "platform-logo-mark"
                : "platform-wordmark"
            }
            src={
              collapsed || customName
                ? HOOX_APP_ICON_PATH
                : `${import.meta.env.BASE_URL}brand/hoox-horizontal${themeMode === "dark" ? "-reversed" : ""}.svg`
            }
            alt=""
            aria-hidden="true"
          />
          {!collapsed && (
            <span className="platform-logo-copy">
              {customName && <strong>{branding.productName}</strong>}
              {!branding.productName.endsWith("管理后台") && <small>管理后台</small>}
            </span>
          )}
        </button>
        <Menu
          className="platform-menu"
          mode="inline"
          items={allowedNavigation}
          selectedKeys={[activeKey]}
          {...(collapsed ? {} : { openKeys })}
          onOpenChange={(keys) => setOpenKeys(keys)}
          onClick={({ key }) => {
            if (key === PLATFORM_SUBMENU_KEY) return;
            navigate({ pathname: key, search: location.search === "?setup=1" ? "?setup=1" : "" });
          }}
        />
        <div className="platform-sider-footer">
          <PlatformBuildInfo
            collapsed={collapsed}
            releaseId={controlAccess ? access.demoReleaseId : undefined}
          />
        </div>
      </Sider>
      <Layout className="platform-main-layout">
        <Header className="platform-header">
          <div className="platform-header-leading">
            <Tooltip title={collapsed ? "展开导航" : "收起导航"}>
              <Button
                type="text"
                className="platform-collapse-button"
                aria-label={collapsed ? "展开导航" : "收起导航"}
                icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
                onClick={() => setCollapsed((value) => !value)}
              />
            </Tooltip>
            <div className="platform-page-context">
              {location.pathname === "/overview" ? (
                <nav className="platform-breadcrumb" aria-label="面包屑">
                  <button type="button" onClick={() => navigate("/start")}>
                    开始使用
                  </button>
                  <span aria-hidden="true">/</span>
                  <strong>{pageTitle}</strong>
                </nav>
              ) : (
                !agentDetail && (
                  <strong className="workspace-breadcrumb-fallback">{pageTitle}</strong>
                )
              )}
              <div ref={setBreadcrumbTarget} className="platform-breadcrumb" />
            </div>
          </div>
          <div className="platform-header-actions">
            <select
              className="platform-theme-toggle"
              aria-label="外观"
              value={themePreference}
              onChange={(event) => onChooseTheme(event.target.value as ThemePreference)}
            >
              <option value="system">跟随系统</option>
              <option value="light">日间</option>
              <option value="dark">夜间</option>
            </select>
            {userAppEnabled ? (
              <a className="platform-workbench-link" href="/app" title="前往自带用户端（/app）">
                <span>打开用户端</span>
                <ExportOutlined aria-hidden="true" />
              </a>
            ) : (
              <button
                type="button"
                className="platform-workbench-link is-disabled"
                onClick={() => navigate("/user-app")}
                title="自带用户端已关闭，访问 /app 与 / 将返回 404"
              >
                <span>用户端已关闭</span>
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
              <button type="button" className="installation-logout" onClick={onLogout}>
                退出登录
              </button>
            )}
          </div>
        </Header>
        <Content className="platform-content">
          <AgentBreadcrumbTarget.Provider value={breadcrumbTarget}>
            <Routes>
              {controlAccess && (
                <>
                  <Route
                    path="/start"
                    element={
                      <AdminStartPage
                        controlApi={activeControlApi}
                        agentApi={agentApi}
                        evaluationApi={evaluationRedesignApi}
                        publicationAccess={publicationAccess}
                        userAppSettings={userAppSettings}
                        onNavigate={(path) => navigate(path)}
                      />
                    }
                  />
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
                    element={<Navigate to="/user-app?tab=branding" replace />}
                  />
                  <Route path="/identity" element={<Navigate to="/user-app?tab=auth" replace />} />
                  <Route
                    path="/access-tokens"
                    element={<AdminAccessTokensPage api={defaultManagementApi} />}
                  />
                  <Route path="/integration-api-keys" element={<IntegrationApiKeysPage />} />
                  <Route path="/integration-webhooks" element={<IntegrationWebhooksPage />} />
                  <Route
                    path="/overview"
                    element={
                      <AdminControlConsole
                        view="overview"
                        onNavigate={(path) => navigate(path)}
                        {...(controlApi === undefined ? {} : { api: controlApi })}
                      />
                    }
                  />
                  <Route
                    path="/analytics"
                    element={
                      <AdminControlConsole
                        view="analytics"
                        {...(controlApi === undefined ? {} : { api: controlApi })}
                      />
                    }
                  />
                  <Route
                    path="/users"
                    element={
                      <AdminControlConsole
                        view="users"
                        {...(controlApi === undefined ? {} : { api: controlApi })}
                      />
                    }
                  />
                  <Route
                    path="/models"
                    element={
                      <AdminControlConsole
                        view="models"
                        {...(controlApi === undefined ? {} : { api: controlApi })}
                      />
                    }
                  />
                  <Route
                    path="/memory"
                    element={
                      <AdminControlConsole
                        view="memory"
                        {...(controlApi === undefined ? {} : { api: controlApi })}
                      />
                    }
                  />
                  <Route path="/web-tools" element={<WebToolsWorkspace api={activeControlApi} />} />
                  <Route
                    path="/external-tools"
                    element={<ExternalToolsPage api={defaultManagementApi} />}
                  />
                  <Route
                    path="/external-tools/http-preview"
                    element={<ExternalToolsPage api={defaultManagementApi} httpPreview />}
                  />
                  <Route
                    path="/agent-definitions"
                    element={
                      <AgentDefinitionsRoute
                        api={agentApi}
                        kind="list"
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
                    path="/evaluations"
                    element={
                      <EvaluationSuitesListRoute api={evaluationRedesignApi} agents={agentApi} />
                    }
                  />
                  <Route
                    path="/evaluations/launch"
                    element={
                      <EvaluationLaunchRoute api={evaluationRedesignApi} agents={agentApi} />
                    }
                  />
                  <Route
                    path="/evaluations/:suiteId"
                    element={
                      <EvaluationSuiteDetailRoute
                        api={evaluationRedesignApi}
                        agents={agentApi}
                        defaultTab="runs"
                      />
                    }
                  />
                  <Route
                    path="/evaluations/:suiteId/cases"
                    element={
                      <EvaluationSuiteDetailRoute
                        api={evaluationRedesignApi}
                        agents={agentApi}
                        defaultTab="cases"
                      />
                    }
                  />
                  <Route
                    path="/evaluations/:suiteId/launch"
                    element={
                      <EvaluationLaunchRoute api={evaluationRedesignApi} agents={agentApi} />
                    }
                  />
                  <Route
                    path="/playground"
                    element={<PlaygroundPage agentApi={agentApi} runApi={runApi} />}
                  />
                  <Route
                    path="/runs"
                    element={<RunExplorerListRoute api={runApi} agentApi={agentApi} />}
                  />
                  <Route
                    path="/runs/:tenantId/:runId"
                    element={<RunExplorerDetailRoute api={runApi} agentApi={agentApi} />}
                  />
                  <Route path="/sandboxes" element={<SandboxConfigurationPanel />} />
                  <Route
                    path="/settings"
                    element={
                      <AdminControlConsole
                        view="settings"
                        {...(controlApi === undefined ? {} : { api: controlApi })}
                      />
                    }
                  />
                  <Route
                    path="/audits"
                    element={
                      <AdminControlConsole
                        view="audits"
                        {...(controlApi === undefined ? {} : { api: controlApi })}
                      />
                    }
                  />
                </>
              )}
              {publicationAccess && (
                <Route path="/skills" element={<SkillConsole apiClient={apiClient} />} />
              )}
              <Route path="/" element={<Navigate to={fallbackPath} replace />} />
              <Route path="*" element={<Navigate to={fallbackPath} replace />} />
            </Routes>
          </AgentBreadcrumbTarget.Provider>
        </Content>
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
  initialPath,
}: {
  readonly apiClient?: SkillAdminApiContract;
  readonly controlApi?: AdminControlApiContract;
  readonly runApi?: RunExplorerApiContract;
  readonly agentApi?: AgentDefinitionApiContract;
  readonly evaluationRedesignApi?: EvaluationRedesignApiContract;
  /** 仅用于注入客户端的内存路由（测试与嵌入）；真实管理台以浏览器地址为准。 */
  readonly initialPath?: string;
}) {
  const { configuration: branding } = useBranding();
  const [themePreference, setThemePreference] = useState(readThemePreference);
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false,
  );
  useEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return;
    const update = () => setSystemDark(media.matches);
    media.addEventListener?.("change", update);
    update();
    return () => media.removeEventListener?.("change", update);
  }, []);
  const themeMode =
    themePreference === "system" ? (systemDark ? "dark" : "light") : themePreference;
  useLayoutEffect(() => applyAdminThemeMode(themeMode), [themeMode]);
  function chooseTheme(choice: ThemePreference) {
    writeAdminThemeMode(choice);
    setThemePreference(choice);
  }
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
        window.alert("退出失败，请检查连接后重试。");
      }
    })();
  };
  const platform = (
    <ConfigProvider theme={antdTheme} button={{ autoInsertSpace: false }}>
      <AntApp>
        <QueryClientProvider client={queryClient}>
          {typeof window !== "undefined" &&
            new URLSearchParams(window.location.search).get("setup") === "1" && (
              <InstallationProgress />
            )}
          <AdminPlatform
            apiClient={apiClient ?? defaultApi}
            {...(controlApi === undefined ? {} : { controlApi })}
            runApi={runApi ?? defaultRunApi}
            agentApi={agentApi ?? defaultManagementApi}
            evaluationRedesignApi={evaluationRedesignApi ?? defaultEvaluationRedesignApi}
            themeMode={themeMode}
            onChooseTheme={chooseTheme}
            themePreference={themePreference}
            {...(apiClient === undefined && controlApi === undefined ? { onLogout: logout } : {})}
          />
        </QueryClientProvider>
      </AntApp>
    </ConfigProvider>
  );

  const basename = browserRouterBasename(import.meta.env.BASE_URL);

  if (apiClient === undefined && controlApi === undefined && readAdminAccessToken() === undefined) {
    return (
      <main className="admin-login-required" aria-label="后台登录提示">
        <section>
          <p className="eyebrow">{branding.productName} Admin</p>
          <h1>请先登录 {branding.productName} 管理后台</h1>
          <p>
            后台不再使用浏览器 Basic 密码框；仅平台管理员的有效 {branding.productName}{" "}
            会话可以调用后台接口。
          </p>
          <a
            href={
              import.meta.env.BASE_URL && import.meta.env.BASE_URL !== "/"
                ? import.meta.env.BASE_URL
                : "/admin/"
            }
          >
            前往管理员登录
          </a>
        </section>
      </main>
    );
  }

  // 注入客户端时使用内存路由，隔离测试与嵌入场景的全局地址；真实管理台使用浏览器地址形成可复制入口。
  return apiClient !== undefined || controlApi !== undefined ? (
    <MemoryRouter
      initialEntries={[
        initialPath ?? (apiClient !== undefined && controlApi === undefined ? "/skills" : "/start"),
      ]}
    >
      {platform}
    </MemoryRouter>
  ) : (
    <BrowserRouter {...(basename === undefined ? {} : { basename })}>{platform}</BrowserRouter>
  );
}
