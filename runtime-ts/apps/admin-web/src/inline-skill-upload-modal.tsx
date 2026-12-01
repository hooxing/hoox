import { Alert, Button, Input, Modal, Typography } from "antd";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import {
  AdminApiError,
  filesToRequests,
  resolvePackagePath,
  type SkillAdminApiContract,
  type SkillSubmissionViewDto,
} from "./api.js";
import { extractSkillMetadataPrefill, SkillMetadataError } from "./skill-metadata.js";
import { resolveSkillSubmissionVersionLabel } from "./skill-version-format.js";

const MAX_INLINE_SKILL_FILES = 256;

interface InlineSkillFormState {
  canonicalKey: string;
  displayName: string;
  publisher: string;
  description: string;
  licenseSpdx: string;
}

const emptyInlineSkillForm: InlineSkillFormState = {
  canonicalKey: "",
  displayName: "",
  publisher: "",
  description: "",
  licenseSpdx: "",
};

export interface InlinePublishedSkill {
  readonly skillId: string;
  readonly version: string;
  readonly versionLabel?: string | undefined;
  readonly displayName: string;
  readonly description: string;
}

function presentInlineError(reason: unknown): string {
  return reason instanceof AdminApiError ? reason.message : "上传并发布 Skill 失败，请检查后重试。";
}

/**
 * 在新建或编辑 Agent 页面内联上传并直接发布 Skill，完成后自动绑定到当前 Agent，不离开当前表单。
 * 自动解析 SKILL.md frontmatter 时不覆盖用户已经手动编辑的字段；许可证为可选，不做强制校验。
 */
