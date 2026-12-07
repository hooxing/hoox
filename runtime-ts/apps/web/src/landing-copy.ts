import type { LandingLocale } from "./site-route.js";

export interface LandingCopy {
  readonly skipToMain: string;
  readonly homeAria: string;
  readonly mainNavAria: string;
  readonly mobileMenuLabel: string;
  readonly versionTitle: string;
  readonly langSwitchLabel: string;
  readonly langSwitchAria: string;
  readonly langSwitchHref: string;
  readonly langSwitchHrefLang: LandingLocale;
  readonly nav: {
    readonly why: string;
    readonly platform: string;
    readonly delivery: string;
    readonly demo: string;
    readonly architecture: string;
    readonly quickstart: string;
    readonly liveDemo: string;
    readonly liveDemoTitle: string;
    readonly github: string;
  };
  readonly hero: {
    readonly eyebrow: string;
    readonly titleLine1: string;
    readonly titleLine2: string;
    readonly leadPrefix: string;
    readonly leadAudience: string;
    readonly leadMiddle: string;
    readonly leadWhiteLabel: string;
    readonly leadOr: string;
    readonly leadApi: string;
    readonly leadSuffix: string;
    readonly ctaPrimary: string;
    readonly ctaGithub: string;
    readonly ctaDemo: string;
    readonly demoHintPrefix: string;
    readonly demoHintLink: string;
    readonly facts: readonly [string, string, string, string];
    readonly stageLabel: string;
    readonly tabs: {
      readonly admin: string;
      readonly embed: string;
      readonly sdk: string;
    };
    readonly stagePaths: {
      readonly admin: string;
      readonly embed: string;
      readonly sdk: string;
    };
    readonly adminScreenshotAlt: string;
    readonly adminFooterLead: string;
    readonly adminFooterBody: string;
    readonly adminFooterBadge: string;
    readonly embedReactTab: string;
    readonly embedVanillaTab: string;
    readonly embedFootnoteLeft: string;
    readonly embedFootnoteRight: string;
    readonly embedFooterSource: string;
    readonly embedFooterRight: string;
    readonly sdkHeader: string;
    readonly sdkFootnoteLeft: string;
    readonly sdkFootnoteRight: string;
    readonly sdkFooterSource: string;
    readonly sdkFooterRight: string;
    readonly copyLabel: string;
    readonly copiedLabel: string;
    readonly copyFallbackLabel: string;
    readonly pillars: readonly [
      { readonly title: string; readonly desc: string },
      { readonly title: string; readonly desc: string },
      { readonly title: string; readonly desc: string },
      { readonly title: string; readonly desc: string },
    ];
  };
  readonly why: {
    readonly eyebrow: string;
    readonly titleLine1: string;
    readonly titleLine2: string;
    readonly note: string;
    readonly linkLabel: string;
    readonly items: readonly [
      { readonly ref: string; readonly title: string; readonly desc: string },
      { readonly ref: string; readonly title: string; readonly desc: string },
      { readonly ref: string; readonly title: string; readonly desc: string },
      { readonly ref: string; readonly title: string; readonly desc: string },
    ];
    readonly footnoteLead: string;
    readonly footnoteBody: string;
    readonly statusLink: string;
  };
  readonly platform: {
    readonly eyebrow: string;
    readonly titleLine1: string;
    readonly titleLine2: string;
    readonly note: string;
    readonly linkLabel: string;
    readonly badgeRealShot: string;
    readonly steps: readonly [
      {
        readonly key: "config" | "tools" | "eval" | "userapp";
        readonly route: string;
        readonly title: string;
        readonly desc: string;
        readonly note?: string;
        readonly image: string;
        readonly imageAlt: string;
        readonly caption: string;
      },
      {
        readonly key: "config" | "tools" | "eval" | "userapp";
        readonly route: string;
        readonly title: string;
        readonly desc: string;
        readonly note?: string;
        readonly image: string;
        readonly imageAlt: string;
        readonly caption: string;
      },
      {
        readonly key: "config" | "tools" | "eval" | "userapp";
        readonly route: string;
        readonly title: string;
        readonly desc: string;
        readonly note?: string;
        readonly image: string;
        readonly imageAlt: string;
        readonly caption: string;
      },
      {
        readonly key: "config" | "tools" | "eval" | "userapp";
        readonly route: string;
        readonly title: string;
        readonly desc: string;
        readonly note?: string;
        readonly image: string;
        readonly imageAlt: string;
        readonly caption: string;
      },
    ];
  };
  readonly delivery: {
    readonly eyebrow: string;
    readonly titleLine1: string;
    readonly titleLine2: string;
    readonly note: string;
    readonly left: {
      readonly tag: string;
      readonly title: string;
      readonly lead: string;
      readonly swatchLabel: string;
      readonly productSample: string;
      readonly ctaSample: string;
      readonly fgLightText: string;
      readonly fgDarkText: string;
      readonly togglesLabel: string;
      readonly toggles: readonly [string, string, string, string, string];
      readonly bullets: readonly [
        { readonly bold: string; readonly text: string },
        { readonly bold: string; readonly text: string },
        { readonly bold: string; readonly text: string },
        { readonly bold: string; readonly text: string },
      ];
      readonly note: string;
    };
    readonly right: {
      readonly tag: string;
      readonly title: string;
      readonly lead: string;
      readonly tabs: {
        readonly api: string;
        readonly webhook: string;
        readonly cli: string;
      };
      readonly bullets: readonly [
        { readonly bold: string; readonly text: string },
        { readonly bold: string; readonly text: string },
        { readonly bold: string; readonly text: string },
        { readonly bold: string; readonly text: string },
      ];
      readonly note: string;
    };
  };
  readonly demo: {
    readonly eyebrow: string;
    readonly titleLine1: string;
    readonly titleLine2: string;
    readonly note: string;
    readonly caseSwitchAria: string;
    readonly vendorTab: string;
    readonly bookTab: string;
    readonly statusDone: string;
    readonly statusStep: (step: number) => string;
    readonly replayLabel: string;
    readonly pauseLabel: string;
    readonly continueLabel: string;
    readonly artifactsHeading: string;
    readonly previewButton: string;
    readonly disclaimer: string;
    readonly steps: readonly [
      { readonly title: string; readonly desc: string },
      { readonly title: string; readonly desc: string },
      { readonly title: string; readonly desc: string },
      { readonly title: string; readonly desc: string },
      { readonly title: string; readonly desc: string },
    ];
    readonly vendorCase: {
      readonly prompt: string;
      readonly attach: string;
      readonly summary: string;
      readonly artifacts: readonly [
        { readonly name: string; readonly sub: string; readonly key: "vendor-md" },
        { readonly name: string; readonly sub: string; readonly key: "vendor-csv" },
      ];
    };
    readonly bookCase: {
      readonly prompt: string;
      readonly attach: string;
      readonly summary: string;
      readonly artifacts: readonly [
        { readonly name: string; readonly sub: string; readonly key: "book-html" },
        { readonly name: string; readonly sub: string; readonly key: "book-md" },
      ];
    };
    readonly previews: Readonly<
      Record<
        "vendor-md" | "vendor-csv" | "book-html" | "book-md",
        {
          readonly title: string;
          readonly mime: string;
          readonly heading: string;
          readonly body: string;
          readonly footnote?: string;
        }
      >
    >;
    readonly modalClose: string;
    readonly modalFooter: string;
    readonly modalDocLink: string;
    readonly trio: readonly [
      { readonly code: string; readonly scope: string; readonly desc: string },
      { readonly code: string; readonly scope: string; readonly desc: string },
      { readonly code: string; readonly scope: string; readonly desc: string },
    ];
  };
  readonly architecture: {
    readonly eyebrow: string;
    readonly titleLine1: string;
    readonly titleLine2: string;
    readonly note: string;
    readonly linkLabel: string;
    readonly exec: {
      readonly title: string;
      readonly subtitle: string;
      readonly pickerAria: string;
      readonly nativeTab: string;
      readonly ptcTab: string;
      readonly ptcExpBadge: string;
      readonly nativeCode: string;
      readonly nativeTitle: string;
      readonly nativeDesc: string;
      readonly nativePills: readonly [string, string, string];
      readonly ptcCode: string;
      readonly ptcTitle: string;
      readonly ptcDesc: string;
      readonly ptcPills: readonly [string, string, string, string];
    };
    readonly lifecycle: {
      readonly title: string;
      readonly subtitle: string;
      readonly pickerAria: string;
      readonly pauseTab: string;
      readonly killTab: string;
      readonly pauseLead: string;
      readonly pauseDesc: string;
      readonly killLead: string;
      readonly killDesc: string;
      readonly bullet1Bold: string;
      readonly bullet1Text: string;
      readonly bullet2Bold: string;
      readonly bullet2Text: string;
      readonly skillNote: string;
    };
    readonly providers: {
      readonly title: string;
      readonly subtitle: string;
      readonly pickerAria: string;
      readonly routeNotePrefix: string;
      readonly routeNoteSuffix: string;
      readonly runShotAlt: string;
      readonly footerNote: string;
    };
  };
  readonly quickstart: {
    readonly eyebrow: string;
    readonly titleLine1: string;
    readonly titleLine2: string;
    readonly lead: string;
    readonly stepsHeading: string;
    readonly steps: readonly [
      { readonly time: string; readonly title: string; readonly detail: string },
      { readonly time: string; readonly title: string; readonly detail: string },
      { readonly time: string; readonly title: string; readonly detail: string },
      { readonly time: string; readonly title: string; readonly detail: string },
      { readonly time: string; readonly title: string; readonly detail: string },
    ];
    readonly prereqs: readonly [
      { readonly label: string; readonly value: string },
      { readonly label: string; readonly value: string },
      { readonly label: string; readonly value: string },
    ];
    readonly terminalHeader: string;
    readonly terminalCode: string;
    readonly ctaReadme: string;
    readonly ctaApi: string;
    readonly ctaManual: string;
    readonly maturityLead: string;
    readonly maturityBody: string;
    readonly statusLink: string;
    readonly readinessLink: string;
  };
  readonly closing: {
    readonly eyebrow: string;
    readonly title: string;
    readonly subtitle: string;
    readonly ctaGithub: string;
    readonly ctaDemo: string;
    readonly contribute: string;
    readonly issues: string;
    readonly discussions: string;
    readonly security: string;
  };
  readonly footer: {
    readonly tagline: string;
    readonly navAria: string;
    readonly demo: string;
    readonly docs: string;
    readonly api: string;
    readonly changelog: string;
    readonly github: string;
    readonly issues: string;
    readonly license: string;
    readonly privacy: string;
    readonly terms: string;
  };
}

