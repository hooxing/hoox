import { tr } from "./text.js";

let timer: ReturnType<typeof setTimeout> | undefined;

export function sampleNotice(
  message = tr("这是示例后台，改动不会保存。", "This is a sample console. Changes aren’t saved."),
): void {
  let notice = document.getElementById("sample-notice");
  if (!notice) {
    notice = document.createElement("div");
    notice.id = "sample-notice";
    notice.setAttribute("role", "status");
    document.body.append(notice);
  }
  notice.textContent = message;
  notice.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => {
    const current = document.getElementById("sample-notice");
    if (current) current.hidden = true;
  }, 3200);
}
