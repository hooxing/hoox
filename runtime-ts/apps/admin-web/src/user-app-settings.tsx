import { adminNotice, errorNotice, useAdminNotice } from "./i18n/notice.js";
import { type AdminTranslate, zh, useAdminCopy } from "./i18n/copy.js";
import {
  CheckOutlined,
  CopyOutlined,
  ExportOutlined,
  LockOutlined,
  SafetyCertificateOutlined,
} from "@ant-design/icons";
import type {
  AdminAgentDefinitionList,
  IdentityAdminConfigurationDto,
  UpdateIdentityAdminConfigurationRequest,
} from "@hoox/protocol";
import { PageAction, PageActionTarget, PlatformDate } from "./platform-page.js";
import { Alert, Button, Card, Input, Spin, Tag } from "antd";
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { BrandingSettings } from "./branding-settings.js";
import {
  AdminControlApi,
  type AdminControlApiContract,
  type AgentDefinitionApiContract,
} from "./control-api.js";

import { IdentityConfigurationPanel } from "./identity-configuration-panel.js";
import {
  buildIdentityUpdateWithCustomOidc,
  type CustomOidcProtocol,
  type CustomOidcTokenEndpointAuth,
  createDegradedUserAppFeatureSettings,
  createDegradedUserAppSettings,
  defaultCustomOidcRedirectUri,
  isValidCustomOidcScope,
  isValidHttpsEndpoint,
  isValidOidcIssuerUrl,
  parseCustomOidcScopes,
  publicUserAppUrl,
  readCustomOidcConfiguration,
  USER_APP_FALLBACK_AGENT_ID,
  type UserAppBoundAgentSummary,
  type UserAppFeatureSettingsDto,
  type UserAppSettingsDto,
  userAppHref,
} from "./user-app-api.js";
import { UserAppFeaturesPanel } from "./user-app-features-panel.js";
import { DisableUserAppModal, RebindUserAppModal } from "./user-app-modals.js";

const settingsTabs = (t: AdminTranslate = zh) =>
  [
    ["binding", t("basicAndConnection")],
    ["auth", t("signInMethods")],
    ["features", t("features")],
    ["branding", t("branding")],
  ] as const;
export type UserAppSettingsTab = ReturnType<typeof settingsTabs>[number][0];

const defaultControlApi = new AdminControlApi();

function copyText(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return Promise.resolve(false);
  }
  return navigator.clipboard.writeText(text).then(
    () => true,
    () => false,
  );
}

