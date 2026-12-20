"""Build and promote an immutable product version on the existing GitHub release channel."""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

REPO = "Rowan-memoedu/AnnotationCapture"
BRANCH = "release-channel"
GITHUB = "https://github.com/" + REPO
RAW = "https://raw.githubusercontent.com/" + REPO + "/" + BRANCH
API = "https://api.github.com/repos/" + REPO
SHA = re.compile(r"[a-f0-9]{40}")
VERSION = re.compile(r"\d+\.\d+\.\d+")
ROOT = Path(__file__).resolve().parents[1]
GATEWAY_FILES = ("gateway/algebra-requirements.txt", "gateway/annotationcapture.service", "gateway/diagnostic_upload.py", "gateway/equation_solver.py",
                 "gateway/install.py", "gateway/nginx-location.conf", "gateway/server.py", "gateway/windows_update.py")
RELEASE_TOOLS = {"scripts/after-main-sync.ps1", "scripts/gateway-deploy.cjs", "scripts/install-mac-local.py",
                 "scripts/product_release.py", "scripts/test_product_release.py", "scripts/package_release.py",
                 "scripts/stage-calculator.cjs"}


def run(*args, data=None, env=None):
    return subprocess.check_output(args, cwd=ROOT, input=data, env=env)


def git(*args, **kwargs):
    return run("git", *args, **kwargs).decode().strip()


def check(condition, message):
    if not condition:
        raise ValueError(message)


def encoded(obj):
    return (json.dumps(obj, ensure_ascii=False, indent=2) + "\n").encode()


def file_sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def gateway_identity(source):
    digest = hashlib.sha256()
    tracked = set(git("ls-tree", "-r", "--name-only", source, "--", "gateway").splitlines())
    for name in GATEWAY_FILES:
        if name not in tracked:
            continue
        content = run("git", "show", source + ":" + name).replace(b"\r\n", b"\n")
        checksum = hashlib.sha256(content)
        digest.update(name.encode() + b"\0" + checksum.digest())
        if name == "gateway/server.py":
            implementation = checksum.hexdigest()
    return dict(implementationSha256=implementation, deploymentSha256=digest.hexdigest())


def gateway_ready(source):
    expected = gateway_identity(source)
    state = json.loads(read_public("https://124.221.144.155/annotationcapture/api/health"))
    return state.get("status") == "ok" and all(state.get(key) == value for key, value in expected.items())


def public_response(url, timeout):
    request = urllib.request.Request(url, headers={"User-Agent": "AnnotationCapture-release"})
    for delay in (1, 3, 7, None):
        try:
            return urllib.request.urlopen(request, timeout=timeout)
        except urllib.error.HTTPError as error:
            if delay is None or error.code not in (404, 429, 500, 502, 503, 504):
                raise
            error.close()
            time.sleep(delay)


def read_public(url, limit=4 * 1024 * 1024):
    with public_response(url, 50) as res:
        body = res.read(limit + 1)
    check(len(body) <= limit, "Oversized public response")
    return body


def previous():
    ref = git("ls-remote", "--heads", "origin", "refs/heads/" + BRANCH)
    if not ref:
        return None, None
    sha = ref.split()[0]
    git("fetch", "--quiet", "--no-tags", "origin", sha)
    return sha, json.loads(git("show", sha + ":current.json"))


