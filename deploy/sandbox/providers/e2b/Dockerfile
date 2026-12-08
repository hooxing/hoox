# syntax=docker/dockerfile:1.7
#
# E2B 极薄适配层：E2B 构建系统会在模板构建阶段自动注入官方 envd，
# 本文件仅复用统一基础镜像（hoox-office-base 或 hoox-office-browser）。
#
# 方式 A（E2B Build System 2.0，推荐）：先推送基础镜像到 OCI 仓库，再运行 providers/e2b/build.mjs。
# 方式 B（E2B CLI）：
#   e2b template build --path deploy/sandbox --dockerfile deploy/sandbox/providers/e2b/Dockerfile \
#     --build-arg BASE_IMAGE=<registry>/hoox-office-browser:latest \
#     --name hoox-office-browser --cpu-count 2 --memory-mb 2048

ARG BASE_IMAGE=hoox-office-base:local
FROM ${BASE_IMAGE}
