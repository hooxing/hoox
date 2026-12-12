import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class InstallTraceTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        self.checker = Path(__file__).with_name("check-install-trace.py")

    def run_checker(self, *args):
        return subprocess.run([sys.executable, self.checker, *args], capture_output=True, check=False)

    def write_trace(self, command, *, starts_at=1, has_more=False):
        records = []
        for index, event_type in enumerate(("tool_execution_start", "tool_execution_end")):
            records.append({
                "type": event_type,
                "sequence": starts_at + index,
                "agentThreadId": "",
                "agentTurnId": "",
                "event": {"toolName": "exec_command", "toolCallId": "synthetic", "args": {"cmd": command}},
            })
        path = self.directory / "trajectory.json"
        path.write_text(json.dumps({"data": {"hasMore": has_more, "events": records}}), encoding="utf-8")
        return path

    def test_interactive_snapshot_is_not_an_install(self):
        trace = self.write_trace("agent-browser --session smoke snapshot -i")
        self.assertEqual(self.run_checker(trace).returncode, 0)

    def test_common_installers_are_rejected_without_echoing_the_command(self):
        for command in (
            "python3 -m pip install example",
            "uv pip install example",
            "npm -g install example",
            "pnpm add example",
            "sudo apt-get -y install example",
            "playwright install chromium",
            "npx example",
        ):
            with self.subTest(command=command):
                result = self.run_checker(self.write_trace(command))
                self.assertEqual(result.returncode, 1)
                self.assertNotIn(command.encode(), result.stderr)

    def test_missing_events_or_pages_fail(self):
        self.assertEqual(self.run_checker(self.write_trace("pwd", starts_at=2)).returncode, 1)
        self.assertEqual(self.run_checker(self.write_trace("pwd", has_more=True)).returncode, 1)

    def test_bash_trace_requires_commands_and_rejects_an_install(self):
        trace = self.directory / "bash.log"
        trace.write_text("", encoding="utf-8")
        self.assertEqual(self.run_checker("--bash-trace", trace).returncode, 1)
        trace.write_text("+ agent-browser snapshot -i\n", encoding="utf-8")
        self.assertEqual(self.run_checker("--bash-trace", trace).returncode, 0)
        trace.write_text("+ pip3 install example\n", encoding="utf-8")
        self.assertEqual(self.run_checker("--bash-trace", trace).returncode, 1)


if __name__ == "__main__":
    unittest.main()
