import argparse
from collections import defaultdict
import json
from pathlib import Path
import re


# 识别办公验收中常见的安装命令。agent-browser snapshot -i 的 -i 是交互元素筛选。
INSTALL_COMMAND = re.compile(
    r"(?<![\w./-])(?:[\w./-]*/)?(?:"
    r"(?:pip(?:\d+(?:\.\d+)?)?|uv\s+pip|pipx)(?:\s+-[\w-]+)*\s+install\b"
    r"|(?:npm|pnpm|yarn|bun)(?:\s+-[\w-]+)*\s+(?:install|ci|add|i|dlx|exec)\b"
    r"|(?:apt(?:-get)?|apk|dnf|yum)(?:\s+-[\w-]+)*\s+(?:install|add)\b"
    r"|(?:agent-browser|playwright)\s+install(?:-deps)?\b"
    r"|(?:npx|uvx|bunx)(?=\s)"
    r")"
)


def inspect_bash_trace(paths):
    for path in paths:
        steps = 0
        with path.open(encoding="utf-8") as trace:
            for line in trace:
                if line.startswith("+"):
                    steps += 1
                    if INSTALL_COMMAND.search(line):
                        raise ValueError("Shell 轨迹含现场安装命令")
        if steps == 0:
            raise ValueError("Shell 轨迹没有命令")


def inspect_run_trajectory(paths, required_tool):
    sequences = defaultdict(list)
    starts = {}
    completed = set()
    for index, path in enumerate(paths):
        page = json.loads(path.read_text(encoding="utf-8"))["data"]
        if page["hasMore"] is not (index < len(paths) - 1):
            raise ValueError("请按顺序提供同一 Attempt 的完整轨迹分页")
        for record in page["events"]:
            session = (record["agentThreadId"], record["agentTurnId"])
            sequences[session].append(record["sequence"])
            if record["type"] not in {"tool_execution_start", "tool_execution_end"}:
                continue
            if record.get("truncated"):
                raise ValueError("工具事件内容已截断")
            event = record["event"]
            tool = event["toolName"]
            call = (session, event["toolCallId"], tool)
            if record["type"] == "tool_execution_end":
                completed.add(call)
                continue
            starts[call] = tool
            if tool in {"exec_command", "run_code"}:
                key = "cmd" if tool == "exec_command" else "code"
                code = event["args"][key]
                if not isinstance(code, str) or not code.strip():
                    raise ValueError("缺少可核对的工具调用参数")
                if INSTALL_COMMAND.search(code):
                    raise ValueError("Run 工具轨迹含现场安装命令")
    if any(sorted(seq) != list(range(1, len(seq) + 1)) for seq in sequences.values()):
        raise ValueError("轨迹序号有缺失或重复")
    if set(starts) != completed or required_tool not in starts.values():
        raise ValueError("工具轨迹缺少配对事件或预期工具调用")


def main():
    parser = argparse.ArgumentParser(description="检查沙箱验收的执行轨迹是否含现场安装命令")
    parser.add_argument("--bash-trace", action="store_true")
    parser.add_argument("--required-tool", choices=["exec_command", "web_fetch"], default="exec_command")
    parser.add_argument("traces", type=Path, nargs="+")
    args = parser.parse_args()
    try:
        if args.bash_trace:
            inspect_bash_trace(args.traces)
        else:
            inspect_run_trajectory(args.traces, args.required_tool)
    except (OSError, KeyError, TypeError, ValueError):
        parser.exit(1, "FAIL: 执行轨迹不可用、不完整或含现场安装命令。\n")
    print("OK: 执行轨迹未发现现场安装命令")


if __name__ == "__main__":
    main()
