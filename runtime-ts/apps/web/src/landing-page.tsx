import "@hoox/ui-theme/theme.css";
import "./landing-page.css";
import {
  ArrowUpRight,
  Box,
  Check,
  Copy,
  Github,
  Globe,
  Layers3,
  Pause,
  PencilLine,
  Play,
  RotateCcw,
  ShieldCheck,
  Terminal,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { HOOX_LANDING_LOGO_PATH } from "./brand.js";
import {
  DELIVERY_SNIPPETS,
  EMBED_REACT_CODE_EN,
  EMBED_REACT_CODE_ZH,
  EMBED_VANILLA_CODE,
  LANDING_COPY,
  SDK_NODE_CODE_EN,
  SDK_NODE_CODE_ZH,
} from "./landing-copy.js";
import type { LandingLocale } from "./site-route.js";

const REPOSITORY = "https://github.com/hooxing/hoox";
const SANDBOX_PROVIDERS = ["CubeSandbox", "E2B", "腾讯云 AGS"] as const;
const SANDBOX_PROVIDERS_EN = ["CubeSandbox", "E2B", "Tencent AGS"] as const;

const SWATCHES = [
  { color: "#177654", fg: "#ffffff", light: true },
  { color: "#1d4ed8", fg: "#ffffff", light: true },
  { color: "#9a3412", fg: "#ffffff", light: true },
  { color: "#e5b822", fg: "#181d1a", light: false },
] as const;

export interface LandingLinks {
  readonly locale?: LandingLocale | undefined;
  readonly privacyUrl?: string | undefined;
  readonly termsUrl?: string | undefined;
}

function RepoLink({
  path = "",
  className,
  title,
  children,
}: {
  readonly path?: string;
  readonly className?: string;
  readonly title?: string;
  readonly children: ReactNode;
}) {
  return (
    <a
      href={`${REPOSITORY}${path}`}
      className={className}
      title={title}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
    </a>
  );
}

function CopyCodeButton({
  text,
  label,
  copiedLabel,
  fallbackLabel,
}: {
  readonly text: string;
  readonly label: string;
  readonly copiedLabel: string;
  readonly fallbackLabel: string;
}) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    try {
      await navigator.clipboard.writeText(text.trim());
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
    timerRef.current = window.setTimeout(() => setStatus("idle"), 1600);
  };

  return (
    <button
      type="button"
      className={`lp-copy-btn${status === "copied" ? " is-copied" : ""}`}
      onClick={() => void handleCopy()}
    >
      {status === "copied" ? (
        <Check size={13} aria-hidden="true" />
      ) : (
        <Copy size={13} aria-hidden="true" />
      )}
      <span>{status === "copied" ? copiedLabel : status === "failed" ? fallbackLabel : label}</span>
    </button>
  );
}

