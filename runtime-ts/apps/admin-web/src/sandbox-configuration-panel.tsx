import type {
  PublishSandboxRoutingRequest,
  SandboxControlDto,
  SandboxProfileRevisionDto,
  SaveSandboxProfileRequest,
} from "@hoox/protocol";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { adminErrorMessage } from "./admin-error-message.js";
import { AdminControlApi } from "./control-api.js";

type SandboxApi = Pick<
  AdminControlApi,
  "sandboxOverview" | "saveSandboxProfile" | "publishSandboxRouting" | "probeSandboxProfile"
>;
const defaultApi = new AdminControlApi();
const providers = [
  { key: "cube", label: "CubeSandbox" },
  { key: "e2b", label: "E2B" },
  { key: "tencent-ags", label: "腾讯云 AGS" },
] as const;
type ProviderKey = (typeof providers)[number]["key"];
type Target = PublishSandboxRoutingRequest["configuration"]["targets"][number];
const fields = [
  ["sessionTtlSeconds", "实例存活时间（秒）", 1, 86400, 3600],
  ["operationTimeoutMs", "操作超时（毫秒）", 1000, 600000, 60000],
  ["lifecycleTimeoutMs", "创建与恢复超时（毫秒）", 1000, 90000, 90000],
  ["pausedRetentionSeconds", "暂停保留时间（秒）", 0, 2592000, 86400],
] as const;

const MIN_BROWSER_MEMORY_MB = 2048;
const DOC_ONLY_TEMPLATE_PATTERN = /(?:^|[/:._-])office-base(?:$|[/:._-])/iu;

function looksLikeDocOnlyTemplate(templateId: string): boolean {
  const trimmed = templateId.trim();
  return (
    trimmed.length > 0 && DOC_ONLY_TEMPLATE_PATTERN.test(trimmed) && !/browser/iu.test(trimmed)
  );
}

function browserProbeFailureText(
  failureCode: "BROWSER_MEMORY_INSUFFICIENT" | "BROWSER_RUNTIME_UNAVAILABLE" | undefined,
  memoryMb: number | undefined,
): string | undefined {
  if (failureCode === "BROWSER_MEMORY_INSUFFICIENT") {
    return memoryMb !== undefined
      ? `内存不足（实测 ${memoryMb} MiB < ${MIN_BROWSER_MEMORY_MB} MiB）`
      : `内存不足（需 ≥ ${MIN_BROWSER_MEMORY_MB} MiB）`;
  }
  if (failureCode === "BROWSER_RUNTIME_UNAVAILABLE") {
    return "缺少 agent-browser / Chromium";
  }
  return undefined;
}

function renderBrowserStatus(selected: SandboxProfileRevisionDto | undefined) {
  if (!selected) return <span className="sandbox-browser-sub">—</span>;
  const browserTemplateId = selected.configuration.policy.browserTemplateId;
  if (!browserTemplateId) {
    return <span className="sandbox-browser-badge is-muted">仅文档版</span>;
  }
  const probe = selected.browserProbe;
  const templateHint =
    browserTemplateId === selected.configuration.policy.templateId
      ? "复用默认模板"
      : `模板：${browserTemplateId}`;
  if (selected.probeStatus === "healthy" && probe?.ready) {
    return (
      <div className="sandbox-browser-cell">
        <span className="sandbox-browser-badge is-ready">
          浏览器就绪{probe.memoryMb !== undefined ? ` · ${probe.memoryMb} MiB` : ""}
        </span>
        <span className="sandbox-browser-sub">{templateHint}</span>
      </div>
    );
  }
  if (selected.probeStatus === "failed") {
    const failureText = browserProbeFailureText(probe?.failureCode, probe?.memoryMb);
    return (
      <div className="sandbox-browser-cell">
        <span className="sandbox-browser-badge is-error">{failureText ?? "浏览器校验失败"}</span>
        <span className="sandbox-browser-sub">{templateHint}</span>
      </div>
    );
  }
  return (
    <div className="sandbox-browser-cell">
      <span className="sandbox-browser-badge is-pending">浏览器待测</span>
      <span className="sandbox-browser-sub">{templateHint}</span>
    </div>
  );
}

