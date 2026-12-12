import copy from "./copy.json" with { type: "json" };

const params = new URLSearchParams(window.location.search);
export const locale: "en" | "zh-CN" = params.get("lang") === "en" ? "en" : "zh-CN";
document.documentElement.lang = locale;

export function demoText(chinese: keyof typeof copy): string {
  return locale === "en" ? copy[chinese] : chinese;
}

function memoryStorage(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
    clear: () => entries.clear(),
    key: (index: number) => [...entries.keys()][index] ?? null,
  };
}

// 兼容未实现 credentialless 的浏览器。展示组件的草稿、偏好和会话键仅写入当前文档内存。
for (const key of ["localStorage", "sessionStorage"]) {
  Object.defineProperty(window, key, { value: memoryStorage() });
}

let noticeTimer: ReturnType<typeof setTimeout>;
export function blockWrite(): void {
  const notice = document.getElementById("preview-notice");
  if (!notice) return;
  notice.textContent = demoText("此处为离线展示，未执行该操作。");
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    notice.hidden = true;
  }, 2800);
}

export async function noWrite(): Promise<never> {
  blockWrite();
  throw new Error(demoText("此处为离线展示。"));
}

export function installGuards(): void {
  const writeAction =
    locale === "en"
      ? /^(test connection|check connection|check again|fetch available models|retest|test the connection|set as (platform )?default|enable|disable|save|confirm|publish$|submit|deactivate|revoke|delete|sign out|start evaluation|launch evaluation|send|stop run|queue next task|cancel run|cancel batch)\b/iu
      : /^(测试连接|重新测试|使用已保存密钥测试连接|验证连接|重新验证|检查连接|重新检查|获取可用模型|切换默认|设为默认|设为平台默认|启用|停用|保存|确认|提交|发布|上线|恢复|撤销|删除|登出|退出登录|发起评测|启动评测|发送|停止运行|排队下一任务|取消运行|取消批次)/u;
  const openDialog = /^(发布(第 \d+ 版|此版本|新版本)|编辑为新草稿)$/u;
  document.addEventListener(
    "submit",
    (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      blockWrite();
    },
    true,
  );
  document.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof Element)) return;
      const anchor = event.target.closest<HTMLAnchorElement>("a[href]");
      if (anchor) {
        const href = anchor.getAttribute("href") ?? "";
        if (!anchor.hasAttribute("download") || !href.startsWith("blob:")) {
          event.preventDefault();
          event.stopImmediatePropagation();
          const target = href.startsWith("#") ? document.getElementById(href.slice(1)) : null;
          const frame = window.frameElement;
          if (target && frame) {
            window.parent.scrollBy({
              top: frame.getBoundingClientRect().top + target.getBoundingClientRect().top - 28,
            });
          }
          return;
        }
      }
      const button = event.target.closest("button");
      if (!button || button.matches('[role="tab"]')) return;
      const submit = button.matches(".send-button, .hoox-chat-composer button[type=submit]");
      const label = button.textContent?.trim().replace(/\s+/gu, " ") || button.ariaLabel || "";
      if (
        submit ||
        button.classList.contains("archive-button") ||
        (writeAction.test(label) && !openDialog.test(label))
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        blockWrite();
      }
    },
    true,
  );
}