export function LandingPage({ locale = "zh-CN", privacyUrl, termsUrl }: LandingLinks = {}) {
  const copy = LANDING_COPY[locale];
  const isEn = locale === "en";
  const baseUrl = import.meta.env.BASE_URL;
  const asset = (relativePath: string) => `${baseUrl}${relativePath.replace(/^\/+/u, "")}`;

  // Hero 3-Tab 状态
  const [heroTab, setHeroTab] = useState<"admin" | "embed" | "sdk">("admin");
  const [embedMode, setEmbedMode] = useState<"react" | "vanilla">("react");

  // 02 后台 4 步切换
  const [platformStep, setPlatformStep] = useState<"config" | "tools" | "eval" | "userapp">(
    "config",
  );

  // 03 白标主色与 5 项功能开关
  const [swatchIndex, setSwatchIndex] = useState(0);
  const [featureFlags, setFeatureFlags] = useState<readonly boolean[]>([
    true,
    true,
    true,
    true,
    true,
  ]);
  const [deliveryTab, setDeliveryTab] = useState<"api" | "webhook" | "cli">("api");

  // 04 沙箱交付演示与静态预览弹窗
  const [demoCaseId, setDemoCaseId] = useState<"vendor" | "book">("vendor");
  const [demoStep, setDemoStep] = useState(4);
  const [demoPlaying, setDemoPlaying] = useState(false);
  const [previewKey, setPreviewKey] = useState<
    "vendor-md" | "vendor-csv" | "book-html" | "book-md" | null
  >(null);

  // 05 执行模式、空闲策略、供应商切换
  const [execMode, setExecMode] = useState<"native" | "ptc">("native");
  const [idleMode, setIdleMode] = useState<"pause" | "kill">("pause");
  const [providerIndex, setProviderIndex] = useState(0);

  const demoSectionRef = useRef<HTMLElement | null>(null);
  const mobileMenuRef = useRef<HTMLDetailsElement | null>(null);

  useEffect(() => {
    if (!demoPlaying) return undefined;
    const id = window.setInterval(() => {
      setDemoStep((prev) => {
        if (prev >= 4) {
          setDemoPlaying(false);
          return 4;
        }
        return prev + 1;
      });
    }, 1150);
    return () => window.clearInterval(id);
  }, [demoPlaying]);

  useEffect(() => {
    if (previewKey === null) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreviewKey(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewKey]);

  const activePlatform =
    copy.platform.steps.find((item) => item.key === platformStep) ?? copy.platform.steps[0];
  const activeSwatch = SWATCHES[swatchIndex] ?? SWATCHES[0];
  const activeCase = demoCaseId === "vendor" ? copy.demo.vendorCase : copy.demo.bookCase;
  const activePreview = previewKey !== null ? copy.demo.previews[previewKey] : null;
  const providerLabels = isEn ? SANDBOX_PROVIDERS_EN : SANDBOX_PROVIDERS;
  const activeProvider = providerLabels[providerIndex] ?? providerLabels[0];

  const embedCode =
    embedMode === "react" ? (isEn ? EMBED_REACT_CODE_EN : EMBED_REACT_CODE_ZH) : EMBED_VANILLA_CODE;
  const sdkCode = isEn ? SDK_NODE_CODE_EN : SDK_NODE_CODE_ZH;

  const startDemoWalkthrough = () => {
    demoSectionRef.current?.scrollIntoView({ behavior: "smooth" });
    setDemoStep(0);
    setDemoPlaying(true);
  };

  const closeMobileMenu = () => {
    if (mobileMenuRef.current) mobileMenuRef.current.open = false;
  };

  const navItems = [
    { href: "#why", label: copy.nav.why },
    { href: "#platform", label: copy.nav.platform },
    { href: "#delivery", label: copy.nav.delivery },
    { href: "#demo-case", label: copy.nav.demo },
    { href: "#architecture", label: copy.nav.architecture },
    { href: "#quickstart", label: copy.nav.quickstart },
  ] as const;

  const pillarIcons = [PencilLine, Layers3, Box, ShieldCheck] as const;

  return (
    <div className="landing-page" id="top">
      <a href="#main-content" className="lp-skip">
        {copy.skipToMain}
      </a>

      {/* ── Header ──────────────────────────────────────────── */}
      <header className="lp-header">
        <div className="lp-wrap lp-header-inner">
          <div className="lp-brand-group">
            <a href={isEn ? "/en/" : "/"} aria-label={copy.homeAria} className="lp-logo-link">
              <img
                src={HOOX_LANDING_LOGO_PATH}
                alt="Hoox"
                width="132"
                height="56"
                className="lp-logo-img"
              />
            </a>
            <RepoLink
              path="/blob/main/CHANGELOG.md"
              className="lp-version-chip tnum"
              title={copy.versionTitle}
            >
              v0.1.3
            </RepoLink>
          </div>

          <nav className="lp-nav" aria-label={copy.mainNavAria}>
            <div className="lp-nav-links">
              {navItems.map((item) => (
                <a key={item.href} href={item.href}>
                  {item.label}
                </a>
              ))}
            </div>

            <div className="lp-header-actions">
              <a
                href={copy.langSwitchHref}
                hrefLang={copy.langSwitchHrefLang}
                aria-label={copy.langSwitchAria}
                className="lp-lang-btn"
              >
                <Globe size={14} aria-hidden="true" />
                <span>{copy.langSwitchLabel}</span>
              </a>
              <a href="/app" className="lp-nav-demo" title={copy.nav.liveDemoTitle}>
                <span>{copy.nav.liveDemo}</span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
              <RepoLink className="lp-nav-gh">
                <Github size={15} aria-hidden="true" />
                <span>{copy.nav.github}</span>
              </RepoLink>
              <details className="landing-nav-menu" ref={mobileMenuRef}>
                <summary>{copy.mobileMenuLabel}</summary>
                <div className="lp-mobile-sheet">
                  {navItems.map((item) => (
                    <a key={item.href} href={item.href} onClick={closeMobileMenu}>
                      {item.label}
                    </a>
                  ))}
                  <a
                    href={copy.langSwitchHref}
                    hrefLang={copy.langSwitchHrefLang}
                    onClick={closeMobileMenu}
                  >
                    {copy.langSwitchAria}
                  </a>
                  <a href="/app" onClick={closeMobileMenu}>
                    {copy.nav.liveDemo} ↗
                  </a>
                </div>
              </details>
            </div>
          </nav>
        </div>
      </header>

      <main id="main-content">
        {/* ── Hero（第一屏）────────────────────────────────── */}
        <section className="lp-hero-shell" aria-labelledby="hero-title">
          <div className="lp-wrap lp-hero-grid">
            <div className="lp-hero-copy">
              <p className="lp-hero-pill">
                <span className="lp-dot" aria-hidden="true" />
                {copy.hero.eyebrow}
              </p>
              <h1 id="hero-title">
                {copy.hero.titleLine1}
                <br />
                <span className="lp-hero-accent">{copy.hero.titleLine2}</span>
              </h1>
              <p className="lp-hero-lead">
                {copy.hero.leadPrefix}
                <strong>{copy.hero.leadAudience}</strong>
                {copy.hero.leadMiddle}
                <strong>{copy.hero.leadWhiteLabel}</strong>
                {copy.hero.leadOr}
                <strong>{copy.hero.leadApi}</strong>
                {copy.hero.leadSuffix}
              </p>
              <div className="lp-hero-actions">
                <a className="lp-btn lp-btn-primary" href="#quickstart">
                  <Terminal size={16} aria-hidden="true" />
                  <span>{copy.hero.ctaPrimary}</span>
                </a>
                <RepoLink className="lp-btn lp-btn-gh-hero">
                  <Github size={16} aria-hidden="true" />
                  <span>{copy.hero.ctaGithub}</span>
                </RepoLink>
                <button
                  type="button"
                  className="lp-btn lp-btn-ghost"
                  onClick={startDemoWalkthrough}
                >
                  <Play size={14} aria-hidden="true" />
                  <span>{copy.hero.ctaDemo}</span>
                </button>
              </div>
              <p className="lp-demo-hint">
                <span>{copy.hero.demoHintPrefix}</span>
                <a href="/app">
                  {copy.hero.demoHintLink}
                  <ArrowUpRight size={13} aria-hidden="true" />
                </a>
              </p>
              <div className="lp-hero-facts">
                {copy.hero.facts.map((fact) => (
                  <span key={fact}>{fact}</span>
                ))}
              </div>
            </div>

            {/* 右侧 3-Tab：真实 v0.1.2 后台 WebP 截图 + 真实嵌入 / SDK 代码 */}
            <div className="lp-stage">
              <div className="lp-stage-bar">
                <div className="lp-stage-tabs" role="tablist" aria-label={copy.hero.stageLabel}>
                  {(["admin", "embed", "sdk"] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      role="tab"
                      className="lp-stage-tab"
                      aria-selected={heroTab === tab}
                      onClick={() => setHeroTab(tab)}
                    >
                      {copy.hero.tabs[tab]}
                    </button>
                  ))}
                </div>
                <span className="lp-stage-path">{copy.hero.stagePaths[heroTab]}</span>
              </div>

              {heroTab === "admin" && (
                <div className="lp-stage-panel" role="tabpanel">
                  <figure className="lp-shot-figure">
                    <img
                      src={asset("/landing/admin-agent-detail.webp")}
                      alt={copy.hero.adminScreenshotAlt}
                      width="1200"
                      height="764"
                      fetchPriority="high"
                      decoding="async"
                      className="lp-shot-img"
                    />
                  </figure>
                  <div className="lp-stage-footer">
                    <span>
                      <strong>{copy.hero.adminFooterLead}</strong>
                      {copy.hero.adminFooterBody}
                    </span>
                    <span>{copy.hero.adminFooterBadge}</span>
                  </div>
                </div>
              )}

              {heroTab === "embed" && (
                <div className="lp-stage-panel" role="tabpanel">
                  <div className="lp-code-panel">
                    <div className="lp-code-bar">
                      <div className="lp-inline-switch">
                        <button
                          type="button"
                          aria-pressed={embedMode === "react"}
                          onClick={() => setEmbedMode("react")}
                        >
                          {copy.hero.embedReactTab}
                        </button>
                        <button
                          type="button"
                          aria-pressed={embedMode === "vanilla"}
                          onClick={() => setEmbedMode("vanilla")}
                        >
                          {copy.hero.embedVanillaTab}
                        </button>
                      </div>
                      <CopyCodeButton
                        text={embedCode}
                        label={copy.hero.copyLabel}
                        copiedLabel={copy.hero.copiedLabel}
                        fallbackLabel={copy.hero.copyFallbackLabel}
                      />
                    </div>
                    <pre className="lp-code-pre">
                      <code>{embedCode}</code>
                    </pre>
                    <div className="lp-code-foot">
                      <span>{copy.hero.embedFootnoteLeft}</span>
                      <span>{copy.hero.embedFootnoteRight}</span>
                    </div>
                  </div>
                  <div className="lp-stage-footer">
                    <code>{copy.hero.embedFooterSource}</code>
                    <span>{copy.hero.embedFooterRight}</span>
                  </div>
                </div>
              )}

              {heroTab === "sdk" && (
                <div className="lp-stage-panel" role="tabpanel">
                  <div className="lp-code-panel">
                    <div className="lp-code-bar">
                      <span>{copy.hero.sdkHeader}</span>
                      <CopyCodeButton
                        text={sdkCode}
                        label={copy.hero.copyLabel}
                        copiedLabel={copy.hero.copiedLabel}
                        fallbackLabel={copy.hero.copyFallbackLabel}
                      />
                    </div>
                    <pre className="lp-code-pre">
                      <code>{sdkCode}</code>
                    </pre>
                    <div className="lp-code-foot">
                      <span>{copy.hero.sdkFootnoteLeft}</span>
                      <span>{copy.hero.sdkFootnoteRight}</span>
                    </div>
                  </div>
                  <div className="lp-stage-footer">
                    <code>{copy.hero.sdkFooterSource}</code>
                    <span>{copy.hero.sdkFooterRight}</span>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="lp-pillar-strip">
            <div className="lp-wrap lp-pillar-grid">
              {copy.hero.pillars.map((pillar, index) => {
                const Icon = pillarIcons[index] ?? Box;
                return (
                  <div key={pillar.title} className="lp-pillar-item">
                    <span className="lp-pillar-icon" aria-hidden="true">
                      <Icon size={16} />
                    </span>
                    <div>
                      <strong>{pillar.title}</strong>
                      <span>{pillar.desc}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* ── 01 / 为什么选 Hoox ────────────────────────────── */}
        <section className="lp-section" id="why" aria-labelledby="why-title">
          <div className="lp-wrap">
            <div className="lp-section-head">
              <div>
                <p className="lp-eyebrow">{copy.why.eyebrow}</p>
                <h2 id="why-title">
                  {copy.why.titleLine1}
                  <br />
                  {copy.why.titleLine2}
                </h2>
              </div>
              <div className="lp-section-note">
                <p>{copy.why.note}</p>
                <RepoLink path="/blob/main/LICENSE" className="lp-text-link">
                  <span>{copy.why.linkLabel}</span>
                  <ArrowUpRight size={14} aria-hidden="true" />
                </RepoLink>
              </div>
            </div>

            <div className="lp-why-grid">
              {copy.why.items.map((item, idx) => (
                <article key={item.title} className="lp-why-cell">
                  <div className="lp-why-top">
                    <span className="lp-why-num tnum">0{idx + 1}</span>
                    <span className="lp-why-ref">{item.ref}</span>
                  </div>
                  <h3>{item.title}</h3>
                  <p>{item.desc}</p>
                </article>
              ))}
            </div>

            <div className="lp-why-foot">
              <span>
                <strong>{copy.why.footnoteLead}</strong>
                {copy.why.footnoteBody}
              </span>
              <RepoLink path="/blob/main/docs/project-status.md" className="lp-text-link">
                <span>{copy.why.statusLink}</span>
                <ArrowUpRight size={14} aria-hidden="true" />
              </RepoLink>
            </div>
          </div>
        </section>

        {/* ── 02 / 管理后台（真实 WebP 截图 4 步切换）────────── */}
        <section
          className="lp-section lp-section-compact"
          id="platform"
          aria-labelledby="platform-title"
        >
          <div className="lp-wrap">
            <div className="lp-section-head">
              <div>
                <p className="lp-eyebrow">{copy.platform.eyebrow}</p>
                <h2 id="platform-title">
                  {copy.platform.titleLine1}
                  <br />
                  {copy.platform.titleLine2}
                </h2>
              </div>
              <div className="lp-section-note">
                <p>{copy.platform.note}</p>
                <RepoLink path="/blob/main/docs/reference/README.md" className="lp-text-link">
                  <span>{copy.platform.linkLabel}</span>
                  <ArrowUpRight size={14} aria-hidden="true" />
                </RepoLink>
              </div>
            </div>

            <div className="lp-platform-split">
              <div className="lp-step-list" role="tablist" aria-label={copy.platform.eyebrow}>
                {copy.platform.steps.map((step, idx) => (
                  <button
                    key={step.key}
                    type="button"
                    role="tab"
                    className="lp-step-btn"
                    aria-selected={platformStep === step.key}
                    onClick={() => setPlatformStep(step.key)}
                  >
                    <span className="lp-step-idx tnum">{idx + 1}</span>
                    <div>
                      <strong>{step.title}</strong>
                      <p>{step.desc}</p>
                      {step.note && <small>{step.note}</small>}
                    </div>
                  </button>
                ))}
              </div>

              <div className="lp-platform-preview" role="tabpanel">
                <div className="lp-preview-bar">
                  <span>{activePlatform.route}</span>
                  <span>{copy.platform.badgeRealShot}</span>
                </div>
                <div className="lp-preview-shot-wrap">
                  <img
                    src={asset(activePlatform.image)}
                    alt={activePlatform.imageAlt}
                    width="1160"
                    height="738"
                    loading="lazy"
                    decoding="async"
                    className="lp-preview-shot"
                  />
                </div>
                <p className="lp-preview-caption">{activePlatform.caption}</p>
              </div>
            </div>
          </div>
        </section>

        {/* ── 03 / 两种交付方式 ──────────────────────────────── */}
        <section
          className="lp-section lp-band-sunken"
          id="delivery"
          aria-labelledby="delivery-title"
        >
          <div className="lp-wrap">
            <div className="lp-section-head">
              <div>
                <p className="lp-eyebrow">{copy.delivery.eyebrow}</p>
                <h2 id="delivery-title">
                  {copy.delivery.titleLine1}
                  <br />
                  {copy.delivery.titleLine2}
                </h2>
              </div>
              <div className="lp-section-note">
                <p>{copy.delivery.note}</p>
              </div>
            </div>

            <div className="lp-delivery-grid">
              {/* 左卡：自带白标用户端 */}
              <article className="lp-card lp-card-light">
                <div>
                  <span className="lp-tag">{copy.delivery.left.tag}</span>
                  <h3>{copy.delivery.left.title}</h3>
                  <p className="lp-card-lead">{copy.delivery.left.lead}</p>
                </div>

                <div className="lp-wl-box">
                  <div className="lp-swatch-bar">
                    <span>{copy.delivery.left.swatchLabel}</span>
                    <div className="lp-swatches">
                      {SWATCHES.map((sw, idx) => (
                        <button
                          key={sw.color}
                          type="button"
                          className="lp-swatch"
                          style={{ background: sw.color }}
                          aria-label={sw.color}
                          aria-pressed={swatchIndex === idx}
                          onClick={() => setSwatchIndex(idx)}
                        />
                      ))}
                    </div>
                  </div>
                  <div className="lp-wl-preview">
                    <div className="lp-wl-brand">
                      <span
                        className="lp-wl-mark"
                        style={{ background: activeSwatch.color, color: activeSwatch.fg }}
                      >
                        H
                      </span>
                      <div>
                        <strong>{copy.delivery.left.productSample}</strong>
                        <span>
                          {activeSwatch.color} ·{" "}
                          {activeSwatch.light
                            ? copy.delivery.left.fgLightText
                            : copy.delivery.left.fgDarkText}
                        </span>
                      </div>
                    </div>
                    <span
                      className="lp-wl-cta"
                      style={{ background: activeSwatch.color, color: activeSwatch.fg }}
                    >
                      {copy.delivery.left.ctaSample}
                    </span>
                  </div>
                  <div>
                    <div className="lp-toggle-label">{copy.delivery.left.togglesLabel}</div>
                    <div className="lp-toggle-row">
                      {copy.delivery.left.toggles.map((label, idx) => (
                        <button
                          key={label}
                          type="button"
                          className="lp-toggle-chip"
                          aria-pressed={featureFlags[idx] ?? true}
                          onClick={() =>
                            setFeatureFlags((prev) =>
                              prev.map((flag, i) => (i === idx ? !flag : flag)),
                            )
                          }
                        >
                          <span className="lp-toggle-dot" aria-hidden="true" />
                          <span>{label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <ul className="lp-check-list">
                  {copy.delivery.left.bullets.map((bullet) => (
                    <li key={bullet.bold}>
                      <Check size={16} aria-hidden="true" />
                      <span>
                        <strong>{bullet.bold}</strong>
                        {bullet.text}
                      </span>
                    </li>
                  ))}
                </ul>

                <p className="lp-card-note">{copy.delivery.left.note}</p>
              </article>

              {/* 右卡：嵌入自有产品 */}
              <article className="lp-card lp-card-night">
                <div>
                  <span className="lp-tag">{copy.delivery.right.tag}</span>
                  <h3>{copy.delivery.right.title}</h3>
                  <p className="lp-card-lead">{copy.delivery.right.lead}</p>
                </div>

                <div className="lp-night-snippet">
                  <div className="lp-code-bar">
                    <div className="lp-inline-switch">
                      {(["api", "webhook", "cli"] as const).map((tab) => (
                        <button
                          key={tab}
                          type="button"
                          aria-pressed={deliveryTab === tab}
                          onClick={() => setDeliveryTab(tab)}
                        >
                          {copy.delivery.right.tabs[tab]}
                        </button>
                      ))}
                    </div>
                    <CopyCodeButton
                      text={DELIVERY_SNIPPETS[deliveryTab]}
                      label={copy.hero.copyLabel}
                      copiedLabel={copy.hero.copiedLabel}
                      fallbackLabel={copy.hero.copyFallbackLabel}
                    />
                  </div>
                  <pre className="lp-code-pre lp-code-pre-compact">
                    <code>{DELIVERY_SNIPPETS[deliveryTab]}</code>
                  </pre>
                </div>

                <ul className="lp-check-list">
                  {copy.delivery.right.bullets.map((bullet) => (
                    <li key={bullet.bold}>
                      <Check size={16} aria-hidden="true" />
                      <span>
                        <strong>{bullet.bold}</strong>
                        {bullet.text}
                      </span>
                    </li>
                  ))}
                </ul>

                <p className="lp-card-note">{copy.delivery.right.note}</p>
              </article>
            </div>
          </div>
        </section>

        {/* ── 04 / 60 秒沙箱交付演示 ────────────────────────── */}
        <section
          className="lp-section"
          id="demo-case"
          ref={demoSectionRef}
          aria-labelledby="demo-title"
        >
          <div className="lp-wrap">
            <div className="lp-section-head">
              <div>
                <p className="lp-eyebrow">{copy.demo.eyebrow}</p>
                <h2 id="demo-title">
                  {copy.demo.titleLine1}
                  <br />
                  {copy.demo.titleLine2}
                </h2>
              </div>
              <div className="lp-section-note">
                <p>{copy.demo.note}</p>
              </div>
            </div>

            <div className="lp-demo-frame">
              <div className="lp-demo-toolbar">
                <fieldset className="lp-seg-picker" aria-label={copy.demo.caseSwitchAria}>
                  <button
                    type="button"
                    aria-pressed={demoCaseId === "vendor"}
                    onClick={() => {
                      setDemoCaseId("vendor");
                      setDemoStep(0);
                      setDemoPlaying(true);
                    }}
                  >
                    {copy.demo.vendorTab}
                  </button>
                  <button
                    type="button"
                    aria-pressed={demoCaseId === "book"}
                    onClick={() => {
                      setDemoCaseId("book");
                      setDemoStep(0);
                      setDemoPlaying(true);
                    }}
                  >
                    {copy.demo.bookTab}
                  </button>
                </fieldset>
                <div className="lp-demo-controls">
                  <span className="lp-demo-status" role="status">
                    {demoStep >= 4 ? copy.demo.statusDone : copy.demo.statusStep(demoStep)}
                  </span>
                  <button
                    type="button"
                    className="lp-ctrl-btn"
                    onClick={() => {
                      if (demoPlaying) {
                        setDemoPlaying(false);
                      } else {
                        if (demoStep >= 4) setDemoStep(0);
                        setDemoPlaying(true);
                      }
                    }}
                  >
                    {demoPlaying ? (
                      <Pause size={13} aria-hidden="true" />
                    ) : demoStep >= 4 ? (
                      <RotateCcw size={13} aria-hidden="true" />
                    ) : (
                      <Play size={13} aria-hidden="true" />
                    )}
                    <span>
                      {demoPlaying
                        ? copy.demo.pauseLabel
                        : demoStep >= 4
                          ? copy.demo.replayLabel
                          : copy.demo.continueLabel}
                    </span>
                  </button>
                </div>
              </div>

              <div className="lp-demo-body">
                <div className="lp-demo-chat">
                  <div className="lp-chat-user">
                    <div>{activeCase.prompt}</div>
                    <div className="lp-chat-attach">{activeCase.attach}</div>
                  </div>
                  <div className="lp-timeline">
                    {copy.demo.steps.map((step, idx) => (
                      <button
                        key={step.title}
                        type="button"
                        className={`lp-tl-step${idx < demoStep ? " is-done" : ""}${idx === demoStep ? " is-current" : ""}`}
                        onClick={() => {
                          setDemoPlaying(false);
                          setDemoStep(idx);
                        }}
                      >
                        <span className="lp-tl-dot tnum">{idx + 1}</span>
                        <div>
                          <strong>{step.title}</strong>
                          <span>{step.desc}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="lp-demo-artifacts">
                  <div className="lp-artifacts-head">
                    <strong>{copy.demo.artifactsHeading}</strong>
                    <span className={`lp-mini-tag ${demoStep >= 4 ? "is-green" : "is-blue"}`}>
                      {demoStep >= 4 ? "succeeded" : "running"}
                    </span>
                  </div>
                  <p className="lp-artifacts-summary">{activeCase.summary}</p>
                  <div className="lp-artifact-list">
                    {activeCase.artifacts.map((art) => (
                      <div key={art.key} className="lp-artifact-card">
                        <div className="lp-artifact-meta">
                          <strong>{art.name}</strong>
                          <span>{art.sub}</span>
                        </div>
                        <button
                          type="button"
                          className="lp-artifact-btn"
                          onClick={() => setPreviewKey(art.key)}
                        >
                          {copy.demo.previewButton}
                        </button>
                      </div>
                    ))}
                  </div>
                  <p className="lp-artifacts-disclaimer">{copy.demo.disclaimer}</p>
                </div>
              </div>
            </div>

            <div className="lp-file-trio">
              {copy.demo.trio.map((item) => (
                <div key={item.code} className="lp-trio-card">
                  <div className="lp-trio-head">
                    <code>{item.code}</code>
                    <span className="lp-trio-scope">{item.scope}</span>
                  </div>
                  <p>{item.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ── 05 / 执行与可靠性架构 ──────────────────────────── */}
        <section
          className="lp-section lp-band-sunken"
          id="architecture"
          aria-labelledby="arch-title"
        >
          <div className="lp-wrap">
            <div className="lp-section-head">
              <div>
                <p className="lp-eyebrow">{copy.architecture.eyebrow}</p>
                <h2 id="arch-title">
                  {copy.architecture.titleLine1}
                  <br />
                  {copy.architecture.titleLine2}
                </h2>
              </div>
              <div className="lp-section-note">
                <p>{copy.architecture.note}</p>
                <RepoLink path="/blob/main/docs/architecture/overview.md" className="lp-text-link">
                  <span>{copy.architecture.linkLabel}</span>
                  <ArrowUpRight size={14} aria-hidden="true" />
                </RepoLink>
              </div>
            </div>

            <div className="lp-arch-stack">
              <div className="lp-arch-panel">
                <div className="lp-arch-head">
                  <div>
                    <h3>{copy.architecture.exec.title}</h3>
                    <p>{copy.architecture.exec.subtitle}</p>
                  </div>
                  <fieldset
                    className="lp-seg-picker"
                    aria-label={copy.architecture.exec.pickerAria}
                  >
                    <button
                      type="button"
                      aria-pressed={execMode === "native"}
                      onClick={() => setExecMode("native")}
                    >
                      {copy.architecture.exec.nativeTab}
                    </button>
                    <button
                      type="button"
                      aria-pressed={execMode === "ptc"}
                      onClick={() => setExecMode("ptc")}
                    >
                      <span>{copy.architecture.exec.ptcTab}</span>
                      <span className="lp-exp-badge">{copy.architecture.exec.ptcExpBadge}</span>
                    </button>
                  </fieldset>
                </div>

                <div className="lp-exec-grid" data-mode={execMode}>
                  <pre className="lp-exec-code">
                    <code>
                      {execMode === "native"
                        ? copy.architecture.exec.nativeCode
                        : copy.architecture.exec.ptcCode}
                    </code>
                  </pre>
                  <div className="lp-exec-info">
                    <div>
                      <strong>
                        {execMode === "native"
                          ? copy.architecture.exec.nativeTitle
                          : copy.architecture.exec.ptcTitle}
                      </strong>
                      <p>
                        {execMode === "native"
                          ? copy.architecture.exec.nativeDesc
                          : copy.architecture.exec.ptcDesc}
                      </p>
                    </div>
                    <div className="lp-limit-pills tnum">
                      {(execMode === "native"
                        ? copy.architecture.exec.nativePills
                        : copy.architecture.exec.ptcPills
                      ).map((pill) => (
                        <span key={pill} className="lp-limit-pill">
                          {pill}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              <div className="lp-arch-two">
                <div className="lp-arch-panel">
                  <div className="lp-arch-head lp-arch-head-tight">
                    <div>
                      <h3>{copy.architecture.lifecycle.title}</h3>
                      <p>{copy.architecture.lifecycle.subtitle}</p>
                    </div>
                    <fieldset
                      className="lp-seg-picker"
                      aria-label={copy.architecture.lifecycle.pickerAria}
                    >
                      <button
                        type="button"
                        aria-pressed={idleMode === "pause"}
                        onClick={() => setIdleMode("pause")}
                      >
                        {copy.architecture.lifecycle.pauseTab}
                      </button>
                      <button
                        type="button"
                        aria-pressed={idleMode === "kill"}
                        onClick={() => setIdleMode("kill")}
                      >
                        {copy.architecture.lifecycle.killTab}
                      </button>
                    </fieldset>
                  </div>

                  <p className="lp-arch-body">
                    <strong>
                      {idleMode === "pause"
                        ? copy.architecture.lifecycle.pauseLead
                        : copy.architecture.lifecycle.killLead}
                    </strong>
                    {idleMode === "pause"
                      ? copy.architecture.lifecycle.pauseDesc
                      : copy.architecture.lifecycle.killDesc}
                  </p>

                  <div className="lp-state-track">
                    <span className="lp-state-node">queued</span>
                    <span className="lp-state-arrow" aria-hidden="true">
                      →
                    </span>
                    <span className="lp-state-node">running</span>
                    <span className="lp-state-arrow" aria-hidden="true">
                      ↔
                    </span>
                    <span className="lp-state-node">waiting</span>
                    <span className="lp-state-arrow" aria-hidden="true">
                      →
                    </span>
                    <span className="lp-state-node is-ok">succeeded</span>
                  </div>

                  <ul className="lp-check-list lp-check-list-compact">
                    <li>
                      <Check size={15} aria-hidden="true" />
                      <span>
                        <strong>{copy.architecture.lifecycle.bullet1Bold}</strong>
                        {copy.architecture.lifecycle.bullet1Text}
                      </span>
                    </li>
                    <li>
                      <Check size={15} aria-hidden="true" />
                      <span>
                        <strong>{copy.architecture.lifecycle.bullet2Bold}</strong>
                        {copy.architecture.lifecycle.bullet2Text}
                      </span>
                    </li>
                  </ul>
                  <p className="lp-arch-subnote">{copy.architecture.lifecycle.skillNote}</p>
                </div>

                <div className="lp-arch-panel">
                  <div className="lp-arch-head lp-arch-head-tight">
                    <div>
                      <h3>{copy.architecture.providers.title}</h3>
                      <p>{copy.architecture.providers.subtitle}</p>
                    </div>
                  </div>

                  <fieldset
                    className="lp-seg-picker lp-prov-picker"
                    aria-label={copy.architecture.providers.pickerAria}
                  >
                    {providerLabels.map((provider, idx) => (
                      <button
                        key={provider}
                        type="button"
                        aria-pressed={providerIndex === idx}
                        onClick={() => setProviderIndex(idx)}
                      >
                        {provider}
                      </button>
                    ))}
                  </fieldset>
                  <p className="lp-arch-body" role="status">
                    {copy.architecture.providers.routeNotePrefix}
                    <strong>{activeProvider}</strong>
                    {isEn ? ". " : "。"}
                    {copy.architecture.providers.routeNoteSuffix}
                  </p>

                  <div className="lp-run-shot-wrap">
                    <img
                      src={asset("/landing/admin-run-detail.webp")}
                      alt={copy.architecture.providers.runShotAlt}
                      width="1160"
                      height="738"
                      loading="lazy"
                      decoding="async"
                      className="lp-run-shot"
                    />
                  </div>
                  <p className="lp-arch-subnote">{copy.architecture.providers.footerNote}</p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* ── 06 / 10 分钟快速上手（5 步顺序：启动→配模型→建 Agent→发布→交付） */}
        <section className="lp-section lp-band-night" id="quickstart" aria-labelledby="qs-title">
          <div className="lp-wrap">
            <div className="lp-qs-grid">
              <div className="lp-qs-copy">
                <p className="lp-eyebrow">
                  <span className="lp-dot" aria-hidden="true" />
                  {copy.quickstart.eyebrow}
                </p>
                <h2 id="qs-title">
                  {copy.quickstart.titleLine1}
                  <br />
                  {copy.quickstart.titleLine2}
                </h2>
                <p>{copy.quickstart.lead}</p>

                <div className="lp-qs-terminal">
                  <div className="lp-code-bar">
                    <span>{copy.quickstart.terminalHeader}</span>
                    <CopyCodeButton
                      text={copy.quickstart.terminalCode}
                      label={copy.hero.copyLabel}
                      copiedLabel={copy.hero.copiedLabel}
                      fallbackLabel={copy.hero.copyFallbackLabel}
                    />
                  </div>
                  <pre className="lp-qs-pre">
                    <code>{copy.quickstart.terminalCode}</code>
                  </pre>
                </div>

                <ul className="lp-prereq-list tnum">
                  {copy.quickstart.prereqs.map((item) => (
                    <li key={item.label}>
                      <strong>{item.label}</strong>
                      <span>{item.value}</span>
                    </li>
                  ))}
                </ul>

                <div className="lp-qs-links">
                  <RepoLink
                    path={isEn ? "/blob/main/README.en.md#3-step-quick-start" : "#3-步快速启动"}
                    className="lp-btn lp-btn-night"
                  >
                    <span>{copy.quickstart.ctaReadme}</span>
                    <ArrowUpRight size={15} aria-hidden="true" />
                  </RepoLink>
                  <RepoLink
                    path="/blob/main/docs/reference/public-api.md"
                    className="lp-btn lp-btn-night-outline"
                  >
                    <span>{copy.quickstart.ctaApi}</span>
                    <ArrowUpRight size={15} aria-hidden="true" />
                  </RepoLink>
                  <RepoLink
                    path="/blob/main/docs/development.md"
                    className="lp-btn lp-btn-night-outline"
                  >
                    <span>{copy.quickstart.ctaManual}</span>
                    <ArrowUpRight size={15} aria-hidden="true" />
                  </RepoLink>
                </div>
              </div>

              <div className="lp-qs-steps-card">
                <div className="lp-qs-steps-head">
                  <strong>{copy.quickstart.stepsHeading}</strong>
                  <span className="tnum">~5–10 min</span>
                </div>
                <ol className="lp-qs-steps-list">
                  {copy.quickstart.steps.map((step) => (
                    <li key={step.title}>
                      <div className="lp-qs-step-top">
                        <strong>{step.title}</strong>
                        <span className="lp-qs-time tnum">{step.time}</span>
                      </div>
                      <p>{step.detail}</p>
                    </li>
                  ))}
                </ol>
              </div>
            </div>

            <div className="lp-maturity-box" role="note">
              <div>
                <strong>{copy.quickstart.maturityLead}</strong>
                {copy.quickstart.maturityBody}
              </div>
              <div className="lp-maturity-links">
                <RepoLink path="/blob/main/docs/project-status.md">
                  {copy.quickstart.statusLink} ↗
                </RepoLink>
                <RepoLink path="/blob/main/docs/operations/production-readiness.md">
                  {copy.quickstart.readinessLink} ↗
                </RepoLink>
              </div>
            </div>
          </div>
        </section>

        {/* ── Closing CTA ──────────────────────────────────── */}
        <section className="lp-closing" aria-labelledby="closing-title">
          <div className="lp-wrap">
            <p className="lp-eyebrow lp-eyebrow-center">{copy.closing.eyebrow}</p>
            <h2 id="closing-title">{copy.closing.title}</h2>
            <p>{copy.closing.subtitle}</p>
            <div className="lp-closing-actions">
              <RepoLink className="lp-btn lp-btn-primary">
                <Github size={16} aria-hidden="true" />
                <span>{copy.closing.ctaGithub}</span>
              </RepoLink>
              <a href="/app" className="lp-btn">
                <span>{copy.closing.ctaDemo}</span>
                <ArrowUpRight size={15} aria-hidden="true" />
              </a>
            </div>
            <div className="lp-community-row">
              <RepoLink path="/blob/main/CONTRIBUTING.md">{copy.closing.contribute} ↗</RepoLink>
              <RepoLink path="/issues">{copy.closing.issues} ↗</RepoLink>
              <RepoLink path="/discussions">{copy.closing.discussions} ↗</RepoLink>
              <RepoLink path="/blob/main/SECURITY.md">{copy.closing.security} ↗</RepoLink>
            </div>
          </div>
        </section>
      </main>

      {/* ── Footer ─────────────────────────────────────────── */}
      <footer className="lp-footer">
        <div className="lp-wrap lp-footer-inner">
          <div className="lp-footer-brand">
            <a href={isEn ? "/en/" : "/"} aria-label={copy.homeAria} className="lp-logo-link">
              <img
                src={HOOX_LANDING_LOGO_PATH}
                alt="Hoox"
                width="108"
                height="46"
                className="lp-logo-img lp-logo-img-sm"
              />
            </a>
            <span>{copy.footer.tagline}</span>
          </div>
          <nav className="lp-footer-nav" aria-label={copy.footer.navAria}>
            <a href={copy.langSwitchHref} hrefLang={copy.langSwitchHrefLang}>
              {isEn ? "简体中文" : "English"}
            </a>
            <a href="/app">{copy.footer.demo}</a>
            <RepoLink path="/blob/main/docs/README.md">{copy.footer.docs}</RepoLink>
            <RepoLink path="/blob/main/docs/reference/public-api.md">{copy.footer.api}</RepoLink>
            <RepoLink path="/blob/main/CHANGELOG.md">{copy.footer.changelog}</RepoLink>
            <RepoLink>{copy.footer.github}</RepoLink>
            <RepoLink path="/issues">{copy.footer.issues}</RepoLink>
            <RepoLink path="/blob/main/LICENSE">{copy.footer.license}</RepoLink>
            {privacyUrl && <a href={privacyUrl}>{copy.footer.privacy}</a>}
            {termsUrl && <a href={termsUrl}>{copy.footer.terms}</a>}
          </nav>
        </div>
      </footer>

      {/* ── Artifact 静态预览弹窗 ────────────────────────── */}
      {activePreview !== null && (
        <div
          className="lp-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="lp-modal-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) setPreviewKey(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") setPreviewKey(null);
          }}
        >
          <div className="lp-modal-dialog">
            <div className="lp-modal-head">
              <div>
                <strong id="lp-modal-title">{activePreview.title}</strong>
                <span className="lp-mini-tag is-neutral">{activePreview.mime}</span>
              </div>
              <button
                type="button"
                className="lp-ctrl-btn"
                onClick={() => setPreviewKey(null)}
                aria-label={copy.demo.modalClose}
              >
                <X size={14} aria-hidden="true" />
                <span>{copy.demo.modalClose}</span>
              </button>
            </div>
            <div className="lp-modal-body">
              <h4>{activePreview.heading}</h4>
              <pre>{activePreview.body}</pre>
              {activePreview.footnote && <p>{activePreview.footnote}</p>}
            </div>
            <div className="lp-modal-foot">
              <span>{copy.demo.modalFooter}</span>
              <RepoLink
                path="/blob/main/docs/reference/public-api.md#文件与-artifact"
                className="lp-text-link"
              >
                <span>{copy.demo.modalDocLink}</span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </RepoLink>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