export const LANDING_COPY: Readonly<Record<LandingLocale, LandingCopy>> = {
  "zh-CN": {
    skipToMain: "跳转到主要内容",
    homeAria: "Hoox 首页",
    mainNavAria: "首页导航",
    mobileMenuLabel: "菜单",
    versionTitle: "当前版本 v0.1.2（0.x 开发期），点击查看变更记录",
    langSwitchLabel: "EN",
    langSwitchAria: "Switch to English homepage",
    langSwitchHref: "/en/",
    langSwitchHrefLang: "en",
    nav: {
      why: "为什么选 Hoox",
      platform: "后台能力",
      delivery: "两种交付",
      demo: "任务演示",
      architecture: "执行架构",
      quickstart: "10 分钟上手",
      liveDemo: "在线 Demo",
      liveDemoTitle: "开放邮箱注册 · 暂不提供访客账号 · 0.x 演示环境",
      github: "GitHub",
    },
    hero: {
      eyebrow: "Apache-2.0 开源 · TypeScript · 自托管 Agent 平台",
      titleLine1: "10 分钟交付",
      titleLine2: "你的 Agent。",
      leadPrefix: "面向",
      leadAudience: "公司开发者",
      leadMiddle: "的开源云端 Agent 平台。启动服务、接入模型、在管理后台配置并发布 Agent，直接通过",
      leadWhiteLabel: "自带白标用户端",
      leadOr: "或",
      leadApi: "公开 API / SDK / 嵌入组件",
      leadSuffix: "交给你的客户，在隔离云端沙箱中完成文件与代码任务。",
      ctaPrimary: "10 分钟快速上手",
      ctaGithub: "在 GitHub 查看",
      ctaDemo: "看 60 秒演示",
      demoHintPrefix: "想先逛在线环境？",
      demoHintLink: "打开在线 Demo 工作台（需邮箱注册 · 无访客账号）",
      facts: [
        "标准 Apache-2.0（可商用 / 白标）",
        "PostgreSQL RLS 多租户",
        "E2B / CubeSandbox / 腾讯云 AGS",
        "当前 v0.1.2（0.x）",
      ],
      stageLabel: "产品与集成预览",
      tabs: {
        admin: "管理后台",
        embed: "嵌入网站",
        sdk: "API / SDK",
      },
      stagePaths: {
        admin: "/admin/agent-definitions · v0.1.2 实机界面",
        embed: "@hoox/chat-ui · browser",
        sdk: "@hoox/sdk · server.ts",
      },
      adminScreenshotAlt:
        "Hoox v0.1.2 管理后台 Agent 详情页真实截图：展示已发布版本、评测参考、已装配工具与 Skill，以及自带用户端和公开 API 双端交付状态",
      adminFooterLead: "构建 → 评测 → 发布",
      adminFooterBody: "，一条后台链路覆盖用户端与 API 交付",
      adminFooterBadge: "v0.1.2 真实后台截图",
      embedReactTab: "React · ChatWidget",
      embedVanillaTab: "原生 JS · mount()",
      embedFootnoteLeft: "支持 SSE 自动续连、安全 Markdown 净化与已发布 Artifact 展示",
      embedFootnoteRight: "注：包尚未发布 npm，当前经仓库构建引入",
      embedFooterSource: "docs/reference/chat-embed.md · examples/chat-embed",
      embedFooterRight: "浏览器不持有 API Key",
      sdkHeader: "server.ts · Node 20+（零运行时依赖）",
      sdkFootnoteLeft: "按 Attempt + sequence 去重，断线按 Last-Event-ID 指数退避续连",
      sdkFootnoteRight: "注：当前经仓库源码构建 / pnpm pack 引入",
      sdkFooterSource: "docs/reference/sdk-typescript.md · examples/sdk-node",
      sdkFooterRight: "OpenAPI v1 契约驱动",
      copyLabel: "复制代码",
      copiedLabel: "已复制",
      copyFallbackLabel: "请手动复制",
      pillars: [
        { title: "后台构建与评测", desc: "指令 / MCP / Skill · Playground · 独立评测集" },
        { title: "双端交付客户", desc: "白标用户端 /app，或 API v1 / SDK / 嵌入组件" },
        { title: "隔离云端沙箱", desc: "读文件、跑代码，交付可预览下载的 Artifact" },
        { title: "可恢复与多租户", desc: "Run / Attempt 租约幂等 · PostgreSQL RLS" },
      ],
    },
    why: {
      eyebrow: "01 / 为什么选 HOOX",
      titleLine1: "不是又一个 Prompt 包装器，",
      titleLine2: "是能交付给客户的开源底座。",
      note: "相比限制多租户商用的修改版许可证、或把白标与控制面拆进企业版的双许可方案，Hoox 把公司开发者真正关心的 4 件事直接放进标准开源仓库。",
      linkLabel: "查看 Apache-2.0 许可证",
      items: [
        {
          ref: "LICENSE · PostgreSQL RLS",
          title: "标准 Apache-2.0，自带多租户与白标",
          desc: "采用无附加条款的标准 Apache-2.0 许可证，不限制多租户商用与界面品牌定制。源码内置 PostgreSQL 行级安全（RLS）隔离与后台白标品牌设置（自定义产品名、Logo、主色与页脚，仅保留不可关闭的控制台与源码开源署名）。",
        },
        {
          ref: "/app + /v1 + @hoox/chat-ui",
          title: "后台构建 → 双端交付的完整闭环",
          desc: "一套后台同时承接两种交付：给客户提供开箱即用的白标用户端（单 Agent 绑定、自定义 OIDC、5 项功能开关），或通过公开 API v1、Hoox-End-User 映射、客户端工具、无依赖 TS SDK、嵌入组件、Webhook 与 YAML / CLI 接入自有产品。",
        },
        {
          ref: "Workspace · Resource · Artifact",
          title: "隔离云端沙箱 + 三类文件分离",
          desc: "每个 Thread 拥有独立云端沙箱（E2B / CubeSandbox / 腾讯云 AGS，后台可切换）与版本化工作区，不占用用户本地电脑。临时工作文件（Workspace）、跨任务资料（Resource）与最终交付物（Artifact）严格分离。",
        },
        {
          ref: "Run/Attempt · Eval · QuickJS PTC",
          title: "故障可恢复 + 独立评测集 + 双模式编排",
          desc: "Run 与 ExecutionAttempt 分层配合数据库租约、幂等键与副作用凭证，进程中断可恢复，提交结果未知时不盲目重放。配套独立评测集（规则断言 + 真实对话导入 + 评审模型打分），并支持原生与 QuickJS WASM 程序化工具编排（实验）。",
        },
      ],
      footnoteLead: "诚实边界：",
      footnoteBody:
        "Hoox 目前为 v0.1.2（0.x 早期开发阶段），尚未完成真实外部基础设施的容量与完整灾备验收，适合技术团队评估、自托管试点与二次开发。",
      statusLink: "阅读项目状态",
    },
    platform: {
      eyebrow: "02 / 管理后台",
      titleLine1: "从配置、评测到发布，",
      titleLine2: "全在后台完成。",
      note: "把 Agent 当作可版本化、可回归验证的工程资产来管理。点击左侧步骤切换对应的真实后台截图。",
      linkLabel: "查看能力参考",
      badgeRealShot: "v0.1.2 实机截图",
      steps: [
        {
          key: "config",
          route: "/admin/agent-definitions/agent_work_assistant",
          title: "指令、Harness 与不可变版本",
          desc: "编辑 Operator 指令、Harness prompt、模型绑定与沙箱空闲策略，支持 Playground 草稿试跑与 Mock。每次正式 Run 固定 Revision 快照，发新版不中断在途任务；已撤销 Agent 支持单独恢复。",
          image: "/landing/admin-agent-detail.webp",
          imageAlt:
            "Hoox 管理后台 Agent 详情页真实截图，显示版本快照、草稿差异提示、运行指标与交付状态",
          caption: "Agent 详情页：概览、配置、工具与 Skill、版本发布、评测与双端交付状态集中管理",
        },
        {
          key: "tools",
          route: "/admin/external-tools",
          title: "远程 MCP 工具与 Skill 发布",
          desc: "在后台注册、探测、发布和撤销远程 MCP（Streamable HTTP）工具批次，凭据加密保存、不进模型上下文；开发者可在获授权命名空间自助发布 Skill（Skills 不扩张工具或权限）。",
          note: "注：HTTP 工具在后台当前仅支持导入预览。",
          image: "/landing/admin-external-tools.webp",
          imageAlt: "Hoox 管理后台外部工具页真实截图，展示 MCP 草稿列表、凭据状态与已发布工具批次",
          caption: "外部工具管理：MCP 草稿注册探测、固定版本发布批次与 HTTP 工具预览入口",
        },
        {
          key: "eval",
          route: "/admin/evaluations/suite_work_core",
          title: "独立评测集与版本矩阵",
          desc: "评测集独立于单个 Agent，可跨 Agent 共用。支持规则断言、真实 Thread 导入（含受保护附件副本与审计）与评审模型打分，最多 6 批次矩阵对比，下降超过 0.15 自动标为退步。",
          note: "评测结果仅作发布参考，不阻断发布或恢复。",
          image: "/landing/admin-eval-matrix.webp",
          imageAlt:
            "Hoox 管理后台评测结果矩阵真实截图，展示第 3 版已发布基线与第 4 版草稿的通过率、延迟和 Token 对比",
          caption: "独立评测集矩阵：支持多版本对比、评审模型打分与 Token / 缓存命中统计",
        },
        {
          key: "userapp",
          route: "/admin/user-app?tab=basic",
          title: "用户端绑定、登录方式与品牌外观",
          desc: "在「上线与运行 → 用户端」一键开关自带用户端（/app）、绑定唯一已发布 Agent、配置自定义 OIDC、逐项开关 5 项用户端功能，并定制产品名、Logo、主色与页脚链接。",
          image: "/landing/admin-user-app.webp",
          imageAlt:
            "Hoox 管理后台用户端设置页真实截图，展示自带用户端开关、单 Agent 绑定与改绑影响说明",
          caption: "用户端交付管理：单 Agent 绑定（老对话平滑跟随）、账号方式、功能开关与品牌外观",
        },
      ],
    },
    delivery: {
      eyebrow: "03 / 交付方式",
      titleLine1: "两种交付方式，",
      titleLine2: "任选其一或同时启用。",
      note: "想省去前端开发，直接开启白标用户端；要把多个 Agent 融入现有产品或工作流，通过公开 API v1 与组件接入。",
      left: {
        tag: "开箱即用 · /app",
        title: "自带白标用户端",
        lead: "绑定一个已发布 Agent，套上你的产品名、Logo 与主色，直接把链接交给客户或内部团队使用。",
        swatchLabel: "试切主色（自动算 4.5:1 前景）",
        productSample: "你的产品工作台",
        ctaSample: "新建会话",
        fgLightText: "白字前景",
        fgDarkText: "黑字前景（自动对比度）",
        togglesLabel: "后台 5 项功能开关（点击体验，关闭后保留历史数据）：",
        toggles: ["团队", "个性化", "云盘", "定时任务", "技能中心"],
        bullets: [
          {
            bold: "单 Agent 绑定",
            text: "：用户端绑定 1 个已发布 Agent，改绑后老对话平滑由新 Agent 承接，不向终端用户暴露切换噪音。",
          },
          {
            bold: "登录与身份",
            text: "：内嵌 Better Auth 邮箱密码登录，支持配置自定义 OIDC / OAuth 2.0 身份源；后台与用户端会话相互隔离。",
          },
          {
            bold: "白标品牌",
            text: "：支持产品名、PNG/JPEG/WebP Logo（≤ 48 KiB）、主色、最多 5 条 HTTPS/mailto 页脚链接与隐藏交付物面板。",
          },
          {
            bold: "团队协作（v0.1.2）",
            text: "：支持 7 天有效邀请链接与邮件邀请（需配 SMTP），后台可设创建白名单、每人团队数与人数上限；个人对话可派生独立团队分支（文本快照，分支生成后各自推进，不双向同步）。",
          },
        ],
        note: "注：白标仅修改产品外观，按约定保留不可关闭的控制台与 HTML 源码开源署名。如需向用户同时提供多个不同 Agent，请使用右侧公开 API。",
      },
      right: {
        tag: "代码集成 · API / SDK / Widget / CLI",
        title: "嵌入自有产品",
        lead: "将任意已发布 Agent 接入你的 Web 应用、SaaS 后端或 CI 流水线，按业务自己的用户体系完成隔离。",
        tabs: {
          api: "API v1",
          webhook: "Webhook 验签",
          cli: "YAML / CLI",
        },
        bullets: [
          {
            bold: "公开 API v1 & OpenAPI",
            text: "：按作用域授权 API Key，支持文件上传（≤ 16 MiB）、Artifact 预览/下载/原始内容读取（≤ 24 MiB）与用户反馈（up/down）。",
          },
          {
            bold: "终端用户映射",
            text: "：请求头 Hoox-End-User 首次声明即原子创建独立个人空间，受 PostgreSQL RLS 严格隔离。",
          },
          {
            bold: "客户端工具 & 嵌入组件",
            text: "：SDK 支持 requires_action 回调宿主函数；@hoox/chat-ui 导出 React ChatWidget 与框架无关 mount()。",
          },
          {
            bold: "签名 Webhook & CLI",
            text: "：Outbox 事务投递 6 类 Run/Artifact 事件（指数退避最多 12 次），@hoox/sdk/verify 验签；hoox CLI 使用 hoox_at_ 访问令牌。",
          },
        ],
        note: "注：Webhook 列表当前展示订阅状态与停用原因，暂不含逐次投递历史页。@hoox/sdk / @hoox/chat-ui / @hoox/cli 尚未发布 npm，当前经仓库源码构建使用。",
      },
    },
    demo: {
      eyebrow: "04 / 沙箱交付演示",
      titleLine1: "在隔离沙箱里处理文件，",
      titleLine2: "交付可预览、可下载的结果。",
      note: "不只输出一段聊天文本。Agent 在独立云端沙箱中读附件、执行脚本，再把最终成果作为受控 Artifact 发布到对话中（点击右侧预览查看样例）。",
      caseSwitchAria: "选择演示案例",
      vendorTab: "B2B 场景：供应商报价核对",
      bookTab: "公开样例：国富论.epub 导图",
      statusDone: "步骤 5 / 5 · 交付完成",
      statusStep: (step) => `步骤 ${step + 1} / 5 · 执行中`,
      replayLabel: "重播",
      pauseLabel: "暂停",
      continueLabel: "继续",
      artifactsHeading: "已发布交付物（Artifact）",
      previewButton: "预览",
      disclaimer:
        "流程与样例为静态演示内容，不读取真实用户任务。工作台与 API 均支持后续追问并在同一 Workspace 上继续修改。",
      steps: [
        {
          title: "领取 Run 并固定 Agent 快照",
          desc: "原子写入 queued Run、幂等键与已发布版本快照",
        },
        {
          title: "物化隔离云端沙箱与附件",
          desc: "将上传的 ResourceVersion 安全挂载至 Thread 私有 /workspace",
        },
        {
          title: "在沙箱内解析数据与核验口径",
          desc: "经 Tool Router 执行受控文件读取与脚本计算，宿主机零暴露",
        },
        {
          title: "生成 Workspace Revision 快照",
          desc: "以内容寻址保存变更文件，供后续追问或沙箱重建复用",
        },
        {
          title: "发布最终交付物（Artifact）",
          desc: "绑定已验证 ResourceVersion，提供安全预览与短时效下载交付",
        },
      ],
      vendorCase: {
        prompt: "对比三家云存储供应商的 Q4 报价与 SLA 条款，整理成决策备忘录和 Markdown 对比表。",
        attach: "q4-vendor-quotes.csv · 186 KB",
        summary:
          "已完成 3 家供应商单价、流量费、最低承诺与 SLA 赔付条款核对，并标注 2 处需法务复核的违约金上限差异。",
        artifacts: [
          {
            name: "vendor-comparison-q4.md",
            sub: "text/markdown · 样例预览可用",
            key: "vendor-md",
          },
          { name: "decision-memo-q4.csv", sub: "text/csv · 结构化评分表", key: "vendor-csv" },
        ],
      },
      bookCase: {
        prompt: "帮我整理一份思维导图",
        attach: "国富论.epub · 1.2 MB",
        summary:
          "已解析电子书目录与五篇核心论点，在隔离沙箱内生成可预览的思维导图 HTML 与结构化 Markdown 提纲（仓库既有公开样例）。",
        artifacts: [
          { name: "国富论-思维导图.html", sub: "text/html · 样例结构预览", key: "book-html" },
          { name: "国富论-思维导图.md", sub: "text/markdown · 分章提纲预览", key: "book-md" },
        ],
      },
      previews: {
        "vendor-md": {
          title: "vendor-comparison-q4.md",
          mime: "text/markdown",
          heading: "Q4 对象存储供应商对比摘要（静态样例）",
          body: `| 维度 | 方案 A | 方案 B | 方案 C |
| :--- | :--- | :--- | :--- |
| 标准存储单价 | ¥0.098 / GB·月 | ¥0.105 / GB·月 | ¥0.092 / GB·月 |
| 公网下行费用 | ¥0.42 / GB | ¥0.38 / GB | ¥0.45 / GB |
| 最低年承诺 | 50 TB | 无 | 100 TB |
| SLA 赔付上限 | 月费 25% | 月费 30% | 月费 15%（建议复核） |`,
          footnote:
            "建议：若当前用量未达 100 TB 承诺阈值，优先与方案 B 谈判存储阶梯价，并复核违约金与数据迁出窗口条款。",
        },
        "vendor-csv": {
          title: "decision-memo-q4.csv",
          mime: "text/csv",
          heading: "结构化评分明细（静态样例）",
          body: `vendor,storage_cny_gb,egress_cny_gb,min_commit_tb,sla_credit_cap,legal_flag
Plan_A,0.098,0.42,50,0.25,ok
Plan_B,0.105,0.38,0,0.30,ok
Plan_C,0.092,0.45,100,0.15,review_sla_cap`,
        },
        "book-html": {
          title: "国富论-思维导图.html",
          mime: "text/html",
          heading: "国富论 · 核心结构导图（节选示意）",
          body: `国富论（An Inquiry into the Nature and Causes of the Wealth of Nations）
├─ 第一篇：劳动生产力增进的原因（分工、货币、价格、工资、利润、地租）
├─ 第二篇：资财的性质、积累和用途（固定资本 vs 流动资本）
├─ 第三篇：不同国家财富的不同发展路径
├─ 第四篇：政治经济学体系（重商主义与重农主义评析）
└─ 第五篇：君主或国家的收入（国防、司法、公共工程与税制）`,
        },
        "book-md": {
          title: "国富论-思维导图.md",
          mime: "text/markdown",
          heading: "国富论-思维导图.md（节选示意）",
          body: `# 国富论核心提纲
## 第一篇 劳动分工与分配
- 分工提升熟练度、节省转换时间并催生机械改进
- 分工受市场范围限制
- 自然价格与市场价格的调节机制`,
        },
      },
      modalClose: "关闭",
      modalFooter: "静态展示样例 · 真实工作台支持文件预览与短时效下载",
      modalDocLink: "文件预览说明",
      trio: [
        {
          code: "Workspace Revision",
          scope: "归属 Thread",
          desc: "Thread 私有工作区的不可变快照。仅持有租约的 Run 可推进 head；沙箱销毁重建后可据此恢复文件。",
        },
        {
          code: "ResourceVersion",
          scope: "归属 Tenant",
          desc: "可跨 Thread 发现与引用的不可变资料版本。用户上传与 Agent 交付都会形成稳定版本，云盘可随时回找。",
        },
        {
          code: "Artifact",
          scope: "归属 Run",
          desc: "Agent 主动交付给用户的最终成果，与沙箱临时文件分离；经公开 API 提供安全预览与短时效下载 URL。",
        },
      ],
    },
    architecture: {
      eyebrow: "05 / 执行与可靠性",
      titleLine1: "放进真实业务之前，",
      titleLine2: "先看清执行与恢复边界。",
      note: "把工具调用模式、沙箱生命周期、故障恢复与供应商路由做成显式契约，而不是黑盒循环。",
      linkLabel: "阅读全部架构文档",
      exec: {
        title: "双模式工具调用",
        subtitle: "按模型能力与任务复杂度在后台切换，Run 启动快照时固定，不跨模式复用 Session。",
        pickerAria: "工具调用模式演示",
        nativeTab: "原生工具调用 · 默认",
        ptcTab: "程序化编排",
        ptcExpBadge: "PTC · 实验",
        nativeCode: `// native（正常模式 · 默认）
01  模型请求  →  read({ path: "brief.md" })
02  工具回执  ←  返回资料内容（进入模型上下文）

03  模型请求  →  read({ path: "quotes.csv" })
04  工具回执  ←  返回报价明细（进入模型上下文）

05  模型继续  →  汇总判断并生成交付文件`,
        nativeTitle: "每一步由模型直接决策",
        nativeDesc:
          "模型读取工具回执，再决定下一步。向模型公开当前启用的工具 Schema，适合需要逐步观察中间内容或依赖工具返回图片推理的场景，兼容性最稳妥。",
        nativePills: ["默认推荐", "支持 enabledTools 启用名单", "统一 Tool Router 边界"],
        ptcCode: `// ptc（实验模式 · QuickJS WASM 隔离执行）
const brief = await tools.read({ path: "brief.md" });
const quotes = await tools.read({ path: "quotes.csv" });

// 中间数据在程序内过滤，仅日志与 return 返回模型
const summary = summarizeRows(quotes);
return { briefTitle: brief.title, summary };`,
        ptcTitle: "连续工具调用在 WASM 沙箱内编排",
        ptcDesc:
          "每次执行启动全新 QuickJS WASM 上下文，无宿主 process / require / 文件或网络权限。当前内部工具串行执行，收益因模型与任务而异。",
        ptcPills: ["30s 超时", "32 MiB guest heap", "64 次串行调用", "64 KiB 输出上限"],
      },
      lifecycle: {
        title: "中断可恢复与空闲策略",
        subtitle: "Run 业务意图与 ExecutionAttempt 执行尝试分层。",
        pickerAria: "沙箱空闲策略演示",
        pauseTab: "暂停复用",
        killTab: "任务后销毁",
        pauseLead: "pause（暂停复用）：",
        pauseDesc:
          "任务收口并保存 Workspace Revision 后暂停沙箱实例，下次追问恢复实例继续工作。实际暂停与保留能力取决于所选供应商策略。",
        killLead: "kill（任务后销毁）：",
        killDesc:
          "任务完成后释放沙箱实例，已提交的对话历史与 Workspace Revision 独立保留；下次输入时新建实例并从版本快照接续。",
        bullet1Bold: "租约与幂等键",
        bullet1Text: "：基础设施故障仅标记 Attempt 为 recovery_required，不伪造业务失败。",
        bullet2Bold: "不盲目重放",
        bullet2Text:
          "：事务提交结果未知时返回 TRANSACTION_OUTCOME_UNKNOWN（retryable: false），SDK 与 CLI 遵守该语义。",
        skillNote: "多 Agent 与团队记忆：支持共享工作区协作与可选 Mem0 长期记忆，按空间隔离。",
      },
      providers: {
        title: "无厂商锁定与运行轨迹",
        subtitle: "后台切换模型与沙箱供应商，无需修改代码。",
        pickerAria: "沙箱供应商接入演示",
        routeNotePrefix: "接入示意：",
        routeNoteSuffix: "新建的沙箱采用当前配置；已有沙箱继续使用原来的供应商，不会自动切换。",
        runShotAlt:
          "Hoox 管理后台运行记录详情真实截图：展示端到端耗时、模型与工具调用次数、总输入与缓存命中率账本及执行轨迹",
        footerNote:
          "模型：任意 OpenAI 兼容端点 · 记忆：Mem0 可选接入 · 导出：Worker 可选 OTLP/HTTP OpenTelemetry（默认关闭）；正文访问需显式权限并审计。",
      },
    },
    quickstart: {
      eyebrow: "06 / 10 分钟快速上手",
      titleLine1: "5 步跑通完整交付链路，",
      titleLine2: "在你的基础设施上直接运行。",
      lead: "无需手动建 8 个数据库角色。corepack pnpm quickstart 会按仓库路径创建隔离的 PostgreSQL 17.12、MinIO 与随机本地凭据，一次性拉起全部服务。",
      stepsHeading: "从启动到交付的 5 个步骤",
      steps: [
        {
          time: "约 2–4 分钟",
          title: "1. 启动",
          detail:
            "克隆仓库、安装锁定依赖并运行 corepack pnpm quickstart（CI 实测冷容器一键启动约 2 分钟）。",
        },
        {
          time: "约 1–2 分钟",
          title: "2. 配模型",
          detail:
            "打开 http://127.0.0.1:4174/admin/ 创建本机管理员（回环免安装令牌），配置 OpenAI 兼容模型与 API Key。",
        },
        {
          time: "约 1 分钟",
          title: "3. 建 Agent",
          detail:
            "在「Agent 管理」导入 examples/agents/general-work-assistant.yaml，或新建配置指令、MCP 与 Skill。",
        },
        {
          time: "约 30 秒",
          title: "4. 发布",
          detail: "点击发布生成不可变 Revision 快照，在「用户端」绑定该 Agent 或创建公开 API Key。",
        },
        {
          time: "约 1 分钟",
          title: "5. 打开用户端或调 API",
          detail:
            "访问 http://127.0.0.1:4173/app 直接对话，或用 curl / @hoox/sdk 携带 Hoox-End-User 发起调用。",
        },
      ],
      prereqs: [
        {
          label: "运行前提",
          value:
            "Git、Node.js 24.18.0、Corepack / pnpm 10.15.1、Docker Compose v2（端口冲突时不杀进程）",
        },
        {
          label: "耗时说明",
          value:
            "已备好 Node 24 与 Docker 时全程约 5–10 分钟；首次慢网拉取依赖与 PostgreSQL / MinIO 镜像可能需 10–30 分钟",
        },
        {
          label: "沙箱与清理",
          value:
            "无 Sandbox 账号可先跑通文本对话；文件生成与交付需配 E2B / CubeSandbox / 腾讯云 AGS。安全清理执行 corepack pnpm quickstart:clean",
        },
      ],
      terminalHeader: "bash · quickstart（步骤 1）",
      terminalCode: `# 1. 克隆仓库并安装锁定依赖
git clone https://github.com/hooxing/hoox.git
cd hoox
corepack pnpm install --frozen-lockfile

# 2. 启动隔离的 PostgreSQL 17、MinIO 与全部服务
corepack pnpm quickstart`,
      ctaReadme: "查看快速开始（README）",
      ctaApi: "公开 API v1 参考",
      ctaManual: "手动开发装配",
      maturityLead: "当前阶段：v0.1.2（0.x 早期开发阶段）",
      maturityBody:
        " — 开发环境与自动化工程门禁已覆盖大量核心边界，但真实外部基础设施、身份系统、容量与完整灾难恢复尚未全部验收；公共接口与数据库 Schema 仍可能调整，请勿视为可无条件直接上线的完整产品。在线 Demo 不替代生产验收。",
      statusLink: "项目状态",
      readinessLink: "生产就绪说明",
    },
    closing: {
      eyebrow: "OPEN SOURCE · APACHE-2.0",
      title: "看代码，自己掌控。",
      subtitle: "标准 Apache-2.0 开源，完整架构约束与测试门禁都在仓库中公开可查。",
      ctaGithub: "在 GitHub 查看源码",
      ctaDemo: "打开在线 Demo（需邮箱注册）",
      contribute: "参与贡献",
      issues: "问题与建议",
      discussions: "讨论区",
      security: "安全反馈",
    },
    footer: {
      tagline: "开源、可自托管的云端 Agent 平台 · Apache-2.0",
      navAria: "页脚导航",
      demo: "在线 Demo",
      docs: "文档",
      api: "API v1",
      changelog: "变更记录",
      github: "GitHub",
      issues: "Issue",
      license: "Apache-2.0",
      privacy: "隐私",
      terms: "条款",
    },
  },
  en: {
    skipToMain: "Skip to main content",
    homeAria: "Hoox Home",
    mainNavAria: "Primary navigation",
    mobileMenuLabel: "Menu",
    versionTitle: "Current release v0.1.2 (0.x development phase), view changelog",
    langSwitchLabel: "中文",
    langSwitchAria: "切换到简体中文首页",
    langSwitchHref: "/",
    langSwitchHrefLang: "zh-CN",
    nav: {
      why: "Why Hoox",
      platform: "Admin Console",
      delivery: "Delivery",
      demo: "Sandbox Demo",
      architecture: "Architecture",
      quickstart: "10-Min Start",
      liveDemo: "Live Demo",
      liveDemoTitle: "Email sign-up required · No guest account · 0.x demo instance",
      github: "GitHub",
    },
    hero: {
      eyebrow: "Apache-2.0 Open Source · TypeScript · Self-Hosted Agent Platform",
      titleLine1: "Ship your Agent",
      titleLine2: "in 10 minutes.",
      leadPrefix: "An open-source cloud Agent platform built for ",
      leadAudience: "company developers",
      leadMiddle:
        ". Boot the stack, connect a model, configure and publish in the admin console, then deliver to customers via a ",
      leadWhiteLabel: "white-label web app",
      leadOr: " or ",
      leadApi: "Public API / SDK / embeddable chat widget",
      leadSuffix: " — with isolated cloud sandboxes for real file and code work.",
      ctaPrimary: "10-Min Quick Start",
      ctaGithub: "View on GitHub",
      ctaDemo: "60s Interactive Demo",
      demoHintPrefix: "Prefer browsing a hosted demo?",
      demoHintLink: "Open Live Demo Workbench (email sign-up required)",
      facts: [
        "Standard Apache-2.0 (commercial & white-label)",
        "PostgreSQL RLS Multi-Tenancy",
        "E2B / CubeSandbox / Tencent AGS",
        "v0.1.2 (0.x development)",
      ],
      stageLabel: "Product and integration preview",
      tabs: {
        admin: "Admin Console",
        embed: "Embed Widget",
        sdk: "API / SDK",
      },
      stagePaths: {
        admin: "/admin/agent-definitions · live v0.1.2 UI",
        embed: "@hoox/chat-ui · browser",
        sdk: "@hoox/sdk · server.ts",
      },
      adminScreenshotAlt:
        "Real screenshot of the Hoox v0.1.2 Admin Console agent detail page showing published revision, evaluation reference, tools and Skills, plus dual delivery status for the built-in web app and Public API",
      adminFooterLead: "Build → Evaluate → Publish",
      adminFooterBody: " in one console for both web app and API delivery",
      adminFooterBadge: "Real v0.1.2 screenshot",
      embedReactTab: "React · ChatWidget",
      embedVanillaTab: "Vanilla JS · mount()",
      embedFootnoteLeft: "Auto-resuming SSE, sanitized Markdown, and published Artifact rendering",
      embedFootnoteRight: "Note: not on npm yet; build from source",
      embedFooterSource: "docs/reference/chat-embed.md · examples/chat-embed",
      embedFooterRight: "Zero API keys in browser",
      sdkHeader: "server.ts · Node 20+ (zero runtime deps)",
      sdkFootnoteLeft: "Attempt + sequence deduplication and Last-Event-ID exponential resume",
      sdkFootnoteRight: "Note: build from source or pnpm pack",
      sdkFooterSource: "docs/reference/sdk-typescript.md · examples/sdk-node",
      sdkFooterRight: "OpenAPI v1 contract",
      copyLabel: "Copy code",
      copiedLabel: "Copied",
      copyFallbackLabel: "Copy manually",
      pillars: [
        {
          title: "Build & Evaluate",
          desc: "Instructions / MCP / Skills · Playground · Eval suites",
        },
        { title: "Dual Delivery", desc: "White-label /app, or Public API v1 / SDK / Widget" },
        { title: "Cloud Sandboxes", desc: "Read files, run code, publish downloadable Artifacts" },
        { title: "Recoverable & RLS", desc: "Run / Attempt leases & idempotency · PostgreSQL RLS" },
      ],
    },
    why: {
      eyebrow: "01 / WHY HOOX",
      titleLine1: "Not another prompt wrapper.",
      titleLine2: "An open-source runtime built to ship.",
      note: "Instead of modified licenses that restrict multi-tenant SaaS white-labeling or gating control planes behind enterprise tiers, Hoox ships four core capabilities in a standard open-source repo.",
      linkLabel: "Read Apache-2.0 License",
      items: [
        {
          ref: "LICENSE · PostgreSQL RLS",
          title: "Unmodified Apache-2.0, RLS multi-tenancy & white-label",
          desc: "Licensed under standard Apache-2.0 with no extra commercial or white-label clauses. Includes PostgreSQL row-level security (RLS) isolation and admin branding controls (custom product name, logo, primary color, and footer links, keeping non-removable console/source attribution).",
        },
        {
          ref: "/app + /v1 + @hoox/chat-ui",
          title: "Admin console → dual customer delivery",
          desc: "Ship one control plane through two channels: a ready-to-use white-label web app (single-Agent binding, custom OIDC, 5 feature switches) or your own product via Public API v1, Hoox-End-User mapping, client tools, zero-dep TS SDK, embeddable chat UI, Webhooks, and YAML / CLI.",
        },
        {
          ref: "Workspace · Resource · Artifact",
          title: "Isolated cloud sandboxes + clean file separation",
          desc: "Each Thread gets an isolated cloud sandbox (E2B / CubeSandbox / Tencent AGS, switchable in admin) and versioned workspace without touching end-user machines. Scratch Workspace files, reusable Resources, and final Artifacts stay strictly separated.",
        },
        {
          ref: "Run/Attempt · Eval · QuickJS PTC",
          title: "Recoverable runs + independent eval suites",
          desc: "Layered Run and ExecutionAttempt state with DB leases, idempotency keys, and side-effect tokens lets crashed runs recover without blind replays. Pair with standalone evaluation suites (rules, real Thread import, LLM judge) and native or experimental QuickJS WASM PTC.",
        },
      ],
      footnoteLead: "Honest scope:",
      footnoteBody:
        " Hoox is currently at v0.1.2 (0.x development stage). Real external-infrastructure capacity, identity, and disaster-recovery sign-offs are not yet complete — built for engineering evaluation, self-hosted pilots, and customization.",
      statusLink: "View project status",
    },
    platform: {
      eyebrow: "02 / ADMIN CONSOLE",
      titleLine1: "Configure, evaluate, and publish",
      titleLine2: "from one control plane.",
      note: "Manage Agents like versioned, testable software assets. Click any step on the left to inspect the live v0.1.2 Admin Console screenshot.",
      linkLabel: "Browse reference docs",
      badgeRealShot: "Real v0.1.2 UI",
      steps: [
        {
          key: "config",
          route: "/admin/agent-definitions/agent_work_assistant",
          title: "Instructions, harness & immutable revisions",
          desc: "Edit operator instructions, harness prompt, model binding, and sandbox idle policy, then test drafts in Playground with tool mocks. Each Run pins an immutable Revision snapshot; revoked Agents can be explicitly restored.",
          image: "/landing/admin-agent-detail.webp",
          imageAlt:
            "Real screenshot of the Hoox Admin Console agent overview with published revision, draft banner, metrics, and delivery cards",
          caption:
            "Agent detail view: revisions, draft diff notice, run metrics, and dual delivery status (Admin UI currently ships in Chinese)",
        },
        {
          key: "tools",
          route: "/admin/external-tools",
          title: "Remote MCP tools & Skill publishing",
          desc: "Register, probe, publish, and revoke remote MCP (Streamable HTTP) tool batches in admin; credentials stay encrypted outside model context. Developers can self-publish Skills in authorized namespaces (Skills never expand tool permissions).",
          note: "Note: HTTP external tools currently support import preview only in admin.",
          image: "/landing/admin-external-tools.webp",
          imageAlt:
            "Real screenshot of Hoox Admin external tools showing MCP drafts, credential status, and published MCP tool batches",
          caption:
            "External tools: MCP drafts, probing, immutable published tool batches, and HTTP tool import preview",
        },
        {
          key: "eval",
          route: "/admin/evaluations/suite_work_core",
          title: "Independent eval suites & version matrix",
          desc: "Suites live independently of a single Agent and can be shared across Agents. Supports rule assertions, real Thread import (with protected attachment copies and audit logs), LLM judge scoring, and up to 6-batch matrix comparisons (> 0.15 score drop flagged as regressed).",
          note: "Eval results inform publishing without blocking release or restore.",
          image: "/landing/admin-eval-matrix.webp",
          imageAlt:
            "Real screenshot of Hoox evaluation suite comparison matrix comparing published baseline v3 against draft v4",
          caption:
            "Evaluation matrix: multi-revision comparison, LLM reviewer rubric, latency, and token/cache accounting",
        },
        {
          key: "userapp",
          route: "/admin/user-app?tab=basic",
          title: "Web app binding, auth & white-label controls",
          desc: "Toggle the built-in web app (/app) on or off, bind one published Agent (existing conversations follow seamlessly on rebind), configure custom OIDC, toggle 5 user-app modules, and customize branding.",
          image: "/landing/admin-user-app.webp",
          imageAlt:
            "Real screenshot of Hoox Admin user-app settings showing enable switch, single-agent binding, and rebind behavior notice",
          caption:
            "Built-in user app management: single-agent binding, identity providers, 5 module switches, and brand settings",
        },
      ],
    },
    delivery: {
      eyebrow: "03 / DELIVERY CHANNELS",
      titleLine1: "Two ways to ship.",
      titleLine2: "Pick one or enable both.",
      note: "Skip building a chat frontend by enabling the white-label web app, or integrate multiple published Agents into your existing SaaS via Public API v1 and components.",
      left: {
        tag: "Turnkey · /app",
        title: "Built-in White-Label Web App",
        lead: "Bind one published Agent, apply your product name, logo, and primary color, and hand the URL directly to customers or teams.",
        swatchLabel: "Try primary color (auto 4.5:1 foreground)",
        productSample: "Your Product Workbench",
        ctaSample: "New Thread",
        fgLightText: "White text",
        fgDarkText: "Dark text (auto contrast)",
        togglesLabel: "5 admin feature switches (click to preview; disabling keeps history):",
        toggles: ["Teams", "Personalization", "Cloud Drive", "Schedules", "Skill Center"],
        bullets: [
          {
            bold: "Single-Agent binding",
            text: ": binds one published Agent to /app; rebinding routes existing threads smoothly without disruptive UI banners.",
          },
          {
            bold: "Identity & SSO",
            text: ": built-in Better Auth email/password plus custom OIDC / OAuth 2.0 providers; admin and user sessions stay isolated.",
          },
          {
            bold: "White-label branding",
            text: ": customize product name, PNG/JPEG/WebP logo (≤ 48 KiB), primary color, up to 5 HTTPS/mailto footer links, and artifact-panel visibility.",
          },
          {
            bold: "Team collaboration (v0.1.2)",
            text: ": 7-day invite links and SMTP email invites, creator allowlist and team/member caps, plus branching personal threads into isolated team threads (text snapshot, no two-way sync).",
          },
        ],
        note: "Note: white-labeling updates visual appearance while keeping non-removable console and HTML source attribution. To expose multiple different Agents simultaneously, use Public API v1 on the right.",
      },
      right: {
        tag: "Programmatic · API / SDK / Widget / CLI",
        title: "Embed into Your Product",
        lead: "Integrate any published Agent into your web app, SaaS backend, or CI pipeline with strict tenant isolation per end user.",
        tabs: {
          api: "API v1",
          webhook: "Webhook Verify",
          cli: "YAML / CLI",
        },
        bullets: [
          {
            bold: "Public API v1 & OpenAPI",
            text: ": scoped API Keys, file uploads (≤ 16 MiB), Artifact preview/download/raw reads (≤ 24 MiB), and end-user feedback (up/down).",
          },
          {
            bold: "End-user mapping",
            text: ": send Hoox-End-User from your backend to atomically provision an isolated personal space enforced by PostgreSQL RLS.",
          },
          {
            bold: "Client tools & chat widget",
            text: ": handle requires_action host callbacks in SDK; embed React ChatWidget or framework-agnostic mount() from @hoox/chat-ui.",
          },
          {
            bold: "Signed Webhooks & CLI",
            text: ": transactional Outbox delivers 6 Run/Artifact events (up to 12 exponential retries) verified via @hoox/sdk/verify; hoox CLI manages YAML with hoox_at_ tokens.",
          },
        ],
        note: "Note: the webhook list shows subscription status and disable reasons without a per-delivery history log yet. @hoox/sdk, @hoox/chat-ui, and @hoox/cli are not on npm yet and are built from this repository.",
      },
    },
    demo: {
      eyebrow: "04 / SANDBOX DELIVERY DEMO",
      titleLine1: "Process files in an isolated sandbox.",
      titleLine2: "Deliver previewable, downloadable outputs.",
      note: "Go beyond plain chat text. Agents read attachments and execute scripts inside an isolated cloud sandbox, then publish controlled Artifacts (click Preview to inspect sample outputs).",
      caseSwitchAria: "Select demo scenario",
      vendorTab: "B2B Scenario: Vendor Quote Audit",
      bookTab: "Public Sample: Wealth of Nations EPUB",
      statusDone: "Step 5 / 5 · Delivered",
      statusStep: (step) => `Step ${step + 1} / 5 · Running`,
      replayLabel: "Replay",
      pauseLabel: "Pause",
      continueLabel: "Resume",
      artifactsHeading: "Published Artifacts",
      previewButton: "Preview",
      disclaimer:
        "Static walkthrough for illustration; no real user data is accessed. Both the web app and Public API support follow-up turns on the same Workspace.",
      steps: [
        {
          title: "Claim Run & pin Agent snapshot",
          desc: "Atomically persists queued Run, Idempotency-Key, and published Revision",
        },
        {
          title: "Materialize cloud sandbox & input",
          desc: "Safely mounts uploaded ResourceVersion into the Thread-private /workspace",
        },
        {
          title: "Parse data & verify terms in sandbox",
          desc: "Runs controlled file reads and scripts via Tool Router — zero host exposure",
        },
        {
          title: "Commit Workspace Revision snapshot",
          desc: "Content-addressed snapshot preserves modified files across rebuilds",
        },
        {
          title: "Publish final Artifacts",
          desc: "Binds verified ResourceVersion with safe preview and short-lived download URLs",
        },
      ],
      vendorCase: {
        prompt:
          "Compare Q4 quotes and SLA terms from three object-storage vendors into a decision memo and Markdown table.",
        attach: "q4-vendor-quotes.csv · 186 KB",
        summary:
          "Verified storage pricing, egress rates, minimum commitments, and SLA credit caps across 3 vendors, flagging 2 clauses for legal review.",
        artifacts: [
          {
            name: "vendor-comparison-q4.md",
            sub: "text/markdown · Static preview",
            key: "vendor-md",
          },
          {
            name: "decision-memo-q4.csv",
            sub: "text/csv · Structured scorecard",
            key: "vendor-csv",
          },
        ],
      },
      bookCase: {
        prompt: "Organize this EPUB into a structured mind map.",
        attach: "国富论.epub · 1.2 MB",
        summary:
          "Parsed the full table of contents and five-book structure inside the sandbox to publish an HTML mind map and Markdown outline (authorized repository sample).",
        artifacts: [
          { name: "国富论-思维导图.html", sub: "text/html · Outline preview", key: "book-html" },
          { name: "国富论-思维导图.md", sub: "text/markdown · Section preview", key: "book-md" },
        ],
      },
      previews: {
        "vendor-md": {
          title: "vendor-comparison-q4.md",
          mime: "text/markdown",
          heading: "Q4 Object-Storage Vendor Summary (Static Sample)",
          body: `| Metric | Plan A | Plan B | Plan C |
| :--- | :--- | :--- | :--- |
| Standard Storage | $0.014 / GB·mo | $0.015 / GB·mo | $0.013 / GB·mo |
| Public Egress | $0.060 / GB | $0.054 / GB | $0.064 / GB |
| Min Annual Commit | 50 TB | None | 100 TB |
| SLA Credit Cap | 25% monthly | 30% monthly | 15% (review) |`,
          footnote:
            "Recommendation: negotiate volume tiers with Plan B below 100 TB and review Plan C's SLA credit cap and egress exit window.",
        },
        "vendor-csv": {
          title: "decision-memo-q4.csv",
          mime: "text/csv",
          heading: "Structured Scorecard (Static Sample)",
          body: `vendor,storage_usd_gb,egress_usd_gb,min_commit_tb,sla_credit_cap,legal_flag
Plan_A,0.014,0.060,50,0.25,ok
Plan_B,0.015,0.054,0,0.30,ok
Plan_C,0.013,0.064,100,0.15,review_sla_cap`,
        },
        "book-html": {
          title: "国富论-思维导图.html",
          mime: "text/html",
          heading: "The Wealth of Nations · Mind Map Excerpt (Static Sample)",
          body: `An Inquiry into the Nature and Causes of the Wealth of Nations
├─ Book I: Causes of Improvement in the Productive Powers of Labour
├─ Book II: Nature, Accumulation, and Employment of Stock
├─ Book III: Different Progress of Opulence in Different Nations
├─ Book IV: Systems of Political Economy
└─ Book V: Revenue of the Sovereign or Commonwealth`,
        },
        "book-md": {
          title: "国富论-思维导图.md",
          mime: "text/markdown",
          heading: "Markdown Outline Excerpt (Static Sample)",
          body: `# The Wealth of Nations — Key Outline
## Book I: Division of Labour & Distribution
- Specialization increases dexterity, saves switching time, and drives tooling
- Division of labour is limited by the extent of the market
- Natural price vs. market price adjustment mechanisms`,
        },
      },
      modalClose: "Close",
      modalFooter:
        "Static preview sample · Real workbench supports file preview and short-lived downloads",
      modalDocLink: "File preview docs",
      trio: [
        {
          code: "Workspace Revision",
          scope: "Thread-scoped",
          desc: "Immutable snapshot of a Thread's private workspace. Only a Run holding the workspace lease advances head; survives sandbox rebuilds.",
        },
        {
          code: "ResourceVersion",
          scope: "Tenant-scoped",
          desc: "Immutable cross-Thread assets created from user uploads and Agent outputs, retrievable anytime from Cloud Drive.",
        },
        {
          code: "Artifact",
          scope: "Run-scoped",
          desc: "Explicit deliverables published by the Agent, separated from scratch files with safe preview and short-lived download URLs.",
        },
      ],
    },
    architecture: {
      eyebrow: "05 / EXECUTION & RELIABILITY",
      titleLine1: "Clear runtime boundaries",
      titleLine2: "before you put it near customer workflows.",
      note: "Tool calling modes, sandbox lifecycle, failure recovery, and provider routing are explicit persistence contracts — not opaque agent loops.",
      linkLabel: "Read architecture docs",
      exec: {
        title: "Dual Tool Calling Modes",
        subtitle:
          "Switch per deployment in admin; pinned on Run start snapshot without sharing sessions across modes.",
        pickerAria: "Tool calling mode demo",
        nativeTab: "Native Tool Calling · Default",
        ptcTab: "Programmatic",
        ptcExpBadge: "PTC · Experimental",
        nativeCode: `// native (standard mode · default)
01  Model request  →  read({ path: "brief.md" })
02  Tool receipt   ←  returns document text to model context

03  Model request  →  read({ path: "quotes.csv" })
04  Tool receipt   ←  returns pricing rows to model context

05  Model resumes  →  synthesizes memo and publishes Artifact`,
        nativeTitle: "Model decides every step directly",
        nativeDesc:
          "Exposes enabled tool schemas directly to the model. Best default when the model needs to inspect intermediate tool outputs or images step by step.",
        nativePills: ["Recommended default", "enabledTools allowlist", "Unified Tool Router"],
        ptcCode: `// ptc (experimental · isolated QuickJS WASM runtime)
const brief = await tools.read({ path: "brief.md" });
const quotes = await tools.read({ path: "quotes.csv" });

// Filter intermediate payloads in guest code; only logs & return reach the model
const summary = summarizeRows(quotes);
return { briefTitle: brief.title, summary };`,
        ptcTitle: "Chain multiple tool calls inside WASM",
        ptcDesc:
          "Each call runs in a fresh QuickJS WASM context with no host process, require, filesystem, or network access. Internal calls run serially; gains depend on model and workload.",
        ptcPills: ["30s timeout", "32 MiB guest heap", "64 serial calls", "64 KiB output cap"],
      },
      lifecycle: {
        title: "Recoverable Runs & Idle Policy",
        subtitle: "Separates business Run intent from ExecutionAttempt leases.",
        pickerAria: "Sandbox idle policy demo",
        pauseTab: "Pause & Resume",
        killTab: "Destroy After Run",
        pauseLead: "pause (pause & resume): ",
        pauseDesc:
          "Commits Workspace Revision and pauses the sandbox instance so follow-up turns resume warm. Actual pause/retention behavior depends on the chosen sandbox provider.",
        killLead: "kill (destroy after run): ",
        killDesc:
          "Releases compute immediately after committing conversation history and Workspace Revision; the next turn provisions a fresh sandbox from the saved snapshot.",
        bullet1Bold: "Leases & idempotency",
        bullet1Text:
          ": infrastructure outages mark the Attempt recovery_required instead of fabricating a business failure.",
        bullet2Bold: "No blind replays",
        bullet2Text:
          ": ambiguous commits return TRANSACTION_OUTCOME_UNKNOWN (retryable: false), honored by both SDK and CLI.",
        skillNote:
          "Multi-agent & memory: shared-workspace delegation and optional Mem0 memory isolated per space.",
      },
      providers: {
        title: "No Vendor Lock-In & Run Traces",
        subtitle: "Switch models and sandbox providers in admin without code changes.",
        pickerAria: "Sandbox provider demo",
        routeNotePrefix: "Routing preview: ",
        routeNoteSuffix:
          "New sandboxes use the active provider; existing sandboxes stay on their original provider without forced migration.",
        runShotAlt:
          "Real screenshot of the Hoox Admin run detail explorer showing end-to-end latency, model and tool call counts, token cache hit rate, and execution timeline",
        footerNote:
          "Models: any OpenAI-compatible endpoint · Memory: optional Mem0 · Telemetry: optional Worker OTLP/HTTP OpenTelemetry export (off by default); reading run content requires explicit permission and audit logging.",
      },
    },
    quickstart: {
      eyebrow: "06 / 10-MINUTE QUICK START",
      titleLine1: "5 steps from clone to customer delivery",
      titleLine2: "on your own infrastructure.",
      lead: "No manual creation of 8 database roles. corepack pnpm quickstart provisions isolated PostgreSQL 17.12, MinIO, and random local credentials scoped to your checkout.",
      stepsHeading: "The 5-step path to ship",
      steps: [
        {
          time: "~2–4 min",
          title: "1. Boot",
          detail:
            "Clone, install frozen dependencies, and run corepack pnpm quickstart (CI Compose E2E boots in ~2 min).",
        },
        {
          time: "~1–2 min",
          title: "2. Connect a Model",
          detail:
            "Open http://127.0.0.1:4174/admin/ to create the local admin (no setup token on loopback) and add any OpenAI-compatible API Key.",
        },
        {
          time: "~1 min",
          title: "3. Create an Agent",
          detail:
            "Import examples/agents/general-work-assistant.yaml in Admin, or author instructions, MCP tools, and Skills.",
        },
        {
          time: "~30 sec",
          title: "4. Publish",
          detail:
            "Publish an immutable Revision snapshot, then bind it to the built-in web app or issue a scoped API Key.",
        },
        {
          time: "~1 min",
          title: "5. Ship via Web App or API",
          detail:
            "Open http://127.0.0.1:4173/app to chat immediately, or call Public API v1 / @hoox/sdk with Hoox-End-User.",
        },
      ],
      prereqs: [
        {
          label: "Requirements",
          value:
            "Git, Node.js 24.18.0, Corepack / pnpm 10.15.1, Docker Compose v2 (exits cleanly on port conflict without killing processes)",
        },
        {
          label: "Timing",
          value:
            "~5–10 min once Node 24 and Docker are ready; first-time cold pulls of dependencies and Postgres/MinIO images can take 10–30 min",
        },
        {
          label: "Sandbox & Clean",
          value:
            "Text chats work without a Sandbox account; file artifacts require E2B / CubeSandbox / Tencent AGS credentials. Clean up safely via corepack pnpm quickstart:clean",
        },
      ],
      terminalHeader: "bash · quickstart (Step 1)",
      terminalCode: `# 1. Clone and install locked dependencies
git clone https://github.com/hooxing/hoox.git
cd hoox
corepack pnpm install --frozen-lockfile

# 2. Boot isolated PostgreSQL 17, MinIO, and all services
corepack pnpm quickstart`,
      ctaReadme: "Quick Start Guide (README)",
      ctaApi: "Public API v1 Reference",
      ctaManual: "Manual Local Setup",
      maturityLead: "Current stage: v0.1.2 (0.x development phase)",
      maturityBody:
        " — Automated tests and engineering gates cover core boundaries, but external infrastructure, identity, capacity, and full disaster-recovery sign-offs are still pending. Public APIs and DB schemas may evolve; do not treat the demo or 0.x build as unconditionally production-ready.",
      statusLink: "Project Status",
      readinessLink: "Production Readiness",
    },
    closing: {
      eyebrow: "OPEN SOURCE · APACHE-2.0",
      title: "Read the code. Keep full control.",
      subtitle: "Standard Apache-2.0 source with architecture invariants and CI gates in the open.",
      ctaGithub: "View Source on GitHub",
      ctaDemo: "Open Live Demo (Sign-Up Required)",
      contribute: "Contributing",
      issues: "Issues",
      discussions: "Discussions",
      security: "Security",
    },
    footer: {
      tagline: "Open-source, self-hostable cloud Agent platform · Apache-2.0",
      navAria: "Footer navigation",
      demo: "Live Demo",
      docs: "Docs",
      api: "API v1",
      changelog: "Changelog",
      github: "GitHub",
      issues: "Issues",
      license: "Apache-2.0",
      privacy: "Privacy",
      terms: "Terms",
    },
  },
};