export function InlineSkillUploadModal({
  open,
  api,
  onClose,
  onPublished,
}: {
  readonly open: boolean;
  readonly api: SkillAdminApiContract;
  readonly onClose: () => void;
  readonly onPublished: (published: InlinePublishedSkill) => void;
}) {
  const formId = useId();
  const [form, setForm] = useState<InlineSkillFormState>(emptyInlineSkillForm);
  const touchedFieldsRef = useRef<Set<keyof InlineSkillFormState>>(new Set());
  const [files, setFiles] = useState<readonly File[]>([]);
  const [namespaces, setNamespaces] = useState<readonly string[]>([]);
  const [feedback, setFeedback] = useState<
    Readonly<{ kind: "success" | "notice"; message: string }> | undefined
  >();
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open || api.getPublicationAccess === undefined) return;
    let active = true;
    void api
      .getPublicationAccess()
      .then((access) => {
        if (active) setNamespaces(access.namespaces);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api, open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    if (files.length === 0) {
      setFeedback(undefined);
      return () => {
        active = false;
      };
    }
    void extractSkillMetadataPrefill(files)
      .then((prefill) => {
        if (!active) return;
        if (prefill.recognizedLabels.length === 0) {
          setFeedback({
            kind: "notice",
            message: "已找到 SKILL.md，但没有可自动识别的元信息，请手动填写。",
          });
          return;
        }
        setForm((current) => {
          const next = { ...current };
          const entries: readonly (readonly [keyof InlineSkillFormState, string | undefined])[] = [
            ["canonicalKey", prefill.values.canonicalKey],
            ["displayName", prefill.values.displayName],
            ["publisher", prefill.values.publisher],
            ["description", prefill.values.description],
            ["licenseSpdx", prefill.values.licenseSpdx],
          ];
          for (const [field, value] of entries) {
            if (value === undefined) continue;
            // 不覆盖用户已手动编辑的字段。
            if (touchedFieldsRef.current.has(field)) continue;
            next[field] = value;
          }
          return next;
        });
        setFeedback({
          kind: "success",
          message: `已从 SKILL.md 自动识别：${prefill.recognizedLabels.join("、")}（不会覆盖已手填内容）。`,
        });
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setFeedback({
          kind: "notice",
          message:
            reason instanceof SkillMetadataError
              ? reason.message
              : "SKILL.md 元数据识别失败，请手动填写。",
        });
      });
    return () => {
      active = false;
    };
  }, [files, open]);

  const resetModalState = () => {
    touchedFieldsRef.current.clear();
    setForm(emptyInlineSkillForm);
    setFiles([]);
    setFeedback(undefined);
    setError(undefined);
  };

  const handleClose = () => {
    if (submitting) return;
    resetModalState();
    onClose();
  };

  const updateField = (field: keyof InlineSkillFormState, value: string) => {
    touchedFieldsRef.current.add(field);
    setForm((current) => ({ ...current, [field]: value }));
  };

  const appendFiles = (incoming: FileList | null) => {
    if (incoming === null) return;
    setError(undefined);
    setFiles((current) => {
      const byPath = new Map(current.map((file) => [resolvePackagePath(file), file]));
      for (const file of incoming) byPath.set(resolvePackagePath(file), file);
      return [...byPath.values()];
    });
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setError(undefined);
    const canonicalKey = form.canonicalKey.trim();
    const displayName = form.displayName.trim();
    const publisher = form.publisher.trim();
    const description = form.description.trim();
    const licenseSpdx = form.licenseSpdx.trim();
    if (!canonicalKey || !displayName || !publisher || !description) {
      setError("请填写规范键、显示名称、发布者与简介。");
      return;
    }
    if (files.length === 0) {
      setError("请至少选择 SKILL.md 等技能包文件。");
      return;
    }
    if (files.length > MAX_INLINE_SKILL_FILES) {
      setError(`文件数量不能超过 ${MAX_INLINE_SKILL_FILES} 个。`);
      return;
    }
    setSubmitting(true);
    try {
      const preparedFiles = await filesToRequests(files);
      const created: SkillSubmissionViewDto = await api.createSubmission({
        canonicalKey,
        displayName,
        publisher,
        description,
        ...(licenseSpdx.length > 0 ? { licenseSpdx } : {}),
        files: [...preparedFiles],
      });
      const published: SkillSubmissionViewDto = await api.publishSubmission(created.submissionId, {
        expectedVersionToken: created.versionToken,
        recommended: true,
      });
      const versionLabel = resolveSkillSubmissionVersionLabel(published);
      resetModalState();
      onPublished({
        skillId: published.canonicalKey,
        version: published.version,
        versionLabel,
        displayName: published.displayName,
        description: published.description,
      });
    } catch (reason) {
      setError(presentInlineError(reason));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title="上传并发布新 Skill"
      width={680}
      onCancel={handleClose}
      footer={[
        <Button key="cancel" disabled={submitting} onClick={handleClose}>
          取消
        </Button>,
        <Button key="submit" type="primary" htmlType="submit" form={formId} loading={submitting}>
          上传、发布并添加到此 Agent
        </Button>,
      ]}
    >
      <form
        id={formId}
        className="agent-fields"
        noValidate
        onSubmit={(event) => void handleSubmit(event)}
      >
        <div className="inline-skill-dropzone">
          <strong>
            选择 <code>SKILL.md</code> 及配套文件
          </strong>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            自动解析 frontmatter 元信息（不会覆盖你已手动填写的字段）；发布后自动绑定到当前 Agent。
          </Typography.Text>
          <div className="inline-skill-picker-actions">
            <label className="file-button">
              选择文件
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
              <Button size="small" onClick={() => setFiles([])} disabled={submitting}>
                清空
              </Button>
            )}
          </div>
          <div className="inline-skill-file-summary" aria-live="polite">
            {files.length === 0
              ? "尚未选择文件"
              : `已选择 ${files.length} 个文件（${files
                  .slice(0, 3)
                  .map(resolvePackagePath)
                  .join("、")}${files.length > 3 ? ` 等 ${files.length} 项` : ""}）`}
          </div>
          {feedback !== undefined && (
            <div className={`metadata-feedback metadata-feedback-${feedback.kind}`} role="status">
              {feedback.message}
            </div>
          )}
        </div>

        <div className="agent-field-grid-2">
          <label className="agent-field" htmlFor={`${formId}-key`}>
            <span>规范键（必填）</span>
            <Input
              id={`${formId}-key`}
              maxLength={128}
              value={form.canonicalKey}
              placeholder={
                namespaces[0] === undefined
                  ? "例如：incident-postmortem-sop"
                  : `例如：${namespaces[0]}.incident-postmortem-sop`
              }
              onChange={(event) => updateField("canonicalKey", event.target.value)}
            />
          </label>
          <label className="agent-field" htmlFor={`${formId}-name`}>
            <span>显示名称（必填）</span>
            <Input
              id={`${formId}-name`}
              maxLength={200}
              value={form.displayName}
              placeholder="例如：线上事故复盘规范"
              onChange={(event) => updateField("displayName", event.target.value)}
            />
          </label>
        </div>

        <label className="agent-field" htmlFor={`${formId}-desc`}>
          <span>简介（必填）</span>
          <Input.TextArea
            id={`${formId}-desc`}
            rows={2}
            maxLength={2048}
            value={form.description}
            placeholder="说明该 Skill 在什么场景下加载以及产出规范"
            onChange={(event) => updateField("description", event.target.value)}
          />
        </label>

        <div className="agent-field-grid-2">
          <label className="agent-field" htmlFor={`${formId}-publisher`}>
            <span>发布者（必填）</span>
            <Input
              id={`${formId}-publisher`}
              maxLength={200}
              value={form.publisher}
              placeholder="例如：平台研发效能团队"
              onChange={(event) => updateField("publisher", event.target.value)}
            />
          </label>
          <label className="agent-field" htmlFor={`${formId}-license`}>
            <span>许可证（可选）</span>
            <Input
              id={`${formId}-license`}
              maxLength={100}
              value={form.licenseSpdx}
              placeholder="可选，不填也可上传发布"
              onChange={(event) => updateField("licenseSpdx", event.target.value)}
            />
          </label>
        </div>

        {error && <Alert type="error" showIcon title={error} />}
      </form>
    </Modal>
  );
}
