// 必须先于任何后台模块装载：frame 把浏览器存储换成内存实现，随后再写入仅存于本页的示例会话。
import "./language.js";
import "@hoox/landing-demo/frame";
import { installSampleBackend } from "./backend.js";

window.localStorage.setItem(
  "hoox.admin-session.v1",
  JSON.stringify({ accessToken: "hoox_session_sample", expiresAt: "2099-01-01T00:00:00.000Z" }),
);
installSampleBackend();
