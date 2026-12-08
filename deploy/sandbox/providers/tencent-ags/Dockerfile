# syntax=docker/dockerfile:1.7
#
# 腾讯云 AGS（Agent Sandbox）极薄适配层：向统一基础镜像（hoox-office-base 或 hoox-office-browser）注入腾讯版 envd。
# 推送至腾讯云 TCR 后，在 AGS 创建自定义镜像沙箱工具，暴露 49983 端口并将健康检查指向 /health。
# 文档 + 浏览器版实例规格请配置 ≥ 2 GiB 内存（推荐 2C4G）。
#
# 示例：
#   docker build -f deploy/sandbox/providers/tencent-ags/Dockerfile \
#     --build-arg BASE_IMAGE=hoox-office-base:local \
#     -t ccr.ccs.tencentyun.com/<namespace>/hoox-office-base-ags:v1 deploy/sandbox

ARG BASE_IMAGE=hoox-office-base:local
ARG ENVD_IMAGE=ccr.ccs.tencentyun.com/ags-image/envd:v0.5.14@sha256:339efc1a2186ae32b9cbe388c0069c33f9c844361d7dcbc830f4e9863d6e8e51

FROM ${ENVD_IMAGE} AS ags-envd
FROM ${BASE_IMAGE}

USER root

COPY --from=ags-envd --chmod=755 /usr/bin/envd /usr/bin/envd

RUN test -x /usr/bin/envd

EXPOSE 49983

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/bin/envd"]
CMD ["-port", "49983", "-isnotfc"]