def plan():
    _, prior = previous()
    source = git("rev-parse", "HEAD")
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    requested = package["version"]
    mode = package["macDistribution"]
    check(mode in {"local", "public"}, "Invalid Mac distribution mode")
    public_mac = mode == "public"
    check(VERSION.fullmatch(requested), "Invalid package version")
    changes = []
    if prior:
        if source == prior["source"]:
            return dict(version=prior["version"], source=source, desktop=False, gateway=False, changed=False, publicMac=public_mac)
        git("merge-base", "--is-ancestor", prior["source"], source)
        changes = git("diff", "--name-only", "--no-renames", prior["source"], source).splitlines()
    gateway = any(f in GATEWAY_FILES for f in changes)
    # Calculator changes are tracked by scripts/calculator-source.json.
    desktop = not prior or any(not f.startswith(("gateway/", "docs/", ".github/", "tests/", "scripts/build-inputs/"))
                               and f not in RELEASE_TOOLS and f not in {"AGENTS.md","CONTRIBUTING.md"} and not f.endswith(".md")
                               for f in changes)
    if "docs/release-channel.mjs" in changes:
        desktop = True
    version = requested
    if prior and tuple(map(int, requested.split("."))) <= tuple(map(int, prior["version"].split("."))):
        major, minor, patch = prior["version"].split(".")
        version = f"{major}.{minor}.{int(patch) + 1}"
    return dict(version=version, source=source, desktop=desktop, gateway=gateway, changed=desktop or gateway, publicMac=public_mac)


def inspect_asset(asset, version, name):
    url = f"{GITHUB}/releases/download/v{version}/{name}"
    check(asset["name"] == name and asset["browser_download_url"] == url and
          re.fullmatch(r"sha256:[a-f0-9]{64}", asset.get("digest") or "") and
          0 < asset["size"] < 1024 ** 3, "Unverified release asset: " + name)
    digest = hashlib.sha256()
    size = 0
    sample = bytearray()
    with public_response(url, 150) as response:
        while block := response.read(1024 * 1024):
            size += len(block)
            check(size <= asset["size"], "Oversized download: " + name)
            digest.update(block)
            if name in {"build-info.json", "SHA256SUMS.txt"}:
                check(size < 128 * 1024, "Oversized release metadata")
                sample.extend(block)
    check(size == asset["size"] and "sha256:" + digest.hexdigest() == asset["digest"],
          "Anonymous download checksum mismatch: " + name)
    print(f"Verified {name} ({size} bytes)", flush=True)
    return {key: asset[key] for key in ("name","size","digest","browser_download_url")}, sample


def extension_asset_name(version):
    return f"AnnotationCapture-{version}-chrome-edge-extension.zip"


def verified_desktop(version, source, public_mac):
    tag = "v" + version
    release = json.loads(read_public(API + "/releases/tags/" + tag))
    check(release["tag_name"] == tag and release["draft"] is False and release.get("published_at"),
          "Release is not published")
    check_tag(tag, source, required=True)
    asset_map = {a["name"]: a for a in release["assets"]}
    prefix = "AnnotationCapture-" + version
    names = [prefix + "-windows-x64.zip", prefix + "-source.zip", extension_asset_name(version),
             "build-info.json", "SHA256SUMS.txt"]
    if public_mac:
        names.append(prefix + "-macos-arm64.zip")
    assets, samples = [], {}
    for name in names:
        record, samples[name] = inspect_asset(asset_map[name], version, name)
        assets.append(record)
    info = json.loads(samples["build-info.json"])
    check(info["sourceCommit"] == source and info["version"] == version, "Release source or version mismatch")
    sums = {line.split()[1].lstrip("*"): line.split()[0] for line in samples["SHA256SUMS.txt"].decode("utf-8-sig").splitlines() if line.strip()}
    for item in assets:
        if item["name"].endswith(".zip"):
            check(sums.get(item["name"]) == item["digest"][7:], "SHA256SUMS mismatch: " + item["name"])
    if public_mac:
        check(info.get("macGatekeeper") == "accepted", "Missing signed Mac acceptance")
    return dict(tag_name=tag, draft=False, prerelease=release["prerelease"], source=source, assets=assets)


def check_tag(tag, source, required=False):
    ref = "refs/tags/" + tag
    refs = {name: value for value, name in (line.split() for line in git("ls-remote", "--tags", "origin", ref, ref + "^{}").splitlines())}
    if refs or required:
        check(refs.get(ref + "^{}", refs.get(ref)) == source, "Release tag belongs to another commit or is missing")


