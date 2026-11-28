"""Publish or resume the draft for one tested commit after every required target is ready."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

from product_release import REPO, SHA, VERSION, check, git, previous, read_public, run, verified_desktop


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("version")
    p.add_argument("source")
    p.add_argument("directory", type=Path)
    p.add_argument("--gateway", action="store_true")
    p.add_argument("--public-mac", action="store_true")
    a = p.parse_args()
    check(VERSION.fullmatch(a.version) and SHA.fullmatch(a.source), "Invalid release identity")
    _, prior = previous()
    if prior:
        git("merge-base", "--is-ancestor", prior["source"], a.source)
        if any(asset["name"].endswith("-macos-arm64.zip") for asset in prior["desktop"]["assets"]):
            check(a.public_mac, "The signed Mac target is already active")
    if a.gateway:
        health = json.loads(read_public("https://124.221.144.155/annotationcapture/api/health"))
        check(health.get("implementationSha256") == hashlib.sha256(run("git", "show", a.source + ":gateway/server.py")).hexdigest(),
              "The private gateway deployment has not acknowledged this source")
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
    # List drafts with the maintainer identity; never mistake a missing public tag for a new draft.
    entries = json.loads(run("gh", "api", "--paginate", "--slurp", f"repos/{REPO}/releases?per_page=100"))
    existing = next((r for page in entries for r in page if r["tag_name"] == tag), None)
    if existing and not existing["draft"]:
        verified_desktop(a.version, a.source, a.public_mac)
        return
    if existing:
        check(existing["target_commitish"] == a.source, "A draft for another source already owns this tag")
    else:
        subprocess.run(["gh", "release", "create", tag, "-R", REPO, "--target", a.source, "--draft",
                        "--title", "AnnotationCapture " + a.version, "--notes", "安装包、对应源码及 SHA-256 校验文件见附件。"], check=True)
    files = [str(a.directory / n) for n in names]
    subprocess.run(["gh", "release", "upload", tag, "-R", REPO, *files, "--clobber"], check=True)
    release = json.loads(run("gh", "release", "view", tag, "-R", REPO, "--json", "assets,isDraft,targetCommitish"))
    check(release["isDraft"] and release["targetCommitish"] == a.source, "Draft changed before publication")
    remote = {item["name"]: item for item in release["assets"]}
    check(set(remote) == set(names), "Unexpected or missing draft asset")
    for name in names:
        with (a.directory / name).open("rb") as file:
            digest = "sha256:" + hashlib.file_digest(file, "sha256").hexdigest()
        check(remote[name]["digest"] == digest, "Draft asset differs: " + name)
    subprocess.run(["gh", "release", "edit", tag, "-R", REPO, "--draft=false", "--latest"], check=True)


if __name__ == "__main__":
    main()
