"""Install the exact locally verified ZIP into the current macOS user's Applications folder."""
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile
import time
import uuid

from product_release import check, file_sha256


def archive_entries(root):
    if not root.exists():
        return None
    entries = []
    def walk(directory):
        for entry in directory.iterdir():
            name = entry.relative_to(root).as_posix()
            if entry.is_symlink():
                entries.append(("link", name))
            elif entry.is_dir():
                entries.append(("dir", name))
                walk(entry)
            else:
                entries.append(("file", name, entry.stat().st_size))
    walk(root)
    return sorted(entries)


def snapshot(root, archive):
    return ({name: file_sha256(root / name) for name in ("annotation-settings.json", "config.json")
             if (root / name).is_file()}, archive_entries(archive))

archive, receipt = map(Path, sys.argv[1:3])
meta = json.loads(receipt.read_text(encoding="utf-8"))
check(sys.platform == "darwin" and meta["name"] == archive.name, "Incorrect archive or platform")
if len(sys.argv) > 3:
    check(meta["source"] == sys.argv[3], "The verified package source does not match the requested release")
check(file_sha256(archive) == meta["sha256"], "The verified package has changed")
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
def running_pids():
    lines = subprocess.check_output(["/bin/ps", "-axo", "pid=,comm="]).decode().splitlines()
    return [int(pid) for line in lines for pid, _, command in [line.strip().partition(" ")]
            if command.lstrip() == str(binary)]


def running():
    return bool(running_pids())


def request_quit():
    script = """
        ObjC.import('AppKit');
        function run(args) {
            const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(args[0]));
            if (ObjC.unwrap(app.executableURL.path) !== args[1]) return false;
            return app.terminate;
        }
    """
    for pid in running_pids():
        result = subprocess.run(["/usr/bin/osascript", "-l", "JavaScript", "-e", script, str(pid), str(binary)],
                                timeout=15, capture_output=True, text=True)
        check((result.returncode == 0 and result.stdout.strip() == "true") or pid not in running_pids(),
              "macOS could not deliver a normal quit request to AnnotationCapture")
    deadline = time.monotonic() + 60
    while running() and time.monotonic() < deadline:
        time.sleep(0.25)


if target.exists():
    old = plistlib.loads((target / "Contents/Info.plist").read_bytes())
    check(old.get("CFBundleIdentifier") == "edu.memo.annotationcapture", "The destination belongs to another app")
    cache_argument = re.escape(str(cache))
    for pid in running_pids():
        command = subprocess.check_output(["/bin/ps", "-ww", "-p", str(pid), "-o", "command="], text=True).strip()
        if " --userData " in command:
            check(re.search(rf' --userData (?:{cache_argument}|"{cache_argument}")(?= --|$)', command),
                  "The running Mac application uses a different data directory")
    if running():
        request_quit()
    check(not running(),
          "AnnotationCapture did not finish saving and quit within the update window")
settings_file = cache / "annotation-settings.json"
settings = json.loads(settings_file.read_bytes()) if settings_file.is_file() else {}
archive_root = Path(settings.get("archiveRoot") or cache / "Archive")
check(archive_root.is_absolute(), "Cannot confirm the original archive directory")
expected_settings, expected_archive = snapshot(cache, archive_root)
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
        request.write_text(json.dumps(dict(version=meta["version"], appRoot=str(binary.parent), profileGuard=1,
                                           dataRoot=str(cache), archiveRoot=str(archive_root))), encoding="utf-8")
        subprocess.run(["/usr/bin/open", "-g", "-j", "-a", str(target), "--args", "--background",
                        "--userData", str(cache), "--archiveRoot", str(archive_root), "--updateReceipt", str(request)], check=True)
        # macOS may require more than one user-authorized Keychain request
        # before Electron finishes startup. Keep the transaction open while
        # those requests are resolved instead of starting rollback mid-auth.
        deadline = time.monotonic() + 180
        while time.monotonic() < deadline:
            if (ticket / "healthy.json").exists():
                break
            time.sleep(0.25)
        check((ticket / "healthy.json").is_file(), "Application startup health receipt missing after 180 seconds")
        health = json.loads((ticket / "healthy.json").read_text())
        check(health["version"] == meta["version"] and running(), "Installed application failed its startup health check")
        check(health["dataRoot"] == str(cache) and health["archiveRoot"] == str(archive_root),
              "Startup used a different data or archive directory")
        check(not settings.get("encryptedSession") or health["loggedIn"] is True, "Existing login could not be restored")
        confirmed_settings, confirmed_archive = snapshot(cache, archive_root)
        check(all(confirmed_settings.get(name) == digest for name, digest in expected_settings.items()),
              "Existing settings changed during startup")
        check(confirmed_archive == expected_archive, "Existing archives changed during startup")
        state = cache / ("installed-" + str(os.getpid()) + ".tmp")
        state.write_bytes(receipt.read_bytes())
        state.replace(installed)
        (ticket / "receipt.json").write_text(json.dumps(dict(status="installed", version=meta["version"],
            profileVerified=True, loginPreserved=bool(settings.get("encryptedSession")))), encoding="utf-8")
    except BaseException:
        if running():
            request_quit()
        if running():
            raise RuntimeError("New application is running without a confirmed health receipt; retained the previous app at " + str(backup))
        if target.exists():
            target.rename(candidate)
        if backup:
            backup.rename(target)
            subprocess.run(["/usr/bin/open", "-g", "-j", "-a", str(target), "--args", "--background",
                            "--userData", str(cache), "--archiveRoot", str(archive_root)], check=True)
        raise
print("Installed " + str(target) + " " + meta["version"])
