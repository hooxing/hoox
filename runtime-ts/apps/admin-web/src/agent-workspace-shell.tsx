import { createContext, type ReactNode } from "react";

export type LeaveGuardFn = (proceed: () => void, cancel?: () => void) => boolean;

export interface AgentWorkspaceShellContextValue {
  /** 详情/新建 Agent 页的共用顶栏挂载容器；缺省（如独立测试/预览）时就地渲染。 */
  readonly headerSlot: HTMLElement | null;
  /** 放在共用顶栏最右侧的主题/语言切换控件。 */
  readonly themeSwitchNode?: ReactNode | undefined;
  /** 注册未保存改动拦截器：导航离开前返回 true 表示已接管确认弹窗。 */
  readonly registerLeaveGuard?: ((guard: LeaveGuardFn | null) => void) | undefined;
}

export const AgentWorkspaceShellContext = createContext<AgentWorkspaceShellContextValue>({
  headerSlot: null,
});
