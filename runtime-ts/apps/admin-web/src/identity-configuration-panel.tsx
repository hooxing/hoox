import { type AdminTranslate, zh, useAdminCopy } from "./i18n/copy.js";
import { SafetyCertificateOutlined } from "@ant-design/icons";
import { PageAction } from "./platform-page.js";
import {
  CheckCircleFilled,
  KeyOutlined,
  LockOutlined,
  MailOutlined,
  MobileOutlined,
  UserAddOutlined,
} from "@ant-design/icons";
import type {
  IdentityAdminConfigurationDto,
  UpdateIdentityAdminConfigurationRequest,
} from "@hoox/protocol";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";

const providerMetadata = (t: AdminTranslate = zh) =>
  Object.freeze({
    google: {
      name: "Google",
      glyph: "G",
      description: t("forOverseasUsersAndGoogle"),
      tone: "google",
    },
    github: {
      name: "GitHub",
      glyph: "GH",
      description: t("suitableForDevelopersTeamMembers"),
      tone: "github",
    },
    wechat: {
      name: t("canNotOpenMessage2"),
      glyph: t("micro"),
      description: t("accessToChineseAreaUsers"),
      tone: "wechat",
    },
    qq: {
      name: "QQ",
      glyph: "Q",
      description: t("providingFastTrackAuthenticationVia"),
      tone: "qq",
    },
  });

type ProviderKey = keyof ReturnType<typeof providerMetadata>;

type DraftProvider = {
  readonly key: ProviderKey;
  readonly enabled: boolean;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly secretConfigured: boolean;
};

function providersFrom(value: IdentityAdminConfigurationDto): readonly DraftProvider[] {
  return value.providers.map((provider) => ({ ...provider, clientSecret: "" }));
}

