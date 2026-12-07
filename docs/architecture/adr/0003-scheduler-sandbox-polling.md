# 0003：统一 Scheduler Sandbox 轮询生命周期

状态：已采纳（2026-12-03）。本记录保留当时的决策；当前租户范围和标题生成边界见[取消与失败](../run-execution-and-recovery.md#取消与失败)。

## 背景与决定

普通 Sandbox Cleanup 与 Thread Sandbox 生命周期维护不同的持久意图和外部调用栅栏，但在生产 Scheduler 中重复实现定时、单飞和关停排空。单独增加行为测试可以发现差异，不能消除双份维护；上提通用轮询器会扩大到尚未证明共享契约的消费者。

在 Scheduler 内共用 `SandboxPollingLoop`，保留两个消费入口各自的诊断、租户、存储与远端行为。各轮询实例仍独立启停，不与标题生成、Webhook 或轨迹清理共享状态。

## 自动检查

`runtime-ts/apps/scheduler/src/sandbox-polling.test.ts` 对两个实际构造入口运行同一契约，覆盖间隔边界、立即启动、定时器释放、单飞、消费拒绝后继续轮询、停止与在途排空。
