"""Prepare release assets from the tested desktop and standalone editor builds."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile

from product_release import ROOT, SHA, VERSION, check, encoded, extension_asset_name, file_sha256

BUNDLER = ROOT / "scripts/build-inputs/bundle_whiteboard.py"


def web_export(build, output, source):
    # Give the whiteboard packager its own output directory.
    with tempfile.TemporaryDirectory(prefix="ac-editor-") as temp:
        base = Path(temp)
        (base / "web").mkdir()
        (base / "scripts").mkdir()
        script = base / "scripts/bundle_whiteboard.py"
        shutil.copyfile(BUNDLER, script)
        subprocess.run([sys.executable, str(script), str(build.resolve()), str(ROOT / "docs/whiteboard/v4"), source], check=True)
        module = (base / "web/whiteboard-editor.js").read_text(encoding="utf-8")
        header, marker, body = module.partition("export const whiteboardDocument = ")
        check(marker and source in header, "Unexpected website whiteboard export")
        html = json.loads(body.strip().removesuffix(";"))
        (output / "whiteboard.html").write_bytes(html.encode())
        license_text = (base / "web/whiteboard-license.txt").read_bytes()
        notices = (ROOT / "THIRD_PARTY_NOTICES.md").read_bytes()
        markeron = notices.split(b"## Hold to snap", 1)[1]
        (output / "whiteboard-license.txt").write_bytes(
            license_text + b"\n\n## Hold to snap" + markeron
        )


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
    extension_name = extension_asset_name(args.version)
    marker = "resources/math-academy-extension/"
    with ZipFile(dest / names[0]) as windows, ZipFile(dest / extension_name, "w", compression=8) as archive:
        archive.writestr("LICENSE", subprocess.check_output(["git", "show", args.source + ":LICENSE"], cwd=ROOT))
        for name in windows.namelist():
            if marker not in name or name.endswith("/"):
                continue
            path = name.split(marker, 1)[1]
            check(path and not path.startswith("/") and ".." not in path.split("/") and "\\" not in path, "Unsafe extension path")
            archive.writestr("browser/" + path, windows.read(name))
    with ZipFile(dest / extension_name) as extension, ZipFile(dest / names[0]) as windows:
        browser_files = {name.removeprefix("browser/"): extension.read(name)
                         for name in extension.namelist() if name.startswith("browser/") and not name.endswith("/")}
        check({"host.js", "whiteboard.html", "editor.js", "editor.css",
               "mathjax/index.html", "mathjax/render.js", "mathjax/startup.js",
               "mathjax/stix2/svg.js", "mathjax/newcm/svg.js"}.issubset(browser_files), "Incomplete browser build")
        for path in subprocess.check_output(["git", "ls-tree", "-r", "--name-only", args.source, "browser"], cwd=ROOT, text=True).splitlines():
            original = subprocess.check_output(["git", "show", args.source + ":" + path], cwd=ROOT)
            check(browser_files[path.removeprefix("browser/")].replace(b"\r\n", b"\n") == original.replace(b"\r\n", b"\n"),
                  "Mismatched extension source: " + path)
        bundled_files = {name.split(marker, 1)[1]: windows.read(name)
                         for name in windows.namelist() if marker in name and not name.endswith("/")}
        check(browser_files == bundled_files, "Bundled and standalone extensions differ")
        extension_version = json.loads(browser_files["manifest.json"])["version"]
    names.append(extension_name)
    sums = {name: file_sha256(dest / name) for name in names}
    (dest / "SHA256SUMS.txt").write_bytes("".join(f"{value}  {name}\n" for name, value in sums.items()).encode())
    info = dict(version=args.version, sourceCommit=args.source, sha256=sums,
                macDistribution="developer-id" if args.signed_mac else "local-arm64",
                extensionVersion=extension_version)
    if args.signed_mac:
        check(sums.get(receipt["name"]) == receipt["sha256"], "Mac archive changed after assessment")
        info["macGatekeeper"] = receipt["gatekeeper"]
    info["macValidation"] = receipt
    (dest / "build-info.json").write_bytes(encoded(info))


if __name__ == "__main__":
    main()
