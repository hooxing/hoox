import { spawn } from "node:child_process";

export function openCliLoginPage(url: URL): void {
  const link = url.href;
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [link]]
      : process.platform === "win32"
        ? ["rundll32.exe", ["url.dll,FileProtocolHandler", link]]
        : ["xdg-open", [link]];
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => undefined);
  child.unref();
}
