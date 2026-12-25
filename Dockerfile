# Hoox 运行镜像：API、Worker、Scheduler、Admin Control API 与两个静态 Web 共用，按命令区分服务。
# 在目标架构上原生构建（amd64 / arm64）。自托管用法见 deploy/selfhost/。
FROM node:24.18.0-bookworm-slim@sha256:6f7b03f7c2c8e2e784dcf9295400527b9b1270fd37b7e9a7285cf83b6951452d AS base

FROM base AS build
WORKDIR /opt/hoox
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json tsconfig.base.json .pnpmfile.cjs ./
COPY runtime-ts ./runtime-ts
COPY scripts/collect-web-licenses.mjs ./scripts/
RUN pnpm fetch --frozen-lockfile

ARG HOOX_BUILD_SHA
ARG HOOX_BUILD_TIME
RUN --network=none pnpm install --offline --frozen-lockfile \
 && HOOX_BUILD_SHA="$HOOX_BUILD_SHA" HOOX_BUILD_TIME="$HOOX_BUILD_TIME" \
    pnpm --filter "@hoox/api..." --filter "@hoox/agent-worker..." --filter "@hoox/scheduler..." \
         --filter "@hoox/admin-control-api..." --filter "@hoox/web..." --filter "@hoox/admin-web..." build \
 && node scripts/collect-web-licenses.mjs licenses/web-dependencies

# 去掉构建依赖、源码与测试（含编译出的测试文件），只为四个后端进程重装生产依赖；两个 Web 已打包成静态文件。
RUN find . -name node_modules -type d -prune -exec rm -rf {} + \
 && rm -rf runtime-ts/apps/trajectory-web runtime-ts/apps/*/browser-tests \
 && find runtime-ts/apps runtime-ts/packages -mindepth 2 -maxdepth 2 \( -name src -o -name tests \) -exec rm -rf {} + \
 && find runtime-ts \( -name "*.map" -o -name "*.test.js" -o -name "*.test.d.ts" -o -name "*.test.ts" -o -name "*.test.tsx" \) -delete \
 && pnpm install --offline --prod --frozen-lockfile --ignore-scripts \
    --filter "@hoox/api..." --filter "@hoox/agent-worker..." --filter "@hoox/scheduler..." \
    --filter "@hoox/admin-control-api..." \
 && node --input-type=module -e 'await import("./runtime-ts/packages/sandbox/dist/index.js")'

FROM base
WORKDIR /opt/hoox
ENV NODE_ENV=production
LABEL org.opencontainers.image.source="https://github.com/hooxing/hoox" \
      org.opencontainers.image.description="Hoox 云端 Agent 平台运行镜像" \
      org.opencontainers.image.licenses="Apache-2.0"

# 代码归 root、运行账号只读；可写目录只有轨迹目录与首次启动写入秘密的挂载点。
COPY --from=build /opt/hoox/package.json ./
COPY --from=build /opt/hoox/node_modules ./node_modules
COPY --from=build /opt/hoox/runtime-ts ./runtime-ts
COPY --from=build /opt/hoox/licenses ./licenses
COPY LICENSE NOTICE THIRD_PARTY_NOTICES.md ./
COPY third_party/pi ./licenses/third-party/pi
COPY scripts/demo-static-server.mjs ./scripts/demo-static-server.mjs
COPY deploy/selfhost/init.mjs ./deploy/selfhost/init.mjs
RUN mkdir -p model-wire-traces \
      /run/hoox-secrets/master /run/hoox-secrets/infra /run/hoox-secrets/migration /run/hoox-secrets/api \
      /run/hoox-secrets/worker /run/hoox-secrets/scheduler /run/hoox-secrets/admin \
      /run/hoox-secrets/s3 \
 && chown -R 1000:1000 model-wire-traces /run/hoox-secrets

USER 1000:1000
CMD ["node", "scripts/demo-static-server.mjs"]
