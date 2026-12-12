import "antd/dist/reset.css";
import "../styles.css";
import "./admin.css";
import "@hoox/landing-demo/frame.css";
import { App as AntApp, ConfigProvider, type ConfigProviderProps } from "antd";
import zhCN from "antd/es/locale/zh_CN.js";
import enUS from "antd/es/locale/en_US.js";
import { UiLocaleProvider } from "@hoox/ui-theme/locale";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentDefinitionsPage, type AgentDetailTab } from "../agent-definitions.js";
import { ModelConfigWorkspace } from "../model-config-workspace.js";
import { applyAdminThemeMode, buildAntdThemeConfig } from "../admin-theme.js";
import { buildPinnedModelCatalog } from "../model-config-helpers.js";
import { EvaluationExecutionNotice } from "../agent-evaluations.js";
import {
  agentApi,
  agentId,
  evaluationApi,
  modelApi,
  modelName,
  modelRevisions,
  overview,
  providers,
} from "./admin-data.js";
import { installGuards, noWrite, demoText, locale } from "@hoox/landing-demo/frame";

const adminTheme = buildAntdThemeConfig("light");
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, networkMode: "always" } },
});
applyAdminThemeMode("light");
installGuards();
document.addEventListener(
  "click",
  (event) => {
    if (!(event.target instanceof Element) || !event.target.closest(".agent-tools-jump")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    window.frameElement?.dispatchEvent(new Event("landing-tools"));
    const frame = window.frameElement;
    if (frame) window.parent.scrollBy({ top: frame.getBoundingClientRect().top - 28 });
  },
  true,
);

function readAgentTab(): AgentDetailTab {
  const value = window.frameElement?.getAttribute("data-agent-tab");
  return value === "tools" || value === "versions" || value === "evaluations" ? value : "config";
}

function AgentPane() {
  const [tab, setTab] = useState(readAgentTab);
  useEffect(() => {
    const frame = window.frameElement;
    const select = () => setTab(readAgentTab());
    frame?.addEventListener("landing-tab", select);
    select();
    return () => frame?.removeEventListener("landing-tab", select);
  }, []);
  return (
    <EvaluationExecutionNotice.Provider
      value={demoText("离线展示，可查看用例、筛选历史批次并展开结果。")}
    >
      <AgentDefinitionsPage
        key={tab}
        api={agentApi}
        evaluationRedesignApi={evaluationApi}
        destination={{ kind: "detail", id: agentId, initialTab: tab }}
        loadPlatformDefaults={async () => ({
          modelSummary: modelName,
          memoryEnabled: overview.activeMemory?.configuration.enabled ?? false,
        })}
        loadPinnedModelCatalog={async () => buildPinnedModelCatalog(modelRevisions)}
        userAppSettings={{
          enabled: false,
          boundAgentDefinitionId: demoText("其他工作台"),
          generation: 1,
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
