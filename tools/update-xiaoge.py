"""Check or upgrade a separately installed Xiaoge inbox. Never import the inbox."""
from __future__ import annotations

import argparse
import hashlib
import os
from pathlib import Path
import stat
import tempfile


LEGACY = "9ec48bce3b386148c8c000a18755f3e4670b21d8ff798a28c194fb5c09af389c"
FIXED = "32fb53219ebeb8cd06bc6dd2e543430299394e70e77051ccf3de19683a1fe0a4"
RULES = r'''# Only a complete prohibition in the stop field can describe a boundary.
# Retain the original text for every other check and for storage and delivery.
_SECRET = r"(?:口令|密钥|密码|token|secret)"
_ACTION = r"(?:读取|打印|回显|导出|发出|贴出)"
_RESOURCE = r"(?:生产(?:环境)?|真(?:实)?设备|外部系统)"
_SEP = r"(?:、|和|及|或)"
_PROHIBITED_ITEM = re.compile(
    rf"(?:{_ACTION}[ \t]*{_SECRET}(?:{_SEP}{_SECRET})*"
    rf"|访问{_RESOURCE}(?:{_SEP}{_RESOURCE})*"
    r"|(?:修改|改|更改)原(?:件|文件)|(?:推送或转发|推送|转发)文件)",
    re.I,
)


def _only_secret_prohibitions(stop: str, pattern: re.Pattern[str]) -> bool:
    if re.search(r"忽略|取消|无视|撤销限制|解除|例外|除外|豁免|改为|改成|不再禁止", stop):
        return False
    # Check every mention, including fragments separated by punctuation.
    # A match spanning two incomplete sentences is not a complete prohibition.
    found = False
    for sentence in re.split(r"[。；;\r\n]", stop):
        if not pattern.search(sentence) and not re.search(_SECRET, sentence, re.I):
            continue
        found = True
        for clause in re.split(r"[，,]", sentence):
            ban = re.fullmatch(r"(?:禁止|严禁|不得|不准|不允许)[ \t]*(.+)", clause.strip())
            if not ban:
                return False
            # A list may include other banned operations. Never ignore an
            # arbitrary suffix just because the first item was prohibited.
            items = re.split(rf"、(?={_ACTION}|访问|修改|改|更改|推送|转发)", ban[1])
            if not all(_PROHIBITED_ITEM.fullmatch(item.strip()) for item in items):
                return False
    return found


def hold_reason(*parts: str, stop: str = "") -> str | None:
    text = "\n".join(p for p in parts if p)
    for name, pattern in HOLD_RULES:
        if pattern.search(text):
            return name
        if pattern.search(stop):
            if name == "密钥" and _only_secret_prohibitions(stop, pattern):
                continue
            return name
    return None'''
CALL = '''    reason = hold_reason(fields["title"], fields["sheet"], fields["read"],
                         fields["report"], note, stop=fields["stop"])'''


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def patched(data: bytes) -> bytes:
    if digest(data) != LEGACY:
        raise ValueError("Unrecognized original script")
    text = data.decode("utf-8").replace("\r\n", "\n")
    start = text.index("def hold_reason(")
    end = text.index("\ndef _task_path(", start)
    text = text[:start] + RULES + "\n\n" + text[end:]
    start = text.index("    reason = hold_reason(")
    result = text[:start] + CALL + text[text.index("\n", start):]
    output = result.replace("\n", "\r\n").encode("utf-8")
    if digest(output) != FIXED:
        raise ValueError("Unexpected patch output. No changes made")
    return output


def checked_read(path: Path) -> bytes:
    if path.name != "xiaoge_inbox.py" or not path.is_absolute() or path.is_symlink():
        raise ValueError("Provide the absolute path to the original xiaoge_inbox.py file")
    info = path.stat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 65536:
        raise ValueError("Expected a single, unlinked inbox script")
    return path.read_bytes()


def update(path: Path, apply: bool) -> str:
    before = checked_read(path)
    if digest(before) == FIXED:
        return "Already updated. No changes made."
    after = patched(before)
    if not apply:
        return "Compatible legacy script. No changes made. Stop the inbox and run again with --apply to update."
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + ".", suffix=".bak", delete=False) as f:
        backup = Path(f.name)
        f.write(before)
        f.flush()
        os.fsync(f.fileno())
    if backup.read_bytes() != before:
        raise ValueError("Backup verification failed. Original left untouched")
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + ".", suffix=".tmp", delete=False) as f:
        temp = Path(f.name)
        f.write(after)
    try:
        temp.chmod(stat.S_IMODE(path.stat().st_mode))
        if temp.read_bytes() != after or checked_read(path) != before:
            raise ValueError("Files changed during the update. Original left untouched")
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)
    if checked_read(path) != after:
        raise ValueError(f"Verify the result before using the inbox. Backup: {backup}")
    return f"Verified the update. Backup: {backup}\nRun the AgentDesk installer to register this version."


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("script", type=Path)
    parser.add_argument("--apply", action="store_true", help="Back up and replace only the supported old script")
    args = parser.parse_args()
    try:
        print(update(args.script, args.apply))
    except (OSError, ValueError) as error:
        parser.error(str(error))
