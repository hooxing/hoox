import { Button } from "antd";
import type { ReactNode } from "react";

type AgentNoticeTone = "inert" | "blocking";

interface AgentNoticeAction {
  readonly label: string;
  readonly onClick: () => void;
  readonly primary?: boolean | undefined;
}

export function AgentNotice({
  tone,
  title,
  children,
  actions = [],
}: {
  readonly tone: AgentNoticeTone;
  readonly title: string;
  readonly children?: ReactNode;
  readonly actions?: readonly AgentNoticeAction[];
}) {
  return (
    <div
      className={`agent-notice is-${tone}`}
      data-notice-tone={tone}
      role={tone === "blocking" ? "alert" : "status"}
    >
      <div className="agent-notice-message">
        <span className="agent-notice-mark" aria-hidden="true">
          {tone === "blocking" ? "!" : "i"}
        </span>
        <div className="agent-notice-copy">
          <strong>{title}</strong>
          {children && <span> {children}</span>}
        </div>
      </div>
      {actions.length > 0 && (
        <div className="agent-notice-actions">
          {actions.map((action) => (
            <Button
              key={action.label}
              size="small"
              type={action.primary ? "primary" : "default"}
              htmlType="button"
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
