"""Cache the current Windows release for networks that cannot reach GitHub's asset CDN."""

import hashlib
from http.client import HTTPException
import json
import os
import re
import tempfile
import threading
import time
import urllib.parse
import urllib.request


REPO = "Rowan-memoedu/AnnotationCapture"
CHANNEL = f"https://raw.githubusercontent.com/{REPO}/release-channel/current.json"
PACKAGE_HASH = re.compile(r"[a-f0-9]{64}")


class ReleaseRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urllib.parse.urlsplit(newurl)
        if (urllib.parse.urlsplit(req.full_url).netloc != "github.com"
                or target.scheme != "https" or target.netloc != "release-assets.githubusercontent.com"):
            raise OSError("Unexpected release redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class WindowsUpdateMirror:
    def __init__(self, directory):
        self.directory = directory
        self.opener = urllib.request.build_opener(ReleaseRedirect())
        self.lock = threading.Lock()
        self.refresh_at = 0
        self.release = None
        self.retry_at = 0

    def fetch(self, url):
        request = urllib.request.Request(url, headers={"User-Agent": "AnnotationCapture-update-mirror"})
        return self.opener.open(request, timeout=12)

    def current(self):
        if time.monotonic() < self.refresh_at:
            return self.release
        self.refresh_at = time.monotonic() + 30
        self.release = None
        with self.fetch(CHANNEL) as response:
            body = response.read(2 * 1024 * 1024 + 1)
        if len(body) > 2 * 1024 * 1024:
            raise ValueError("Oversized release channel")
        channel = json.loads(body)
        desktop = channel["desktop"]
        tag = desktop["tag_name"]
        if channel["schema"] != 1 or desktop["draft"] is not False or not re.fullmatch(r"v\d+\.\d+\.\d+", tag):
            raise ValueError("Invalid release channel")
        name = f"AnnotationCapture-{tag[1:]}-windows-x64.zip"
        matches = [item for item in desktop["assets"] if item["name"] == name]
        if len(matches) != 1:
            raise ValueError("No unique Windows release")
        asset = matches[0]
        digest = asset["digest"].removeprefix("sha256:")
        size = asset["size"]
        url = f"https://github.com/{REPO}/releases/download/{tag}/{name}"
        if (asset["digest"] != f"sha256:{digest}" or not PACKAGE_HASH.fullmatch(digest)
                or type(size) is not int or not 0 < size < 1024 ** 3 or asset["browser_download_url"] != url):
            raise ValueError("Invalid Windows asset")
        self.release = digest, size, url
        return self.release

    def store(self, path, digest, size, url):
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        hash_state = hashlib.sha256()
        remaining = size
        deadline = time.monotonic() + 135
        with tempfile.NamedTemporaryFile(dir=self.directory, suffix=".part", delete=False) as output:
            temp = output.name
            try:
                with self.fetch(url) as response:
                    while block := response.read1(1024 * 1024):
                        remaining -= len(block)
                        if remaining < 0 or time.monotonic() > deadline:
                            raise OSError("Release download exceeded its limits")
                        hash_state.update(block)
                        output.write(block)
                if remaining or hash_state.hexdigest() != digest:
                    raise ValueError("Windows asset failed verification")
                output.close()
                os.replace(temp, path)
            finally:
                if os.path.exists(temp):
                    output.close()
                    os.unlink(temp)
        for prior in self.directory.glob("*.zip"):
            if prior != path and PACKAGE_HASH.fullmatch(prior.stem):
                prior.unlink(missing_ok=True)

    def open(self, digest):
        path = self.directory / f"{digest}.zip"
        with self.lock:
            if path.is_file():
                return path.open("rb")
            if time.monotonic() < self.retry_at:
                raise OSError("Windows release mirror is temporarily unavailable")
            try:
                release = self.current()
                if release is None:
                    raise OSError("Release channel is temporarily unavailable")
                if release[0] != digest:
                    return None
                self.store(path, *release)
                return path.open("rb")
            except (OSError, ValueError, KeyError, TypeError, AttributeError, HTTPException):
                self.retry_at = time.monotonic() + 30
                raise
