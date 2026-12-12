import "./landing-font.css";
import "./page.css";
import { showHooxAttribution } from "@hoox/ui-theme/attribution";

// 兼容仍将旧 OAuth 根路径回调指向首页文档的静态服务。
if (new URLSearchParams(location.search).has("error")) {
  for (const stylesheet of document.querySelectorAll('link[rel="stylesheet"]')) {
    stylesheet.remove();
  }
  document.body.innerHTML = '<div id="root"></div>';
  void import("../workspace-bootstrap.js");
} else {
  showHooxAttribution();
  void import("./page.js");
}
