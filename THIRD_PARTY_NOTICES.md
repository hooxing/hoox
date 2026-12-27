# Third-party notices

## CubeSandbox Node SDK

`runtime-ts/vendor/cubesandbox-sdk/` 来源于 TencentCloud/CubeSandbox，使用 Apache License 2.0。源码固定为标签 `v0.6.0`、提交 `8721dd151971ce3c2966482bbd32904ad98f378e` 下的 `sdk/node`；上游 SDK 包版本为 `0.3.0`，本地安全补丁版本为 `0.3.0-cube.local.1`。完整上游许可证（含上游组件归属）、来源和补丁记录见该目录的 [LICENSE](runtime-ts/vendor/cubesandbox-sdk/LICENSE)、[SOURCE.md](runtime-ts/vendor/cubesandbox-sdk/SOURCE.md) 和 [PATCHES](runtime-ts/vendor/cubesandbox-sdk/PATCHES/CUBE-LOCAL-0001-explicit-config-authority.md)。

## Pi Agent Core 与 Pi AI

当前依赖为 `@earendil-works/pi-agent-core@0.82.1` 与 `@earendil-works/pi-ai@0.82.1`，不是 `pi-coding-agent`。两包的安装元数据均声明来源为 `earendil-works/pi`、许可证为 MIT；版权人为 Mario Zechner，依赖图由 pnpm lockfile 固定。

完整 MIT 许可证保存在 [third_party/pi/LICENSE](third_party/pi/LICENSE)。现有 [SOURCE.md](third_party/pi/SOURCE.md) 以 `pi-coding-agent` 名义记录同仓库 `v0.82.1` 标签及提交 `b4f293684bba718d59cc1157679bcf6157b3a7f5`；复核仅确认了当前依赖元数据与保留的许可文本，未重新向上游验证标签，不能把旧包名当成当前依赖清单。

## DeepSeek Harness 增量 Markdown

`runtime-ts/vendor/deepseek-markdown/` 保存 DeepSeek Harness `packages/client/ui-primitives/src/markdown/incremental.ts` 的固定源码，来源提交为 `76fda729799fe9b3848dbe2c211d4b231032b81e`，许可证为 MIT，版权人为 DeepSeek。完整许可证与来源见该目录的 `LICENSE` 和 `SOURCE.md`。该解析器进入用户 Web 的正文渲染，不引入 DeepSeek Harness 会话服务或其他 UI 组件。

## DeepSeek V4 Tokenizer

`runtime-ts/vendor/deepseek-v4-tokenizer/` 保存 DeepSeek V4 官方 tokenizer 的固定源码资源快照，来源提交为 `a7aaed80dd2df27620eb534454253ea25eb11c7a`，许可证为 MIT。完整许可证、来源与固定文件摘要见该目录的 `LICENSE`、`SOURCE.md` 及运行时校验代码；Worker 生产闭包与镜像会同时携带资源和许可证证据。

上游 `LICENSE` 原始字节摘要为 `f2c6c602815669d292889e5be8c802f2ed950653b77999b1584e8e6aed25d040`，与固定上游版本一致；由于上游使用 CRLF、仓库 `.gitattributes` 将文本归一化为 LF，仓库副本摘要为 `1c8f573e830ca9b3ebfeb7ace1823146e22b66f99ee223840e7637c9e745e1c7`。正文逐字一致，两个摘要及归一化原因见 tokenizer 的 [SOURCE.md](runtime-ts/vendor/deepseek-v4-tokenizer/SOURCE.md)。

## 文件类型图标

文件类型图标使用现有精确版本依赖 `lucide-react@0.544.0`（ISC）。仅导入应用实际使用的 Lucide 图标组件，按需随 Web 应用打包；无额外图标资源包或运行时 CDN 请求。许可证及版本由依赖包和 `pnpm-lock.yaml` 固定。

## 模型供应商图标

管理后台使用 `@lobehub/icons-static-svg@1.107.0`（MIT）的内置供应商图标子集。SVG 与许可随后台构建分发。完整许可和固定来源见 [LICENSE](runtime-ts/vendor/lobe-provider-icons/LICENSE) 与 [SOURCE.md](runtime-ts/vendor/lobe-provider-icons/SOURCE.md)。

