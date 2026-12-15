# Pi AI 补丁

依赖固定为 npm 的 `@earendil-works/pi-ai@0.82.1`，完整性由 `pnpm-lock.yaml` 校验。仓库为 [earendil-works/pi](https://github.com/earendil-works/pi)，许可证见 [MIT](../../../third_party/pi/LICENSE)。

补丁从 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 和 Google Gemini 响应保留缓存用量字段的上报状态。Pi 的用量数值继续使用原有归一化字段。
