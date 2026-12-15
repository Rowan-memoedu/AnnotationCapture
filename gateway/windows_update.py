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
REPO_API = f"https://api.github.com/repos/{REPO}"
CHANNEL = f"https://raw.githubusercontent.com/{REPO}/release-channel/current.json"
CHANNEL_API = f"{REPO_API}/contents/current.json?ref=release-channel"
CHANNEL_API_MEDIA_TYPE = "application/vnd.github.raw+json"
PACKAGE_HASH = re.compile(r"[a-f0-9]{64}")
BINARY_CONTENT_TYPES = {"application/octet-stream", "application/zip"}
CACHE_FILL_TIMEOUT = 25 * 60
REQUEST_WAIT = 135


class ReleaseRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        origin = urllib.parse.urlsplit(req.full_url)
        target = urllib.parse.urlsplit(newurl)
        release_asset_api = origin.netloc == "api.github.com" and re.fullmatch(
            rf"/repos/{re.escape(REPO)}/releases/assets/[1-9]\d*", origin.path)
        if ((origin.netloc != "github.com" and not release_asset_api)
                or target.scheme != "https" or target.netloc != "release-assets.githubusercontent.com"):
            raise OSError("Unexpected release redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class WindowsUpdateMirror:
    def __init__(self, directory):
        self.directory = directory
        self.opener = urllib.request.build_opener(ReleaseRedirect())
        self.lock = threading.Lock()
        self.worker = None
        self.refresh_at = 0
        self.release = None
        self.retry_at = 0

    def fetch(self, url, accept=None, start=0):
        headers = {"User-Agent": "AnnotationCapture-update-mirror"}
        if accept:
            headers["Accept"] = accept
        if start:
            headers["Range"] = f"bytes={start}-"
        request = urllib.request.Request(url, headers=headers)
        return self.opener.open(request, timeout=12)

    def current(self):
        if time.monotonic() < self.refresh_at:
            return self.release
        self.refresh_at = time.monotonic() + 30
        self.release = None
        try:
            self.release = self.read_release(CHANNEL_API, CHANNEL_API_MEDIA_TYPE)
        except (OSError, ValueError, KeyError, TypeError, AttributeError, HTTPException):
            self.release = self.read_release(CHANNEL)
        return self.release

    def read_json(self, url, accept=None):
        with self.fetch(url, accept) as response:
            body = response.read(2 * 1024 * 1024 + 1)
        if len(body) > 2 * 1024 * 1024:
            raise ValueError("Oversized release metadata")
        return json.loads(body)

    def read_release(self, channel_url, accept=None):
        channel = self.read_json(channel_url, accept)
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
        return digest, size, url

    def fetch_package(self, url, digest, size, start):
        tag, name = url.rsplit("/", 2)[1:]
        try:
            release = self.read_json(f"{REPO_API}/releases/tags/{tag}", "application/vnd.github+json")
            if release["tag_name"] != tag or release["draft"] is not False:
                raise ValueError("Release API returned a different tag")
            matches = [
                item["id"] for item in release["assets"]
                if item["name"] == name and item["browser_download_url"] == url
                and item["size"] == size and item["digest"] == f"sha256:{digest}"
            ]
            if len(matches) != 1 or type(matches[0]) is not int or matches[0] <= 0:
                raise ValueError("No matching release asset ID")
            response = self.fetch(f"{REPO_API}/releases/assets/{matches[0]}", "application/octet-stream", start)
            media_type = response.headers.get("Content-Type", "").partition(";")[0].strip().lower()
            if media_type in BINARY_CONTENT_TYPES:
                return response
            response.close()
        except (OSError, ValueError, KeyError, TypeError, AttributeError, HTTPException):
            pass
        return self.fetch(url, start=start)

    def store(self, path, digest, size, url):
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        hash_state = hashlib.sha256()
        written = 0
        deadline = time.monotonic() + CACHE_FILL_TIMEOUT
        with tempfile.NamedTemporaryFile(dir=self.directory, suffix=".part", delete=False) as output:
            temp = output.name
            try:
                for attempt in range(3):
                    try:
                        with self.fetch_package(url, digest, size, written) as response:
                            if written:
                                if response.status == 200:
                                    output.seek(0)
                                    output.truncate()
                                    hash_state = hashlib.sha256()
                                    written = 0
                                elif response.status != 206 or response.headers.get("Content-Range") != (
                                        f"bytes {written}-{size - 1}/{size}"):
                                    raise OSError("Release server returned an unexpected range")
                            while written < size:
                                block = response.read1(min(1024 * 1024, size - written + 1))
                                if not block:
                                    raise OSError("Release response ended before the expected size")
                                if written + len(block) > size or time.monotonic() > deadline:
                                    raise OSError("Release download exceeded its limits")
                                hash_state.update(block)
                                output.write(block)
                                written += len(block)
                        break
                    except (OSError, HTTPException):
                        if attempt == 2 or time.monotonic() >= deadline:
                            raise
                if written != size or hash_state.hexdigest() != digest:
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

    def _fill(self, path, release):
        try:
            self.store(path, *release)
        except (OSError, ValueError, KeyError, TypeError, AttributeError, HTTPException):
            with self.lock:
                self.retry_at = time.monotonic() + 30

    def open(self, digest):
        deadline = time.monotonic() + REQUEST_WAIT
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
                # One download may outlive the requesting proxy connection.
                if self.worker is None or not self.worker.is_alive():
                    self.worker = threading.Thread(target=self._fill, args=(path, release), daemon=True)
                    self.worker.start()
                worker = self.worker
            except (OSError, ValueError, KeyError, TypeError, AttributeError, HTTPException):
                self.retry_at = time.monotonic() + 30
                raise
        worker.join(max(0, deadline - time.monotonic()))
        # Only store() can publish a fully validated file at this path.
        return path.open("rb")