// 避免工作区静态依赖正则扫描把示例代码字符串里的 import 语句误判为 @hoox/web 的真实依赖。
const IMPORT_KEYWORD = "import";
const importFrom = (bindings: string, pkg: string): string =>
  `${IMPORT_KEYWORD} ${bindings} from "${pkg}";`;
const importSideEffect = (pkg: string): string => `${IMPORT_KEYWORD} "${pkg}";`;

export const EMBED_REACT_CODE_ZH = `${importFrom("{ HooxClient }", "@hoox/sdk")}
${importFrom("{ ChatWidget }", "@hoox/chat-ui")}
${importSideEffect("@hoox/ui-theme/theme.css")}
${importSideEffect("@hoox/chat-ui/styles.css")}

// 浏览器不得持有 API Key；由同源业务代理校验登录态并注入 Hoox-End-User
const client = new HooxClient({ baseUrl: \`\${location.origin}/hoox\` });

<ChatWidget
  client={client}
  agentDefinitionId="agent_work_assistant"
  locale="zh-CN"
  theme={{ accentColor: "#315d51", borderRadius: "12px" }}
  tools={{
    show_account_name: async () => "当前登录用户",
  }}
/>`;

export const EMBED_REACT_CODE_EN = `${importFrom("{ HooxClient }", "@hoox/sdk")}
${importFrom("{ ChatWidget }", "@hoox/chat-ui")}
${importSideEffect("@hoox/ui-theme/theme.css")}
${importSideEffect("@hoox/chat-ui/styles.css")}

// Never expose API keys in the browser; your same-origin proxy injects Hoox-End-User
const client = new HooxClient({ baseUrl: \`\${location.origin}/hoox\` });

<ChatWidget
  client={client}
  agentDefinitionId="agent_work_assistant"
  locale="en"
  theme={{ accentColor: "#315d51", borderRadius: "12px" }}
  tools={{
    show_account_name: async () => "Current signed-in user",
  }}
/>`;

