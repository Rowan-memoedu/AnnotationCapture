"""Prepare release assets from the tested desktop and standalone editor builds."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from product_release import ROOT, SHA, VERSION, check, encoded, read_public

BUNDLER = "https://raw.githubusercontent.com/memoedu/GraspMemoEdu/40d7ee0d692e1f0355e308c74a6d83e02bc875c2/scripts/bundle_whiteboard.py"


def web_export(build, output, source):
    # Use the website's existing CSP and GPL packager without touching its working tree.
    with tempfile.TemporaryDirectory(prefix="ac-editor-") as temp:
        base = Path(temp)
        (base / "web").mkdir()
        (base / "scripts").mkdir()
        script = base / "scripts/bundle_whiteboard.py"
        script.write_bytes(read_public(BUNDLER))
        subprocess.run([sys.executable, str(script), str(build.resolve()), str(ROOT / "docs/whiteboard/v4"), source], check=True)
        module = (base / "web/whiteboard-editor.js").read_text(encoding="utf-8")
        header, marker, body = module.partition("export const whiteboardDocument = ")
        check(marker and source in header, "Unexpected website whiteboard export")
        html = json.loads(body.strip().removesuffix(";"))
        (output / "whiteboard.html").write_bytes(html.encode())
        shutil.copyfile(base / "web/whiteboard-license.txt", output / "whiteboard-license.txt")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("version")
    p.add_argument("source")
    p.add_argument("output", type=Path)
    p.add_argument("--desktop-dir", type=Path)
    p.add_argument("--web-build", type=Path)
    p.add_argument("--signed-mac", action="store_true")
    p.add_argument("--mac-receipt", type=Path)
    args = p.parse_args()
    check(VERSION.fullmatch(args.version) and SHA.fullmatch(args.source), "Invalid product identity")
    dest = args.output.resolve()
    dest.mkdir(parents=True, exist_ok=True)
    if args.web_build:
        web_export(args.web_build, dest, args.source)
    if not args.desktop_dir:
        return
    check(args.mac_receipt, "A verified ARM64 package receipt is required")
    receipt = json.loads(args.mac_receipt.read_text(encoding="utf-8"))
    check(receipt["version"] == args.version and receipt["source"] == args.source and
          receipt["gatekeeper"] == ("accepted" if args.signed_mac else "local"), "Mac receipt does not match")
    prefix = "AnnotationCapture-" + args.version
    names = [prefix + "-windows-x64.zip"]
    if args.signed_mac:
        names.append(prefix + "-macos-arm64.zip")
    for name in names:
        shutil.copyfile(args.desktop_dir / name, dest / name)
    name = prefix + "-source.zip"
    subprocess.run(["git", "archive", "--format=zip", "--prefix=" + prefix + "/",
                    "-o", str(dest / name), args.source], cwd=ROOT, check=True)
    names.append(name)
    sums = {}
    for name in names:
        with (dest / name).open("rb") as file:
            sums[name] = hashlib.file_digest(file, "sha256").hexdigest()
    (dest / "SHA256SUMS.txt").write_bytes("".join(f"{value}  {name}\n" for name, value in sums.items()).encode())
    info = dict(version=args.version, sourceCommit=args.source, sha256=sums,
                macDistribution="developer-id" if args.signed_mac else "local-arm64",
                extensionVersion=json.loads((ROOT / "browser/math-academy/manifest.json").read_text(encoding="utf-8"))["version"])
    if args.signed_mac:
        check(sums.get(receipt["name"]) == receipt["sha256"], "Mac archive changed after assessment")
        info["macGatekeeper"] = receipt["gatekeeper"]
    info["macValidation"] = receipt
    (dest / "build-info.json").write_bytes(encoded(info))


if __name__ == "__main__":
    main()
