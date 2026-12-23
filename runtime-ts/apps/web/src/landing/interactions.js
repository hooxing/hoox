import { tr, onLocaleChange } from "./locale.js";

const $ = (selector) => document.querySelector(selector);
let copyLabel = "复制命令";
function updateCopy() {
  $("#copy").textContent = tr(copyLabel);
}
$("#copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("#cmd").textContent);
    copyLabel = "已复制";
  } catch {
    getSelection().selectAllChildren($("#cmd"));
    copyLabel = "已选中，请手动复制";
  }
  updateCopy();
};
onLocaleChange(updateCopy);