def publish_files(old, files, message):
    with tempfile.TemporaryDirectory(prefix="ac-release-index-") as temp:
        env = dict(os.environ, GIT_INDEX_FILE=str(Path(temp, "index")))
        git("read-tree", old if old else "--empty", env=env)
        for name, contents in files.items():
            blob = git("hash-object", "-w", "--stdin", data=contents)
            git("update-index", "--add", "--cacheinfo", f"100644,{blob},{name}", env=env)
        tree = git("write-tree", env=env)
        if old and tree == git("rev-parse", old + "^{tree}"):
            return old
        parents = ["-p", old] if old else []
        new = git("commit-tree", tree, *parents, "-m", message)
        # A normal fast-forward push rejects a concurrent publisher.
        git("push", "origin", new + ":refs/heads/" + BRANCH)
        return new


def promote(args):
    check(VERSION.fullmatch(args.version) and SHA.fullmatch(args.source), "Invalid product identity")
    old, prior = previous()
    if prior and args.source != prior["source"]:
        git("merge-base", "--is-ancestor", prior["source"], args.source)
        check(tuple(map(int, args.version.split("."))) > tuple(map(int, prior["version"].split("."))),
              "A newer product version has already been promoted")
    if prior and args.source == prior["source"]:
        check(args.version == prior["version"], "Source already has another version")
        return
    record = dict(prior or {})
    files = {}
    if not args.service_only:
        if prior and any(a["name"].endswith("-macos-arm64.zip") for a in prior["desktop"]["assets"]):
            check(args.public_mac, "The signed Mac target is already active")
        record["desktop"] = verified_desktop(args.version, args.source, args.public_mac)
        if args.public_mac:
            asset = next(a for a in record["desktop"]["assets"] if a["name"].endswith("-macos-arm64.zip"))
            update = dict(version=args.version, name="AnnotationCapture " + args.version,
                          pub_date=datetime.datetime.now(datetime.timezone.utc).isoformat(), url=asset["browser_download_url"])
            files[f"mac/{args.version}.json"] = encoded(dict(currentRelease=args.version, releases=[dict(version=args.version, updateTo=update)]))
    else:
        check(prior and args.gateway, "Service-only release needs an existing desktop and a deployed gateway")
    if args.web:
        html = (args.web / "whiteboard.html").read_bytes()
        notice = (args.web / "whiteboard-license.txt").read_bytes()
        check(b"annotation-whiteboard:v1" in html and b"Content-Security-Policy" in html and
              args.source.encode() in notice, "Invalid web bundle")
        digest = hashlib.sha256(html).hexdigest()
        if record.get("whiteboard", {}).get("sha256") != digest:
            path = f"web/{args.source}/whiteboard.html"
            files[path] = html
            files[f"web/{args.source}/LICENSE.txt"] = notice
            record["whiteboard"] = dict(source=args.source, url=RAW + "/" + path,
                                        sha256=digest, size=len(html), protocol=1)
    if args.gateway:
        check(gateway_ready(args.source), "Deployed gateway does not match the candidate")
        identity = gateway_identity(args.source)
        record["gateway"] = dict(source=args.source, sha256=identity["implementationSha256"],
                                 deploymentSha256=identity["deploymentSha256"])
    record.update(schema=1, version=args.version, source=args.source)
    files["current.json"] = encoded(record)
    commit = publish_files(old, files, "Promote AnnotationCapture " + args.version)
    print(f"Published {args.version}: {commit}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("plan")
    p = sub.add_parser("promote")
    p.add_argument("version")
    p.add_argument("source")
    p.add_argument("--web", type=Path)
    p.add_argument("--gateway", action="store_true")
    p.add_argument("--service-only", action="store_true")
    p.add_argument("--public-mac", action="store_true")
    args = parser.parse_args()
    if args.command == "plan":
        result = plan()
        print(json.dumps(result))
        if dest := os.environ.get("GITHUB_OUTPUT"):
            with open(dest, "a", encoding="utf-8") as file:
                for key, value in result.items():
                    print(f"{key}={json.dumps(value) if isinstance(value, bool) else value}", file=file)
    else:
        promote(args)


if __name__ == "__main__":
    main()
