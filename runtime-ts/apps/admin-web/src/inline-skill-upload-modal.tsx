import { adminNotice, useAdminNotice } from "./i18n/notice.js";
import { displayError } from "./admin-error-message.js";
import { type AdminTranslate, zh, useAdminCopy } from "./i18n/copy.js";
import { Alert, Button, Input, Modal, Typography } from "antd";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import {
  filesToRequests,
  resolvePackagePath,
  type SkillAdminApiContract,
  type SkillSubmissionViewDto,
} from "./api.js";
import {
  extractSkillMetadataPrefill,
  SkillMetadataError,
  skillMetadataLabels,
} from "./skill-metadata.js";
import { resolveSkillSubmissionVersionLabel } from "./skill-version-format.js";

const MAX_INLINE_SKILL_FILES = 256;

interface InlineSkillFormState {
  canonicalKey: string;
  displayName: string;
  publisher: string;
  description: string;
}

const emptyInlineSkillForm: InlineSkillFormState = {
  canonicalKey: "",
  displayName: "",
  publisher: "",
  description: "",
};

export interface InlinePublishedSkill {
  readonly skillId: string;
  readonly version: string;
  readonly versionLabel?: string | undefined;
  readonly displayName: string;
  readonly description: string;
}

function presentInlineError(reason: unknown, t: AdminTranslate = zh): string {
  return displayError(reason, t, t("uploadingAndPublishingSkyllFailed"));
}

/**
 * 在新建或编辑 Agent 页面内联上传并直接发布 Skill，完成后自动绑定到当前 Agent，不离开当前表单。
 * 自动解析 SKILL.md frontmatter 时不覆盖用户已经手动编辑的字段。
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
  const { t } = useAdminCopy();
  const formId = useId();
  const [form, setForm] = useState<InlineSkillFormState>(emptyInlineSkillForm);
  const touchedFieldsRef = useRef<Set<keyof InlineSkillFormState>>(new Set());
  const [files, setFiles] = useState<readonly File[]>([]);
  const [namespaces, setNamespaces] = useState<readonly string[]>([]);
  const [feedback, setFeedback] = useState<
    | Readonly<{ kind: "success" | "notice"; message: (translate: AdminTranslate) => string }>
    | undefined
  >();
  const [error, setError] = useAdminNotice();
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
            message: (translate) => translate("skilMdHasBeenFound"),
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
          message: (translate) =>
            translate(
              "automaticallyRecognisedFromSkillMd",
              skillMetadataLabels(prefill, translate),
            ),
        });
      })
      .catch((reason: unknown) => {
        if (!active) return;
        setFeedback({
          kind: "notice",
          message: (translate) =>
            translate(
              reason instanceof SkillMetadataError
                ? reason.copyKey
                : "somethingWentWrongPleaseTry14",
            ),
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
    if (!canonicalKey || !displayName || !publisher || !description) {
      setError(adminNotice("pleaseFillInTheSpecification"));
      return;
    }
    if (files.length === 0) {
      setError(adminNotice("pleaseSelectAtLeastSkills"));
      return;
    }
    if (files.length > MAX_INLINE_SKILL_FILES) {
      setError(adminNotice("theNumberOfFilesCannot", MAX_INLINE_SKILL_FILES));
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
        files: [...preparedFiles],
      });
      const published: SkillSubmissionViewDto = await api.publishSubmission(created.submissionId, {
        expectedVersionToken: created.versionToken,
        recommended: true,
      });
      if (published.status !== "published" || published.skillId === undefined) {
        throw new Error(t("theServerDidNotReturn"));
      }
      const versionLabel = resolveSkillSubmissionVersionLabel(published);
      resetModalState();
      onPublished({
        skillId: published.skillId ?? published.canonicalKey,
        version: published.version,
        versionLabel,
        displayName: published.displayName,
        description: published.description,
      });
    } catch (reason) {
      setError(presentInlineError(reason, t));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={t("uploadAndPublishNewSkill")}
      width={680}
      onCancel={handleClose}
      footer={[
        <Button key="cancel" disabled={submitting} onClick={handleClose}>
          {t("cancel")}
        </Button>,
        <Button key="submit" type="primary" htmlType="submit" form={formId} loading={submitting}>
          {t("uploadPublishAndAddTo")}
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
            {t("selection")}
            <code>SKILL.md</code>
            {t("andSupportingDocumentation")}
          </strong>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t("automaticallyParsesTheFrontmutterMetadata")}
          </Typography.Text>
          <div className="inline-skill-picker-actions">
            <label className="file-button">
              {t("selectFile")}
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
              <Button size="small" onClick={() => setFiles([])} disabled={submitting}>
                {t("clear")}
              </Button>
            )}
          </div>
          <div className="inline-skill-file-summary" aria-live="polite">
            {files.length === 0
              ? t("fileNotSelected")
              : t(
                  "filesSelected",
                  files.length,
                  files.slice(0, 3).map(resolvePackagePath).join("、"),
                  files.length > 3 ? t("moreSelectedFiles", files.length) : "",
                )}
          </div>
          {feedback !== undefined && (
            <div className={`metadata-feedback metadata-feedback-${feedback.kind}`} role="status">
              {feedback.message(t)}
            </div>
          )}
        </div>

        <div className="agent-field-grid-2">
          <label className="agent-field" htmlFor={`${formId}-key`}>
            <span>{t("standardKeysPlus")}</span>
            <Input
              id={`${formId}-key`}
              maxLength={128}
              value={form.canonicalKey}
              placeholder={
                namespaces[0] === undefined
                  ? t("forExampleIncidentPostortemSop")
                  : t("forExampleIncidentPostortemSop2", namespaces[0])
              }
              onChange={(event) => updateField("canonicalKey", event.target.value)}
            />
          </label>
          <label className="agent-field" htmlFor={`${formId}-name`}>
            <span>{t("showNameWhichMustBe")}</span>
            <Input
              id={`${formId}-name`}
              maxLength={200}
              value={form.displayName}
              placeholder={t("forExampleOnLineAccident")}
              onChange={(event) => updateField("displayName", event.target.value)}
            />
          </label>
        </div>

        <label className="agent-field" htmlFor={`${formId}-desc`}>
          <span>{t("introductionPending")}</span>
          <Input.TextArea
            id={`${formId}-desc`}
            rows={2}
            maxLength={2048}
            value={form.description}
            placeholder={t("whatSTheSceneOf")}
            onChange={(event) => updateField("description", event.target.value)}
          />
        </label>

        <div className="agent-field-grid-2">
          <label className="agent-field" htmlFor={`${formId}-publisher`}>
            <span>{t("publisherWhichMustBeFilled")}</span>
            <Input
              id={`${formId}-publisher`}
              maxLength={200}
              value={form.publisher}
              placeholder={t("forExamplePlatformRD")}
              onChange={(event) => updateField("publisher", event.target.value)}
            />
          </label>
        </div>

        {error && <Alert type="error" showIcon title={error} />}
      </form>
    </Modal>
  );
}
