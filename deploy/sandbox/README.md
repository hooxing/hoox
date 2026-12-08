# Hoox 沙箱镜像与自定义指南

`deploy/sandbox/` 维护两版统一沙箱基础镜像，以及 CubeSandbox、E2B、腾讯云 AGS 三个极薄 `envd` 适配层（共用同一份基础镜像，不再维护旧版单一 PPTX 模板）。

## 两版镜像与内存要求

| 镜像 | Dockerfile | 包含能力 | 最低内存要求 |
| --- | --- | --- | --- |
| **`hoox-office-base`**（文档版） | `base/Dockerfile` | Python 3.12 + Node.js 22、无界面 LibreOffice（Writer/Calc/Impress）、Poppler、Pandoc、qpdf、合规中英文字体（Noto CJK / Liberation / Carlito / Caladea / DejaVu）、常用 Python/Node 文档与 PDF 库 | 推荐 ≥ 1 GiB（复杂文档转换建议 2 GiB） |
| **`hoox-office-browser`**（文档 + 浏览器版） | `browser/Dockerfile` | 在 `hoox-office-base` 之上追加 `vercel-labs/agent-browser`（Apache-2.0）与无界面 Chromium | **必须 ≥ 2 GiB RAM**（推荐 2 vCPU / 2–4 GiB；低于 2 GiB 时 Chromium 极易 OOM） |

合规边界：镜像刻意**不含** AGPL 依赖（`PyMuPDF`/`fitz`、`Ghostscript`）及非 OFL/Windows 商用字体；中文字体别名通过 `config/fonts-local.conf` 将 `微软雅黑`/`黑体` 映射到 `Noto Sans CJK SC`、`宋体`/`仿宋`/`楷体` 映射到 `Noto Serif CJK SC`。

---

## 如何加包和重建（不改 Dockerfile）

所有依赖集中在 `manifests/` 清单文件中。加装私有包或业务常用包时，**无需修改任何 Dockerfile**：

1. **在扩展清单追加包名**（推荐写到 `manifests/extra/`，后续拉取上游更新不冲突；也可直接改主清单）：
   - 系统包：`manifests/extra/apt-packages.txt`（每行一个 apt 包名，支持 `#` 注释）
   - Python 包：`manifests/extra/requirements.txt`（标准 `pip requirements` 语法，建议固定版本）
   - 全局 npm 包：`manifests/extra/npm-packages.txt`（每行一个包名，如 `@my-org/pkg@1.2.0`）
   - `manifests/extra/*` 会先打入 `hoox-office-base`，**自动继承到 `hoox-office-browser`**。
2. **使用私有 / 国内源构建**：通过构建参数传入镜像源（不要将明文密钥写进清单或 `ARG`；如需私有仓库鉴权，请配合 Docker BuildKit `--secret`）：
   - `APT_MIRROR` / `APT_SECURITY_MIRROR`
   - `PIP_INDEX_URL` / `PIP_EXTRA_INDEX_URL` / `PIP_TRUSTED_HOST`
   - `NPM_REGISTRY`
   - `PYTHON_IMAGE` / `NODE_IMAGE` / `ENVD_IMAGE`（内网或国内镜像仓库覆盖）
3. **一键重建**：

```bash
# 文档版 + CubeSandbox 适配层（可按需改为 --variant browser）
deploy/sandbox/build.sh --variant base --provider cube --tag v1

# 文档 + 浏览器版 + 国内/私有源示例
deploy/sandbox/build.sh --variant browser --provider cube --tag v1 \
  --apt-mirror https://mirrors.tuna.tsinghua.edu.cn/debian \
  --pip-index-url https://pypi.tuna.tsinghua.edu.cn/simple \
  --pip-extra-index-url https://pypi.internal.example.com/simple \
  --pip-trusted-host pypi.internal.example.com \
  --npm-registry https://registry.npmmirror.com
```

---

## 三家沙箱适配与注册

三家 Provider 共用 `hoox-office-base` / `hoox-office-browser`，只叠加 10–25 行极薄 `envd` 适配层：

### 1. CubeSandbox（`providers/cube/Dockerfile`）

注入 `ghcr.io/tencentcloud/cubesandbox-base:2026.16` 的 `/usr/bin/envd` 与 `cube-entrypoint.sh`（监听 `49983/health`）：

```bash
deploy/sandbox/build.sh --variant browser --provider cube --tag v1
docker tag hoox-office-browser-cube:v1 <your-registry>/hoox-office-browser-cube:v1
docker push <your-registry>/hoox-office-browser-cube:v1

cubemastercli tpl create-from-image \
  --image <your-registry>/hoox-office-browser-cube:v1 \
  --writable-layer-size 2G \
  --expose-port 49983 \
  --probe 49983 \
  --probe-path /health
```

> 使用浏览器版时，请在 Cube 模板规格中为沙箱分配 **≥ 2 GiB 内存**。

### 2. E2B（`providers/e2b/`）

E2B 构建系统会自动注入官方 `envd`。先构建并推送统一基础镜像，再通过 E2B Build System 2.0 注册模板（浏览器版强制要求 `--memory >= 2048`，避免 E2B 默认 512 MiB OOM）：

```bash
deploy/sandbox/build.sh --variant browser --provider none --tag v1
docker tag hoox-office-browser:v1 <your-registry>/hoox-office-browser:v1
docker push <your-registry>/hoox-office-browser:v1

E2B_API_KEY=<key> node deploy/sandbox/providers/e2b/build.mjs \
  --variant browser \
  --image <your-registry>/hoox-office-browser:v1 \
  --alias hoox-office-browser \
  --cpu 2 \
  --memory 2048
```

### 3. 腾讯云 AGS（`providers/tencent-ags/Dockerfile`）

注入 `ccr.ccs.tencentyun.com/ags-image/envd:v0.5.14` 并暴露 `49983` 端口：

```bash
deploy/sandbox/build.sh --variant browser --provider tencent-ags --tag v1
docker tag hoox-office-browser-tencent-ags:v1 ccr.ccs.tencentyun.com/<namespace>/hoox-office-browser-ags:v1
docker push ccr.ccs.tencentyun.com/<namespace>/hoox-office-browser-ags:v1
```

在腾讯云 AGS 控制台创建 `custom` 沙箱工具并关联该 TCR 镜像，开放 `49983` 端口且探活 `/health`；浏览器版请选择 **≥ 2 GiB 内存**规格（推荐 2C4G）。

---

## 本地冒烟验收与文档 Skills 上架

```bash
# 1. 文档版中文全格式冒烟（以非 root uid=1000 运行，同时校验内置文档 Skills 脚本）
docker run --rm --user 1000:1000 \
  -v "$PWD/deploy/sandbox/smoke:/mnt/smoke:ro" \
  -v "$PWD/runtime-ts/managed-skills:/mnt/managed-skills:ro" \
  -e MANAGED_SKILLS_DIR=/mnt/managed-skills \
  hoox-office-base:local bash /mnt/smoke/smoke-office.sh

# 2. 浏览器版冒烟（验证 agent-browser 打开中文页面、交互点击与截图）
docker run --rm --user 1000:1000 --memory=2g \
  -v "$PWD/deploy/sandbox/smoke:/mnt/smoke:ro" \
  hoox-office-browser:local bash /mnt/smoke/smoke-browser.sh

# 3. 将仓库内置的 4 个文档 Skills（docx / pptx / xlsx / pdf）幂等发布到 Hoox Skill Center
corepack pnpm skill:publish:office
```
