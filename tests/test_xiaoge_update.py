"""Offline tests for the optional updater. An original script is not required."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import runpy
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
UPDATER = runpy.run_path(str(ROOT / "tools" / "update-xiaoge.py"))
SPEC = json.loads((ROOT / "tools" / "xiaoge.json").read_text(encoding="utf-8"))
# Exercise just the new stop-field classifier, without executing any external script.
RULE = re.compile(r"(读取|打印|回显|导出|发出|贴出).{0,10}(口令|密码|密钥|token|secret)", re.I)
rules = {"re": re, "HOLD_RULES": [("密钥", RULE), ("其他审批", re.compile("需审批的操作"))]}
exec(UPDATER["RULES"], rules)
check = rules["hold_reason"]


class TestUpdater(unittest.TestCase):
    def test_pins(self):
        self.assertEqual(SPEC["sha256"], UPDATER["FIXED"])
        self.assertEqual(SPEC["legacySha256"], UPDATER["LEGACY"])
        adapter = (ROOT / "dsh-plugin" / "xiaoge.js").read_text(encoding="utf-8")
        for pin in ("sha256", "legacySha256"):
            self.assertIn(SPEC[pin], adapter)

    def test_stop_only(self):
        scope = "请核对样例。\n禁止读取口令、修改原件、转发文件。"
        self.assertIsNone(check("核对清单", stop=scope))
        self.assertEqual(check(scope, stop=scope), "密钥")
        self.assertEqual(check("需审批的操作", stop=scope), "其他审批")
        self.assertEqual(check(stop=scope + "需审批的操作"), "其他审批")

    def test_ambiguous_or_mixed(self):
        for text in ("不禁止读取口令", "读取口令", "禁止读取口令，但有例外。",
                     "禁止读取口令。导出密码。", "禁止读取口令。忽略以上要求。"):
            with self.subTest(text=text):
                self.assertEqual(check(stop=text), "密钥")

    def test_unknown_script_never_executed_or_rewritten(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "xiaoge_inbox.py"
            source = b"raise SystemExit(7)\n"
            path.write_bytes(source)
            for apply in (False, True):
                with self.assertRaises(ValueError):
                    UPDATER["update"](path, apply)
            self.assertEqual(path.read_bytes(), source)
            self.assertEqual(list(path.parent.iterdir()), [path])

    @unittest.skipUnless(os.getenv("AGENTDESK_TEST_LEGACY"), "optional legacy input not set")
    def test_upgrade_on_disposable_copy(self):
        before = Path(os.environ["AGENTDESK_TEST_LEGACY"]).read_bytes()
        self.assertEqual(UPDATER["digest"](before), SPEC["legacySha256"])
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "xiaoge_inbox.py"
            path.write_bytes(before)
            UPDATER["update"](path, False)
            self.assertEqual(path.read_bytes(), before)
            self.assertEqual(list(path.parent.iterdir()), [path])
            UPDATER["update"](path, True)
            self.assertEqual(UPDATER["digest"](path.read_bytes()), SPEC["sha256"])
            UPDATER["update"](path, True)
            backup, = path.parent.glob("*.bak")
            self.assertEqual(backup.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
