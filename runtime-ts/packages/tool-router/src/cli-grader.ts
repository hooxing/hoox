import { spawn } from "node:child_process";

const maxOutputBytes = 16 * 1024;

function outputBuffer() {
  const chunks: Buffer[] = [];
  let size = 0;
  return {
    append(chunk: Buffer) {
      const remaining = maxOutputBytes - size;
      chunks.push(chunk.subarray(0, remaining));
      size += Math.min(remaining, chunk.length);
      return chunk.length <= remaining;
    },
    bytes: () => Buffer.concat(chunks),
  };
}

export function runCliGrader(
  command: string,
  args: readonly string[],
  input: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = 10 * 60_000,
): Promise<{
  status: "ok" | "exit" | "timeout" | "output_limit" | "spawn_error";
  stdout: Buffer;
  stderr: string;
  code?: number | string | undefined;
}> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      env: Object.fromEntries(
        Object.entries(env).filter(
          ([key]) => !["HOOX_TOKEN", "HOOX_CREDENTIAL_DIR"].includes(key.toUpperCase()),
        ),
      ),
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout = outputBuffer();
    const stderr = outputBuffer();
    const signals = ["SIGINT", "SIGTERM"] as const;
    let settled = false;
    const onSignal = (signal: NodeJS.Signals) => {
      release();
      clearTimeout(timeout);
      child.kill("SIGKILL");
      process.kill(process.pid, signal);
    };
    const release = () => {
      for (const signal of signals) process.off(signal, onSignal);
    };
    for (const signal of signals) process.on(signal, onSignal);
    function finish(
      status: "ok" | "exit" | "timeout" | "output_limit" | "spawn_error",
      code?: number | string,
    ) {
      if (settled) return;
      settled = true;
      release();
      clearTimeout(timeout);
      if (status === "timeout" || status === "output_limit") {
        child.kill("SIGKILL");
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
      }
      resolve({ status, code, stdout: stdout.bytes(), stderr: stderr.bytes().toString("utf8") });
    }
    const timeout = setTimeout(() => finish("timeout"), timeoutMs);
    child.on("error", (error: NodeJS.ErrnoException) => finish("spawn_error", error.code));
    child.on("close", (code, signal) =>
      finish(code === 0 ? "ok" : "exit", code ?? signal ?? undefined),
    );
    child.stdout.on("data", (chunk: Buffer) => {
      if (!stdout.append(chunk)) finish("output_limit");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr.append(chunk);
    });
    // 提前退出的脚本可能在读完输入前关闭 stdin，由退出状态和输出判断。
    child.stdin.on("error", () => undefined);
    child.stdin.end(input, "utf8");
  });
}
