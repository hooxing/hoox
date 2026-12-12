import "antd/dist/reset.css";
import "../styles.css";
import "./admin.css";
import "@hoox/landing-demo/frame.css";
import { App as AntApp, ConfigProvider, type ConfigProviderProps } from "antd";
import zhCN from "antd/es/locale/zh_CN.js";
import enUS from "antd/es/locale/en_US.js";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { AgentDefinitionsPage } from "../agent-definitions.js";
import { ModelConfigWorkspace } from "../model-config-workspace.js";
import { applyAdminThemeMode, buildAntdThemeConfig } from "../admin-theme.js";
import { buildPinnedModelCatalog } from "../model-config-helpers.js";
import { EvaluationExecutionNotice } from "../agent-evaluations.js";
import { type AdminTranslate, zh } from "../i18n/copy.js";
import {
  agentApi,
  agentId,
  evaluationApi,
  modelApi,
  modelName,
  modelRevisions,
  overview,
  playgroundRunApi,
  providers,
  userAppSettings,
} from "./admin-data.js";
import { installGuards, noWrite, demoText, locale } from "@hoox/landing-demo/frame";

const adminTheme = buildAntdThemeConfig("light");
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, networkMode: "always" } },
});
applyAdminThemeMode("light");
installGuards();

const modelPreviewCopy: AdminTranslate = (key, ...args) =>
  zh(key, ...args).replaceAll("测试", "验证");

function AgentPane() {
  return (
    <EvaluationExecutionNotice.Provider
      value={demoText("离线展示，可查看用例、筛选历史批次并展开结果。")}
    >
      <AgentDefinitionsPage
        api={agentApi}
        evaluationRedesignApi={evaluationApi}
        destination={{ kind: "detail", id: agentId }}
        loadPlatformDefaults={async () => ({
          modelSummary: modelName,
          memoryEnabled: overview.activeMemory?.configuration.enabled ?? false,
        })}
        loadPinnedModelCatalog={async () => buildPinnedModelCatalog(modelRevisions)}
        userAppSettings={userAppSettings}
        playgroundRunApi={playgroundRunApi}
        playgroundStartRun={noWrite}
        apiExample={{
          baseUrl: "https://admin.rideops.example/api",
          title: demoText("月度复盘"),
        }}
        onOpen={() => {}}
        onBack={() => {}}
      />
    </EvaluationExecutionNotice.Provider>
  );
}
function ModelPane() {
  return (
    <ModelConfigWorkspace
      api={modelApi}
      {...(locale === "zh-CN" ? { translate: modelPreviewCopy } : {})}
      revisions={modelRevisions}
      revisionsLoaded
      overview={overview}
      catalogProviders={providers}
      controlUnavailable={false}
      onDismissQueryError={() => {}}
      onRefresh={async () => ({ overview, modelProviders: modelRevisions })}
      onSaveProvider={noWrite}
      onProbeProvider={noWrite}
      onActivateProvider={noWrite}
    />
  );
}
createRoot(document.getElementById("root")!).render(
  <UiLocaleProvider initialLocale={locale}>
    <QueryClientProvider client={queryClient}>
      <ConfigProvider
        theme={adminTheme}
        locale={
          (locale === "en" ? enUS : zhCN) as unknown as NonNullable<ConfigProviderProps["locale"]>
        }
      >
        <AntApp>
          <div className="preview-admin">
            {new URLSearchParams(location.search).get("surface") === "model" ? (
              <ModelPane />
            ) : (
              <AgentPane />
            )}
          </div>
        </AntApp>
      </ConfigProvider>
    </QueryClientProvider>
  </UiLocaleProvider>,
);
