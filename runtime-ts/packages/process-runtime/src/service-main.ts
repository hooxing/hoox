import { describeServiceStartupFailure } from "./startup-diagnostics.js";
import type { ReadinessStatus, RunningServiceProcess } from "./service-process.js";

export interface ServiceMainOptions<TRunning extends RunningServiceProcess> {
  /** 进程展示名，例如 "API 生产进程"；日志前缀只使用该稳定文本。 */
  readonly label: string;
  /** 配置选择、装配与启动都放在这里，任何异常都由 runServiceProcessMain 统一脱敏。 */
  readonly start: (onShutdownFailure: () => void) => Promise<TRunning>;
  /**
   * 允许未就绪但仍保持运行的检查名（例如等待用户保存模型或沙箱配置）。
   * 其余检查失败时立即关闭已启动的资源并以失败退出，不能带病报告启动成功。
   */
  readonly tolerableNotReadyChecks?: readonly string[];
  readonly waitingMessage?: string;
  /** 启动失败后的额外诊断钩子；必须自行保证输出已脱敏。 */
  readonly onStartupFailure?: (error: unknown) => void;
}

/**
 * 四个后端入口共用的启动编排：只输出脱敏后的稳定日志，失败时设置 exitCode 而不是抛出未处理异常。
 * 就绪检查在启动后立即执行，避免进程“已启动”日志与真实不可用状态不一致。
 */
export async function runServiceProcessMain<TRunning extends RunningServiceProcess>(
  options: ServiceMainOptions<TRunning>,
): Promise<void> {
  const { label } = options;
  try {
    const running = await options.start(() => {
      // 关闭失败的底层错误可能包含资源驱动信息，这里只输出稳定类别。
      console.error(`${label}关闭失败`);
    });
    const readiness: ReadinessStatus = await running.readiness();
    if (readiness.status !== "ready") {
      const tolerable = new Set(options.tolerableNotReadyChecks ?? []);
      // 空的失败清单不代表就绪，无法证明仅由容忍项导致未就绪时一律按阻断处理。
      if (
        readiness.failedChecks.length === 0 ||
        readiness.failedChecks.some((name) => !tolerable.has(name))
      ) {
        await closeQuietly(running);
        throw new ServiceNotReadyError();
      }
      if (options.waitingMessage !== undefined) console.info(options.waitingMessage);
    }
    console.info(`${label}已启动`);
  } catch (error) {
    console.error(describeServiceStartupFailure(label, error));
    options.onStartupFailure?.(error);
    process.exitCode = 1;
  }
}

class ServiceNotReadyError extends Error {
  constructor() {
    super("SERVICE_NOT_READY");
    this.name = "ServiceNotReadyError";
  }
}

async function closeQuietly(running: RunningServiceProcess): Promise<void> {
  try {
    await running.close();
  } catch {
    // 启动失败路径已经有稳定错误；关闭异常不能覆盖它，也不能泄漏资源驱动信息。
  }
}