语言与主题开关的少量 Lucide 图形路径直接内联在 `runtime-ts/packages/ui-theme/src/switch-icon.tsx` 和 `runtime-ts/apps/web/src/landing/body.html`，许可原文如下。

```text
ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2023 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2025.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The MIT License (MIT) (for portions derived from Feather)

Copyright (c) 2013-2023 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 用户默认动物头像

用户端与管理后台的用户默认头像使用 `microsoft/fluentui-emoji` 提交 `1ffb34c752ecf5d402f04cfb4b392c77f57c54bc`（MIT）的 28 种 3D 动物图标子集，缩放为 `128×128` WebP 随应用构建打包，运行时不请求外网。完整许可与固定来源见 [LICENSE](runtime-ts/vendor/fluent-emoji-animals/LICENSE) 与 [SOURCE.md](runtime-ts/vendor/fluent-emoji-animals/SOURCE.md)。

## Anthropic 文档 Skills（docx / pptx / xlsx / pdf）

`runtime-ts/managed-skills/docx/`、`runtime-ts/managed-skills/pptx/`、`runtime-ts/managed-skills/xlsx/` 与 `runtime-ts/managed-skills/pdf/` 来源于 [anthropics/skills](https://github.com/anthropics/skills)，使用 Apache License 2.0，上游提交固定为 `c82f95bc9d46711013adb11f692bcd915f559ce0`。

各目录保留上游原始 `LICENSE.txt`（Apache License 2.0）及全部 `scripts/`、`FORMS.md`、`REFERENCE.md` 文件，并附带 `NOTICE` 记录来源与 Hoox 修改项（按 Apache License 2.0 第 4(b) 条在各 `SKILL.md` 标明补充了 Hoox 沙箱 `<package_root>` 路径、中文排版与字体指引以及 Skill Center 元数据 frontmatter）。

## 沙箱预装工具与字体

`deploy/sandbox/` 定义的两版基础沙箱镜像（`hoox-office-base` 与 `hoox-office-browser`）仅使用合规开源依赖与 SIL OFL 1.1 / Apache-2.0 / Bitstream Vera 字体（`fonts-noto-cjk`、`fonts-liberation`、`fonts-crosextra-carlito`、`fonts-crosextra-caladea`、`fonts-dejavu-core`），刻意避开 AGPL 依赖（不含 `PyMuPDF`、`Ghostscript`）与非自由/非 OFL 商用字体。浏览器版镜像预装 [vercel-labs/agent-browser](https://github.com/vercel-labs/agent-browser)（Apache License 2.0，`0.45.0`）与 Debian 官方无界面 `chromium`。

阿里云 Agent Sandbox 适配镜像（`hoox-office-browser-aliyun`，`deploy/sandbox/providers/aliyun/Dockerfile`）在 `hoox-office-browser` 之上仅追加 Debian 13 官方主仓库系统组件 `systemd`、`systemd-sysv`、`openssh-server`、`sudo`、`chrony`、`fuse3` 与 `iptables`（LGPL-2.1+ / GPL-2.0+ / BSD / ISC，不含 AGPL 或非自由组件），各软件包沿用镜像内 `/usr/share/doc/<package>/copyright` 附带的发行版版权与许可证文件。

## 内置网页抓取

静态网页解析与转换使用 `@mozilla/readability`（Apache-2.0）、`jsdom`、`turndown` 和 `ipaddr.js`（MIT）；精确版本由 `pnpm-lock.yaml` 固定，许可证随依赖包分发。

## 运行镜像

根目录 `Dockerfile` 构建的镜像包含本文件、`LICENSE` 与 `NOTICE`。后端依赖的许可证随 `node_modules` 分发；两个 Web 打包成静态文件，它们依赖的许可证汇总在镜像内 `/opt/hoox/licenses/web-dependencies/`（`INDEX.txt` 列出名称、版本和许可证）；仓库内 `runtime-ts/vendor/` 各目录保留自己的 `LICENSE`。基础镜像中的系统软件包沿用其发行版附带的版权文件。
