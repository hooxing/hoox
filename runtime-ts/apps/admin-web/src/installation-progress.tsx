import { userAppHref } from "./user-app-api.js";
import { useAdminCopy } from "./i18n/copy.js";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AdminControlApi } from "./control-api.js";

const defaultApi = new AdminControlApi();

export function InstallationProgress({
  api = defaultApi,
  userAppEnabled = true,
}: {
  api?: Pick<AdminControlApi, "overview" | "sandboxOverview">;
  userAppEnabled?: boolean;
}) {
  const { t } = useAdminCopy();
  const status = useQuery({
    queryKey: ["installation-progress"],
    queryFn: async () => {
      const [overview, sandbox] = await Promise.all([api.overview(), api.sandboxOverview()]);
      return {
        model: overview.activeModel !== undefined,
        sandbox: (sandbox.routing?.targets.length ?? 0) > 0,
      };
    },
    refetchInterval: 5_000,
    retry: false,
  });
  return (
    <aside className="installation-banner" aria-label={t("firstRunProgressAria")}>
      <div>
        <strong>{t("firstRunConnect")}</strong>
        <p>{t("adminCreatedFinishSetup")}</p>
        <p>
          <Link to="/identity?setup=1">{t("signUpClosedByDefault")}</Link>
        </p>
        <nav aria-label={t("setupSteps")}>
          <span>{t("stepAdminCreated")}</span>
          {" · "}
          <Link to="/models?setup=1">
            {t("stepModel")}
            {status.data ? (status.data.model ? t("configured") : t("toConfigure")) : ""}
          </Link>
          {" · "}
          <Link to="/sandboxes?setup=1">
            {t("stepSandbox")}
            {status.data ? (status.data.sandbox ? t("configured") : t("toConfigure")) : ""}
          </Link>
        </nav>
        {status.isError && <p role="alert">{t("configCheckError")}</p>}
        {status.data?.model && status.data.sandbox && (
          <p role="status">{t("requiredConfigSaved")}</p>
        )}
      </div>
      <div>
        <button
          type="button"
          className="quiet-button"
          disabled={status.isFetching}
          onClick={() => void status.refetch()}
        >
          {t("checkConfiguration")}
        </button>
        {" · "}
        {userAppEnabled ? (
          <a href={userAppHref()}>{t("openUserAppOrLater")}</a>
        ) : (
          <Link to="/user-app">{t("goToUserAppSettings")}</Link>
        )}
      </div>
    </aside>
  );
}
