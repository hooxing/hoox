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
import { useBranding } from "@hoox/ui-theme/branding";
import { Alert, Button, Card, Input, Spin, Tag } from "antd";
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { BrandingSettings } from "./branding-settings.js";
import {
  AdminControlApi,
  type AdminControlApiContract,
  type AgentDefinitionApiContract,
} from "./control-api.js";
import { formatTimestamp } from "./format-time.js";
import { IdentityConfigurationPanel } from "./identity-configuration-panel.js";
import {
  buildIdentityUpdateWithCustomOidc,
  type CustomOidcConfigurationDto,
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
  USER_APP_FEATURE_LABELS,
} from "./user-app-api.js";
import { UserAppFeaturesPanel } from "./user-app-features-panel.js";
import { DisableUserAppModal, RebindUserAppModal } from "./user-app-modals.js";

export type UserAppSettingsTab = "binding" | "auth" | "features" | "branding";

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
  const formId = useId();
  const existing = useMemo(() => readCustomOidcConfiguration(identity), [identity]);
  const [enabled, setEnabled] = useState(false);
  const [displayName, setDisplayName] = useState("企业统一账号登录");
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
      <section className="identity-loading" aria-label="正在加载自定义登录配置">
        <Spin />
        <span>正在读取身份配置…</span>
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
      return "Scopes 最多填写 32 项，每项为不含空白与控制字符的标准标识。";
    }
    if (enabled) {
      if (trimmedName.length === 0) return "请填写登录按钮名称。";
      if (trimmedClientId.length === 0) return "请填写 Client ID。";
      if ((!secretConfigured || providerIdentityChanged) && trimmedSecret.length === 0) {
        return providerIdentityChanged
          ? "更换身份源地址或 Client ID 后必须重新提供 Client Secret。"
          : "首次启用自定义 OIDC / OAuth 2.0 必须填写 Client Secret。";
      }
      if (protocol === "oidc") {
        if (!isValidOidcIssuerUrl(issuerUrl)) {
          return "Issuer / Discovery URL 必须是有效的 HTTPS 地址且不能包含查询参数。";
        }
      } else {
        if (!isValidHttpsEndpoint(authorizationUrl)) {
          return "Authorization URL 必须是有效的 HTTPS 地址。";
        }
        if (!isValidHttpsEndpoint(tokenUrl)) {
          return "Token URL 必须是有效的 HTTPS 地址。";
        }
        if (!isValidHttpsEndpoint(userInfoUrl)) {
          return "UserInfo URL 必须是有效的 HTTPS 地址。";
        }
      }
    }
    return {
      enabled,
      displayName: trimmedName || "企业统一账号登录",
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
    <form className="user-app-oidc-form" onSubmit={handleSubmit}>
      <Card
        title={
          <span className="user-app-card-title-row">
            <span>自定义 OIDC / OAuth 2.0 身份源</span>
            <Tag color={existing?.enabled ? "success" : "default"}>
              {existing?.enabled ? "已启用" : "未启用"}
            </Tag>
          </span>
        }
        extra={
          <Button type="primary" htmlType="submit" loading={busy}>
            保存开发者登录配置
          </Button>
        }
      >
        <div className="user-app-stack">
          <Alert
            type="info"
            showIcon
            title="纯 API 场景无需配置此项"
            description="如果你不使用自带用户端、而是通过 API 自建前端，直接用 API Key + 请求头 hoox-end-user 传你的用户 ID 即可，Hoox 不介入登录。"
          />

          <div className={`user-app-switch-row${enabled ? " is-enabled" : ""}`}>
            <div className="user-app-switch-copy">
              <strong>启用自定义 OIDC / OAuth 2.0 登录</strong>
              <p>
                基于 Better Auth genericOAuth 对接企业 SSO、Authing、Keycloak、飞书或自建 OAuth 2.0
                认证中心；用户在你的系统完成登录后自动进入用户端，复用团队协作与历史对话。
              </p>
            </div>
            <button
              type="button"
              className={`identity-toggle${enabled ? " checked" : ""}`}
              role="switch"
              aria-checked={enabled}
              aria-label={
                enabled ? "关闭自定义 OIDC / OAuth 2.0 登录" : "开启自定义 OIDC / OAuth 2.0 登录"
              }
              onClick={() => setEnabled((current) => !current)}
            >
              <span aria-hidden="true" />
            </button>
          </div>

          <div className="user-app-field-grid-2">
            <label className="user-app-field" htmlFor={`${formId}-display-name`}>
              <span>登录按钮名称</span>
              <Input
                id={`${formId}-display-name`}
                value={displayName}
                maxLength={60}
                placeholder="例如：青禾统一账号登录"
                onChange={(event) => setDisplayName(event.target.value)}
              />
              <small>展示在用户端登录页按钮上。</small>
            </label>
            <label className="user-app-field" htmlFor={`${formId}-protocol`}>
              <span>协议方式</span>
              <select
                id={`${formId}-protocol`}
                className="user-app-select"
                aria-label="协议方式"
                value={protocol}
                onChange={(event) =>
                  setProtocol(event.target.value === "oauth2" ? "oauth2" : "oidc")
                }
              >
                <option value="oidc">OIDC 自动发现（推荐，填 Issuer URL）</option>
                <option value="oauth2">
                  标准 OAuth 2.0（手动填写授权 / Token / UserInfo 地址）
                </option>
              </select>
            </label>
          </div>

          {protocol === "oidc" ? (
            <label className="user-app-field" htmlFor={`${formId}-issuer-url`}>
              <span>Issuer / Discovery URL（仅 HTTPS）</span>
              <Input
                id={`${formId}-issuer-url`}
                type="url"
                value={issuerUrl}
                placeholder="https://sso.company.cn"
                onChange={(event) => setIssuerUrl(event.target.value)}
              />
              <small>
                服务端自动读取 <code>/.well-known/openid-configuration</code>，无需手动拼接端点。
              </small>
            </label>
          ) : (
            <div className="user-app-field-grid-3">
              <label className="user-app-field" htmlFor={`${formId}-auth-url`}>
                <span>Authorization URL（仅 HTTPS）</span>
                <Input
                  id={`${formId}-auth-url`}
                  type="url"
                  value={authorizationUrl}
                  placeholder="https://sso.company.cn/oauth/authorize"
                  onChange={(event) => setAuthorizationUrl(event.target.value)}
                />
              </label>
              <label className="user-app-field" htmlFor={`${formId}-token-url`}>
                <span>Token URL（仅 HTTPS）</span>
                <Input
                  id={`${formId}-token-url`}
                  type="url"
                  value={tokenUrl}
                  placeholder="https://sso.company.cn/oauth/token"
                  onChange={(event) => setTokenUrl(event.target.value)}
                />
              </label>
              <label className="user-app-field" htmlFor={`${formId}-userinfo-url`}>
                <span>UserInfo URL（仅 HTTPS）</span>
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
                placeholder="填写身份源 Client ID"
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
                  placeholder={secretConfigured ? "已配置 · 留空保持不变" : "输入 Client Secret"}
                  onChange={(event) => setClientSecret(event.target.value)}
                />
              </span>
              <small>使用服务端身份根密钥加密保存，不回显。</small>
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
            <span>Token 端点鉴权方式（可选）</span>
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
              <option value="">默认（由服务端自动选择）</option>
              <option value="client_secret_basic">client_secret_basic（HTTP Basic 请求头）</option>
              <option value="client_secret_post">client_secret_post（表单字段提交）</option>
            </select>
          </label>

          <label className="user-app-field" htmlFor={`${formId}-callback-uri`}>
            <span>回调地址（Redirect URI · 请复制到你的身份源白名单）</span>
            <div className="user-app-copy-row">
              <Input
                id={`${formId}-callback-uri`}
                readOnly
                value={callbackUri}
                aria-label="回调地址"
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
                {copiedCallback ? "已复制" : "复制回调地址"}
              </Button>
            </div>
          </label>

          <div className={`user-app-switch-row${disableBuiltinLogin ? " is-enabled" : ""}`}>
            <div className="user-app-switch-copy">
              <strong>仅允许通过开发者登录进入（推荐）</strong>
              <p>
                开启后，用户端登录页隐藏自带邮箱/手机登录与注册入口，直接引导跳转你的统一登录系统；后台管理员仍通过{" "}
                <code>/admin</code> 独立登录。
              </p>
            </div>
            <button
              type="button"
              className={`identity-toggle${disableBuiltinLogin ? " checked" : ""}`}
              role="switch"
              aria-checked={disableBuiltinLogin}
              aria-label={disableBuiltinLogin ? "取消仅允许开发者登录" : "仅允许通过开发者登录进入"}
              onClick={() => setDisableBuiltinLogin((current) => !current)}
            >
              <span aria-hidden="true" />
            </button>
          </div>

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
  onTabChange,
  onUserAppChanged,
  onOpenAgent,
  onOpenAgents,
}: {
  readonly controlApi?: AdminControlApiContract;
  readonly agentApi?: AgentDefinitionApiContract;
  readonly initialTab?: UserAppSettingsTab;
  readonly userAppSettings?: UserAppSettingsDto | undefined;
  readonly onTabChange?: (tab: UserAppSettingsTab) => void;
  readonly onUserAppChanged?: (next: UserAppSettingsDto) => void;
  readonly onOpenAgent?: (definitionId: string) => void;
  readonly onOpenAgents?: () => void;
}) {
  const { configuration: branding } = useBranding();
  const [activeTab, setActiveTab] = useState<UserAppSettingsTab>(initialTab);
  const [settings, setSettings] = useState<UserAppSettingsDto | undefined>(userAppSettings);
  const [featureSettings, setFeatureSettings] = useState<UserAppFeatureSettingsDto>();
  const [highlightMailSettings, setHighlightMailSettings] = useState(false);
  const [agentsData, setAgentsData] = useState<AdminAgentDefinitionList>();
  const [identity, setIdentity] = useState<IdentityAdminConfigurationDto>();
  const [authMode, setAuthMode] = useState<"builtin" | "external">("builtin");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>();
  const [savingUserApp, setSavingUserApp] = useState(false);
  const [savingIdentity, setSavingIdentity] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [disableModalOpen, setDisableModalOpen] = useState(false);
  const [rebindTargetId, setRebindTargetId] = useState<string>();
  const [copiedUrl, setCopiedUrl] = useState(false);
  const pendingUserAppRequestRef = useRef<{
    readonly expectedGeneration: number;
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
      setLoadError(reason instanceof Error ? reason.message : "加载用户端设置失败，请稍后重试。");
    } finally {
      setLoading(false);
    }
  }, [agentApi, controlApi, userAppSettings]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const effectiveSettings = settings ?? createDegradedUserAppSettings();
  const effectiveFeatures = featureSettings ?? createDegradedUserAppFeatureSettings();
  const enabledFeatureCount =
    Number(effectiveFeatures.features.teams) +
    Number(effectiveFeatures.features.personalization) +
    Number(effectiveFeatures.features.cloudDrive) +
    Number(effectiveFeatures.features.scheduledTasks) +
    Number(effectiveFeatures.features.skillCenter);
  const disabledFeatureNames = [
    !effectiveFeatures.features.teams ? USER_APP_FEATURE_LABELS.teams : null,
    !effectiveFeatures.features.personalization ? USER_APP_FEATURE_LABELS.personalization : null,
    !effectiveFeatures.features.cloudDrive ? USER_APP_FEATURE_LABELS.cloudDrive : null,
    !effectiveFeatures.features.scheduledTasks ? USER_APP_FEATURE_LABELS.scheduledTasks : null,
    !effectiveFeatures.features.skillCenter ? USER_APP_FEATURE_LABELS.skillCenter : null,
  ].filter((name): name is string => name !== null);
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
          ? "Hoox 默认助手"
          : effectiveSettings.boundAgentDefinitionId,
    };
  }, [boundAgentItem, effectiveSettings.agent, effectiveSettings.boundAgentDefinitionId]);

  const customOidc: CustomOidcConfigurationDto | undefined = useMemo(
    () => readCustomOidcConfiguration(identity),
    [identity],
  );

  const authSummary = useMemo(() => {
    if (customOidc?.enabled) {
      return {
        title: "开发者自己的登录",
        detail: `${customOidc.displayName} · ${customOidc.protocol.toUpperCase()}`,
      };
    }
    if (!identity) {
      return {
        title: "自带注册登录",
        detail: "邮箱密码与第三方 OAuth",
      };
    }
    const enabledOAuth = identity.providers.filter((provider) => provider.enabled).length;
    return {
      title: "自带注册登录",
      detail: `${identity.registrationEnabled ? "开放注册" : "关闭注册"}${enabledOAuth > 0 ? ` · ${enabledOAuth} 个第三方登录` : ""}`,
    };
  }, [customOidc, identity]);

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
    next: { readonly enabled: boolean; readonly boundAgentDefinitionId: string },
    successNotice: string,
  ) => {
    if (typeof controlApi.updateUserAppSettings !== "function") {
      setActionError("当前控制面客户端尚未支持修改用户端设置。");
      return false;
    }
    setSavingUserApp(true);
    setActionError(undefined);
    setNotice(undefined);
    const previous = pendingUserAppRequestRef.current;
    const requestId =
      previous !== undefined &&
      previous.expectedGeneration === effectiveSettings.generation &&
      previous.enabled === next.enabled &&
      previous.boundAgentDefinitionId === next.boundAgentDefinitionId
        ? previous.requestId
        : crypto.randomUUID();
    pendingUserAppRequestRef.current = {
      expectedGeneration: effectiveSettings.generation,
      enabled: next.enabled,
      boundAgentDefinitionId: next.boundAgentDefinitionId,
      requestId,
    };
    try {
      const updated = await controlApi.updateUserAppSettings({
        expectedGeneration: effectiveSettings.generation,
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
      setActionError(reason instanceof Error ? reason.message : "保存用户端设置失败，请重试。");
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
      setNotice("用户端账号方式已保存并立即生效。");
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "保存账号方式失败，请重试。");
    } finally {
      setSavingIdentity(false);
    }
  };

  const rebindTargetItem = agentItems.find((item) => item.definition.id === rebindTargetId);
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
        <Spin aria-label="正在加载用户端设置" />
      </div>
    );
  }

  return (
    <div className="user-app-page">
      {loadError && (
        <Alert
          type="error"
          showIcon
          title={loadError}
          action={
            <Button size="small" onClick={() => void loadAll()}>
              重试
            </Button>
          }
        />
      )}
      {notice && <Alert type="success" showIcon title={notice} />}
      {actionError && !disableModalOpen && !rebindTargetId && (
        <Alert type="error" showIcon title={actionError} />
      )}

      <section className="user-app-summary-strip" aria-label="用户端配置状态摘要">
        <div className="user-app-summary-tile">
          <span className="user-app-summary-label">用户端状态</span>
          <div className="user-app-summary-value">
            <span className={`user-app-live-dot${effectiveSettings.enabled ? "" : " is-muted"}`} />
            <span>{effectiveSettings.enabled ? "已开启" : "已关闭（404）"}</span>
          </div>
          <span className="user-app-summary-sub">
            入口：<code>/app</code>
          </span>
        </div>
        <div className="user-app-summary-tile">
          <span className="user-app-summary-label">当前绑定 Agent</span>
          <div className="user-app-summary-value">{boundAgentSummary.displayName}</div>
          <span className="user-app-summary-sub">
            {boundAgentSummary.currentRevision !== undefined
              ? `第 ${boundAgentSummary.currentRevision} 版 · 发新版自动跟随`
              : "发新版自动跟随"}
          </span>
        </div>
        <div className="user-app-summary-tile">
          <span className="user-app-summary-label">功能开关</span>
          <div className="user-app-summary-value">
            <span
              className={`user-app-live-dot${enabledFeatureCount === 5 ? "" : enabledFeatureCount === 0 ? " is-muted" : " is-warn"}`}
            />
            <span>{enabledFeatureCount} / 5 已开启</span>
          </div>
          <span className="user-app-summary-sub">
            {disabledFeatureNames.length === 0
              ? "全部功能正常运行"
              : `已关闭：${disabledFeatureNames.join("、")}`}
          </span>
        </div>
        <div className="user-app-summary-tile">
          <span className="user-app-summary-label">账号方式</span>
          <div className="user-app-summary-value">{authSummary.title}</div>
          <span className="user-app-summary-sub">{authSummary.detail}</span>
        </div>
        <div className="user-app-summary-tile">
          <span className="user-app-summary-label">品牌外观</span>
          <div className="user-app-summary-value">{branding.productName}</div>
          <span className="user-app-summary-sub">主色 {branding.primaryColor ?? "默认深绿"}</span>
        </div>
      </section>

      <div className="agent-tabs" role="tablist" aria-label="用户端配置分区">
        {(
          [
            ["binding", "基本与绑定"],
            ["auth", "账号方式"],
            ["features", "功能"],
            ["branding", "品牌外观"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeTab === key}
            className={`agent-tab${activeTab === key ? " is-active" : ""}`}
            onClick={() => switchTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {activeTab === "binding" && (
        <div className="user-app-stack">
          {effectiveSettings.degraded && (
            <Alert
              type="info"
              showIcon
              title="当前后端尚未启用用户端配置接口，以下展示默认绑定状态"
              description="待后端完成用户端配置接口上线后，开关与改绑操作将自动生效。"
            />
          )}
          <Card
            title="自带用户端开关"
            extra={
              <Tag color={effectiveSettings.enabled ? "success" : "warning"}>
                {effectiveSettings.enabled ? "对外服务中" : "已关闭（返回 404）"}
              </Tag>
            }
          >
            <div className="user-app-stack">
              <div
                className={`user-app-switch-row ${
                  effectiveSettings.enabled ? "is-enabled" : "is-disabled"
                }`}
              >
                <div className="user-app-switch-copy">
                  <strong>
                    {effectiveSettings.enabled ? "自带用户端已开启" : "自带用户端已关闭"}
                  </strong>
                  <p>
                    {effectiveSettings.enabled
                      ? "终端用户可直接访问下方入口登录并与已绑定的 Agent 对话，无需额外部署前端。"
                      : "当前访问 /app 及产品介绍首页（/）均直接返回 HTTP 404。管理后台（/admin）与公开 API（/v1/*）不受影响，随时可重新开启。"}
                  </p>
                </div>
                <button
                  type="button"
                  className={`identity-toggle${effectiveSettings.enabled ? " checked" : ""}`}
                  role="switch"
                  aria-checked={effectiveSettings.enabled}
                  aria-label={effectiveSettings.enabled ? "关闭自带用户端" : "开启自带用户端"}
                  disabled={savingUserApp}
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
                        "自带用户端已重新开启，访问 /app 立即可用。",
                      );
                    }
                  }}
                >
                  <span aria-hidden="true" />
                </button>
              </div>

              <div className="user-app-url-bar">
                <div>
                  <div className="user-app-muted">用户端访问入口</div>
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
                        {copiedUrl ? "已复制地址" : "复制访问地址"}
                      </Button>
                      <Button size="small" type="primary" href="/app">
                        打开用户端 <ExportOutlined />
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="small"
                      type="primary"
                      loading={savingUserApp}
                      onClick={() => {
                        void persistUserApp(
                          {
                            enabled: true,
                            boundAgentDefinitionId: effectiveSettings.boundAgentDefinitionId,
                          },
                          "自带用户端已重新开启，访问 /app 立即可用。",
                        );
                      }}
                    >
                      重新开启用户端
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </Card>

          <Card
            title="绑定 Agent（仅 1 个已发布 Agent）"
            extra={
              onOpenAgents && (
                <Button size="small" onClick={onOpenAgents}>
                  前往 Agent 管理 →
                </Button>
              )
            }
          >
            <div className="user-app-stack">
              <Alert
                type="info"
                showIcon
                title="改绑影响说明"
                description="更换绑定后，所有对话（含历史老对话）都会跟随新 Agent。老对话继续发送消息时，聊天记录会完整保留并作为上下文交给新 Agent（旧工具调用自动转为普通文字，超长时按新模型窗口压缩），旧运行中状态作废，不向用户提示换了助手。"
              />

              {publishedAgents.length === 0 ? (
                <div className="user-app-empty-box">
                  当前没有可绑定的已发布 Agent。请先在「Agent 管理」中发布至少一个 Agent。
                </div>
              ) : (
                <div className="user-app-agent-list">
                  {publishedAgents.map(({ definition, revision }) => {
                    const isBound = definition.id === effectiveSettings.boundAgentDefinitionId;
                    const displayName = revision?.displayName ?? definition.id;
                    const isBuiltin = definition.id === USER_APP_FALLBACK_AGENT_ID;
                    const avatarChar = Array.from(displayName)[0] ?? "A";
                    return (
                      <article
                        key={definition.id}
                        className={`user-app-agent-option${isBound ? " is-bound" : ""}`}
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
                              <Tag>已发布{revision ? ` · 第 ${revision.revision} 版` : ""}</Tag>
                              {isBuiltin && <Tag>平台内置</Tag>}
                              {isBound && (
                                <Tag color={effectiveSettings.enabled ? "success" : "warning"}>
                                  {effectiveSettings.enabled
                                    ? "当前用户端使用中"
                                    : "已绑定（用户端已关闭）"}
                                </Tag>
                              )}
                            </div>
                            <div className="user-app-agent-option-meta">
                              {revision?.versionNotes?.trim()
                                ? `${revision.versionNotes.trim()} · `
                                : ""}
                              更新于 {formatTimestamp(definition.updatedAt)}
                            </div>
                          </div>
                        </div>
                        <div className="user-app-btn-row">
                          {onOpenAgent && (
                            <Button size="small" onClick={() => onOpenAgent(definition.id)}>
                              查看详情
                            </Button>
                          )}
                          {isBound ? (
                            <Button size="small" disabled>
                              当前已绑定
                            </Button>
                          ) : (
                            <Button
                              size="small"
                              type="primary"
                              disabled={savingUserApp}
                              onClick={() => {
                                setActionError(undefined);
                                setRebindTargetId(definition.id);
                              }}
                            >
                              切换为此 Agent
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
                  尚有 {draftAgents.length} 个未发布草稿（
                  {draftAgents
                    .map((item) => `「${item.revision?.displayName ?? item.definition.id}」`)
                    .join("、")}
                  ），发布后即可在此绑定。如需同时面向用户提供多个不同 Agent，请通过「上线与运行 →
                  API Key」调用公开 API 自建前端。
                </p>
              )}
            </div>
          </Card>

          <div className="user-app-quick-grid">
            <Card
              size="small"
              title="账号方式摘要"
              extra={
                <Button size="small" onClick={() => switchTab("auth")}>
                  配置账号方式 →
                </Button>
              }
            >
              <p className="user-app-quick-value">
                <strong>{authSummary.title}</strong> · {authSummary.detail}
              </p>
              <p className="user-app-muted">
                支持 Hoox 自带注册登录，或接入自定义 OIDC / OAuth
                2.0；仅作用于自带用户端，不影响管理员登录与公开 API。
              </p>
            </Card>
            <Card
              size="small"
              title="品牌外观摘要"
              extra={
                <Button size="small" onClick={() => switchTab("branding")}>
                  配置品牌外观 →
                </Button>
              }
            >
              <p className="user-app-quick-value">
                产品名「<strong>{branding.productName}</strong>」 · 主色{" "}
                <code>{branding.primaryColor ?? "#176b4d"}</code>
              </p>
              <p className="user-app-muted">
                复用现有品牌设置，定制用户端名称、Logo、主题色与页脚链接。
              </p>
            </Card>
          </div>
        </div>
      )}

      {activeTab === "auth" && (
        <div className="user-app-stack">
          <fieldset className="user-app-mode-grid" aria-label="用户端账号方式">
            <button
              type="button"
              aria-pressed={authMode === "builtin"}
              className={`user-app-mode-card${authMode === "builtin" ? " is-selected" : ""}`}
              onClick={() => setAuthMode("builtin")}
            >
              <div className="user-app-mode-head">
                <strong>
                  <SafetyCertificateOutlined /> 自带注册登录
                </strong>
                <Tag color={customOidc?.enabled ? "default" : "success"}>内置账号体系</Tag>
              </div>
              <p>
                直接使用 Hoox 内置账号体系：邮箱密码、开放注册、邮箱验证码、手机验证码及微信 /
                Google / GitHub / QQ 第三方登录。
              </p>
            </button>

            <button
              type="button"
              aria-pressed={authMode === "external"}
              className={`user-app-mode-card${authMode === "external" ? " is-selected" : ""}`}
              onClick={() => setAuthMode("external")}
            >
              <div className="user-app-mode-head">
                <strong>
                  <LockOutlined /> 接开发者自己的登录
                </strong>
                <Tag color={customOidc?.enabled ? "success" : "blue"}>OIDC / OAuth 2.0</Tag>
              </div>
              <p>
                接入标准自定义 OIDC 或 OAuth 2.0 身份源（企业
                SSO、Authing、Keycloak、飞书或自建认证中心），复用团队协作与历史对话。
              </p>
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
        />
      )}

      {activeTab === "branding" && (
        <BrandingSettings
          {...(brandingApi === undefined ? {} : { api: brandingApi })}
          boundAgent={boundAgentSummary}
        />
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
            "自带用户端已关闭（/app 与 / 将返回 404）。",
          ).then((ok) => {
            if (ok) setDisableModalOpen(false);
          });
        }}
      />

      <RebindUserAppModal
        open={rebindTargetId !== undefined}
        currentAgentName={boundAgentSummary.displayName}
        currentAgentRevision={boundAgentSummary.currentRevision}
        targetAgentName={
          rebindTargetItem?.revision?.displayName ??
          rebindTargetItem?.definition.id ??
          rebindTargetId ??
          ""
        }
        targetAgentRevision={rebindTargetItem?.revision?.revision}
        confirmLoading={savingUserApp}
        error={actionError}
        onCancel={() => setRebindTargetId(undefined)}
        onConfirm={() => {
          if (!rebindTargetId) return;
          const targetName =
            rebindTargetItem?.revision?.displayName ??
            rebindTargetItem?.definition.id ??
            rebindTargetId;
          void persistUserApp(
            {
              enabled: effectiveSettings.enabled,
              boundAgentDefinitionId: rebindTargetId,
            },
            `用户端已切换绑定为「${targetName}」。`,
          ).then((ok) => {
            if (ok) setRebindTargetId(undefined);
          });
        }}
      />
    </div>
  );
}
