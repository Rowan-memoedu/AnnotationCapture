"""Publish or resume the draft for one tested commit after every required target is ready."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

from product_release import REPO, SHA, VERSION, check, check_tag, gateway_ready, git, previous, run, verified_desktop


def digest(path):
    with path.open("rb") as file:
        return "sha256:" + hashlib.file_digest(file, "sha256").hexdigest()


def ensure_draft(version, source):
    tag = "v" + version
    check_tag(tag, source)
    entries = json.loads(run("gh", "api", "--paginate", "--slurp", f"repos/{REPO}/releases?per_page=100"))
    existing = next((r for page in entries for r in page if r["tag_name"] == tag), None)
    if existing:
        if existing["draft"]:
            check(existing["target_commitish"] == source, "A draft for another source already owns this tag")
        return existing["draft"]
    subprocess.run(["gh", "release", "create", tag, "-R", REPO, "--target", source, "--draft",
                    "--title", "AnnotationCapture " + version, "--notes", "安装包、对应源码及 SHA-256 校验文件见附件。"], check=True)
    return True


def upload_missing(tag, source, directory, names):
    def remote():
        release = json.loads(run("gh", "release", "view", tag, "-R", REPO, "--json", "assets,isDraft,targetCommitish"))
        check(release["isDraft"] and release["targetCommitish"] == source, "Draft changed before publication")
        return {item["name"]: item["digest"] for item in release["assets"]}
    assets = remote()
    checksums = {name: digest(directory / name) for name in names}
    for name, wanted in checksums.items():
        if name in assets:
            check(assets[name] == wanted, "Existing draft asset differs: " + name)
        else:
            subprocess.run(["gh", "release", "upload", tag, "-R", REPO, str(directory / name)], check=True)
    assets = remote()
    check(all(assets.get(name) == value for name, value in checksums.items()), "Draft changed during upload")
    return set(assets)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("version")
    p.add_argument("source")
    p.add_argument("directory", type=Path)
    p.add_argument("--gateway", action="store_true")
    p.add_argument("--public-mac", action="store_true")
    p.add_argument("--stage-signed-mac", action="store_true")
    a = p.parse_args()
    check(VERSION.fullmatch(a.version) and SHA.fullmatch(a.source), "Invalid release identity")
    if a.stage_signed_mac:
        name = f"AnnotationCapture-{a.version}-macos-arm64.zip"
        receipt = json.loads((a.directory / "mac-local-receipt.json").read_bytes())
        check(receipt.get("gatekeeper") == "accepted" and receipt["source"] == a.source and
              receipt["version"] == a.version and receipt["name"] == name and
              digest(a.directory / name) == "sha256:" + receipt["sha256"], "Missing signed Mac acceptance")
        if ensure_draft(a.version, a.source):
            upload_missing("v" + a.version, a.source, a.directory, [name])
        else:
            verified_desktop(a.version, a.source, True)
        return
    _, prior = previous()
    if prior:
        git("merge-base", "--is-ancestor", prior["source"], a.source)
        if any(asset["name"].endswith("-macos-arm64.zip") for asset in prior["desktop"]["assets"]):
            check(a.public_mac, "The signed Mac target is already active")
    if a.gateway:
        check(gateway_ready(a.source), "The private gateway deployment has not acknowledged this source")
    info = json.loads((a.directory / "build-info.json").read_text(encoding="utf-8"))
    check(info["version"] == a.version and info["sourceCommit"] == a.source, "Invalid build provenance")
    check(info["macValidation"]["source"] == a.source and info["macValidation"]["version"] == a.version and
          info["macValidation"]["gatekeeper"] == ("accepted" if a.public_mac else "local"),
          "Missing Mac validation for this build")
    tag = "v" + a.version
    prefix = "AnnotationCapture-" + a.version
    names = [prefix + "-windows-x64.zip", prefix + "-source.zip", "SHA256SUMS.txt", "build-info.json"]
    if a.public_mac:
        names.append(prefix + "-macos-arm64.zip")
    if not ensure_draft(a.version, a.source):
        verified_desktop(a.version, a.source, a.public_mac)
        return
    check(upload_missing(tag, a.source, a.directory, names) == set(names), "Unexpected draft asset")
    subprocess.run(["gh", "release", "edit", tag, "-R", REPO, "--draft=false", "--latest"], check=True)


if __name__ == "__main__":
    main()
