"""运行旧端接管与公开接口基线，使用独占的短生命周期 PG 集群。

先执行 corepack pnpm build:m4-runtime-dependencies，再运行本脚本并指定 --pg-bin。
"""

import argparse
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from time import monotonic

ROOT = Path(__file__).resolve().parents[2]
WORKER_SUITE = "postgres-worker-takeover.integration.test.ts"
SDK_SUITE = "sdk-public-api.integration.test.ts"
GROUPS = {
    "dispatch": {
        "IG01": "独立 Worker 进程领取 dispatch 后、副作用开始前被 SIGKILL",
        "IG02": "独立 Worker 进程在模型远端请求发出后、确认前被 SIGKILL",
    },
    "tool": {key: key + " SIGKILL" for key in ["IG03", "IG04-local", "IG05"]},
    "remote": {key: key + " SIGKILL" for key in ["IG04-queryable", "IG04-opaque"]},
    "sdk": {
        "projection": "Web 读取真实独立公开开关",
        "resume": "创建 Thread → 流式 Run → 工具回传 → 完成（断线=true）",
        "files": "公开 API 上传、附件入轮和交付下载",
    },
}


def run_sample(number, directory, env, group):
    cases = GROUPS[group]
    suite = SDK_SUITE if group == "sdk" else WORKER_SUITE
    report = directory / f"sample-{number}.json"
    cmd = [
        "node", "node_modules/vitest/vitest.mjs", "run", "--config",
        "vitest.integration.config.ts", f"tests/integration/{suite}",
        "--reporter=json", f"--outputFile={report}", "-t", "|".join(cases.values()),
    ]
    # 失败报文可能包含子进程启动参数。共享输出只保留测试号、状态与脱敏分类。
    started = monotonic()
    process = subprocess.run(cmd, cwd=ROOT, env=env, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, check=False)
    assertions = []
    if report.is_file():
        for suite_result in json.loads(report.read_text())["testResults"]:
            assertions.extend(suite_result["assertionResults"])

    outcomes = {}
    for key, title in cases.items():
        matches = [case for case in assertions if case["title"].startswith(title)]
        if len(matches) != 1:
            outcomes[key] = "missing"
            continue
        case = matches[0]
        status = case["status"]
        if status == "failed":
            reason = " ".join(case.get("failureMessages", []))
            if "超时" in reason or "timed out" in reason.lower():
                status = "test_timeout"
        outcomes[key] = status
    result = {"sample": number, "cases": outcomes, "vitest_exit": process.returncode,
              "elapsed_s": round(monotonic() - started, 2)}
    print(json.dumps(result), flush=True)
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pg-bin", type=Path, required=True)
    parser.add_argument("--group", choices=GROUPS, required=True)
    parser.add_argument("--samples", type=int, default=1)
    parser.add_argument("--jobs", type=int, default=1)
    args = parser.parse_args()
    if args.samples < 1 or not 1 <= args.jobs <= args.samples:
        parser.error("要求 1 <= jobs <= samples")
    if args.group == "sdk" and args.jobs != 1:
        parser.error("SDK 套件会核对同库角色权限，要求串行")
    with tempfile.TemporaryDirectory(prefix="hoox-recovery-") as temp:
        directory = Path(temp)
        data = directory / "database"
        password = secrets.token_hex(24)
        pwfile = directory / "password"
        pwfile.write_text(password)
        pg_bin = args.pg_bin.resolve()
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        subprocess.run([pg_bin / "initdb", "-D", data, "-U", "baseline",
                        "--auth=scram-sha-256", "--encoding=UTF8", "--no-locale",
                        f"--pwfile={pwfile}"], stdout=subprocess.DEVNULL, check=True)
        pwfile.unlink()
        ctl = [pg_bin / "pg_ctl", "-D", data, "-w"]
        subprocess.run([*ctl, "-l", directory / "postgres.log", "-o",
                        f"-h 127.0.0.1 -p {port} -k '{temp}'", "start"],
                       stdout=subprocess.DEVNULL, check=True)
        try:
            env = {key: os.environ[key] for key in ("PATH", "HOME", "TMPDIR", "LANG")
                   if key in os.environ}
            env["DATABASE_BOOTSTRAP_URL"] = f"postgres://baseline:{password}@127.0.0.1:{port}/postgres"
            if args.group == "sdk":
                subprocess.run([
                    pg_bin / "psql", "-h", "127.0.0.1", "-p", str(port), "-U", "baseline",
                    "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c",
                    "REVOKE ALL ON SCHEMA public FROM PUBLIC; "
                    "REVOKE CONNECT,TEMPORARY ON DATABASE postgres FROM PUBLIC",
                ], env={**env, "PGPASSWORD": password}, stdout=subprocess.DEVNULL, check=True)
            with ThreadPoolExecutor(max_workers=args.jobs) as pool:
                samples = list(pool.map(
                    lambda n: run_sample(n, directory, env, args.group),
                    range(1, args.samples + 1),
                ))
            print(json.dumps({key: dict(Counter(s["cases"][key] for s in samples))
                              for key in GROUPS[args.group]}), flush=True)
            return int(any(s["vitest_exit"] or set(s["cases"].values()) != {"passed"}
                           for s in samples))
        finally:
            subprocess.run([*ctl, "-m", "immediate", "stop"], stdout=subprocess.DEVNULL, check=True)


if __name__ == "__main__":
    sys.exit(main())
