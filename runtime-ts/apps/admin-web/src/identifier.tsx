import { CopyOutlined } from "@ant-design/icons";
import { App, Button } from "antd";
import { useAdminCopy } from "./i18n/copy.js";

export function Identifier({ value }: { readonly value: string }) {
  const { locale, t } = useAdminCopy();
  if (locale === "zh-CN") return <code>{value}</code>;
  return <CopyIdButton value={value} label={t("copyIdentifier")} />;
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