function CustomOidcSettingsPanel({
  identity,
  busy,
  onSave,
}: {
  readonly identity: IdentityAdminConfigurationDto | undefined;
  readonly busy: boolean;
  readonly onSave: (input: UpdateIdentityAdminConfigurationRequest) => Promise<void>;
}) {
  const { t } = useAdminCopy();
  const formId = useId();
  const existing = useMemo(() => readCustomOidcConfiguration(identity), [identity]);
  const [enabled, setEnabled] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [displayName, setDisplayName] = useState(t("enterpriseAccountLogin"));
  const [protocol, setProtocol] = useState<CustomOidcProtocol>("oidc");
  const [issuerUrl, setIssuerUrl] = useState("");
  const [authorizationUrl, setAuthorizationUrl] = useState("");
  const [tokenUrl, setTokenUrl] = useState("");
  const [userInfoUrl, setUserInfoUrl] = useState("");
  const [tokenEndpointAuth, setTokenEndpointAuth] = useState<CustomOidcTokenEndpointAuth | "">("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [scopes, setScopes] = useState("openid profile email");
  const [disableBuiltinLogin, setDisableBuiltinLogin] = useState(true);
  const [copiedCallback, setCopiedCallback] = useState(false);
  const [validationError, setValidationError] = useState<string>();

  useEffect(() => {
    if (existing === undefined) return;
    setEnabled(existing.enabled);
    setDisplayName(existing.displayName);
    setProtocol(existing.protocol);
    setIssuerUrl(existing.issuerUrl ?? "");
    setAuthorizationUrl(existing.authorizationUrl ?? "");
    setTokenUrl(existing.tokenUrl ?? "");
    setUserInfoUrl(existing.userInfoUrl ?? "");
    setTokenEndpointAuth(existing.tokenEndpointAuth ?? "");
    setClientId(existing.clientId);
    setClientSecret("");
    setScopes(existing.scopes.join(" "));
    setDisableBuiltinLogin(existing.disableBuiltinLogin);
  }, [existing]);

  if (identity === undefined) {
    return (
      <section className="identity-loading" aria-label={t("loadingCustomLoginConfig")}>
        <Spin />
        <span>{t("loadingIdentityConfigDots")}</span>
      </section>
    );
  }

  const secretConfigured = existing?.secretConfigured === true;
  const callbackUri = defaultCustomOidcRedirectUri();
  const providerIdentityChanged =
    existing !== undefined &&
    (existing.protocol !== protocol ||
      existing.clientId !== clientId.trim() ||
      (protocol === "oidc"
        ? (existing.issuerUrl ?? "") !== issuerUrl.trim()
        : (existing.authorizationUrl ?? "") !== authorizationUrl.trim() ||
          (existing.tokenUrl ?? "") !== tokenUrl.trim() ||
          (existing.userInfoUrl ?? "") !== userInfoUrl.trim()));

  const validateAndBuild = () => {
    const trimmedName = displayName.trim();
    const trimmedClientId = clientId.trim();
    const trimmedSecret = clientSecret.trim();
    const parsedScopes = parseCustomOidcScopes(scopes);
    if (parsedScopes.length > 32 || parsedScopes.some((scope) => !isValidCustomOidcScope(scope))) {
      return t("scopesLimit");
    }
    if (enabled) {
      if (trimmedName.length === 0) return t("loginButtonNameRequired");
      if (trimmedClientId.length === 0) return t("clientIdRequired");
      if ((!secretConfigured || providerIdentityChanged) && trimmedSecret.length === 0) {
        return providerIdentityChanged
          ? t("clientSecretRequiredAgain")
          : t("clientSecretRequiredFirst");
      }
      if (protocol === "oidc") {
        if (!isValidOidcIssuerUrl(issuerUrl)) {
          return t("issuerUrlInvalid");
        }
      } else {
        if (!isValidHttpsEndpoint(authorizationUrl)) {
          return t("authorizationUrlInvalid");
        }
        if (!isValidHttpsEndpoint(tokenUrl)) {
          return t("tokenUrlInvalid");
        }
        if (!isValidHttpsEndpoint(userInfoUrl)) {
          return t("userInfoUrlInvalid");
        }
      }
    }
    return {
      enabled,
      displayName: trimmedName || t("enterpriseAccountLogin"),
      protocol,
      ...(protocol === "oidc" && issuerUrl.trim() ? { issuerUrl: issuerUrl.trim() } : {}),
      ...(protocol === "oauth2" && authorizationUrl.trim()
        ? { authorizationUrl: authorizationUrl.trim() }
        : {}),
      ...(protocol === "oauth2" && tokenUrl.trim() ? { tokenUrl: tokenUrl.trim() } : {}),
      ...(protocol === "oauth2" && userInfoUrl.trim() ? { userInfoUrl: userInfoUrl.trim() } : {}),
      ...(tokenEndpointAuth ? { tokenEndpointAuth } : {}),
      clientId: trimmedClientId,
      ...(trimmedSecret.length > 0 ? { clientSecret: trimmedSecret } : {}),
      scopes: parsedScopes,
      disableBuiltinLogin,
    };
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const built = validateAndBuild();
    if (typeof built === "string") {
      setValidationError(built);
      return;
    }
    setValidationError(undefined);
    void onSave(buildIdentityUpdateWithCustomOidc(identity, built));
  };

  return (
    <form id={formId} className="user-app-oidc-form" onSubmit={handleSubmit}>
      <Card
        title={
          <span className="user-app-card-title-row">
            <span>{t("customOidcSource")}</span>
            <Tag>{existing?.enabled ? t("enabled") : t("notEnabled")}</Tag>
          </span>
        }
        extra={
          <PageAction>
            <Button form={formId} type="primary" htmlType="submit" loading={busy}>
              {t("saveDeveloperLogin")}
            </Button>
          </PageAction>
        }
      >
        <div className="user-app-stack">
          <Alert
            type="info"
            showIcon
            title={t("notNeededForApiOnly")}
            description={t("apiOnlyExplain")}
          />

          <div className={`user-app-switch-row${enabled ? " is-enabled" : ""}`}>
            <div className="user-app-switch-copy">
              <strong>{t("enableCustomOidc")}</strong>
              <p>{t("customOidcHint")}</p>
            </div>
            <button
              type="button"
              className={`identity-toggle${enabled ? " checked" : ""}`}
              role="switch"
              aria-checked={enabled}
              aria-label={enabled ? t("turnOffCustomOidc") : t("turnOnCustomOidc")}
              onClick={() => setEnabled((current) => !current)}
            >
              <span aria-hidden="true" />
            </button>
          </div>

          {!enabled && (
            <button
              type="button"
              className="text-button"
              aria-expanded={showSettings}
              onClick={() => setShowSettings(!showSettings)}
            >
              {showSettings ? t("hideConnectionSettings") : t("viewOrEditConnection")}
            </button>
          )}
          {(enabled || showSettings) && (
            <>
              <div className="user-app-field-grid-2">
                <label className="user-app-field" htmlFor={`${formId}-display-name`}>
                  <span>{t("loginButtonName")}</span>
                  <Input
                    id={`${formId}-display-name`}
                    value={displayName}
                    maxLength={60}
                    placeholder={t("loginButtonNameExample")}
                    onChange={(event) => setDisplayName(event.target.value)}
                  />
                  <small>{t("loginButtonNameHint")}</small>
                </label>
                <label className="user-app-field" htmlFor={`${formId}-protocol`}>
                  <span>{t("protocolMethod")}</span>
                  <select
                    id={`${formId}-protocol`}
                    className="user-app-select"
                    aria-label={t("protocolMethod")}
                    value={protocol}
                    onChange={(event) =>
                      setProtocol(event.target.value === "oauth2" ? "oauth2" : "oidc")
                    }
                  >
                    <option value="oidc">{t("oidcDiscoveryOption")}</option>
                    <option value="oauth2">{t("oauth2ManualOption")}</option>
                  </select>
                </label>
              </div>

              {protocol === "oidc" ? (
                <label className="user-app-field" htmlFor={`${formId}-issuer-url`}>
                  <span>{t("issuerUrlLabel")}</span>
                  <Input
                    id={`${formId}-issuer-url`}
                    type="url"
                    value={issuerUrl}
                    placeholder="https://sso.company.cn"
                    onChange={(event) => setIssuerUrl(event.target.value)}
                  />
                  <small>
                    {t("serverReadsPrefix")}
                    <code>/.well-known/openid-configuration</code>
                    {t("serverReadsSuffix")}
                  </small>
                </label>
              ) : (
                <div className="user-app-field-grid-3">
                  <label className="user-app-field" htmlFor={`${formId}-auth-url`}>
                    <span>{t("authorizationUrlLabel")}</span>
                    <Input
                      id={`${formId}-auth-url`}
                      type="url"
                      value={authorizationUrl}
                      placeholder="https://sso.company.cn/oauth/authorize"
                      onChange={(event) => setAuthorizationUrl(event.target.value)}
                    />
                  </label>
                  <label className="user-app-field" htmlFor={`${formId}-token-url`}>
                    <span>{t("tokenUrlLabel")}</span>
                    <Input
                      id={`${formId}-token-url`}
                      type="url"
                      value={tokenUrl}
                      placeholder="https://sso.company.cn/oauth/token"
                      onChange={(event) => setTokenUrl(event.target.value)}
                    />
                  </label>
                  <label className="user-app-field" htmlFor={`${formId}-userinfo-url`}>
                    <span>{t("userInfoUrlLabel")}</span>
                    <Input
                      id={`${formId}-userinfo-url`}
                      type="url"
                      value={userInfoUrl}
                      placeholder="https://sso.company.cn/oauth/userinfo"
                      onChange={(event) => setUserInfoUrl(event.target.value)}
                    />
                  </label>
                </div>
              )}

              <div className="user-app-field-grid-3">
                <label className="user-app-field" htmlFor={`${formId}-client-id`}>
                  <span>Client ID</span>
                  <Input
                    id={`${formId}-client-id`}
                    value={clientId}
                    placeholder={t("enterIdpClientId")}
                    onChange={(event) => setClientId(event.target.value)}
                  />
                </label>
                <label className="user-app-field" htmlFor={`${formId}-client-secret`}>
                  <span>Client Secret</span>
                  <span className="identity-secret-field">
                    <LockOutlined />
                    <input
                      id={`${formId}-client-secret`}
                      type="password"
                      value={clientSecret}
                      placeholder={
                        secretConfigured ? t("configuredLeaveBlank") : t("enterClientSecret")
                      }
                      onChange={(event) => setClientSecret(event.target.value)}
                    />
                  </span>
                  <small>{t("secretEncryptedRoot")}</small>
                </label>
                <label className="user-app-field" htmlFor={`${formId}-scopes`}>
                  <span>Scopes</span>
                  <Input
                    id={`${formId}-scopes`}
                    value={scopes}
                    placeholder="openid profile email"
                    onChange={(event) => setScopes(event.target.value)}
                  />
                </label>
              </div>

              <label className="user-app-field" htmlFor={`${formId}-token-auth`}>
                <span>{t("tokenAuthMethodOptional")}</span>
                <select
                  id={`${formId}-token-auth`}
                  className="user-app-select"
                  value={tokenEndpointAuth}
                  onChange={(event) => {
                    const nextValue = event.target.value;
                    setTokenEndpointAuth(
                      nextValue === "client_secret_basic" || nextValue === "client_secret_post"
                        ? nextValue
                        : "",
                    );
                  }}
                >
                  <option value="">{t("defaultAutoSelected")}</option>
                  <option value="client_secret_basic">{t("clientSecretBasic")}</option>
                  <option value="client_secret_post">{t("clientSecretPost")}</option>
                </select>
              </label>

              <label className="user-app-field" htmlFor={`${formId}-callback-uri`}>
                <span>{t("redirectUriCopy")}</span>
                <div className="user-app-copy-row">
                  <Input
                    id={`${formId}-callback-uri`}
                    readOnly
                    value={callbackUri}
                    aria-label={t("callbackUrl")}
                  />
                  <Button
                    icon={copiedCallback ? <CheckOutlined /> : <CopyOutlined />}
                    onClick={() => {
                      void copyText(callbackUri).then((ok) => {
                        if (ok) {
                          setCopiedCallback(true);
                          window.setTimeout(() => setCopiedCallback(false), 2000);
                        }
                      });
                    }}
                  >
                    {copiedCallback ? t("copied") : t("copyCallbackUrl")}
                  </Button>
                </div>
              </label>

              <div className={`user-app-switch-row${disableBuiltinLogin ? " is-enabled" : ""}`}>
                <div className="user-app-switch-copy">
                  <strong>{t("developerLoginOnlyRecommended")}</strong>
                  <p>
                    {t("developerLoginOnlyDesc", " ")}
                    <code>/admin</code>
                    {t("developerLoginOnlyDescTail")}
                  </p>
                  <p>{t("customOidcSignUpNote")}</p>
                </div>
                <button
                  type="button"
                  className={`identity-toggle${disableBuiltinLogin ? " checked" : ""}`}
                  role="switch"
                  aria-checked={disableBuiltinLogin}
                  aria-label={
                    disableBuiltinLogin
                      ? t("disableDeveloperLoginOnly")
                      : t("enableDeveloperLoginOnly")
                  }
                  onClick={() => setDisableBuiltinLogin((current) => !current)}
                >
                  <span aria-hidden="true" />
                </button>
              </div>
            </>
          )}
          {validationError && <Alert type="error" showIcon title={validationError} />}
        </div>
      </Card>
    </form>
  );
}

export function UserAppSettingsPage({
  controlApi = defaultControlApi,
  agentApi = defaultControlApi,
  initialTab = "binding",
  userAppSettings,
  bindingProposal,
  onDismissBindingProposal,
  onTabChange,
  onUserAppChanged,
  onOpenAgent,
  onOpenAgents,
}: {
  readonly controlApi?: AdminControlApiContract;
  readonly agentApi?: AgentDefinitionApiContract;
  readonly initialTab?: UserAppSettingsTab;
  readonly userAppSettings?: UserAppSettingsDto | undefined;
  readonly bindingProposal?: { definitionId: string; revisionId: string; generation: string };
  readonly onDismissBindingProposal?: () => void;
  readonly onTabChange?: (tab: UserAppSettingsTab) => void;
  readonly onUserAppChanged?: (next: UserAppSettingsDto) => void;
  readonly onOpenAgent?: (definitionId: string) => void;
  readonly onOpenAgents?: () => void;
}) {
  const { t } = useAdminCopy();
  const [actionTarget, setActionTarget] = useState<HTMLDivElement | null>(null);
  const [activeTab, setActiveTab] = useState<UserAppSettingsTab>(initialTab);
  const [settings, setSettings] = useState<UserAppSettingsDto | undefined>(userAppSettings);
  const [featureSettings, setFeatureSettings] = useState<UserAppFeatureSettingsDto>();
  const [highlightMailSettings, setHighlightMailSettings] = useState(false);
  const [agentsData, setAgentsData] = useState<AdminAgentDefinitionList>();
  const [identity, setIdentity] = useState<IdentityAdminConfigurationDto>();
  const [authMode, setAuthMode] = useState<"builtin" | "external">("builtin");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useAdminNotice();
  const [savingUserApp, setSavingUserApp] = useState(false);
  const [savingIdentity, setSavingIdentity] = useState(false);
  const [notice, setNotice] = useAdminNotice();
  const [actionError, setActionError] = useAdminNotice();
  const [disableModalOpen, setDisableModalOpen] = useState(false);
  const [rebindTargetId, setRebindTargetId] = useState<string>();
  const [copiedUrl, setCopiedUrl] = useState(false);
  const pendingUserAppRequestRef = useRef<{
    readonly expectedGeneration: number;
    readonly expectedRevisionId?: string;
    readonly enabled: boolean;
    readonly boundAgentDefinitionId: string;
    readonly requestId: string;
  }>(undefined);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (userAppSettings !== undefined) {
      setSettings(userAppSettings);
    }
  }, [userAppSettings]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(undefined);
    try {
      const [nextSettings, nextFeatures, nextAgents, nextIdentity] = await Promise.all([
        typeof controlApi.getUserAppSettings === "function"
          ? controlApi.getUserAppSettings()
          : Promise.resolve(userAppSettings ?? createDegradedUserAppSettings()),
        typeof controlApi.getUserAppFeatureSettings === "function"
          ? controlApi
              .getUserAppFeatureSettings()
              .catch(() => createDegradedUserAppFeatureSettings())
          : Promise.resolve(createDegradedUserAppFeatureSettings()),
        typeof agentApi.listAgentDefinitions === "function"
          ? agentApi.listAgentDefinitions().catch(() => undefined)
          : Promise.resolve(undefined),
        typeof controlApi.getIdentityConfiguration === "function"
          ? controlApi.getIdentityConfiguration().catch(() => undefined)
          : Promise.resolve(undefined),
      ]);
      setSettings(nextSettings);
      setFeatureSettings(nextFeatures);
      if (nextAgents !== undefined) setAgentsData(nextAgents);
      if (nextIdentity !== undefined) {
        setIdentity(nextIdentity);
        const customOidc = readCustomOidcConfiguration(nextIdentity);
        if (customOidc?.enabled) {
          setAuthMode("external");
        }
      }
    } catch (reason) {
      setLoadError(errorNotice(reason, adminNotice("userAppSettingsLoadError")));
    } finally {
      setLoading(false);
    }
  }, [agentApi, controlApi, userAppSettings, setLoadError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const effectiveSettings = settings ?? createDegradedUserAppSettings();
  const effectiveFeatures = featureSettings ?? createDegradedUserAppFeatureSettings();
  const agentItems = agentsData?.items ?? [];
  const publishedAgents = useMemo(
    () => agentItems.filter((item) => item.definition.status === "published"),
    [agentItems],
  );
  const draftAgents = useMemo(
    () => agentItems.filter((item) => item.definition.status === "draft"),
    [agentItems],
  );

  const boundAgentItem = agentItems.find(
    (item) => item.definition.id === effectiveSettings.boundAgentDefinitionId,
  );
  const boundAgentSummary: UserAppBoundAgentSummary = useMemo(() => {
    if (boundAgentItem) {
      return {
        ...effectiveSettings.agent,
        id: boundAgentItem.definition.id,
        displayName:
          effectiveSettings.agent?.displayName ??
          boundAgentItem.revision?.displayName ??
          boundAgentItem.definition.id,
        status: boundAgentItem.definition.status,
        ...(boundAgentItem.revision?.revision === undefined
          ? {}
          : { currentRevision: boundAgentItem.revision.revision }),
      };
    }
    if (effectiveSettings.agent) return effectiveSettings.agent;
    return {
      id: effectiveSettings.boundAgentDefinitionId,
      displayName:
        effectiveSettings.boundAgentDefinitionId === USER_APP_FALLBACK_AGENT_ID
          ? t("hooxDefaultAssistant")
          : effectiveSettings.boundAgentDefinitionId,
    };
  }, [boundAgentItem, effectiveSettings.agent, effectiveSettings.boundAgentDefinitionId, t]);

  const switchTab = (nextTab: UserAppSettingsTab) => {
    if (nextTab !== "auth") setHighlightMailSettings(false);
    setActiveTab(nextTab);
    onTabChange?.(nextTab);
  };

  const goToMailSettings = () => {
    setAuthMode("builtin");
    setHighlightMailSettings(true);
    setActiveTab("auth");
    onTabChange?.("auth");
  };

  const persistUserApp = async (
    next: {
      readonly enabled: boolean;
      readonly boundAgentDefinitionId: string;
      readonly expectedRevisionId?: string;
    },
    successNotice: string,
  ) => {
    if (typeof controlApi.updateUserAppSettings !== "function") {
      setActionError(adminNotice("controlClientNoUserAppEdit"));
      return false;
    }
    setSavingUserApp(true);
    setActionError(undefined);
    setNotice(undefined);
    const previous = pendingUserAppRequestRef.current;
    const requestId =
      previous !== undefined &&
      previous.expectedGeneration === effectiveSettings.generation &&
      previous.expectedRevisionId === next.expectedRevisionId &&
      previous.enabled === next.enabled &&
      previous.boundAgentDefinitionId === next.boundAgentDefinitionId
        ? previous.requestId
        : crypto.randomUUID();
    pendingUserAppRequestRef.current = {
      expectedGeneration: effectiveSettings.generation,
      ...(next.expectedRevisionId === undefined
        ? {}
        : { expectedRevisionId: next.expectedRevisionId }),
      enabled: next.enabled,
      boundAgentDefinitionId: next.boundAgentDefinitionId,
      requestId,
    };
    try {
      const updated = await controlApi.updateUserAppSettings({
        expectedGeneration: effectiveSettings.generation,
        ...(next.expectedRevisionId === undefined
          ? {}
          : { expectedRevisionId: next.expectedRevisionId }),
        requestId,
        enabled: next.enabled,
        boundAgentDefinitionId: next.boundAgentDefinitionId,
      });
      pendingUserAppRequestRef.current = undefined;
      setSettings(updated);
      onUserAppChanged?.(updated);
      setNotice(successNotice);
      return true;
    } catch (reason) {
      setActionError(errorNotice(reason, adminNotice("userAppSettingsSaveError")));
      return false;
    } finally {
      setSavingUserApp(false);
    }
  };

  const handleSaveIdentity = async (input: UpdateIdentityAdminConfigurationRequest) => {
    if (typeof controlApi.updateIdentityConfiguration !== "function") return;
    setSavingIdentity(true);
    setActionError(undefined);
    setNotice(undefined);
    try {
      const updated = await controlApi.updateIdentityConfiguration(input);
      setIdentity(updated);
      if (typeof controlApi.getUserAppFeatureSettings === "function") {
        void controlApi
          .getUserAppFeatureSettings()
          .then((refreshed) => setFeatureSettings(refreshed))
          .catch(() => undefined);
      }
      setNotice(adminNotice("signInMethodsSaved"));
    } catch (reason) {
      setActionError(errorNotice(reason, adminNotice("signInMethodsSaveError")));
    } finally {
      setSavingIdentity(false);
    }
  };

  const proposedAgent =
    bindingProposal && String(effectiveSettings.generation) === bindingProposal.generation
      ? publishedAgents.find(
          ({ definition, revision }) =>
            definition.id === bindingProposal.definitionId &&
            definition.currentRevisionId === bindingProposal.revisionId &&
            !!revision?.displayName,
        )
      : undefined;
  const rebindTargetItem =
    rebindTargetId === undefined
      ? proposedAgent
      : agentItems.find((item) => item.definition.id === rebindTargetId);
  const confirmationTarget = rebindTargetId ?? proposedAgent?.definition.id;
  const appUrl = publicUserAppUrl();
  const brandingApi = useMemo(() => {
    if (
      typeof controlApi.getBranding === "function" &&
      typeof controlApi.saveBranding === "function"
    ) {
      return {
        getBranding: controlApi.getBranding.bind(controlApi),
        saveBranding: controlApi.saveBranding.bind(controlApi),
      };
    }
    return undefined;
  }, [controlApi]);

  if (loading && settings === undefined) {
    return (
      <div className="user-app-loading">
        <Spin aria-label={t("loadingUserAppSettings")} />
      </div>
    );
  }

  return (
    <PageActionTarget.Provider value={actionTarget}>
      <div className="admin-page user-app-page">
        <header className="admin-page-head">
          <div>
            <h1>{t("userAppSettings")}</h1>
            <p className="admin-head-meta">{t("userAppSettingsSubtitle")}</p>
          </div>
          <div className="admin-head-actions" ref={setActionTarget} />
        </header>
        {loadError && (
          <Alert
            type="error"
            showIcon
            title={loadError}
            action={
              <Button size="small" onClick={() => void loadAll()}>
                {t("retry")}
              </Button>
            }
          />
        )}
        {notice && <Alert type="success" showIcon title={notice} />}
        {actionError && !disableModalOpen && !rebindTargetId && (
          <Alert type="error" showIcon title={actionError} />
        )}

        <div className="admin-tabs" role="tablist" aria-label={t("userAppSectionsAria")}>
          {settingsTabs(t).map(([key, label], index) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={activeTab === key}
              tabIndex={activeTab === key ? 0 : -1}
              onKeyDown={(event) => {
                const last = settingsTabs(t).length - 1;
                const next = {
                  ArrowLeft: (index + last) % settingsTabs(t).length,
                  ArrowRight: (index + 1) % settingsTabs(t).length,
                  Home: 0,
                  End: last,
                }[event.key];
                if (next === undefined) return;
                event.preventDefault();
                const nextTab = settingsTabs(t)[next];
                if (!nextTab) return;
                switchTab(nextTab[0]);
                event.currentTarget.parentElement
                  ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
                  [next]?.focus();
              }}
              className={`admin-tab${activeTab === key ? " is-active" : ""}`}
              onClick={() => switchTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {activeTab === "binding" && (
          <>
            <div className="user-app-stack">
              {effectiveSettings.degraded && (
                <Alert
                  type="info"
                  showIcon
                  title={t("userAppApiNotEnabled")}
                  description={t("userAppApiPending")}
                />
              )}
              <Card title={t("userAppEntry")}>
                <div className="user-app-stack">
                  <div
                    className={`user-app-switch-row ${
                      effectiveSettings.enabled ? "is-enabled" : "is-disabled"
                    }`}
                  >
                    <div className="user-app-switch-copy">
                      <strong>
                        {effectiveSettings.enabled ? t("userAppIsOn") : t("userAppIsOffTitle")}
                      </strong>
                      <p>
                        {effectiveSettings.enabled ? t("userAppOnHint") : t("userAppOffDetail")}
                      </p>
                    </div>
                    <button
                      type="button"
                      className={`identity-toggle${effectiveSettings.enabled ? " checked" : ""}`}
                      role="switch"
                      aria-checked={effectiveSettings.enabled}
                      aria-label={
                        effectiveSettings.enabled ? t("turnOffUserApp") : t("turnOnUserApp")
                      }
                      disabled={savingUserApp || effectiveSettings.degraded === true}
                      onClick={() => {
                        if (effectiveSettings.enabled) {
                          setActionError(undefined);
                          setDisableModalOpen(true);
                        } else {
                          void persistUserApp(
                            {
                              enabled: true,
                              boundAgentDefinitionId: effectiveSettings.boundAgentDefinitionId,
                            },
                            t("userAppReenabled"),
                          );
                        }
                      }}
                    >
                      <span aria-hidden="true" />
                    </button>
                  </div>

                  <div className="user-app-url-bar">
                    <div>
                      <div className="user-app-muted">{t("userAppEntryUrl")}</div>
                      <code className="user-app-url-code">{appUrl}</code>
                    </div>
                    <div className="user-app-btn-row">
                      {effectiveSettings.enabled ? (
                        <>
                          <Button
                            size="small"
                            icon={copiedUrl ? <CheckOutlined /> : <CopyOutlined />}
                            onClick={() => {
                              void copyText(appUrl).then((ok) => {
                                if (ok) {
                                  setCopiedUrl(true);
                                  window.setTimeout(() => setCopiedUrl(false), 2000);
                                }
                              });
                            }}
                          >
                            {copiedUrl ? t("addressCopied") : t("copyAccessUrl")}
                          </Button>
                          <PageAction>
                            <Button type="primary" href={userAppHref()}>
                              {t("openUserAppTrailing")}
                              <ExportOutlined />
                            </Button>
                          </PageAction>
                        </>
                      ) : (
                        <PageAction>
                          <Button
                            type="primary"
                            loading={savingUserApp}
                            disabled={effectiveSettings.degraded === true}
                            onClick={() => {
                              void persistUserApp(
                                {
                                  enabled: true,
                                  boundAgentDefinitionId: effectiveSettings.boundAgentDefinitionId,
                                },
                                t("userAppReenabled"),
                              );
                            }}
                          >
                            {t("reenableUserApp")}
                          </Button>
                        </PageAction>
                      )}
                    </div>
                  </div>
                </div>
              </Card>

              <Card
                className="user-app-connected-agent"
                title={t("connectedAgent")}
                extra={
                  onOpenAgents && (
                    <Button size="small" onClick={onOpenAgents}>
                      {t("goToAgentsArrow")}
                    </Button>
                  )
                }
              >
                <div className="user-app-stack">
                  <p className="user-app-muted" title={t("switchKeepsHistoryLong")}>
                    {t("switchKeepsHistoryShort")}
                  </p>

                  {publishedAgents.length === 0 ? (
                    <div className="user-app-empty-box">{t("noPublishedAgentToConnect")}</div>
                  ) : (
                    <div className="user-app-agent-list">
                      {publishedAgents.map(({ definition, revision }) => {
                        const isBound = definition.id === effectiveSettings.boundAgentDefinitionId;
                        const displayName =
                          revision?.displayName ??
                          (t === zh ? definition.id : t("agentNameUnavailable"));
                        const isBuiltin = definition.id === USER_APP_FALLBACK_AGENT_ID;
                        const avatarChar = Array.from(displayName)[0] ?? "A";
                        return (
                          <article
                            key={definition.id}
                            className={`user-app-agent-option${isBound && effectiveSettings.enabled ? " is-bound" : ""}`}
                          >
                            <div className="user-app-agent-option-main">
                              <div
                                className={`agent-avatar-box${isBuiltin ? " is-builtin" : ""}`}
                                aria-hidden="true"
                              >
                                {avatarChar}
                              </div>
                              <div className="user-app-agent-option-copy">
                                <div className="user-app-agent-option-title">
                                  <strong>{displayName}</strong>
                                  <Tag>
                                    {t("published")}
                                    {revision ? t("versionSuffixN", revision.revision) : ""}
                                  </Tag>
                                  {isBuiltin && <Tag>{t("builtIn")}</Tag>}
                                  {isBound && (
                                    <Tag
                                      className={
                                        effectiveSettings.enabled ? "platform-live-tag" : ""
                                      }
                                    >
                                      {effectiveSettings.enabled
                                        ? t("inUseByUserApp")
                                        : t("connectedUserAppOffLabel")}
                                    </Tag>
                                  )}
                                </div>
                                <div className="user-app-agent-option-meta">
                                  {revision?.versionNotes?.trim()
                                    ? `${revision.versionNotes.trim()} · `
                                    : ""}
                                  {t("updatedOnPrefix")}
                                  <PlatformDate value={definition.updatedAt} />
                                </div>
                              </div>
                            </div>
                            <div className="user-app-btn-row">
                              {onOpenAgent && (
                                <Button size="small" onClick={() => onOpenAgent(definition.id)}>
                                  {t("viewDetails")}
                                </Button>
                              )}
                              {!isBound && (
                                <Button
                                  size="small"
                                  type="link"
                                  disabled={savingUserApp || effectiveSettings.degraded === true}
                                  onClick={() => {
                                    setActionError(undefined);
                                    setRebindTargetId(definition.id);
                                  }}
                                >
                                  {t("switchToThisAgent")}
                                </Button>
                              )}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  )}

                  {draftAgents.length > 0 && (
                    <p className="user-app-muted">
                      {t("unpublishedDraftsPrefix", draftAgents.length)}
                      {draftAgents
                        .map(
                          (item) =>
                            `「${item.revision?.displayName ?? (t === zh ? item.definition.id : t("agentNameUnavailable"))}」`,
                        )
                        .join("、")}
                      {t("unpublishedDraftsSuffix")}
                    </p>
                  )}
                </div>
              </Card>
            </div>
          </>
        )}

        {activeTab === "auth" && (
          <div className="user-app-stack">
            <fieldset className="user-app-mode-grid" aria-label={t("userAppSignInMode")}>
              <button
                type="button"
                aria-pressed={authMode === "builtin"}
                className={`user-app-mode-card${authMode === "builtin" ? " is-selected" : ""}`}
                onClick={() => setAuthMode("builtin")}
              >
                <div className="user-app-mode-head">
                  <strong>
                    <SafetyCertificateOutlined />
                    {t("builtinSignIn")}
                  </strong>
                </div>
                <p>{t("builtinSignInHint")}</p>
              </button>

              <button
                type="button"
                aria-pressed={authMode === "external"}
                className={`user-app-mode-card${authMode === "external" ? " is-selected" : ""}`}
                onClick={() => setAuthMode("external")}
              >
                <div className="user-app-mode-head">
                  <strong>
                    <LockOutlined />
                    {t("developerSignIn")}
                  </strong>
                  <Tag>OIDC / OAuth 2.0</Tag>
                </div>
                <p>{t("developerSignInHint")}</p>
              </button>
            </fieldset>

            {authMode === "builtin" ? (
              <IdentityConfigurationPanel
                {...(identity === undefined ? {} : { value: identity })}
                busy={savingIdentity}
                highlightMailSettings={highlightMailSettings}
                onBackToFeatures={() => switchTab("features")}
                onSave={handleSaveIdentity}
              />
            ) : (
              <CustomOidcSettingsPanel
                identity={identity}
                busy={savingIdentity}
                onSave={handleSaveIdentity}
              />
            )}
          </div>
        )}

        {activeTab === "features" && (
          <UserAppFeaturesPanel
            controlApi={controlApi}
            settings={effectiveFeatures}
            onSaved={(updated) => setFeatureSettings(updated)}
            onReload={async () => {
              if (typeof controlApi.getUserAppFeatureSettings === "function") {
                setFeatureSettings(await controlApi.getUserAppFeatureSettings());
              }
            }}
            onGoToMailSettings={goToMailSettings}
            {...(effectiveSettings.agentUsesTenantSkills === false
              ? { agentIgnoringSkills: effectiveSettings.boundAgentDefinitionId }
              : {})}
          />
        )}

        {activeTab === "branding" && (
          <BrandingSettings {...(brandingApi === undefined ? {} : { api: brandingApi })} />
        )}

        <DisableUserAppModal
          open={disableModalOpen}
          currentAgentName={boundAgentSummary.displayName}
          confirmLoading={savingUserApp}
          error={actionError}
          onCancel={() => setDisableModalOpen(false)}
          onConfirm={() => {
            void persistUserApp(
              {
                enabled: false,
                boundAgentDefinitionId: effectiveSettings.boundAgentDefinitionId,
              },
              t("userAppOffReturns404Short"),
            ).then((ok) => {
              if (ok) setDisableModalOpen(false);
            });
          }}
        />

        {bindingProposal && !loading && !proposedAgent && (
          <Alert type="warning" showIcon title={t("cliUserAppBindingExpired")} />
        )}
        <RebindUserAppModal
          open={rebindTargetId !== undefined || (proposedAgent !== undefined && !loading)}
          currentAgentName={boundAgentSummary.displayName}
          currentAgentRevision={boundAgentSummary.currentRevision}
          targetAgentName={
            rebindTargetItem?.revision?.displayName ??
            rebindTargetItem?.definition.id ??
            rebindTargetId ??
            ""
          }
          targetAgentRevision={rebindTargetItem?.revision?.revision}
          enabling={
            rebindTargetId === undefined &&
            proposedAgent !== undefined &&
            !effectiveSettings.enabled
          }
          confirmLoading={savingUserApp}
          error={actionError}
          onCancel={() => {
            setRebindTargetId(undefined);
            if (proposedAgent) onDismissBindingProposal?.();
          }}
          onConfirm={() => {
            if (!confirmationTarget) return;
            const targetName =
              rebindTargetItem?.revision?.displayName ??
              rebindTargetItem?.definition.id ??
              confirmationTarget;
            void persistUserApp(
              {
                enabled:
                  proposedAgent !== undefined && rebindTargetId === undefined
                    ? true
                    : effectiveSettings.enabled,
                boundAgentDefinitionId: confirmationTarget,
                ...(rebindTargetId === undefined && bindingProposal
                  ? { expectedRevisionId: bindingProposal.revisionId }
                  : {}),
              },
              t("userAppSwitched", targetName),
            ).then((ok) => {
              if (ok) {
                setRebindTargetId(undefined);
                if (proposedAgent) onDismissBindingProposal?.();
              }
            });
          }}
        />
      </div>
    </PageActionTarget.Provider>
  );
}
