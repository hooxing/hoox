# Hoox 沙箱镜像与自定义指南

`deploy/sandbox/` 维护两版统一沙箱基础镜像，以及 CubeSandbox、E2B、腾讯云 AGS 三个极薄 `envd` 适配层和阿里云 Agent Sandbox 极速版 MicroVM 适配层（共用同一份基础镜像，不再维护旧版单一 PPTX 模板）。

## 两版镜像与内存要求

| 镜像 | Dockerfile | 包含能力 | 最低内存要求 |
| --- | --- | --- | --- |
| **`hoox-office-base`**（文档版） | `base/Dockerfile` | Python 3.12 + Node.js 22、无界面 LibreOffice（Writer/Calc/Impress）、Poppler、Pandoc、qpdf、合规中英文字体（Noto CJK / Liberation / Carlito / Caladea / DejaVu）、常用 Python/Node 文档与 PDF 库 | 推荐 ≥ 1 GiB（复杂文档转换建议 2 GiB） |
| **`hoox-office-browser`**（文档 + 浏览器版） | `browser/Dockerfile` | 在 `hoox-office-base` 之上追加 `vercel-labs/agent-browser`（Apache-2.0）与无界面 Chromium | **必须 ≥ 2 GiB RAM**（推荐 2 vCPU / 2–4 GiB；低于 2 GiB 时 Chromium 极易 OOM） |

合规边界：镜像刻意**不含** AGPL 依赖（`PyMuPDF`/`fitz`、`Ghostscript`）及非 OFL/Windows 商用字体；中文字体别名通过 `config/fonts-local.conf` 将 `微软雅黑`/`黑体` 映射到 `Noto Sans CJK SC`、`宋体`/`仿宋`/`楷体` 映射到 `Noto Serif CJK SC`。

空工作区基线约束：两版镜像及各 Provider 模板必须保持 `/workspace` 为**完全空目录**（归属 `user:user`、权限 `0775`，不得在镜像层预建 `/workspace/output`、`/workspace/browser`、`/workspace/downloads` 等子目录），否则首次运行会触发 `assertEmptyWorkspaceBaseline()` 失败（`WORKSPACE_MATERIALIZE_FAILED`）；所有工作区子目录均在运行期按需创建。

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

## 四家沙箱适配与注册

PR 和提交触发的沙箱 CI 负责构建与冒烟验收，镜像发布由部署者手动触发。Hoox 官方仓库通过同一工作流的 `publish_target` 选项分别提供 E2B 模板注册（默认 `e2b`）和阿里云正式镜像发布（`aliyun`），两条路径互不触发。自托管部署者也可自行构建并推送至供应商可访问的 OCI 仓库。ARM 构建机面向 `linux/amd64` 目标时，请为 `deploy/sandbox/build.sh` 追加 `--platform linux/amd64`。

CubeSandbox、E2B 与腾讯云 AGS 共用 `hoox-office-base` / `hoox-office-browser`，只叠加 10–25 行极薄 `envd` 适配层；阿里云 Agent Sandbox 极速版只在 `hoox-office-browser` 之上追加 MicroVM 系统组件，仅维护一个镜像：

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

E2B 构建系统会自动注入官方 `envd`。`providers/e2b/build.mjs` 会自动设置工作目录 `/workspace`、非 root 默认用户 `user`（`uid=1000`），并在 `--variant browser` 时显式写入 `AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium` 与 `AGENT_BROWSER_ARGS=--no-sandbox,--disable-dev-shm-usage` 模板环境变量（强制要求 `--memory >= 2048`，避免 E2B 默认 512 MiB OOM）。

#### 使用 GitHub Actions 发布和注册

