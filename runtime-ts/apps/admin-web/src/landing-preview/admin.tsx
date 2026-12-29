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
import { applyAdminThemeMode, buildAntdThemeConfig } from "../admin-theme.js";
import { buildPinnedModelCatalog } from "../model-config-helpers.js";
import { BrandingSettings } from "../branding-settings.js";
import { EvaluationCasesPanel } from "../evaluation-cases-panel.js";
import { EvaluationComparePage } from "../evaluation-compare-page.js";
import type { EvaluationRedesignApiContract } from "../evaluation-redesign-api.js";
import { AgentRunList } from "../run-explorer.js";
import { RunScreeningDetailPage } from "../run-screening-pages.js";
import {
  agentApi,
  agentId,
  agentList,
  evaluationApi,
  exampleCases,
  modelName,
  modelRevisions,
  overview,
  playgroundRunApi,
  userAppSettings,
} from "./admin-data.js";
import { installGuards, noWrite, demoText, locale } from "@hoox/landing-demo/frame";
import { DEFAULT_BRANDING, type EvaluationSuiteDetail } from "@hoox/protocol";
import { BrandingProvider } from "@hoox/ui-theme/branding";
import { type ReactNode, useEffect, useState } from "react";
import { brandColor } from "@hoox/landing-demo/story";
import logoDataUrl from "../../../web/src/landing/preview/bike-logo.png?inline";
import {
  previewTenantApi,
  screenedRunApi,
  screeningApi,
  screeningBatchId,
} from "./screening-data.js";

const adminTheme = buildAntdThemeConfig("light");
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, networkMode: "always" } },
});
applyAdminThemeMode("light");
installGuards();

function AgentPane() {
  return (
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
      runsNav={{
        back: undefined,
        render: (agent) => (
          <AgentRunList
            api={screenedRunApi}
            screeningApi={screeningApi}
            tenantApi={previewTenantApi}
            definitionId={agentId}
            revisions={agent.revisions}
            onlineRevisionId={agent.onlineRevisionId}
            initialSearch=""
            onOpen={() => {}}
          />
        ),
      }}
      onOpen={() => {}}
      onBack={() => {}}
    />
  );
}
const redesignApi = {
  ...evaluationApi,
  listCases: async () => ({
    contentAccess: true,
    contentVersion: 2,
    items: exampleCases,
  }),
  getImportSourceAccess: async () => ({ contentAccess: true }),
} as unknown as EvaluationRedesignApiContract;
function EvaluatePane() {
  const [openCase, setOpenCase] = useState<{ batchId: string; caseId: string }>();
  const [batchIds, setBatchIds] = useState<readonly [string, string]>();
  const [suite, setSuite] = useState<EvaluationSuiteDetail>();
  useEffect(() => {
    void redesignApi.getSuite("").then((detail) =>
      // 放开编辑权限才能展示用例编辑界面，保存仍由 noWrite 拦截。
      setSuite({
        ...detail,
        permissions: { ...detail.permissions, canWrite: true },
      } as EvaluationSuiteDetail),
    );
    // 旧版本作基线。
    void redesignApi.listAgentBatches({ definitionId: agentId }).then(({ items }) => {
      const [latest, previous] = items;
      if (latest && previous) setBatchIds([previous.batchId, latest.batchId]);
    });
  }, []);
  if (!suite || !batchIds) return null;
  const shared = {
    api: redesignApi,
    session: "preview",
    sessionToken: undefined,
    suite,
    hadContentAccess: true,
    onAccessRevoked: () => {},
  };
  return (
    <>
      <h3 className="preview-suite-name">{suite.name}</h3>
      <div className="preview-evaluate">
        <EvaluationCasesPanel {...shared} onSuiteMutated={async () => {}} />
        <EvaluationComparePage
          api={redesignApi}
          suiteId={suite.suiteId}
          batchIds={batchIds}
          onlineRevisionId={agentList.items[0]?.revision?.id}
          onSwap={() => setBatchIds([batchIds[1], batchIds[0]])}
          onOpenBatch={() => {}}
          onOpenSuite={() => {}}
          openCase={openCase}
          onOpenCase={setOpenCase}
        />
      </div>
    </>
  );
}
function ScreeningPane() {
  return (
    <RunScreeningDetailPage
      tenantId="team_ops"
      batchId={screeningBatchId}
      screeningApi={screeningApi}
      runApi={playgroundRunApi}
      agentApi={agentApi}
      evaluationApi={redesignApi}
      tenantApi={previewTenantApi}
      onOpenRun={() => {}}
      onOpenAgent={() => {}}
      onOpenSuite={() => {}}
    />
  );
}
const brandingApi = {
  getBranding: async () => ({
    generation: 1,
    configuration: {
      ...DEFAULT_BRANDING,
      productName: demoText("青行运营台"),
      primaryColor: brandColor,
      logoDataUrl,
    },
  }),
  saveBranding: noWrite,
};
function BrandPane() {
  return (
    <BrandingProvider load={false}>
      <BrandingSettings api={brandingApi} />
    </BrandingProvider>
  );
}
const panes: Record<string, () => ReactNode> = {
  agent: AgentPane,
  evaluate: EvaluatePane,
  screening: ScreeningPane,
  branding: BrandPane,
};
const surface = new URLSearchParams(location.search).get("surface") ?? "agent";
const Pane = panes[surface] ?? AgentPane;
document.documentElement.dataset.previewSurface = surface;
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
            <Pane />
          </div>
        </AntApp>
      </ConfigProvider>
    </QueryClientProvider>
  </UiLocaleProvider>,
);
