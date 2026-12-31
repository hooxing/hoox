import { CopyOutlined } from "@ant-design/icons";
import { App, Button } from "antd";
import { useAdminCopy } from "./i18n/copy.js";

export function Identifier({ value }: { readonly value: string }) {
  const { locale, t } = useAdminCopy();
  if (locale === "zh-CN") return <code>{value}</code>;
  return <CopyIdButton value={value} label={t("copyIdentifier")} />;
}

/**
 * 以姓名指代一个用户。服务端只返回访问者有权读取的姓名，本人可用自己的资料补上；
 * 没有姓名时显示「未知用户」而不是裸 ID，ID 只供复制。
 */
export function UserName({
  userId,
  name,
  actor,
  copyId = true,
}: {
  readonly userId: string;
  readonly name: string | undefined;
  readonly actor:
    | { readonly userId?: string | undefined; readonly displayName?: string | undefined }
    | undefined;
  readonly copyId?: boolean;
}) {
  const { t } = useAdminCopy();
  const shownName = name ?? (actor?.userId === userId ? actor.displayName?.trim() : undefined);
  return (
    <span className="audit-identity">
      <span>{shownName && shownName !== userId ? shownName : t("unknownUser")}</span>
      {copyId && <CopyIdButton value={userId} label={t("copyUserId")} />}
    </span>
  );
}

export function CopyIdButton({
  value,
  label,
  showLabel = false,
}: {
  readonly value: string;
  readonly label: string;
  readonly showLabel?: boolean;
}) {
  const { t } = useAdminCopy();
  const { message } = App.useApp();
  return (
    <Button
      type={showLabel ? "default" : "text"}
      size="small"
      title={label}
      aria-label={label}
      icon={<CopyOutlined />}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          void message.success(t("copied"));
        } catch {
          void message.error(t("copyError"));
        }
      }}
    >
      {showLabel ? label : undefined}
    </Button>
  );
}