export function SandboxConfigurationPanel({ api = defaultApi }: { api?: SandboxApi }) {
  const [data, setData] = useState<SandboxControlDto>();
  const [providerKey, setProviderKey] = useState<ProviderKey>("tencent-ags");
  const [targets, setTargets] = useState<Target[]>([]);
  const [mode, setMode] = useState<"single" | "weighted">("single");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [browserTemplateEdits, setBrowserTemplateEdits] = useState<
    Readonly<Record<string, string>>
  >({});
  const formRef = useRef<HTMLFormElement>(null);
  const refresh = useCallback(
    async (preserveRouting = false) => {
      const next = await api.sandboxOverview();
      setData(next);
      if (!preserveRouting) {
        setTargets(next.routing?.targets ?? []);
        setMode(next.routing?.mode ?? "single");
      }
    },
    [api],
  );
  const fail = useCallback((reason: unknown) => setError(adminErrorMessage(reason)), []);
  useEffect(() => {
    let active = true;
    void api.sandboxOverview().then(
      (next) => {
        if (active) {
          setData(next);
          setTargets(next.routing?.targets ?? []);
          setMode(next.routing?.mode ?? "single");
        }
      },
      (reason) => {
        if (active) fail(reason);
      },
    );
    return () => {
      active = false;
    };
  }, [api, fail]);
  const latest = data?.profiles.find((item) => item.configuration.providerKey === providerKey);
  const configured = latest?.configuration;
  const profileFormKey = `${providerKey}-${latest?.revision ?? 0}`;
  const browserTemplateDraft =
    browserTemplateEdits[profileFormKey] ?? configured?.policy.browserTemplateId ?? "";
  const setBrowserTemplateDraft = (nextValue: string) =>
    setBrowserTemplateEdits((previous) => ({ ...previous, [profileFormKey]: nextValue }));
  const browserTemplateLooksDocOnly = looksLikeDocOnlyTemplate(browserTemplateDraft);
  const perform = async (operation: () => Promise<string>, preserveRouting = false) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await operation();
      await refresh(preserveRouting);
      setMessage(result);
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy(false);
    }
  };
  const copyDefaultTemplateToBrowser = () => {
    const form = formRef.current;
    if (!form) return;
    const defaultInput = form.elements.namedItem("templateId") as HTMLInputElement | null;
    const browserInput = form.elements.namedItem("browserTemplateId") as HTMLInputElement | null;
    if (!defaultInput || !browserInput) return;
    const value = defaultInput.value.trim();
    browserInput.value = value;
    setBrowserTemplateDraft(value);
    browserInput.focus();
  };
  const clearBrowserTemplate = () => {
    const form = formRef.current;
    if (!form) return;
    const browserInput = form.elements.namedItem("browserTemplateId") as HTMLInputElement | null;
    if (!browserInput) return;
    browserInput.value = "";
    setBrowserTemplateDraft("");
    browserInput.focus();
  };
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!data) return;
    const form = new FormData(event.currentTarget);
    const text = (key: string) => String(form.get(key) ?? "").trim();
    const apiKey = String(form.get("apiKey") ?? "");
    const browserTemplateId = text("browserTemplateId");
    const policy = {
      templateId: text("templateId"),
      ...(browserTemplateId ? { browserTemplateId } : {}),
      sessionTtlSeconds: Number(form.get("sessionTtlSeconds")),
      operationTimeoutMs: Number(form.get("operationTimeoutMs")),
      lifecycleTimeoutMs: Number(form.get("lifecycleTimeoutMs")),
      pausedRetentionSeconds: Number(form.get("pausedRetentionSeconds")),
      idleAction: text("idleAction") === "kill" ? ("kill" as const) : ("pause" as const),
    };
    const input: SaveSandboxProfileRequest = {
      expectedGeneration: data.generation,
      configuration: {
        providerKey,
        displayName: text("displayName"),
        endpoint: text("endpoint"),
        ...(providerKey === "cube" && text("proxyHost")
          ? {
              cubeProxy: {
                host: text("proxyHost"),
                port: Number(form.get("proxyPort")),
                scheme: text("proxyScheme") === "https" ? ("https" as const) : ("http" as const),
              },
            }
          : {}),
        policy,
      },
      ...(apiKey
        ? { apiKey }
        : latest?.configuration.credentialConfigured
          ? { reuseCredentialFromRevision: latest.revision }
          : {}),
    };
    void perform(async () => {
      await api.saveSandboxProfile(input);
      return browserTemplateId
        ? "配置已保存（含浏览器版模板）。测试通过后可加入分配。"
        : "配置已保存。测试通过后可加入分配。";
    });
  };
  const targetHealthy = (target: Target) =>
    data?.profiles.some(
      (item) =>
        item.configuration.providerKey === target.providerKey &&
        item.revision === target.profileRevision &&
        item.probeStatus === "healthy",
    ) === true;
  return (
    <div className="admin-page sandbox-configuration">
      <header className="admin-page-head">
        <div>
          <h1>沙箱服务</h1>
          <p className="admin-head-meta">设置新实例的供应商、分配方式与模板。</p>
        </div>
        <div className="admin-head-actions">
          <button
            type="button"
            className="quiet-button"
            disabled={busy}
            onClick={() => void perform(async () => "配置已刷新。")}
          >
            刷新
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={
              !data ||
              busy ||
              targets.length === 0 ||
              !targets.every(targetHealthy) ||
              targets.some(
                (target) =>
                  !Number.isInteger(target.weight) || target.weight < 1 || target.weight > 1000,
              )
            }
            onClick={() => {
              if (!data) return;
              void perform(async () => {
                await api.publishSandboxRouting({
                  expectedGeneration: data.generation,
                  configuration: { mode, targets },
                });
                return "分配配置已生效，新建实例开始使用。";
              });
            }}
          >
            应用分配
          </button>
        </div>
      </header>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!data ? (
        <p>{error ? "暂时无法读取配置，请刷新重试。" : "正在读取沙箱配置…"}</p>
      ) : (
        <>
          <section className="control-panel" aria-label="沙箱分配">
            <h2 className="admin-section-title">新实例分配</h2>
            <p>
              {data.routing
                ? "已有会话继续使用创建时的供应商和策略。"
                : "尚未发布后台配置，当前沿用部署配置。"}
            </p>
            <fieldset disabled={busy}>
              <label>
                分配方式
                <select
                  aria-label="分配方式"
                  value={mode}
                  onChange={(event) => {
                    const next = event.target.value === "single" ? "single" : "weighted";
                    setMode(next);
                    if (next === "single") setTargets(targets.slice(0, 1));
                  }}
                >
                  <option value="single">单供应商</option>
                  <option value="weighted">按权重分配</option>
                </select>
              </label>
              <div className="table-scroll">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>参与分配</th>
                      <th>供应商</th>
                      <th>使用配置</th>
                      <th>浏览器支持</th>
                      <th>权重</th>
                      <th>验证</th>
                    </tr>
                  </thead>
                  <tbody>
                    {providers.map((provider) => {
                      const versions = data.profiles.filter(
                        (item) => item.configuration.providerKey === provider.key,
                      );
                      const target = targets.find((item) => item.providerKey === provider.key);
                      const selected =
                        versions.find((item) => item.revision === target?.profileRevision) ??
                        versions[0];
                      return (
                        <tr key={provider.key}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`启用 ${provider.label}`}
                              checked={target !== undefined}
                              disabled={!selected}
                              onChange={(event) => {
                                if (!selected) return;
                                const rest = targets.filter(
                                  (item) => item.providerKey !== provider.key,
                                );
                                setTargets(
                                  event.target.checked
                                    ? [
                                        ...(mode === "single" ? [] : rest),
                                        {
                                          providerKey: provider.key,
                                          profileRevision: selected.revision,
                                          weight: 1,
                                        },
                                      ]
                                    : rest,
                                );
                              }}
                            />
                          </td>
                          <td>
                            <strong>{provider.label}</strong>
                            <small className="sandbox-browser-sub">
                              {selected?.configuration.policy.templateId}
                            </small>
                          </td>
                          <td>
                            {selected ? (
                              <select
                                aria-label={`${provider.label} 配置版本`}
                                value={selected.revision}
                                onChange={(event) =>
                                  setTargets(
                                    targets.map((item) =>
                                      item.providerKey === provider.key
                                        ? { ...item, profileRevision: Number(event.target.value) }
                                        : item,
                                    ),
                                  )
                                }
                                disabled={!target}
                              >
                                {versions.map((version) => (
                                  <option key={version.revision} value={version.revision}>
                                    版本 {version.revision}
                                    {version.configuration.policy.browserTemplateId
                                      ? "（含浏览器）"
                                      : ""}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              "尚未配置"
                            )}
                          </td>
                          <td>{renderBrowserStatus(selected)}</td>
                          <td>
                            <input
                              aria-label={`${provider.label} 权重`}
                              type="number"
                              min={1}
                              max={1000}
                              value={target?.weight ?? 1}
                              disabled={!target || mode === "single"}
                              onChange={(event) =>
                                setTargets(
                                  targets.map((item) =>
                                    item.providerKey === provider.key
                                      ? { ...item, weight: Number(event.target.value) }
                                      : item,
                                  ),
                                )
                              }
                            />
                          </td>
                          <td>
                            {selected && (
                              <>
                                <span
                                  className={`sandbox-browser-badge ${selected.probeStatus === "failed" ? "is-error" : "is-muted"}`}
                                >
                                  {selected.probeStatus === "healthy"
                                    ? "通过"
                                    : selected.probeStatus === "failed"
                                      ? "失败"
                                      : "待验证"}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void perform(async () => {
                                      const result = await api.probeSandboxProfile(
                                        provider.key,
                                        selected.revision,
                                      );
                                      if (result.healthy) {
                                        if (result.browserProbe?.ready) {
                                          const memoryText =
                                            result.browserProbe.memoryMb !== undefined
                                              ? `，实测内存 ${result.browserProbe.memoryMb} MiB`
                                              : "";
                                          return `连接测试通过（浏览器能力就绪${memoryText}），耗时 ${(result.durationMs / 1000).toFixed(1)} 秒。`;
                                        }
                                        return `连接测试通过，耗时 ${(result.durationMs / 1000).toFixed(1)} 秒。`;
                                      }
                                      if (
                                        result.browserProbe?.failureCode ===
                                        "BROWSER_MEMORY_INSUFFICIENT"
                                      ) {
                                        const measured = result.browserProbe.memoryMb ?? 0;
                                        return `浏览器模板内存校验失败（实测 ${measured} MiB，至少需要 ${MIN_BROWSER_MEMORY_MB} MiB / 2 GiB）。请提升模板内存规格后重新测试。`;
                                      }
                                      if (
                                        result.browserProbe?.failureCode ===
                                        "BROWSER_RUNTIME_UNAVAILABLE"
                                      ) {
                                        return "浏览器模板校验失败：未检测到可用的 agent-browser 或无界面 Chromium，请确认使用了浏览器版镜像模板。";
                                      }
                                      return "连接测试失败，请检查地址、密钥和模板。";
                                    }, true)
                                  }
                                >
                                  验证连接
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p>分配只影响新实例；验证连接会创建并释放临时实例，同时检查浏览器模板。</p>
            </fieldset>
          </section>
          <section className="control-panel" aria-label="供应商运行策略">
            <details>
              <summary>供应商配置</summary>
              <label>
                供应商
                <select
                  aria-label="编辑供应商"
                  value={providerKey}
                  disabled={busy}
                  onChange={(event) => setProviderKey(event.target.value as ProviderKey)}
                >
                  {providers.map((provider) => (
                    <option key={provider.key} value={provider.key}>
                      {provider.label}
                    </option>
                  ))}
                </select>
              </label>
              <form ref={formRef} key={profileFormKey} onSubmit={save}>
                <fieldset disabled={busy}>
                  <div className="form-grid">
                    <label>
                      名称
                      <input
                        name="displayName"
                        required
                        maxLength={120}
                        defaultValue={
                          configured?.displayName ??
                          providers.find((provider) => provider.key === providerKey)?.label
                        }
                      />
                    </label>
                    <label>
                      {providerKey === "cube" ? "服务地址" : "服务域名"}
                      <input
                        name="endpoint"
                        required
                        maxLength={2048}
                        defaultValue={configured?.endpoint ?? ""}
                        placeholder={
                          providerKey === "cube"
                            ? "https://sandbox.example.test"
                            : "sandbox.example.test"
                        }
                      />
                    </label>
                    <label>
                      API Key
                      <input
                        name="apiKey"
                        type="password"
                        autoComplete="new-password"
                        placeholder={
                          configured?.credentialConfigured ? "已配置，留空保留" : "输入供应商密钥"
                        }
                        required={providerKey !== "cube" && !configured?.credentialConfigured}
                      />
                    </label>
                    <label>
                      模板
                      <input
                        name="templateId"
                        required
                        maxLength={255}
                        defaultValue={configured?.policy.templateId ?? ""}
                        placeholder="例如 hoox-office-base"
                      />
                    </label>
                    {fields.map(([name, label, min, max, fallback]) => (
                      <label key={name}>
                        {label}
                        <input
                          name={name}
                          type="number"
                          min={min}
                          max={max}
                          required
                          defaultValue={configured?.policy[name] ?? fallback}
                        />
                      </label>
                    ))}
                    {providerKey === "cube" && (
                      <>
                        <label>
                          代理主机（可选）
                          <input
                            name="proxyHost"
                            maxLength={253}
                            defaultValue={configured?.cubeProxy?.host ?? ""}
                            placeholder="proxy.example.test"
                          />
                        </label>
                        <label>
                          代理端口
                          <input
                            name="proxyPort"
                            type="number"
                            min={1}
                            max={65535}
                            defaultValue={configured?.cubeProxy?.port ?? 80}
                          />
                        </label>
                        <label>
                          代理协议
                          <select
                            name="proxyScheme"
                            defaultValue={configured?.cubeProxy?.scheme ?? "http"}
                          >
                            <option value="http">HTTP</option>
                            <option value="https">HTTPS</option>
                          </select>
                        </label>
                      </>
                    )}
                    <label>
                      任务结束后的空闲策略
                      <select
                        name="idleAction"
                        defaultValue={configured?.policy.idleAction ?? "pause"}
                      >
                        <option value="pause">暂停，后续任务恢复</option>
                        <option value="kill">销毁，后续任务重新创建</option>
                      </select>
                    </label>
                  </div>
                  <div className="sandbox-browser-section">
                    <div className="sandbox-browser-section-head">
                      <div>
                        <strong>浏览器版模板（可选）</strong>
                        <p>
                          启用浏览器能力的 Agent 将使用此模板运行 <code>agent-browser</code>{" "}
                          与无界面 Chromium；若默认模板已自带浏览器，可直接复用默认模板 ID。
                        </p>
                      </div>
                      <span className="sandbox-browser-requirement-pill">最低内存 ≥ 2 GiB</span>
                    </div>
                    <div className="sandbox-browser-input-row">
                      <label>
                        浏览器模板 ID
                        <input
                          name="browserTemplateId"
                          maxLength={255}
                          defaultValue={configured?.policy.browserTemplateId ?? ""}
                          onChange={(event) => setBrowserTemplateDraft(event.target.value)}
                          placeholder="留空表示仅支持文档版；推荐填写 hoox-office-browser（≥ 2 GiB）"
                        />
                      </label>
                      <div className="sandbox-browser-quick-actions">
                        <button type="button" onClick={copyDefaultTemplateToBrowser}>
                          复用默认模板
                        </button>
                        <button type="button" onClick={clearBrowserTemplate}>
                          清空
                        </button>
                      </div>
                    </div>
                    {browserTemplateLooksDocOnly && (
                      <p className="sandbox-browser-template-warning" role="note">
                        当前填写的模板名「{browserTemplateDraft.trim()}」疑似文档版（
                        <code>hoox-office-base</code>），不含浏览器；建议改为{" "}
                        <code>hoox-office-browser</code> 或其他预装 <code>agent-browser</code>{" "}
                        的浏览器版模板。
                      </p>
                    )}
                    <ul className="sandbox-browser-checklist">
                      <li>内存规格至少 2048 MiB（2 GiB），避免 Chromium 渲染 OOM</li>
                      <li>镜像预装 agent-browser 与无界面 Chromium</li>
                      <li>点击「验证连接」时会自动验证内存与真实浏览器启动</li>
                    </ul>
                  </div>
                  <p>
                    保存会生成新版本。已创建实例仍按原版本恢复和清理；修改后需重新验证并应用分配。
                  </p>
                  <button className="quiet-button" type="submit">
                    保存配置
                  </button>
                </fieldset>
              </form>
            </details>
          </section>
        </>
      )}
    </div>
  );
}