function Toggle({
  checked,
  label,
  onChange,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      className={`identity-toggle${checked ? " checked" : ""}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
    >
      <span aria-hidden="true" />
    </button>
  );
}

function MethodCard({
  icon,
  title,
  description,
  checked,
  onChange,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  const { t } = useAdminCopy();
  return (
    <article className={`identity-method-card${checked ? " enabled" : ""}`}>
      <span className="identity-method-icon">{icon}</span>
      <span className="identity-method-copy">
        <span>
          <strong>{title}</strong>
        </span>
        <p>{description}</p>
      </span>
      <Toggle
        checked={checked}
        label={`${checked ? t("close") : t("open")}${title}`}
        onChange={onChange}
      />
    </article>
  );
}

export function IdentityConfigurationPanel({
  value,
  busy,
  highlightMailSettings = false,
  onBackToFeatures,
  onSave,
}: {
  readonly value?: IdentityAdminConfigurationDto;
  readonly busy: boolean;
  readonly highlightMailSettings?: boolean;
  readonly onBackToFeatures?: () => void;
  readonly onSave: (input: UpdateIdentityAdminConfigurationRequest) => Promise<void>;
}) {
  const { t } = useAdminCopy();
  const mailSettingsRef = useRef<HTMLDivElement>(null);
  const [emailPasswordEnabled, setEmailPasswordEnabled] = useState(true);
  const [emailVerificationEnabled, setEmailVerificationEnabled] = useState(false);
  const [emailFromAddress, setEmailFromAddress] = useState("");
  const [emailFromName, setEmailFromName] = useState("Hoox");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("465");
  const [smtpSecure, setSmtpSecure] = useState(true);
  const [smtpUsername, setSmtpUsername] = useState("");
  const [smtpPassword, setSmtpPassword] = useState("");
  const [registrationEnabled, setRegistrationEnabled] = useState(true);
  const [phoneEnabled, setPhoneEnabled] = useState(false);
  const [smsWebhookUrl, setSmsWebhookUrl] = useState("");
  const [smsWebhookSecret, setSmsWebhookSecret] = useState("");
  const [providers, setProviders] = useState<readonly DraftProvider[]>([]);

  useEffect(() => {
    if (value === undefined) return;
    setEmailPasswordEnabled(value.emailPasswordEnabled);
    setEmailVerificationEnabled(value.emailVerificationEnabled);
    setEmailFromAddress(value.emailFromAddress ?? "");
    setEmailFromName(value.emailFromName ?? "Hoox");
    setSmtpHost(value.smtpHost ?? "");
    setSmtpPort(String(value.smtpPort));
    setSmtpSecure(value.smtpSecure);
    setSmtpUsername(value.smtpUsername ?? "");
    setSmtpPassword("");
    setRegistrationEnabled(value.registrationEnabled);
    setPhoneEnabled(value.phoneEnabled);
    setSmsWebhookUrl(value.smsWebhookUrl ?? "");
    setSmsWebhookSecret("");
    setProviders(providersFrom(value));
  }, [value]);

  useEffect(() => {
    if (!highlightMailSettings || value === undefined) return;
    const node = mailSettingsRef.current;
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [highlightMailSettings, value]);

  if (value === undefined) {
    return (
      <section className="identity-loading" aria-label={t("loadingIdentityConfiguration")}>
        <span className="identity-loading-mark" />
        <span>
          <strong>{t("readingIdentityPolicy")}</strong>
          <small>{t("connectionConfigurationStoresAndChecks")}</small>
        </span>
      </section>
    );
  }

  const updateProvider = (key: ProviderKey, patch: Partial<DraftProvider>) => {
    setProviders((current) =>
      current.map((provider) => (provider.key === key ? { ...provider, ...patch } : provider)),
    );
  };
  const enabledProviders = providers.filter((provider) => provider.enabled).length;
  const invalidEnabledProvider = providers.some(
    (provider) =>
      provider.enabled &&
      (provider.clientId.trim() === "" ||
        (!provider.secretConfigured && provider.clientSecret.trim() === "")),
  );
  const parsedSmtpPort = Number(smtpPort);
  const emailDeliveryIncomplete =
    emailVerificationEnabled &&
    (!emailPasswordEnabled ||
      emailFromAddress.trim() === "" ||
      smtpHost.trim() === "" ||
      smtpUsername.trim() === "" ||
      (!value.smtpPasswordConfigured && smtpPassword.trim() === "") ||
      !Number.isSafeInteger(parsedSmtpPort) ||
      parsedSmtpPort < 1 ||
      parsedSmtpPort > 65_535);
  const saveDisabled =
    busy ||
    emailDeliveryIncomplete ||
    (phoneEnabled && smsWebhookUrl.trim() === "") ||
    invalidEnabledProvider;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saveDisabled) return;
    void onSave({
      expectedVersionToken: value.versionToken,
      emailPasswordEnabled,
      emailVerificationEnabled,
      ...(emailFromAddress.trim() === "" ? {} : { emailFromAddress: emailFromAddress.trim() }),
      ...(emailFromName.trim() === "" ? {} : { emailFromName: emailFromName.trim() }),
      ...(smtpHost.trim() === "" ? {} : { smtpHost: smtpHost.trim() }),
      smtpPort: parsedSmtpPort,
      smtpSecure,
      ...(smtpUsername.trim() === "" ? {} : { smtpUsername: smtpUsername.trim() }),
      ...(smtpPassword.trim() === "" ? {} : { smtpPassword: smtpPassword.trim() }),
      registrationEnabled,
      phoneEnabled,
      ...(smsWebhookUrl.trim() === "" ? {} : { smsWebhookUrl: smsWebhookUrl.trim() }),
      ...(smsWebhookSecret.trim() === "" ? {} : { smsWebhookSecret: smsWebhookSecret.trim() }),
      providers: providers.map(({ key, enabled, clientId, clientSecret }) => ({
        key,
        enabled,
        clientId: clientId.trim(),
        ...(clientSecret.trim() === "" ? {} : { clientSecret: clientSecret.trim() }),
      })),
    });
  };

  return (
    <form id="identity-settings-form" className="identity-console" onSubmit={submit}>
      <PageAction>
        <button
          form="identity-settings-form"
          type="submit"
          className="primary-button"
          disabled={saveDisabled}
        >
          {busy ? t("saving") : t("saveAndTakeEffectImmediately")}
        </button>
      </PageAction>
      <section className="identity-section" aria-labelledby="identity-basic-title">
        <div className="identity-section-heading">
          <div>
            <h3 className="admin-section-title" id="identity-basic-title">
              {t("loginAndRegistration")}
            </h3>
            <p>{t("setsHowTheUserLogin")}</p>
          </div>
        </div>
        <div className="identity-method-grid">
          <MethodCard
            icon={<MailOutlined />}
            title={t("mailboxPassword")}
            description={t("allowsUsersToCompleteTheir")}
            checked={emailPasswordEnabled}
            onChange={setEmailPasswordEnabled}
          />
          <MethodCard
            icon={<SafetyCertificateOutlined />}
            title={t("mailboxAuthentication")}
            description={t("whenRegisteringAndFailingTo")}
            checked={emailVerificationEnabled}
            onChange={setEmailVerificationEnabled}
          />
          <MethodCard
            icon={<UserAddOutlined />}
            title={t("openRegistration")}
            description={t("whenClosedOnlyExistingAccount")}
            checked={registrationEnabled}
            onChange={setRegistrationEnabled}
          />
          <MethodCard
            icon={<MobileOutlined />}
            title={t("cellPhoneAuthenticationCode")}
            description={t("sendsAOneTimeAuthentication")}
            checked={phoneEnabled}
            onChange={setPhoneEnabled}
          />
        </div>
        <div
          id="identity-mail-settings"
          ref={mailSettingsRef}
          className={`identity-mail-settings${emailVerificationEnabled ? " active" : ""}${highlightMailSettings ? " is-highlighted" : ""}`}
        >
          {highlightMailSettings && onBackToFeatures !== undefined && (
            <div className="identity-mail-anchor-banner">
              <span>{t("positionedToMailboxAndSmtp")}</span>
              <button type="button" className="identity-mail-back-btn" onClick={onBackToFeatures}>
                {t("returnToFunctionSettings")}
              </button>
            </div>
          )}
          <div className="identity-inline-heading">
            <span className="identity-inline-icon">
              <MailOutlined />
            </span>
            <span>
              <strong>{t("mailboxAndSmtp")}</strong>
              <small>
                {emailVerificationEnabled
                  ? t("openingTheMailboxRequiresA")
                  : t("configuresAndSavesTheMailbox")}
              </small>
            </span>
            <span className={`identity-state${value.emailVerificationEnabled ? " active" : ""}`}>
              {value.emailVerificationEnabled ? t("on") : t("off")}
            </span>
          </div>
          <details open={highlightMailSettings || undefined}>
            <summary>{t("configureMailbox")}</summary>
            <div className="identity-field-grid identity-mail-field-grid">
              <label>
                <span>{t("fromName")}</span>
                <input
                  value={emailFromName}
                  placeholder="Hoox"
                  onChange={(event) => setEmailFromName(event.target.value)}
                />
              </label>
              <label>
                <span>{t("fromMailbox")}</span>
                <input
                  type="email"
                  value={emailFromAddress}
                  placeholder="no-reply@example.com"
                  onChange={(event) => setEmailFromAddress(event.target.value)}
                />
              </label>
              <label>
                <span>{t("smtpHost")}</span>
                <input
                  value={smtpHost}
                  placeholder="smtp.example.com"
                  onChange={(event) => setSmtpHost(event.target.value)}
                />
              </label>
              <label>
                <span>{t("smtpPort")}</span>
                <input
                  type="number"
                  min="1"
                  max="65535"
                  value={smtpPort}
                  onChange={(event) => setSmtpPort(event.target.value)}
                />
              </label>
              <label>
                <span>{t("smtpSecurityMode")}</span>
                <select
                  value={smtpSecure ? "tls" : "starttls"}
                  onChange={(event) => setSmtpSecure(event.target.value === "tls")}
                >
                  <option value="tls">{t("invisibleTlsCommonPort")}</option>
                  <option value="starttls">{t("starttlsCommonPort")}</option>
                </select>
              </label>
              <label>
                <span>{t("smtpUsername")}</span>
                <input
                  value={smtpUsername}
                  placeholder="no-reply@example.com"
                  onChange={(event) => setSmtpUsername(event.target.value)}
                />
              </label>
              <label>
                <span>{t("smtpPasswordOrAuthorizationCode")}</span>
                <span className="identity-secret-field">
                  <LockOutlined />
                  <input
                    type="password"
                    value={smtpPassword}
                    placeholder={
                      value.smtpPasswordConfigured
                        ? t("configuredLeaveEmptyUnchanged")
                        : t("enterPasswordOrAuthorizationCode")
                    }
                    onChange={(event) => setSmtpPassword(event.target.value)}
                  />
                </span>
                <small>{t("thePasswordIsSavedEncrypted")}</small>
              </label>
            </div>
          </details>
        </div>
        <div className={`identity-sms-settings${phoneEnabled ? " active" : ""}`}>
          <div className="identity-inline-heading">
            <span className="identity-inline-icon">
              <MobileOutlined />
            </span>
            <span>
              <strong>{t("textMessageServiceConnection")}</strong>
              <small>{phoneEnabled ? t("aTextMessageIsRequired") : t("itCanBeConfiguredIn")}</small>
            </span>
            <span className={`identity-state${value.phoneEnabled ? " active" : ""}`}>
              {value.phoneEnabled ? t("on") : t("off")}
            </span>
          </div>
          <details>
            <summary>{t("configureTextMessageServices")}</summary>
            <div className="identity-field-grid">
              <label>
                <span>Webhook URL</span>
                <input
                  type="url"
                  value={smsWebhookUrl}
                  placeholder="https://sms.example.com/otp"
                  onChange={(event) => setSmsWebhookUrl(event.target.value)}
                />
                <small>{t("onlyTheHttpsServiceAddress")}</small>
              </label>
              <label>
                <span>{t("webhookKey")}</span>
                <span className="identity-secret-field">
                  <LockOutlined />
                  <input
                    type="password"
                    value={smsWebhookSecret}
                    placeholder={
                      value.smsWebhookSecretConfigured
                        ? t("configuredLeaveEmptyUnchanged")
                        : t("enterTheServiceKey")
                    }
                    onChange={(event) => setSmsWebhookSecret(event.target.value)}
                  />
                </span>
                <small>{t("savesAndEncryptsToWrite")}</small>
              </label>
            </div>
          </details>
        </div>
      </section>

      <section className="identity-section" aria-labelledby="identity-provider-title">
        <div className="identity-section-heading">
          <div>
            <h3 className="admin-section-title" id="identity-provider-title">
              {t("thirdPartyLogin")}
            </h3>
            <p>{t("configureTheOauthLoginFor")}</p>
          </div>
          <span className="identity-provider-count">{t("enabled2", enabledProviders)}</span>
        </div>
        <details>
          <summary>{t("configureLoginServers")}</summary>
          <div className="identity-provider-grid">
            {providers.map((provider) => {
              const metadata = providerMetadata(t)[provider.key];
              const ready =
                provider.clientId.trim() !== "" &&
                (provider.secretConfigured || provider.clientSecret.trim() !== "");
              return (
                <article
                  key={provider.key}
                  className={`identity-provider-card${provider.enabled ? " enabled" : ""}`}
                  data-provider={provider.key}
                >
                  <div className="identity-provider-heading">
                    <span className={`identity-provider-glyph ${metadata.tone}`}>
                      {metadata.glyph}
                    </span>
                    <span>
                      <strong>{metadata.name}</strong>
                      <small>{metadata.description}</small>
                    </span>
                    <Toggle
                      checked={provider.enabled}
                      label={t("login2", provider.enabled ? t("close") : t("open"), metadata.name)}
                      onChange={(enabled) => updateProvider(provider.key, { enabled })}
                    />
                  </div>
                  <div className="identity-provider-fields">
                    <label>
                      <span>Client ID</span>
                      <input
                        value={provider.clientId}
                        placeholder={`${metadata.name} Client ID`}
                        onChange={(event) =>
                          updateProvider(provider.key, { clientId: event.target.value })
                        }
                      />
                    </label>
                    <label>
                      <span>Client Secret</span>
                      <span className="identity-secret-field">
                        <KeyOutlined />
                        <input
                          type="password"
                          value={provider.clientSecret}
                          placeholder={
                            provider.secretConfigured
                              ? t("configuredLeaveEmptyUnchanged")
                              : t("enterClientsecret")
                          }
                          onChange={(event) =>
                            updateProvider(provider.key, { clientSecret: event.target.value })
                          }
                        />
                      </span>
                    </label>
                  </div>
                  <div className={`identity-provider-readiness${ready ? " ready" : ""}`}>
                    {ready && <CheckCircleFilled />}
                    {ready ? t("fullFileEnabled") : t("clietIdAndSecretBefore")}
                  </div>
                </article>
              );
            })}
          </div>
        </details>
      </section>
    </form>
  );
}