1. 仓库管理员在 `hooxing/hoox` 的 **Settings → Secrets and variables → Actions** 新建仓库 secret `E2B_API_KEY`，使用目标 E2B 团队有构建权限的 Key。
2. CTO 在 **Actions → 沙箱镜像构建与冒烟 → Run workflow** 选择 `main`，保持发布目标 `publish_target` 为默认值 `e2b` 后触发。发布任务只在官方仓库的 `main` 手动运行。两版 `linux/amd64` 镜像通过断网验收后推到 `ghcr.io/hooxing/hoox-office-base` 和 `ghcr.io/hooxing/hoox-office-browser`，标签取提交 SHA 的前 12 位。任务按推送得到的 digest 注册 E2B 办公版（2 vCPU、1024 MiB）和浏览器版（2 vCPU、2048 MiB），alias 包含相同的短 SHA。
3. CTO 在运行摘要查看两个镜像 digest、模板 ID 与 alias。发布成功后，后台管理员按[部署验收与回滚](#新模板的部署验收与回滚)使用新 ID。

E2B 在自己的构建环境拉取 GHCR 镜像。使用匿名拉取时，两份 GHCR 包必须公开。GHCR 首次创建的包默认为私有，管理员可以在首次推送后将两包设为公开，再重跑失败的发布任务。保持私有时，在触发前设置仓库 secrets `E2B_REGISTRY_USERNAME` 与 `E2B_REGISTRY_PASSWORD`，其中密码为对两份镜像有读取权限的经典 PAT（`read:packages`）。已存在的包若拒绝推送，在包设置中授予 `hooxing/hoox` 的 Actions 写权限。GitHub 提供的任务令牌用于推送，私有镜像拉取使用单独的只读凭据。

注册步骤会在日志中标出申请构建、提交镜像定义或远端构建阶段。收到 `E2B_API_KEY_FORMAT` 时，从 E2B 的 API Keys 页面复制 `e2b_` 开头的 Key。HTTP 401 时检查 Key 是否有效，HTTP 403 时检查目标团队和模板构建权限。收到 `E2B_IMAGE_PULL_FAILED` 时核对 digest 和 GHCR 拉取权限。其他远端构建失败可以在 E2B 控制台查看对应 alias 的构建记录。

#### 从自行推送的 OCI 镜像注册

先在仓库根目录运行 `corepack pnpm install --frozen-lockfile`，安装注册脚本使用的 `@hoox/sandbox` SDK 版本。构建并推送 `linux/amd64` 统一基础镜像（ARM 宿主机加 `--platform linux/amd64`），再通过 E2B Build System 2.0 注册模板：

```bash
deploy/sandbox/build.sh --variant browser --provider none --platform linux/amd64 --tag v1
docker tag hoox-office-browser:v1 <your-registry>/hoox-office-browser:v1
docker push <your-registry>/hoox-office-browser:v1

E2B_API_KEY=<key> node deploy/sandbox/providers/e2b/build.mjs \
  --variant browser \
  --image <your-registry>/hoox-office-browser:v1 \
  --alias hoox-office-browser \
  --cpu 2 \
  --memory 2048
```

如果 OCI 镜像是私有的，在运行注册脚本前通过环境提供 `E2B_REGISTRY_USERNAME` 和 `E2B_REGISTRY_PASSWORD`。脚本会把这对只读凭据交给 E2B 构建服务。

#### 无镜像仓库时使用 E2B 云端直接构建

当运维机没有 Docker、未登录任何 OCI 仓库，或受限于 `aarch64` 跨架构构建时，可直接用仓库已安装的 `e2b` v2 SDK（`Template().fromDockerfile(...)`）或 `e2b template build` 将 `deploy/sandbox` 上下文上传到 E2B 云端构建 `linux/amd64` 模板（需在 `Template` 链中显式调用 `.setWorkdir("/workspace").setUser("user")`，浏览器版补充 `.setEnvs({ AGENT_BROWSER_EXECUTABLE_PATH: "/usr/bin/chromium", AGENT_BROWSER_ARGS: "--no-sandbox,--disable-dev-shm-usage" })` 与 `memoryMB: 2048`）：

```js
// 示例：在仓库根目录执行（Node.js + e2b v2+，先设置 E2B_API_KEY）
// 可先按 base/Dockerfile 构建 hoox-office-base，再基于其步骤或 fromTemplate("hoox-office-base") 叠加 browser/Dockerfile 清单。
import { Template, defaultBuildLogger } from "e2b";

const base = Template({ fileContextPath: "deploy/sandbox" })
  .fromDockerfile("deploy/sandbox/base/Dockerfile")
  .setWorkdir("/workspace")
  .setUser("user");
await Template.build(base, "hoox-office-base", {
  cpuCount: 2,
  memoryMB: 1024,
  onBuildLogs: defaultBuildLogger(),
});

// 浏览器版：从已构建模板或合并后的 Dockerfile 叠加 manifests/browser-{apt,npm}-packages.txt，
// 务必配置 memoryMB >= 2048，并显式写入 AGENT_BROWSER_* 环境变量与 user 账号。
const browser = Template({ fileContextPath: "deploy/sandbox" })
  .fromTemplate("hoox-office-base")
  .setUser("root")
  .copy("manifests/browser-apt-packages.txt", "/tmp/hoox-manifests/browser-apt-packages.txt")
  .copy("manifests/browser-npm-packages.txt", "/tmp/hoox-manifests/browser-npm-packages.txt")
  .runCmd(
    'apt-get update && apt-get install -y --no-install-recommends $(sed -e "s/#.*//" -e "/^$/d" /tmp/hoox-manifests/browser-apt-packages.txt) && npm install --global --omit=dev --no-audit --no-fund $(sed -e "s/#.*//" -e "/^$/d" /tmp/hoox-manifests/browser-npm-packages.txt) && npm cache clean --force && rm -rf /var/lib/apt/lists/* /tmp/hoox-manifests',
  )
  .setEnvs({
    AGENT_BROWSER_EXECUTABLE_PATH: "/usr/bin/chromium",
    AGENT_BROWSER_ARGS: "--no-sandbox,--disable-dev-shm-usage",
  })
  .setUser("user")
  .setWorkdir("/workspace");
await Template.build(browser, "hoox-office-browser", {
  cpuCount: 2,
  memoryMB: 2048,
  onBuildLogs: defaultBuildLogger(),
});
```

> E2B 云端构建完成后，在 Hoox 管理后台「沙箱服务 → E2B」将 `browserTemplateId` 填写为 `hoox-office-browser`（或返回的 `templateId`），点击「测试连接」验证内存（Firecracker 2 GiB VM 实测 `MemTotal` 约 `1980 MiB`，达到 `1900 MiB` 容差即判定就绪）与无界面 Chromium 启动后应用分配。

### 3. 腾讯云 AGS（`providers/tencent-ags/Dockerfile`）

注入 `ccr.ccs.tencentyun.com/ags-image/envd:v0.5.14` 并暴露 `49983` 端口：

```bash
deploy/sandbox/build.sh --variant browser --provider tencent-ags --tag v1
docker tag hoox-office-browser-tencent-ags:v1 ccr.ccs.tencentyun.com/<namespace>/hoox-office-browser-ags:v1
docker push ccr.ccs.tencentyun.com/<namespace>/hoox-office-browser-ags:v1
```

在腾讯云 AGS 控制台创建 `custom` 沙箱工具并关联该 TCR 镜像，开放 `49983` 端口且探活 `/health`；浏览器版请选择 **≥ 2 GiB 内存**规格（推荐 2C4G）。

### 4. 阿里云 Agent Sandbox 极速版（`providers/aliyun/`）

仅提供基于 `hoox-office-browser` 的单一镜像（已含办公与浏览器能力），叠加阿里云 MicroVM 二代要求的系统组件（`systemd`、`systemd-sysv`、`openssh-server`、`sudo`、`chrony`、`fuse3`、`iptables`），不分发构建期 SSH 主机密钥与 `/etc/machine-id`：

- **获取正式镜像**：维护者在 `hooxing/hoox` 的 **Actions → 沙箱镜像构建与冒烟 → Run workflow** 选择 `main` 与 `publish_target=aliyun` 手动触发（不会触发 E2B 推送或模板注册）。通过断网冒烟的 `linux/amd64` 镜像推送到 `ghcr.io/hooxing/hoox-office-browser-aliyun:<12位短SHA>`（不推 `latest`），并由独立无权限作业匿名回拉核对清单摘要。首次建包在 GHCR 默认私有，需在 GitHub Packages 设为公开后重跑失败的核对作业。
- **自建镜像**：`deploy/sandbox/build.sh --variant browser --provider aliyun --platform linux/amd64 --tag <tag>`。
- **内地拉取提示**：中国内地地域拉取 GHCR 等海外仓库可能较慢或超时。对构建稳定性有要求时，建议先将镜像转存到目标地域的阿里云容器镜像服务（ACR 企业版，参见阿里云文档；ACR 个人版不提供拉取性能与可用性 SLA 保障）。

#### 在阿里云控制台创建模板

1. 登录阿里云 Agent Sandbox 控制台，切换目标地域，在左侧「极速版」选择目标 Team（需已开通该地域 MicroVM 运行时权限），进入「沙箱模板 → 创建模板」。
2. 按下表填写并提交，在模板详情页「基本信息」等待构建状态变为**就绪**，记下**模板 ID**：

| 配置项 | 建议填写 | 说明 |
| --- | --- | --- |
| 模板名称 | Team 内唯一（字母或 `_` 开头，1–36 字符） | 例如 `hoox-browser-<短SHA>` |
| 沙箱运行时 | **MicroVM（二代）** | 控制台可能标 Beta，以页面可选项为准 |
| 资源规格 | **2 核 vCPU、4 GB 内存、15 GB 磁盘** | 二代磁盘含镜像解压占用（约 2.3 GiB），15 GB 扣平台开销后留有写入余量；单任务办公与浏览器实测 4 GB 可用，并发和大文件未压测 |
| 镜像来源 | **自定义镜像**，填 `ghcr.io/hooxing/hoox-office-browser-aliyun:<tag>`（或已转存的 ACR 地址） | 若页面将镜像地址与版本分栏，分别填不含标签的地址与 `<tag>`（阿里云控制台文档未明示分栏方式，以页面为准） |
| 仓库鉴权 | 填写拉取凭据 | 阿里云文档说明公网 OCI 仓库暂不支持无鉴权拉取，即使 GHCR 包已公开也需填 GitHub 用户名与仅含 `read:packages` 的 Personal Access Token (classic)；控制台鉴权入口位置以页面为准。使用同地域已绑定 VPC 的 ACR 企业版时，可按阿里云文档配置内网拉取 |
| 启动命令 / 就绪命令 | **留空** | 平台以 `systemd` 启动并忽略镜像 `CMD`/`ENTRYPOINT`，无需填 `/sbin/init`；控制台是否允许留空以页面校验为准 |

#### 在 Hoox 管理后台填写

1. 打开「平台管理 → 运行环境 → 沙箱服务 → 供应商配置」，选择「阿里云 Agent Sandbox」。
2. 选择与模板一致的**地域**（自动推导 `<region>.sandbox.aliyuncs.com`），填写该地域的 **API Key**。
3. 将**模板 ID** 与可选的**浏览器版模板 ID**（可直接点「复用默认模板」）都填为上述模板 ID，确认「实例存活时间」≥ 300 秒后保存。
4. 点击「验证连接」（创建并释放真实沙箱，填写浏览器版模板时同时校验 ≥ 2 GiB 内存与无界面 Chromium），通过后勾选启用并点击「应用分配」。

---

## 本地冒烟验收与文档 Skills 上架

```bash
# 1. 文档版中文全格式冒烟（以非 root uid=1000 运行，同时校验内置文档 Skills 脚本）
docker run --rm --network none --user 1000:1000 \
  -v "$PWD/deploy/sandbox/smoke:/mnt/smoke:ro" \
  -v "$PWD/runtime-ts/managed-skills:/mnt/managed-skills:ro" \
  -e MANAGED_SKILLS_DIR=/mnt/managed-skills \
  hoox-office-base:local bash /mnt/smoke/run-traced-smoke.sh office

# 2. 浏览器版冒烟（验证 agent-browser 打开中文页面、交互点击与截图）
docker run --rm --network none --user 1000:1000 --memory=2g \
  -v "$PWD/deploy/sandbox/smoke:/mnt/smoke:ro" \
  hoox-office-browser:local bash /mnt/smoke/run-traced-smoke.sh browser

# 3. 将仓库内置的 4 个文档 Skills（docx / pptx / xlsx / pdf）幂等发布到 Hoox Skill Center
corepack pnpm skill:publish:office
```

镜像冒烟使用合成输入，校验产物并检查 Shell 执行轨迹。网页夹具通过容器内的回环 HTTP 服务提供。办公版验证静态标题与表格提取，浏览器版额外验证动态表格、下载和截图。

## 新模板的部署验收与回滚

部署者用已验收的提交构建镜像，使用提交号或发布版本作为新标签。按上文的供应商流程推送、注册新模板，记录提交号、镜像 digest、模板 ID 和规格。E2B 注册办公版时使用 `--variant office`，浏览器版使用 `--variant browser`。推送需要目标镜像仓库写权限，E2B 构建需要供应商 API Key，AGS 需要创建沙箱工具和拉取 TCR 镜像的权限，CubeSandbox 需要模板创建权限。凭据由部署者保管。

部署者先在隔离部署中固定候选模板，用具备相应 Skill 和工具权限的 Agent 发起以下普通模式（`native`）任务。每项使用新 Thread，分别核对交付物与实际 Run 轨迹。

| 任务 | 产物验收 |
| --- | --- |
| 从合成季度数据生成带中文标题、项目和金额的 DOCX、PPTX，并分别转成 PDF | 原件可打开，两个 PDF 的页数、标题和金额吻合，中文预览可读。 |
| 上传 [合成 CSV](smoke/sales.csv)，去重后输出带公式的 XLSX 和中文柱状图 PNG | 原表 4 行，去重后 3 行，公式重算合计 735，PNG 可解码且标题和标签可读。 |
| 上传含文本层和已知数值的两页 PDF，提取指定页表格到 CSV，并导出该页的 PDF 和预览 | CSV 的每列与原表一致，导出 PDF 为一页，预览可读。 |
| 从部署者控制的公网测试页提取标题与表格。启用浏览器的部署再从有 JS 动态表格的页面提取行并截图 | 静态正文可直接用 `web_fetch`。实际标题、行值与夹具一致，动态截图能看到加载后的表格。 |

管理员用现有的轨迹读取权限，按 `cursor` 保存每个 Attempt 的完整 `/v1/admin/control/runs/{tenantId}/{runId}/trajectory?attemptId={attemptId}` 响应。只对合成验收数据执行，按分页顺序传入文件。静态任务如果走 `web_fetch`，显式指定该工具。检查器识别常见包管理器的安装命令，缺页、序号缺失和工具事件截断都会令验收失败。

```bash
python3 deploy/sandbox/smoke/check-install-trace.py trajectory-page-1.json trajectory-page-2.json
python3 deploy/sandbox/smoke/check-install-trace.py --required-tool web_fetch trajectory-web.json
```

验证通过后，部署管理员在「沙箱服务」保存新供应商配置，填入办公及可选浏览器模板 ID，验证连接并应用分配。观察新实例的交付失败、冷启动和费用。需要回滚时重新应用上一已验证的配置版本，新实例使用旧模板。已绑定的实例按原配置恢复和清理，相关供应商模板保留到绑定会话退出。[后台沙箱配置](../../docs/reference/configuration.md#后台沙箱配置)
