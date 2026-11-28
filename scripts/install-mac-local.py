"""Install the exact locally verified ZIP into the current macOS user's Applications folder."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import time

from product_release import check

archive, receipt = map(Path, sys.argv[1:3])
meta = json.loads(receipt.read_text(encoding="utf-8"))
check(sys.platform == "darwin" and meta["name"] == archive.name, "Incorrect archive or platform")
digest = hashlib.sha256()
with archive.open("rb") as stream:
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(chunk)
check(digest.hexdigest() == meta["sha256"], "The verified package has changed")
apps = Path.home() / "Applications"
apps.mkdir(exist_ok=True)
target = apps / "AnnotationCapture.app"
check(not target.is_symlink(), "The destination app is a symbolic link")
cache = Path.home() / "Library/Application Support/AnnotationCapture"
cache.mkdir(parents=True, exist_ok=True)
installed = cache / "installed-release.json"
if installed.exists() and target.exists() and json.loads(installed.read_text()) == meta:
    subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", str(target)], check=True)
    print("Installed package already matches " + meta["version"])
    sys.exit(0)
binary = target / "Contents/MacOS/AnnotationCapture"
if target.exists():
    old = plistlib.loads((target / "Contents/Info.plist").read_bytes())
    check(old.get("CFBundleIdentifier") == "edu.memo.annotationcapture", "The destination belongs to another app")
    running = subprocess.check_output(["/bin/ps", "-axo", "comm="]).decode().splitlines()
    check(str(binary) not in (p.strip() for p in running),
          "Finish the current Mac session and quit AnnotationCapture before installing the staged ZIP")
with tempfile.TemporaryDirectory(prefix=".annotation-install-", dir=apps) as stage:
    subprocess.run(["/usr/bin/ditto", "-x", "-k", str(archive.resolve()), stage], check=True)
    candidate = Path(stage) / target.name
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", "--deep", str(candidate)], check=True)
    info = plistlib.loads((candidate / "Contents/Info.plist").read_bytes())
    check(info["CFBundleShortVersionString"] == meta["version"] and
          info["CFBundleIdentifier"] == "edu.memo.annotationcapture", "Unexpected app in archive")
    backup = None
    if target.exists():
        backup = Path.home() / "Agent/Quarantine/AnnotationCapture" / str(time.time_ns()) / target.name
        backup.parent.mkdir(parents=True)
        target.rename(backup)
    try:
        candidate.rename(target)
        subprocess.run(["/usr/bin/codesign", "--verify", "--strict", "--deep", str(target)], check=True)
        state = cache / ("installed-" + str(os.getpid()) + ".tmp")
        state.write_bytes(receipt.read_bytes())
        state.replace(installed)
    except BaseException:
        if target.exists():
            target.rename(candidate)
        if backup:
            backup.rename(target)
        raise
print("Installed " + str(target) + " " + meta["version"])
