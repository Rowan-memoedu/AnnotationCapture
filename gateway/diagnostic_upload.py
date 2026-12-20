"""Store opaque diagnostics in the product repository, outside Git history."""

import base64
from contextlib import closing
from datetime import datetime, timedelta, timezone
import hashlib
import json
import re
import sqlite3
import tempfile
import threading
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener


REPOSITORY = "Rowan-memoedu/AnnotationCapture"
MAX_ENVELOPE = 96 * 1024 * 1024
RELEASE_PREFIX = "diagnostics-"
RETENTION = timedelta(days=30)
RELEASE_TAG = re.compile(r"diagnostics-\d{4}-\d{2}-\d{2}(?:-\d+)?\Z")
ASSET_NAME = re.compile(r"[0-9a-f-]{36}\.jwe\Z")
BASE64URL = re.compile(rb"[A-Za-z0-9_-]*\Z")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def read_envelope(source, target, size):
    """Validate the wire format and spool ciphertext without buffering it in memory."""
    digest = hashlib.sha256()
    lengths = [0] * 5
    header = bytearray()
    segment = 0
    while size:
        chunk = source.read(min(256 * 1024, size))
        if not chunk:
            raise ValueError("Incomplete envelope")
        size -= len(chunk)
        for index, part in enumerate(chunk.split(b".")):
            segment += bool(index)
            if segment >= len(lengths) or not BASE64URL.fullmatch(part):
                raise ValueError("Invalid envelope")
            lengths[segment] += len(part)
            if segment == 0:
                if lengths[0] > 256:
                    raise ValueError("Invalid envelope header")
                header.extend(part)
        digest.update(chunk)
        target.write(chunk)
    if lengths[1] != 512 or lengths[2] != 16 or lengths[3] < 2 or lengths[4] != 22:
        raise ValueError("Invalid envelope segments")
    encoded = bytes(header)
    if json.loads(base64.urlsafe_b64decode(encoded + b"=" * (-len(encoded) % 4))) != {
        "alg": "RSA-OAEP-256", "enc": "A256GCM", "cty": "application/gzip",
    }:
        raise ValueError("Unsupported envelope")
    target.seek(0)
    return "sha256:" + digest.hexdigest()


class GitHubDiagnostics:
    def __init__(self, directory, token):
        self.directory = directory
        self.token = token
        self.opener = build_opener(NoRedirect())
        self.lock = threading.Lock()
        self.stopping = threading.Event()
        self.worker = threading.Thread(target=self.retention_loop, daemon=True)
        self.database = directory / "diagnostics.sqlite3"
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS receipts (
                id TEXT PRIMARY KEY, digest TEXT NOT NULL, bucket TEXT NOT NULL,
                created_at TEXT NOT NULL, uploaded INTEGER NOT NULL DEFAULT 0
            )""")

    def request(self, path, *, method="GET", body=None, size=None, upload=False):
        host = "uploads.github.com" if upload else "api.github.com"
        headers = {
            "Authorization": "Bearer " + self.token,
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "AnnotationCapture-Diagnostics",
        }
        if upload:
            headers.update({"Content-Type": "application/jose", "Content-Length": str(size)})
        elif body is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(body).encode()
        with self.opener.open(Request(
            f"https://{host}/repos/{REPOSITORY}{path}",
            method=method, headers=headers, data=body,
        ), timeout=45) as response:
            return json.load(response) if response.status != 204 else None

    def items(self, path):
        for page in range(1, 101):
            rows = self.request(f"{path}?per_page=100&page={page}")
            yield from rows
            if len(rows) < 100:
                return
        raise OSError("GitHub listing incomplete")

    def release(self, tag):
        try:
            return self.request(f"/releases/tags/{tag}")
        except HTTPError as error:
            if error.code != 404:
                raise
        return self.request("/releases", method="POST", body={
            "tag_name": tag, "name": tag, "prerelease": True, "make_latest": "false",
            "body": "Encrypted AnnotationCapture diagnostics. See docs/diagnostic-upload.md for the data schema.",
        })

    def publish(self, record_id, source, size):
        if not self.lock.acquire(blocking=False):
            raise BlockingIOError("diagnostics_busy")
        try:
            with tempfile.TemporaryFile(dir=self.directory) as archive:
                digest = read_envelope(source, archive, size)
                return self.send_archive(record_id, archive, size, digest)
        finally:
            self.lock.release()

    def send_archive(self, record_id, archive, size, digest):
        now = datetime.now(timezone.utc)
        bucket = RELEASE_PREFIX + now.date().isoformat()
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("INSERT OR IGNORE INTO receipts(id,digest,bucket,created_at) VALUES(?,?,?,?)",
                       (record_id, digest, bucket, now.isoformat()))
            previous_digest, bucket, uploaded = db.execute(
                "SELECT digest,bucket,uploaded FROM receipts WHERE id=?", (record_id,),
            ).fetchone()
        if previous_digest != digest:
            raise ValueError("Diagnostic ID already belongs to another record")
        if uploaded:
            return {"id": record_id}
        name = record_id + ".jwe"
        for shard in range(16):
            tag = f"{bucket}-{shard + 1}" if shard else bucket
            release = self.release(tag)
            assets_path = f"/releases/{int(release['id'])}/assets"
            archive.seek(0)
            try:
                asset = self.request(assets_path + "?" + urlencode({"name": name}),
                                     method="POST", body=archive, size=size, upload=True)
            except HTTPError as error:
                if error.code != 422:
                    raise
                assets = list(self.items(assets_path))
                asset = next((item for item in assets if item["name"] == name), None)
                if asset is None and len(assets) >= 1000:
                    continue
                if asset is None:
                    raise
                if asset.get("state") == "starter":
                    self.request(f"/releases/assets/{int(asset['id'])}", method="DELETE")
                    raise OSError("Incomplete GitHub attachment removed for retry")
            if asset.get("state") != "uploaded" or asset.get("digest") != digest:
                raise OSError("GitHub did not confirm the encrypted attachment")
            with closing(sqlite3.connect(self.database)) as db, db:
                db.execute("UPDATE receipts SET uploaded=1 WHERE id=?", (record_id,))
            return {"id": record_id}
        raise OSError("Diagnostics release capacity reached")

    def retention_loop(self):
        while not self.stopping.is_set():
            try:
                with self.lock:
                    self.prune(datetime.now(timezone.utc))
            except (OSError, ValueError, KeyError, TypeError, sqlite3.Error):
                self.stopping.wait(300)
            else:
                self.stopping.wait(3600)

    def prune(self, now):
        cutoff = now - RETENTION
        for release in list(self.items("/releases")):
            tag = release.get("tag_name", "")
            if not release.get("prerelease") or not RELEASE_TAG.fullmatch(tag) or tag[12:22] > cutoff.date().isoformat():
                continue
            release_id = int(release["id"])
            assets = list(self.items(f"/releases/{release_id}/assets"))
            for asset in assets:
                if ASSET_NAME.fullmatch(asset["name"]) and datetime.fromisoformat(asset["created_at"].replace("Z", "+00:00")) <= cutoff:
                    self.request(f"/releases/assets/{int(asset['id'])}", method="DELETE")
            if not any(self.items(f"/releases/{release_id}/assets")):
                self.request(f"/releases/{release_id}", method="DELETE")
                try:
                    self.request(f"/git/refs/tags/{tag}", method="DELETE")
                except HTTPError as error:
                    if error.code != 404:
                        raise
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("DELETE FROM receipts WHERE created_at <= ?", (cutoff.isoformat(),))
