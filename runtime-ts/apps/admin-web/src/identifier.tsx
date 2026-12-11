import { CopyOutlined } from "@ant-design/icons";
import { App, Button } from "antd";
import { useAdminCopy } from "./i18n/copy.js";

export function Identifier({ value }: { readonly value: string }) {
  const { locale, t } = useAdminCopy();
  const { message } = App.useApp();
  if (locale === "zh-CN") return <code>{value}</code>;
  return (
    <Button
      type="text"
      size="small"
      title={t("copyIdentifier")}
      aria-label={t("copyIdentifier")}
      icon={<CopyOutlined />}
      onClick={() => {
        void navigator.clipboard.writeText(value).then(
          () => message.success(t("copied")),
          () => message.error(t("copyFailedPleaseTryAgain")),
        );
      }}
    />
  );
}
