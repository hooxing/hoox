import { Space, Typography } from "antd";
import { type ReactNode, useContext } from "react";
import { createPortal } from "react-dom";
import { AgentBreadcrumbTarget } from "./agent-definitions.js";

export function WorkspacePageHead({
  title,
  description,
  actions,
  parent,
  titleId,
}: {
  readonly title: string;
  readonly description?: ReactNode;
  readonly actions?: ReactNode;
  readonly titleId?: string;
  readonly parent?: { label: string; onBack: () => void; disabled?: boolean } | undefined;
}) {
  const target = useContext(AgentBreadcrumbTarget);
  return (
    <header className="agent-page-heading workspace-page-head">
      {target &&
        parent &&
        createPortal(
          <>
            <button
              type="button"
              title={parent.label}
              disabled={parent.disabled}
              onClick={parent.onBack}
            >
              {parent.label}
            </button>
            <span aria-hidden="true">/</span>
            <strong title={title}>{title}</strong>
          </>,
          target,
        )}
      <div className="workspace-page-intro">
        <Typography.Title level={1} {...(titleId ? { id: titleId, tabIndex: -1 } : {})}>
          {title}
        </Typography.Title>
        {description && <div className="workspace-page-meta">{description}</div>}
      </div>
      {actions && (
        <Space wrap className="workspace-page-actions">
          {actions}
        </Space>
      )}
    </header>
  );
}
