# 架构治理验证记录

本页记录批次范围和验证；当前约束见[架构文档](README.md)，剩余任务见[任务池](TASKS.md)。

## 第 1 批：地图与低风险闭环（2026-12-03）

- 以 `main@4fd405a7` 为基线，核对 #172、#176 文件范围；完成架构地图、12 个审计维度、循环清单和任务池。
- E01 将 Session 读取分类、当前 manifest 限额和完成结果的 Workspace Scope 比对归入既有包内支持模块，删除两边私有副本；实际 Worker 两条路径、历史限额和端口维持不变。不改前端源码、CI workflow、测试配置、HTTP 契约或数据库。
- E02 在原 `deps:check` 增加内部运行依赖环检查，覆盖间接环、可选依赖、自依赖与非运行边；未新增 CI 或分析器。
- 改动前 `corepack pnpm check` 通过格式、lint、构建及 `typecheck:built`，全量 Vitest 在此主机基线已有失败（9 文件、100 用例，涉及后台 Web、API 和 Pi PTC）。改动前窄范围行为基线 143/143 通过。
- 重构后 Workspace / Worker 等 178 个用例通过；依赖契约 12 个用例通过，旧检查上新增的间接环及可选依赖/自环测试按预期失败。
- [PR #177](https://github.com/hooxing/hoox/pull/177) 的 Checks 是 CI 状态入口；不会将本地基线失败算作通过。下一轮从合并后的 `main` 复核 E03；CI 与团队/功能开关的重叠区域等 #172/#176 合并后处理。

## 前端分片：第 1 批（管理端时间戳与错误文案，2026-12-03）

- 以 `main@ad82019b` 为基线，[PR #178](https://github.com/hooxing/hoox/pull/178) 完成 F01 与 F02：`formatTimestamp` 与 `formatAgentTimestamp` 合并到 `format-time.ts`，通用失败文案统一到 `admin-error-message.ts`；删除旧定义，迁移全部调用方。
- 防回归契约测试禁止其他源文件声明 `errorMessage`、`formatTimestamp`、`formatAgentTimestamp`，并禁止重新出现通用失败文案字面量；反例用例覆盖 `function` 与 `const` 声明形式。
- 验证：根目录 `format:check`、`lint`、`typecheck` 通过；admin-web `tsc`、`vite build` 与受影响的 12 个测试文件（182 个用例）通过。整套 admin-web 测试在此主机并行运行时仍有与本改动无关的超时失败，main 上同样出现。
- 待办见任务池 F03 至 F08；前端台账 `frontend-entropy.md` 已并入此处并删除。