export const EMBED_VANILLA_CODE = `${importFrom("{ HooxClient }", "@hoox/sdk")}
${importFrom("{ mount }", "@hoox/chat-ui")}
${importSideEffect("@hoox/ui-theme/theme.css")}
${importSideEffect("@hoox/chat-ui/styles.css")}

const client = new HooxClient({ baseUrl: \`\${location.origin}/hoox\` });
const host = document.querySelector<HTMLElement>("#chat");

const handle = mount(host!, {
  client,
  agentDefinitionId: "agent_work_assistant",
  locale: "zh-CN",
  theme: { accentColor: "#315d51", borderRadius: "14px" },
  tools: { show_account_name: async () => "current_user" },
});`;

export const SDK_NODE_CODE_ZH = `${importFrom("{ randomUUID }", "node:crypto")}
${importFrom("{ HooxClient }", "@hoox/sdk")}

const client = new HooxClient({
  baseUrl: process.env.HOOX_API_ORIGIN ?? "http://127.0.0.1:3001",
  apiKey: process.env.HOOX_API_KEY,
  endUser: "Customer:42", // 发送 Hoox-End-User 头，PostgreSQL RLS 隔离空间
});

const thread = await client.createThread(
  { title: "供应商评估", agentDefinitionId: "agent_work_assistant" },
  { idempotencyKey: \`thread-\${randomUUID()}\` },
);
const run = await client.createRun(
  thread.id,
  { input: "整理本季供应商对比表并导出 Markdown" },
  { idempotencyKey: \`run-\${randomUUID()}\` },
);
for await (const ev of client.streamRunEvents(thread.id, run.id)) {
  if (ev.event === "run-events") handleItems(ev.data.page.items);
}`;

