"""Validate the built ARM64 archive on macOS; emit a receipt tied to its bytes."""
import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import subprocess
import tempfile

from product_release import SHA, VERSION, check

p = argparse.ArgumentParser(description=__doc__)
p.add_argument("archive", type=Path)
p.add_argument("version")
p.add_argument("source")
p.add_argument("receipt", type=Path)
p.add_argument("--public", action="store_true")
a = p.parse_args()
check(VERSION.fullmatch(a.version) and SHA.fullmatch(a.source), "Invalid source or version")
with tempfile.TemporaryDirectory(prefix="ac-mac-verify-") as temp:
    subprocess.run(["/usr/bin/ditto", "-x", "-k", str(a.archive), temp], check=True)
    app = Path(temp, "AnnotationCapture.app")
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    check(info["CFBundleIdentifier"] == "edu.memo.annotationcapture" and
          info["CFBundleShortVersionString"] == a.version and info.get("ACSourceCommit") == a.source,
          "Unexpected app version or source commit")
    binary = app / "Contents/MacOS" / info["CFBundleExecutable"]
    check(subprocess.check_output(["/usr/bin/lipo", "-archs", str(binary)]).strip() == b"arm64", "Invalid architecture")
    subprocess.run(["/usr/bin/codesign", "--verify", "--strict", "--deep", str(app)], check=True)
    if a.public:
        details = subprocess.check_output(["/usr/bin/codesign", "-dv", "--verbose=4", str(app)], stderr=subprocess.STDOUT)
        check(b"Authority=Developer ID Application:" in details, "Developer ID signature required")
        assessment = subprocess.check_output(["/usr/sbin/spctl", "--assess", "--type", "execute", "-vv", str(app)], stderr=subprocess.STDOUT)
        check(b"Notarized Developer ID" in assessment, "Notarized Developer ID required")
        subprocess.run(["/usr/bin/xcrun", "stapler", "validate", str(app)], check=True)
with a.archive.open("rb") as f:
    digest = hashlib.file_digest(f, "sha256").hexdigest() if hasattr(hashlib, "file_digest") else None
if digest is None:
    h = hashlib.sha256()
    with a.archive.open("rb") as f:
        for chunk in iter(lambda: f.read(1024*1024), b""):
            h.update(chunk)
    digest = h.hexdigest()
a.receipt.write_text(json.dumps(dict(version=a.version, source=a.source, name=a.archive.name, sha256=digest,
                                    gatekeeper="accepted" if a.public else "local"), indent=2) + "\n", encoding="utf-8")
