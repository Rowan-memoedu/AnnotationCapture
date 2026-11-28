"""Install the exact locally verified ZIP into the current macOS user's Applications folder."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import time
import uuid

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
def running():
    processes = subprocess.check_output(["/bin/ps", "-axo", "comm="]).decode().splitlines()
    return str(binary) in (item.strip() for item in processes)


if target.exists():
    old = plistlib.loads((target / "Contents/Info.plist").read_bytes())
    check(old.get("CFBundleIdentifier") == "edu.memo.annotationcapture", "The destination belongs to another app")
    if running() and old.get("ACLocalUpdateProtocol") == 1:
        subprocess.run([str(binary), "--background", "--quitForLocalUpdate"], timeout=15, check=True)
        for attempt in range(12):
            if not running():
                break
            time.sleep(0.25)
    check(not running(),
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
        ticket = cache / "Updates" / str(uuid.uuid4())
        ticket.mkdir(parents=True)
        request = ticket / "request.json"
        request.write_text(json.dumps(dict(version=meta["version"], appRoot=str(binary.parent))), encoding="utf-8")
        subprocess.run(["/usr/bin/open", "-g", "-j", "-a", str(target), "--args", "--background", "--updateReceipt", str(request)], check=True)
        for attempt in range(100):
            if (ticket / "healthy.json").exists():
                break
            time.sleep(0.25)
        health = json.loads((ticket / "healthy.json").read_text())
        check(health["version"] == meta["version"] and running(), "Installed application failed its startup health check")
        state = cache / ("installed-" + str(os.getpid()) + ".tmp")
        state.write_bytes(receipt.read_bytes())
        state.replace(installed)
    except BaseException:
        if running():
            raise RuntimeError("New application is running without a confirmed health receipt; retained the previous app at " + str(backup))
        if target.exists():
            target.rename(candidate)
        if backup:
            backup.rename(target)
        raise
print("Installed " + str(target) + " " + meta["version"])
