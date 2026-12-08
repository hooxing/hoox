# syntax=docker/dockerfile:1.7
#
# CubeSandbox 极薄适配层：向统一基础镜像（hoox-office-base 或 hoox-office-browser）注入 CubeSandbox envd。
#
# 示例（文档版）：
#   docker build -f deploy/sandbox/providers/cube/Dockerfile \
#     --build-arg BASE_IMAGE=hoox-office-base:local \
#     -t hoox-office-base-cube:local deploy/sandbox
# 示例（文档 + 浏览器版，需在 Cube 模板中配置 ≥ 2 GiB 内存）：
#   docker build -f deploy/sandbox/providers/cube/Dockerfile \
#     --build-arg BASE_IMAGE=hoox-office-browser:local \
#     -t hoox-office-browser-cube:local deploy/sandbox

ARG BASE_IMAGE=hoox-office-base:local
ARG ENVD_IMAGE=ghcr.io/tencentcloud/cubesandbox-base:2026.16@sha256:a1dd972a4eef85448f967daed3bda42c6be2b7f42bf64c1f4d38e63b3e935472

FROM ${ENVD_IMAGE} AS cube-envd
FROM ${BASE_IMAGE}

USER root

COPY --from=cube-envd /usr/bin/envd /usr/bin/envd
COPY --from=cube-envd /usr/local/bin/cube-entrypoint.sh /usr/local/bin/cube-entrypoint.sh

RUN chmod +x /usr/bin/envd /usr/local/bin/cube-entrypoint.sh \
    && mkdir -p /var/log \
    && /usr/bin/envd -version

EXPOSE 49983

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/cube-entrypoint.sh"]
CMD []