export const SDK_NODE_CODE_EN = `${importFrom("{ randomUUID }", "node:crypto")}
${importFrom("{ HooxClient }", "@hoox/sdk")}

const client = new HooxClient({
  baseUrl: process.env.HOOX_API_ORIGIN ?? "http://127.0.0.1:3001",
  apiKey: process.env.HOOX_API_KEY,
  endUser: "Customer:42", // Sends Hoox-End-User header with PostgreSQL RLS isolation
});

const thread = await client.createThread(
  { title: "Vendor Audit", agentDefinitionId: "agent_work_assistant" },
  { idempotencyKey: \`thread-\${randomUUID()}\` },
);
const run = await client.createRun(
  thread.id,
  { input: "Compare Q4 vendor quotes and export Markdown" },
  { idempotencyKey: \`run-\${randomUUID()}\` },
);
for await (const ev of client.streamRunEvents(thread.id, run.id)) {
  if (ev.event === "run-events") handleItems(ev.data.page.items);
}`;

export const DELIVERY_SNIPPETS = {
  api: `# Bearer API Key + Hoox-End-User
curl --fail-with-body -sS "$HOOX_API_ORIGIN/v1/threads" \\
  -H "Authorization: Bearer $HOOX_API_KEY" \\
  -H "Hoox-End-User: customer:42" \\
  -H "Idempotency-Key: thread-op-0001" \\
  -H "Content-Type: application/json" \\
  -d '{"agentDefinitionId":"agent_work_assistant"}'`,
  webhook: `${importFrom("{ verifyWebhookSignature }", "@hoox/sdk/verify")}

const valid = verifyWebhookSignature({
  rawBody,
  eventId: req.headers["x-hoox-event-id"],
  timestamp: req.headers["x-hoox-timestamp"],
  signature: req.headers["x-hoox-signature"],
  secret: process.env.HOOX_WEBHOOK_SECRET,
});`,
  cli: `hoox validate agent.yaml
hoox push agent.yaml --token-file ./hoox-token --json
hoox pull agent_work_assistant -o agent.exported.yaml`,
} as const;
