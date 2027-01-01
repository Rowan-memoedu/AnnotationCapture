import base64
from datetime import datetime, timedelta, timezone
import hashlib
import http.server
import io
import json
from pathlib import Path
import struct
import tempfile
import threading
import unittest
from unittest.mock import call, patch
import urllib.error
import urllib.request
import zlib

from server import AccessStore, Gateway, Handler, OpenAICreditsExhausted, Provider, PROMPTS, FIELD_LAYOUT_PREFIX, FIELD_LAYOUT_SUFFIX, fill_result, match_written_coefficients, normalize_latex, normalize_output, blank_rectangles, calculator_notation, calculator_selection_notation
from server import match_choice_content, has_leading_decimal_mark, explicit_leading_decimal, has_fractional_exponent, has_raised_right_group
from server import AmbiguousFractionSelection, MULTIPLE_FORMULA_PROMPT, FLAT_FRACTION_REVIEW_PROMPT, FLAT_FRACTION_DIGITS_PROMPT, FractionInkLayout, fraction_ink_ambiguous, fraction_ink_components, fraction_ink_layout, fraction_rgba, fraction_png_url, compact_fraction_digit_view
from diagnostic_upload import GitHubDiagnostics, read_envelope
from windows_update import CHANNEL, CHANNEL_API, CHANNEL_API_MEDIA_TYPE, REPO, REPO_API


def png():
    return "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"\0\0\0\rIHDR" + struct.pack(">II", 8, 8) + bytes(20)).decode()


def fraction_ink_png(crossed=None, *, connector=True, radical=False, wide=False, stray=False):
    width, height = (270 if wide else 220), 130
    pixels = bytearray(b"\xff\xff\xff\xff" * width * height)

    def line(x0, y0, x1, y1):
        steps = max(abs(x1-x0), abs(y1-y0), 1)
        for i in range(steps+1):
            x = round(x0 + (x1-x0)*i/steps)
            y = round(y0 + (y1-y0)*i/steps)
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    at = ((y+dy)*width+x+dx)*4
                    pixels[at:at+4] = b"\0\0\0\xff"

    for x in (20, 180 if wide else 132):
        line(x, 65, x+65, 65)
        line(x+11, 79, x+45, 79)
        line(x+45, 79, x+24, 119)
        line(x+27, 98, x+46, 98)
        line(x+28, 12, x+32, 53)
    if connector:
        x = 132 if wide else 100
        line(x, 42, x, 86)
        line(x-9, 64, x+10, 64)
    if radical:
        line(4, 70, 10, 122)
        line(10, 122, 15, 5)
        line(15, 5, 210, 5)
    if stray:
        line(132, 12, 132, 27)
    if crossed == "left":
        line(49, 32, 25, 32)
    elif crossed == "right":
        line(49, 32, 73, 32)
    elif crossed == "detached-left":
        line(44, 32, 25, 32)
    elif crossed == "detached-right":
        line(56, 32, 73, 32)

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind+data))

    raw = b"".join(b"\0"+pixels[y*width*4:(y+1)*width*4] for y in range(height))
    image = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
             + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))
    return "data:image/png;base64," + base64.b64encode(image).decode()


class DiagnosticUploadTests(unittest.TestCase):
    def test_envelope_and_idempotent_github_receipt(self):
        header = base64.urlsafe_b64encode(b'{"alg":"RSA-OAEP-256","enc":"A256GCM","cty":"application/gzip"}').rstrip(b"=")
        ciphertext = b".".join([header, b"a" * 512, b"b" * 16, b"ciphertext", b"c" * 22])
        with tempfile.TemporaryDirectory() as directory:
            service = GitHubDiagnostics(Path(directory), "fixture-only")
            record_id = "a7ca3920-fee0-4322-9f0e-2a4db8af8b33"
            with patch.object(service, "release", return_value={"id": 27}), patch.object(service, "request", return_value={
                "state": "uploaded", "digest": "sha256:" + hashlib.sha256(ciphertext).hexdigest(),
            }) as send:
                for _ in range(2):
                    self.assertEqual(service.publish(record_id, io.BytesIO(ciphertext), len(ciphertext)), {"id": record_id})
                send.assert_called_once()
            with self.assertRaises(ValueError):
                read_envelope(io.BytesIO(b"test"), io.BytesIO(), 4)

    def test_retention_does_not_delete_product_assets_or_new_diagnostics(self):
        with tempfile.TemporaryDirectory() as directory:
            now = datetime(2026, 12, 20, tzinfo=timezone.utc)
            service = GitHubDiagnostics(Path(directory), "fixture-only")
            diagnostics = {"id": 27, "tag_name": "diagnostics-2026-11-20", "prerelease": True}
            product = {"id": 28, "tag_name": "v0.10.0", "prerelease": True}
            expired = {"id": 42, "name": "a7ca3920-fee0-4322-9f0e-2a4db8af8b33.jwe", "created_at": (now - timedelta(days=30)).isoformat()}
            current = dict(expired, id=43, created_at=(now - timedelta(days=29)).isoformat())
            with patch.object(service, "items", side_effect=[[diagnostics, product], [expired, current], [current]]), patch.object(service, "request") as send:
                service.prune(now)
                send.assert_called_once_with("/releases/assets/42", method="DELETE")


def handwritten(separate="", *, marked="", in_blanks=None, candidates=None):
    return {"inBlanks": in_blanks or {}, "marked": marked, "candidates": candidates if candidates is not None else
            ([{"text": separate, "rows": []}] if separate else [])}


def mapped(answers, **proof):
    return {"source": 0, "answers": answers, **proof}


class Upstream(http.server.BaseHTTPRequestHandler):
    requests = []
    finish_reason = "stop"
    status = 200

    def log_message(self, *args):
        pass

    def do_POST(self):
        value = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append({"path": self.path, "authorization": self.headers.get("Authorization"), "body": value})
        content = next(self.server.replies) if hasattr(self.server, "replies") else getattr(self.server, "content", "\\frac{X+x}{2}")
        body = json.dumps({"choices": [{"finish_reason": self.server.finish_reason, "message": {"content": content, "reasoning_content": "must remain private"}}]}).encode()
        self.send_response(self.server.status)
        if self.server.status != 200:
            self.send_header("Connection", "close")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class GatewayTests(unittest.TestCase):
    def test_browser_identity_settings_and_one_use_grants(self):
        from unittest.mock import patch
        from concurrent.futures import ThreadPoolExecutor
        owner = "a" * 64
        with ThreadPoolExecutor(max_workers=4) as pool:
            ids = set(pool.map(self.store.provision, [owner] * 8))
        self.assertEqual(len(ids), 1)
        token = self.store.login(self.alice["inviteCode"])["token"]
        with patch.dict("os.environ", {"GRASPMEMOEDU_WHITEBOARD_FORMULA_TOKEN": token}):
            path = "/whiteboard/internal/grant"
            status, issued = self.request(path, {"owner": owner}, token)
            self.assertEqual(status, 200)
            self.assertIn(issued["accountId"], ids)
            status, first = self.request("/whiteboard/claim", issued)
            self.assertEqual(status, 200)
            self.assertEqual(self.request("/whiteboard/claim", issued)[0], 401)
            self.assertEqual(self.request(path, {"owner": owner}, first["token"])[0], 403)
            _, fork = self.request("/whiteboard/grant", {}, first["token"])
            _, other = self.request("/whiteboard/claim", fork)
            self.assertNotEqual(first["token"], other["token"])
            config = "/whiteboard/settings"
            self.assertEqual(self.request(config, {"changes": {"archiveRoot":"private"}}, other["token"])[0], 400)
            self.assertEqual(self.request(config, {"changes": {"penWidth":True}}, other["token"])[0], 400)
            self.request(config, {"changes":{"penWidth":5}}, first["token"])
            self.request(config, {"changes":{"lassoRule":"contain"}}, other["token"])
            self.assertEqual(self.request(config, {}, first["token"])[1],
                             {"preferences":{"penWidth":5, "lassoRule":"contain"}, "revision":2})
            self.assertEqual(self.request(config, {}, token)[1]["preferences"], {})
            self.request("/whiteboard/logout", {}, first["token"])
            self.assertEqual(self.request(config, {}, first["token"])[0], 401)
            self.assertEqual(self.request(config, {}, other["token"])[0], 200)
            self.store.provision(owner, False)
            self.assertEqual(self.request(config, {}, other["token"])[0], 401)
            self.assertEqual(self.store.provision(owner), other["accountId"])
            self.store.revoke(other["accountId"])
            self.assertEqual(self.request(path, {"owner":owner}, token)[0],403)

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.store = AccessStore(Path(self.temporary.name) / "gateway")
        self.alice = self.store.create_account("Alice")
        self.bob = self.store.create_account("Bob")
        self.upstream = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
        self.upstream.requests = []
        self.upstream.finish_reason = "stop"
        self.upstream.status = 200
        self.environment = {"ANNOTATION_LLM_BASE_URL": "http://127.0.0.1:" + str(self.upstream.server_port) + "/v1", "ANNOTATION_LLM_API_KEY": "fixture-shared-provider-key", "ANNOTATION_LLM_MODEL": "fixture-vision"}
        self.provider = Provider(self.environment)
        self.gateway = Gateway(("127.0.0.1", 0), self.store, self.provider)
        for server in (self.upstream, self.gateway):
            threading.Thread(target=server.serve_forever, daemon=True).start()

    def tearDown(self):
        for server in (self.gateway, self.upstream):
            server.shutdown()
            server.server_close()
        self.temporary.cleanup()

    def request(self, route, value=None, token=None, timeout=5):
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        request = urllib.request.Request("http://127.0.0.1:" + str(self.gateway.server_port) + route,
                                         data=json.dumps(value).encode() if value is not None else None, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.status, json.load(response)
        except urllib.error.HTTPError as error:
            with error:
                return error.code, json.load(error)

    def login(self, account=None):
        status, value = self.request("/login", {"inviteCode": (account or self.alice)["inviteCode"]})
        self.assertEqual(status, 200)
        return value["token"]

    def test_legacy_diagnostics_cannot_upload(self):
        record_id = "a7ca3920-fee0-4322-9f0e-2a4db8af8b33"
        token = self.login()
        self.assertEqual(self.request("/diagnostics/" + record_id, {}, token),
                         (410, {"error": "manual_feedback_required"}))
        self.assertEqual(self.request("/diagnostics/feedback/" + record_id, {})[0], 401)
        self.assertEqual(self.request("/diagnostics/feedback/" + record_id, {}, token)[0], 503)

    def test_windows_update_mirror_serves_only_verified_release_bytes(self):
        package = b"test package bytes"
        digest = hashlib.sha256(package).hexdigest()
        tag = "v1.2.3"
        name = "AnnotationCapture-1.2.3-windows-x64.zip"
        upstream = f"https://github.com/{REPO}/releases/download/{tag}/{name}"
        asset = dict(name=name, browser_download_url=upstream, size=len(package), digest=f"sha256:{digest}")
        metadata = json.dumps(dict(schema=1, desktop=dict(tag_name=tag, draft=False, assets=[asset]))).encode()
        release = json.dumps(dict(tag_name=tag, draft=False, assets=[dict(asset, id=321)])).encode()
        release_api = f"{REPO_API}/releases/tags/{tag}"
        asset_api = f"{REPO_API}/releases/assets/321"
        route = f"/updates/windows/{digest}.zip"
        url = f"http://127.0.0.1:{self.gateway.server_port}{route}"
        cache = self.gateway.update_mirror.directory
        corrupt = io.BytesIO(b"!" + package[1:])
        corrupt.headers = {"Content-Type": "application/octet-stream"}
        with patch.object(self.gateway.update_mirror, "fetch", side_effect=[io.BytesIO(metadata), io.BytesIO(release), corrupt]) as fetch:
            self.assertEqual(self.request(route)[0], 503)
            self.assertEqual(list(cache.iterdir()), [])
            self.assertEqual(fetch.call_args_list, [
                call(CHANNEL_API, CHANNEL_API_MEDIA_TYPE),
                call(release_api, "application/vnd.github+json"),
                call(asset_api, "application/octet-stream", 0),
            ])
        self.gateway.update_mirror.retry_at = 0  # Advance beyond retry cooldown.
        with patch.object(self.gateway.update_mirror, "fetch", side_effect=[TimeoutError(), io.BytesIO(package)]) as fetch:
            self.assertEqual(self.request(f"/updates/windows/{'0' * 64}.zip")[0], 404)
            for _ in range(2):
                with urllib.request.urlopen(url, timeout=5) as response:
                    self.assertEqual(response.status, 200)
                    self.assertEqual(response.headers.get("Location"), None)
                    self.assertEqual(response.read(), package)
            self.assertEqual(fetch.call_args_list, [call(release_api, "application/vnd.github+json"), call(upstream, start=0)])
        self.gateway.update_mirror.refresh_at = 0
        with patch.object(self.gateway.update_mirror, "fetch", side_effect=[TimeoutError(), io.BytesIO(metadata)]) as fetch:
            self.assertEqual(self.gateway.update_mirror.current(), (digest, len(package), upstream))
            self.assertEqual(fetch.call_args_list, [call(CHANNEL_API, CHANNEL_API_MEDIA_TYPE), call(CHANNEL, None)])

    def test_windows_update_continues_after_request_timeout(self):
        mirror = self.gateway.update_mirror
        package = b"slow but complete release"
        digest = hashlib.sha256(package).hexdigest()
        route = f"/updates/windows/{digest}.zip"
        resume = threading.Event()

        def slow_fetch(*args):
            if not resume.wait(10):
                raise TimeoutError("test did not release the download")
            return io.BytesIO(package)

        release = (digest, len(package), "https://github.com/example")
        with patch.object(mirror, "current", return_value=release), \
                patch.object(mirror, "fetch_package", side_effect=slow_fetch) as fetch, \
                patch("windows_update.REQUEST_WAIT", 0.05):
            try:
                for _ in range(2):
                    self.assertEqual(self.request(route)[0], 503)
                    self.assertFalse((mirror.directory / f"{digest}.zip").exists())
                self.assertEqual(mirror.retry_at, 0)
            finally:
                resume.set()
                mirror.worker.join(5)
            with mirror.open(digest) as result:
                self.assertEqual(result.read(), package)
            fetch.assert_called_once()

    def test_windows_update_accepts_progress_past_old_download_limit(self):
        mirror = self.gateway.update_mirror
        package = b"two blocks received over a slow connection"
        digest = hashlib.sha256(package).hexdigest()
        path = mirror.directory / f"{digest}.zip"
        with patch("windows_update.time") as clock:
            class SlowPackage(io.BytesIO):
                def read1(self, size):
                    clock.monotonic.return_value += 80
                    return super().read1(min(size, 24))

            clock.monotonic.return_value = 0
            with patch.object(mirror, "fetch_package", return_value=SlowPackage(package)):
                mirror.store(path, digest, len(package), "https://github.com/example")
            self.assertEqual(path.read_bytes(), package)

    def test_windows_update_uses_its_own_socket_timeout(self):
        package = b"cached Windows update"
        digest = hashlib.sha256(package).hexdigest()
        path = self.gateway.update_mirror.directory / f"{digest}.zip"
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(package)
        route = f"/updates/windows/{digest}.zip"
        observed = {}
        send_response = Handler.send_response

        def record_timeout(handler, status, *args):
            observed[handler.path] = handler.connection.gettimeout()
            return send_response(handler, status, *args)

        with patch.object(Handler, "send_response", record_timeout):
            with urllib.request.urlopen(f"http://127.0.0.1:{self.gateway.server_port}{route}", timeout=5) as response:
                self.assertEqual(response.read(), package)
            self.assertEqual(self.request("/health")[0], 200)
        self.assertEqual(observed, {route: 75, "/health": 10})

    def test_windows_update_resumes_after_a_response_times_out(self):
        class Interrupted(io.BytesIO):
            def read1(self, size):
                data = super().read1(size)
                if not data:
                    raise TimeoutError("upstream stream stalled")
                return data

        mirror = self.gateway.update_mirror
        package = b"verified update bytes"
        digest = hashlib.sha256(package).hexdigest()
        upstream = f"https://github.com/{REPO}/releases/download/v1.2.3/AnnotationCapture-1.2.3-windows-x64.zip"
        offset = 8
        for status in (206, 200):
            with self.subTest(status=status):
                response = io.BytesIO(package[offset:] if status == 206 else package)
                response.status = status
                response.headers = {"Content-Range": f"bytes {offset}-{len(package) - 1}/{len(package)}"}
                path = mirror.directory / f"resumed-{status}.zip"
                with patch.object(mirror, "fetch_package", side_effect=[Interrupted(package[:offset]), response]) as fetch:
                    mirror.store(path, digest, len(package), upstream)
                self.assertEqual(path.read_bytes(), package)
                self.assertEqual(fetch.call_args_list, [
                    call(upstream, digest, len(package), 0),
                    call(upstream, digest, len(package), offset),
                ])

    def test_exhausted_vision_switches_to_existing_deepseek_and_probes_recovery(self):
        original = self.provider
        alternate = Provider(self.environment)
        original.openai_port = 12345
        self.gateway.ocr_providers["deepseek"] = alternate
        with patch.object(original, "recognize", side_effect=[OpenAICreditsExhausted(), {"latex": "primary"}]) as send:
            with patch.object(alternate, "recognize", return_value={"latex": "fallback"}) as fallback:
                result = lambda: self.gateway.recognize_with_fallback(original, "recognize", png(), "latex")
                self.assertIs(result()[1], alternate)
                self.assertIs(result()[1], alternate)
                self.assertEqual(send.call_count, 1)
                self.assertEqual(fallback.call_count, 2)
                self.gateway._next_openai_probe = 1
                self.assertIs(result()[1], original)
                self.assertEqual(self.gateway._next_openai_probe, 0)

    def test_formula_timeout_retries_with_configured_alternate_and_keeps_batch_semantics(self):
        token = self.login()
        alternate = Provider(self.environment)
        alternate.openai_port = 12345
        alternate.model = "alternate-fixture"
        self.gateway.ocr_providers.update(openai=alternate, deepseek=self.provider)
        first_error = urllib.error.URLError(TimeoutError("fixture timeout"))
        response = json.dumps({"formulas": [
            {"latex": r"\frac{3}{\sqrt{7}}", "conditions": []},
            {"latex": "8t", "conditions": ["t=2"]},
        ]})
        with patch.object(self.provider, "_compat_completion", side_effect=first_error) as first, \
                patch.object(alternate, "_openai_completion", return_value=response) as second:
            payload = {"png": png(), "outputFormat": "calculator", "formulaMode": "shared", "multipleFormulas": True}
            status, result = self.request("/recognize", payload, token)
            self.assertEqual(self.request("/recognize", payload, token)[1]["model"], "alternate-fixture")
            self.gateway._selection_prefer_openai_until = 0
            self.assertEqual(self.request("/recognize", payload, token)[1]["model"], "alternate-fixture")
        self.assertEqual(status, 200)
        self.assertEqual(result["model"], "alternate-fixture")
        self.assertEqual(result["formulas"], ["((3)/(sqrt(7)))", "8*t;t=2"])
        self.assertEqual([c.kwargs["timeout"] for c in first.call_args_list], [8, 8])
        self.assertEqual([c.kwargs["timeout"] for c in second.call_args_list], [13, 8, 13])
        self.assertTrue(second.call_args.kwargs["json_output"])

    def test_deepseek_reuses_completed_responses_and_discards_failed_connections(self):
        from http.client import HTTPConnection
        created = []

        def connect(host, *, timeout, context):
            self.assertEqual(host, "api.deepseek.com")
            conn = HTTPConnection("127.0.0.1", self.upstream.server_port, timeout=timeout)
            created.append(conn)
            return conn

        with patch("urllib.request.getproxies", return_value={}), \
                patch.object(Upstream, "protocol_version", "HTTP/1.1"), \
                patch("server.HTTPSConnection", side_effect=connect):
            provider = Provider({**self.environment, "ANNOTATION_LLM_BASE_URL": "https://api.deepseek.com",
                                 "ANNOTATION_LLM_MODEL": "deepseek-flash"})
            self.addCleanup(provider.connections.close)
            self.upstream.content = '{"f":"3+5"}'
            for timeout in (8, 13):
                result = provider.recognize_multiple_formulas(png(), "latex", timeout=timeout)
                self.assertEqual(result["formulas"], ["3+5"])
                self.assertEqual(created[0].sock.gettimeout(), timeout)
            self.assertEqual(len(created), 1)
            self.assertEqual(len(self.upstream.requests), 2)
            self.assertTrue(all(req["body"]["thinking"] == {"type": "disabled"} for req in self.upstream.requests))
            with self.assertRaises(ValueError):
                provider._compat_completion("https://other.example/chat/completions", {}, timeout=1)
            for code in (302, 429):
                self.upstream.status = code
                with self.assertRaises(urllib.error.HTTPError) as error:
                    provider.recognize_multiple_formulas(png(), "latex")
                self.assertEqual(error.exception.code, code)
                error.exception.close()
                self.assertIsNone(created[-1].sock)
            self.assertEqual(len(self.upstream.requests), 4)
            self.assertEqual(len(created), 2)
            self.upstream.status = 200
            provider.recognize_multiple_formulas(png(), "latex")
            created[-1].close()
            provider.recognize_multiple_formulas(png(), "latex")
            self.assertEqual(len(created), 4)
            provider.connections.close()
            self.assertIsNone(created[-1].sock)
        with patch("urllib.request.getproxies", return_value={"https": "http://127.0.0.1:3128"}):
            self.assertIsNone(Provider({"ANNOTATION_LLM_BASE_URL": "https://api.deepseek.com"}).connections)

    def test_shared_ink_uses_one_short_structured_instruction(self):
        self.upstream.content = '{"f":[{"latex":"b+2","conditions":["b=4"]},"y"]}'
        result = self.provider.recognize_multiple_formulas(png(), "latex")
        self.assertEqual(result["formulas"], [r"\begin{gathered}b+2\\b=4\end{gathered}", "y"])
        self.assertEqual(len(self.upstream.requests), 1)
        body = self.upstream.requests[0]["body"]
        self.assertEqual(body["response_format"], {"type": "json_object"})
        system, user = body["messages"]
        # Keep the list instruction within the measured one-KiB text budget.
        self.assertLessEqual(len(system["content"].encode()), 1024)
        self.assertIn('"conditions"', system["content"])
        self.assertEqual([part["type"] for part in user["content"]], ["text", "image_url"])

    def test_compact_formulas_share_grouping_and_validation_with_legacy_output(self):
        def read(response, fmt="latex"):
            with patch.object(self.provider, "_formula_completion", return_value=json.dumps(response)):
                return self.provider.recognize_multiple_formulas(png(), fmt)

        self.assertEqual(read({"f": "X+x"}), read({"formulas": [{"latex": "X+x"}]}))
        parts = ["a+1", {"latex": "b+2", "conditions": ["b=3"]}, "4", {"latex": "+3", "continues": True}]
        expanded = [{"latex": v} if isinstance(v, str) else v for v in parts]
        for fmt in ("latex", "calculator", "markdown", "inlineMath"):
            self.assertEqual(read({"f": parts}, fmt), read({"formulas": expanded}, fmt))
        self.assertEqual(read({"f": ["A", "A", "1,2"]})["formulas"], ["A", "A", "1,2"])
        for bad in ({"f": "3", "formulas": []}, {"f": True}, {"f": [None]}, {"f": ["x"] * 13},
                    {"f": [""]}, {"f": ["UNREADABLE"]}, {"f": [{"latex": "a", "conditions": 1}]},
                    {"f": [{"latex": "b", "continues": True}]}, {"f": []}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                read(bad)

    def test_compact_row_requires_unambiguous_layout_and_maps_by_visible_order(self):
        fields = [{"id": field, "current": "", "format": "latex"} for field in ("s1", "s2")]
        centers = [["s1", 700, 200], ["s2", 300, 200]]
        context = dict(question="[[s1]]\n[[s2]]" + FIELD_LAYOUT_PREFIX + json.dumps(centers) + FIELD_LAYOUT_SUFFIX,
                       fields=fields)
        self.upstream.content = '{"row":["-4","7"]}'
        result = self.provider.recognize_fields(png(), context, calculation=True)
        self.assertEqual({item["id"]: item["value"] for item in result["answers"]}, {"s2": "-4", "s1": "7"})
        self.assertEqual(len(self.upstream.requests), 1)
        for invalid in (["1"], ["2", "3", "4"], ["x=3", "4"], ["", "7"], ["1", None]):
            self.upstream.content = json.dumps({"row": invalid})
            self.assertEqual(self.provider.recognize_fields(png(), context)["status"], "clarify")
        self.upstream.content = '{"row":["1","2"]}'
        with self.assertRaises(ValueError):
            self.provider.recognize_fields(png(), context, boxes=[["s2", 100, 100, 200, 200]])
        with self.assertRaises(ValueError):
            self.provider.recognize_fields(png(), {**context, "question": "[[s1]] [[s2]]"})

    def test_three_separate_cells_need_positions_and_do_not_trigger_an_order_guess(self):
        fields = [{"id": key, "current": "", "format": "latex"} for key in ("s1", "s2", "s3")]
        centers = [["s1", 800, 150], ["s2", 500, 150], ["s3", 200, 150]]
        context = dict(question="[[s1]]\n[[s2]]\n[[s3]]" + FIELD_LAYOUT_PREFIX + json.dumps(centers)
                       + FIELD_LAYOUT_SUFFIX, fields=fields)
        candidates = [{"text": v, "rows": [[v]], "at": [x, 500]} for v, x in (("3", 500), ("6", 100), ("9", 850))]
        self.upstream.content = json.dumps(handwritten(candidates=candidates))
        result = self.provider.recognize_fields(png(), context)
        self.assertEqual({item["id"]: item["value"] for item in result["answers"]},
                         {"s1": "9", "s2": "3", "s3": "6"})
        candidates[1].pop("at")
        self.upstream.content = json.dumps(handwritten(candidates=candidates))
        self.assertEqual(self.provider.recognize_fields(png(), context)["status"], "clarify")
        self.assertEqual(len(self.upstream.requests), 2)

    def test_selection_retries_malformed_output_once_and_reports_exhausted_timeout(self):
        token = self.login()
        payload = {"png": png(), "formulaMode": "shared", "multipleFormulas": True}
        with patch.object(self.provider, "_formula_completion", side_effect=[
            '{"unexpected":1}', '{"formulas":[{"latex":"x+1"}]}',
        ]) as send:
            status, result = self.request("/recognize", payload, token)
            self.assertEqual((status, result["formulas"]), (200, ["x+1"]))
            self.assertEqual([c.kwargs["timeout"] for c in send.call_args_list], [8, 13])
        with patch.object(self.provider, "_formula_completion", side_effect=TimeoutError) as send:
            self.assertEqual(self.request("/recognize", payload, token), (504, {"error":"provider_timeout"}))
            self.assertEqual(send.call_count, 2)

    def test_unreadable_selection_is_rechecked_once_but_invalid_request_is_not(self):
        token = self.login()
        payload = {"png": png(), "formulaMode": "shared", "multipleFormulas": True}
        with patch.object(self.provider, "_formula_completion", return_value='{"formulas":[]}') as send:
            self.assertEqual(self.request("/recognize", payload, token)[0], 400)
            self.assertEqual(send.call_count, 2)
            self.assertEqual(self.request("/recognize", {**payload, "png": "invalid"}, token)[0], 400)
            self.assertEqual(send.call_count, 2)
        with patch.object(self.provider, "_formula_completion", side_effect=[
                '{"formulas":[]}', '{"formulas":[{"latex":"B"}]}']) as send:
            self.assertEqual(self.request("/recognize", payload, token)[1]["formulas"], ["B"])
            self.assertEqual(send.call_count, 2)

    def test_question_context_is_visible_while_reading_and_direct_answers_are_preserved(self):
        token = self.login()
        context = {"question": "y = [[s1]], x = [[s2]], units [[s3]]",
                   "fields": [{"id": "s1", "format": "latex", "current": ""},
                              {"id": "s2", "format": "latex", "current": "0"},
                              {"id": "s3", "format": "text", "current": ""}]}
        boxes = [["s1", 50, 125, 100, 250]]
        payload = {"context": context, "png": png(), "fieldBoxes": boxes}
        reading = handwritten("y=19, unit cm", in_blanks={"s1": r"\frac{1}{2}"})
        result = {"status": "ready", "answers": [{"id": "s1", "value": r"\frac{1}{2}"}, {"id": "s3", "value": "cm"}]}
        self.upstream.replies = map(json.dumps, (reading, mapped({"s3": "cm"})))
        self.assertEqual(self.request("/answer-fields", payload, token), (200, result))
        body, mapping = [request["body"] for request in self.upstream.requests]
        self.assertEqual(body["response_format"], {"type": "json_object"})
        text, image = body["messages"][1]["content"]
        self.assertEqual(json.loads(text["text"]), {"fieldBoxes": boxes, **context})
        self.assertEqual(image["image_url"]["url"], payload["png"])
        mapped_text, = mapping["messages"][1]["content"]
        self.assertEqual(json.loads(mapped_text["text"]), {
            **context,
            "fields": [{**context["fields"][0], "current": r"\frac{1}{2}"}, *context["fields"][1:]],
            "transcription": {"inBlanks": {}, "candidates": reading["candidates"]},
        })
        for invalid in ({"s1": "19", "s3": "cm"}, {"s2": "1", "s3": "cm"}, {"s9": "cm"}, {}):
            self.upstream.replies = map(json.dumps, (reading, mapped(invalid)))
            self.assertEqual(self.request("/answer-fields", payload, token)[1].get("status"), "clarify")
        clarify = {"status":"clarify", "message":"请圈出两个坐标。"}
        self.upstream.replies = map(json.dumps, (reading, clarify))
        self.assertEqual(self.request("/answer-fields", payload, token), (200, clarify))
        self.assertIn(self.request("/answer-fields", payload)[0], (401, 403))

    def test_rewriting_the_same_question_uses_fresh_ink_and_blank_ink_never_reaches_the_mapper(self):
        token = self.login()
        context = {"question": "21 + 4 = [[s1]]", "fields": [{"id": "s1", "format": "latex", "current": ""}]}
        self.upstream.replies = map(json.dumps, (
            handwritten("25", marked="63"),
            handwritten("25", marked="87"),
            handwritten(),
        ))
        for value in ("63", "87"):
            self.assertEqual(self.request("/answer-fields", {"context": context, "png": png()}, token),
                             (200, {"status": "ready", "answers": [{"id": "s1", "value": value}]}))
        payload = {"context": context, "png": png()}
        status, result = self.request("/answer-fields", payload, token)
        self.assertEqual((status, result["status"]), (200, "clarify"))
        self.assertEqual(len(self.upstream.requests), 3)
        self.upstream.replies = map(json.dumps, (handwritten(in_blanks={"s1": "25"}), handwritten(candidates=[25])))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")
        self.assertEqual(self.request("/answer-fields", payload, token)[0], 400)

    def test_two_dropdown_formulas_match_independently_in_opposite_order_to_the_fields(self):
        token = self.login()
        lower, upper = "sqrt(3)", r"\frac{11}{4}"
        context = {"question": "Report the upper endpoint [[s1]] and lower endpoint [[s2]].",
                   "fields": [
                       {"id": "s1", "format": "dropdown", "current": "",
                        "options": ["o1", "o2"], "optionLabels": ["$2.75$", "$2.50$"]},
                       {"id": "s2", "format": "dropdown", "current": "",
                        "options": ["o1", "o2"], "optionLabels": ["$1.42$", "$1.73$"]},
                   ]}
        grouped = handwritten(candidates=[{"text": lower + r"\quad " + upper, "rows": [[lower, upper]]}])
        payload = {"png": png(), "context": context, "includeCalculation": True}
        merged = lower + r"\times " + upper
        self.upstream.replies = map(json.dumps, (
            handwritten(candidates=[{"text": merged, "rows": [[merged]]}]), grouped,
        ))
        status, response = self.request("/answer-fields", payload, token, timeout=15)
        self.assertEqual((status, response["status"]), (200, "ready"))
        self.assertEqual(response["answers"], [{"id": "s1", "value": "o1"}, {"id": "s2", "value": "o2"}])
        self.assertEqual(len(self.upstream.requests), 2)

        for field in context["fields"]:
            field["optionLabels"] = ["$1.73$", "$2.75$"]
        self.upstream.replies = iter([json.dumps(grouped)])
        self.assertEqual(self.request("/answer-fields", payload, token, timeout=15)[1]["status"], "clarify")
        self.upstream.replies = iter([json.dumps(handwritten(
            in_blanks={"s1": upper, "s2": lower}, candidates=grouped["candidates"]))])
        payload["fieldBoxes"] = [["s1", 20, 110, 240, 230], ["s2", 360, 110, 580, 230]]
        self.assertEqual(self.request("/answer-fields", payload, token, timeout=15)[1]["answers"],
                         [{"id": "s1", "value": "o2"}, {"id": "s2", "value": "o1"}])
        self.upstream.replies = iter([json.dumps(handwritten(in_blanks={"s1": "2.750", "s2": "1.73"}))])
        self.assertEqual(self.request("/answer-fields", {**payload, "includeCalculation": False}, token)[1]["answers"],
                         [{"id": "s1", "value": "o2"}, {"id": "s2", "value": "o1"}])

    def test_matrix_dropdowns_match_exact_values_without_calculation_and_preserve_signs(self):
        token = self.login()
        labels = ["$0.5$", "$-0.5$", r"$\frac{4}{6}$", "$-2$", "undefined"]
        fields = [{"id": f"s{i}", "format": "dropdown", "current": "",
                   "options": ["o5", "o2", "o4", "o1", "o3"], "optionLabels": labels}
                  for i in range(1, 5)]
        context = {"question": "Select matrix entries:\n[[s1]] [[s2]]\n[[s3]] [[s4]]", "fields": fields}
        payload = {"png": png(), "context": context, "fieldBoxes": [
            ["s1", 100, 100, 400, 400], ["s2", 600, 100, 900, 400],
            ["s3", 100, 600, 400, 900], ["s4", 600, 600, 900, 900],
        ]}
        written = {"s1": "1/2", "s2": r"\frac{-1}{2}",
                   "s3": r"\frac{2}{3}", "s4": r"-\sqrt{4}"}
        self.upstream.replies = iter([json.dumps(handwritten(in_blanks=written))])
        self.assertEqual(self.request("/answer-fields", payload, token, timeout=15),
                         (200, {"status": "ready", "answers": [
                             {"id": "s1", "value": "o5"}, {"id": "s2", "value": "o2"},
                             {"id": "s3", "value": "o4"}, {"id": "s4", "value": "o1"},
                         ]}))

        # A nearby value or the wrong sign cannot fill a cell without an exact match.
        for wrong in ("0.49", "-1/2"):
            fields[0]["optionLabels"] = ["$0.5$", "$0.75$", r"$\frac{4}{6}$", "$-2$", "undefined"]
            self.upstream.replies = iter([json.dumps(handwritten(in_blanks={**written, "s1": wrong}))])
            status, result = self.request("/answer-fields", payload, token, timeout=15)
            self.assertEqual((status, result["status"]), (200, "clarify"))
            self.assertNotIn("answers", result)

        # Even an exact text match cannot disambiguate two equivalent option IDs.
        fields[0]["optionLabels"] = ["$0.5$", "$-0.5$", "$1/2$", "$-2$", "undefined"]
        self.upstream.replies = iter([json.dumps(handwritten(in_blanks={**written, "s1": "0.5"}))])
        status, result = self.request("/answer-fields", payload, token, timeout=15)
        self.assertEqual((status, result["status"]), (200, "clarify"))
        self.assertNotIn("answers", result)

    def test_dropdown_ink_matches_styled_basis_and_words_only_when_unambiguous(self):
        token = self.login()
        fields = [{"id": f"s{i}", "format": "dropdown", "current": "", "options": ["o1", "o2"],
                   "optionLabels": labels} for i, labels in enumerate([
                       [r"$\mathbf{i}$", r"$\mathbf{k}$"], ["toward", "away"],
                       [r"$3\mathbf{j}$", r"$-3\,\mathbf{j}$"]], 1)]
        payload = {"png": png(), "context": {"question": "[[s1]] [[s2]] [[s3]]", "fields": fields}}
        reading = handwritten(candidates=[{"text": value, "rows": []}
                                          for value in (r"\text{Away}", "−3 j", "i")])
        self.upstream.replies = iter([json.dumps(reading)] * 3)
        self.assertEqual(self.request("/answer-fields", payload, token, timeout=15),
                         (200, {"status": "ready", "answers": [
                             {"id": "s1", "value": "o1"}, {"id": "s2", "value": "o2"},
                             {"id": "s3", "value": "o2"}]}))
        for other in (["i", r"$\mathbf{i}$"], ["I", r"$\mathbf{k}$"]):
            fields[0]["optionLabels"] = other
            status, result = self.request("/answer-fields", payload, token, timeout=15)
            self.assertEqual((status, result["status"]), (200, "clarify"))
            self.assertNotIn("answers", result)

    def test_dropdowns_match_unlocated_equivalent_entries_only_if_assignment_is_unique(self):
        token = self.login()
        fields = [
            {"id": "s1", "format": "dropdown", "current": "", "options": ["o1", "o2"],
             "optionLabels": ["$0.5$", "$1.5$"]},
            {"id": "s2", "format": "dropdown", "current": "", "options": ["o1", "o2"],
             "optionLabels": ["$-0.5$", "$-1.5$"]},
        ]
        context = {"question": "Select [[s1]] and [[s2]].", "fields": fields}
        payload = {"png": png(), "context": context}
        reading = handwritten(candidates=[{"text": r"-\frac{1}{2}\quad50\%",
                                           "rows": [[r"-\frac{1}{2}", r"50\%"]]}])
        self.upstream.replies = iter([json.dumps(reading)])
        self.assertEqual(self.request("/answer-fields", payload, token, timeout=15),
                         (200, {"status": "ready", "answers": [
                             {"id": "s1", "value": "o1"}, {"id": "s2", "value": "o1"},
                         ]}))
        for field in fields:
            field["optionLabels"] = ["$0.5$", "$-0.5$"]
        self.upstream.replies = iter([json.dumps(reading)])
        status, result = self.request("/answer-fields", payload, token, timeout=15)
        self.assertEqual((status, result["status"]), (200, "clarify"))

    def test_shared_selection_separates_two_formulas_and_their_conditions(self):
        token = self.login()
        raw = {"formulas": [{"latex": "a+1", "conditions": ["a=2"]},
                            {"latex": "a+1", "conditions": ["a=7"]}]}
        self.upstream.replies = iter([json.dumps(raw), json.dumps(raw)])
        payload = {"png": png(), "formulaMode": "shared", "multipleFormulas": True}
        status, response = self.request("/recognize", {**payload, "outputFormat": "calculator"}, token)
        self.assertEqual(status, 200)
        self.assertEqual(response["formulas"], ["a+1;a=2", "a+1;a=7"])
        self.assertEqual(response["latex"], "a+1;a=2\na+1;a=7")
        self.assertEqual(len(self.upstream.requests), 1)
        status, response = self.request("/recognize", payload, token)
        self.assertEqual(status, 200)
        self.assertEqual(response["formulas"], [
            r"\begin{gathered}a+1\\a=2\end{gathered}", r"\begin{gathered}a+1\\a=7\end{gathered}"])

    def test_calculator_recovers_wrapped_sum_before_simplification(self):
        terms = [r"4t^2\cdot\left(-\frac{1}{4}\cos 3t\right)",
                 r"+8t\left(\frac{1}{4}\sin 3t\right)", r"+\frac{6}{9}\cos 3t"]
        separate = ["-2", "+5", "y", "+z", r"\sin 3t", "+t"]
        entries = [{"latex": term} for term in terms + separate]
        entries[-1]["conditions"] = ["t=2"]
        self.upstream.content = json.dumps({"formulas": entries})
        payload = {"png": png(), "formulaMode": "shared", "multipleFormulas": True}
        token = self.login()
        status, result = self.request("/recognize", {**payload, "outputFormat": "calculator"}, token)
        self.assertEqual(status, 200)
        combined = "4*t^(2)*(-((1)/(4))*cos(3*t))+8*t*(((1)/(4))*sin(3*t))+((6)/(9))*cos(3*t)"
        self.assertEqual(result["formulas"], [combined, "-2", "+5", "y", "+z", "sin(3*t)", "+t;t=2"])
        self.assertEqual(result["sourceFormulas"][0], "".join(terms))
        self.assertEqual(len(result["sourceFormulas"]), len(result["formulas"]))
        self.assertEqual(calculator_selection_notation(r"\\".join(terms)), combined)
        _, plain = self.request("/recognize", payload, token)
        self.assertEqual(plain["formulas"][:3], terms)
        long_term = "x" + "+x" * 100
        self.upstream.content = json.dumps({"formulas": [{"latex": long_term}, {"latex": "+" + long_term}]})
        _, review = self.request("/recognize", {**payload, "outputFormat": "calculator"}, token)
        self.assertFalse(review["calculatorSupported"])
        self.assertEqual(review["formulas"], [long_term + "+" + long_term])

    def test_unparenthesized_trig_arguments_have_bounded_scope(self):
        for source, expected in (
            (r"\cos 2x", "cos(2*x)"), (r"\tan x^2+1", "tan(x^(2))+1"),
            (r"2\sin 3\theta\cdot x", "2*sin(3*θ)*x"), (r"\sin 2x\cos x", "sin(2*x)*cos(x)"),
            (r"\frac{\sin x}{2}", "((sin(x))/(2))"), (r"cos 0.5t-t", "cos(0.5*t)-t"),
            (r"\cos(2)x", "cos(2)*x"), (r"\cos{2x}^2", "cos(2*x)^(2)"),
        ):
            with self.subTest(source=source):
                self.assertEqual(calculator_notation(source), expected)
        for source in (r"\sin", r"\cos 2xy", r"\tan +", r"\sin x^", r"\cos 2 3"):
            with self.subTest(source=source), self.assertRaises(ValueError):
                calculator_notation(source)

    def test_shared_calculator_preserves_dotted_products_and_independent_entries(self):
        token = self.login()
        sources = [
            r"\sqrt{\frac{0.36}{4}\cdot\frac{5}{9}}",
            r"\sqrt{\frac{0.36}{4}}\cdot\frac{5}{9}",
            r"\frac{3}{5}.\sqrt{7}",
            r"\frac{3}{5}",
            r"\sqrt{7}",
        ]
        self.upstream.content = json.dumps({"formulas": [{"latex": source} for source in sources]})
        status, result = self.request("/recognize", {
            "png": png(), "formulaMode": "shared", "multipleFormulas": True, "outputFormat": "calculator",
        }, token)
        self.assertEqual(status, 200)
        self.assertEqual(result["sourceFormulas"], sources)
        self.assertEqual(result["formulas"], [
            "sqrt(((0.36)/(4))*((5)/(9)))",
            "sqrt(((0.36)/(4)))*((5)/(9))",
            "((3)/(5))*sqrt(7)",
            "((3)/(5))",
            "sqrt(7)",
        ])
        prompt = self.upstream.requests[-1]["body"]["messages"][0]["content"]
        for visual_check in ("decimal point", "whitespace", "comma", "right endpoint"):
            self.assertIn(visual_check, prompt)

    def test_explicit_fields_can_replace_an_answer_and_leave_other_blanks_untouched(self):
        token = self.login()
        context = {"question": "x = [[s1]], y = [[s2]], z = [[s3]]",
                   "fields": [{"id": "s1", "format": "text", "current": ""},
                              {"id": "s2", "format": "text", "current": "4"},
                              {"id": "s3", "format": "text", "current": ""}],
                   "targetIds": ["s2", "s3"]}
        boxes = [["s2", 50, 125, 100, 250]]
        payload = {"context": context, "png": png(), "fieldBoxes": boxes}
        reading = handwritten("z=metres", in_blanks={"s2": "6"})
        self.upstream.replies = map(json.dumps, (reading, mapped({"s3": "metres"})))
        status, result = self.request("/answer-fields", payload, token)
        self.assertEqual((status, result), (200, {"status": "ready", "answers": [
            {"id": "s2", "value": "6"}, {"id": "s3", "value": "metres"}]}))
        read, mapping = [request["body"]["messages"][1]["content"][0]["text"]
                         for request in self.upstream.requests]
        self.assertEqual(json.loads(read)["targetIds"], ["s2", "s3"])
        self.assertEqual(json.loads(mapping)["targetIds"], ["s3"])
        for ids in ([], ["s2", "s2"], ["s4"], [["s2"]]):
            bad = {**payload, "context": {**context, "targetIds": ids}}
            self.assertEqual(self.request("/answer-fields", bad, token)[0], 400)
        self.upstream.replies = map(json.dumps, (reading, mapped({"s1": "metres"})))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")

    def test_one_of_two_empty_fields_is_an_explicit_target_with_or_without_a_guide(self):
        token = self.login()
        fields = [{"id": key, "format": "latex", "current": ""} for key in ("s1", "s2")]
        for key in ("s1", "s2"):
            for boxes in ([], [[key, 50, 100, 150, 300]]):
                with self.subTest(key=key, boxes=boxes):
                    context = {"question": "x = [[s1]], y = [[s2]]", "fields": fields, "targetIds": [key]}
                    reading = handwritten("7", in_blanks={key: "7"} if boxes else {})
                    self.upstream.replies = iter([json.dumps(reading)])
                    status, result = self.request("/answer-fields", {"context": context, "png": png(), "fieldBoxes": boxes}, token)
                    self.assertEqual((status, result), (200, {"status": "ready", "answers": [{"id": key, "value": "7"}]}))
                    sent = json.loads(self.upstream.requests[-1]["body"]["messages"][1]["content"][0]["text"])
                    self.assertEqual(sent["targetIds"], [key])

    def test_false_field_guides_do_not_discard_a_valid_transcription_or_supply_a_value(self):
        token = self.login()
        context = {"question": "Enter an expression.\n[[s1]]",
                   "fields": [{"id": "s1", "format": "latex", "current": ""}]}
        payload = {"context": context, "png": png()}
        reading = {**handwritten("z+7", in_blanks={"s1": "999", "s8": "14"}), "overlaps": ["s8"]}
        self.upstream.replies = map(json.dumps, (reading, handwritten(in_blanks={"s1": "999"})))
        self.assertEqual(self.request("/answer-fields", payload, token),
                         (200, {"status": "ready", "answers": [{"id": "s1", "value": "z+7"}]}))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")
        self.assertEqual(len(self.upstream.requests), 2)

    def test_single_vector_cell_accepts_only_its_written_component(self):
        token = self.login()
        stem = ("Find the missing component.\n"
                + r"<row><cell rowspan=2>$\mathbf{v}(u) =$</cell><cell></cell><cell>[[s1]]</cell><cell></cell></row>"
                + "\n" + r"<row><cell></cell><cell>$1-\sin(3u)$</cell><cell></cell></row>")
        context = {"question": stem, "fields": [{"id": "s1", "format": "latex", "current": ""}]}
        payload = {"context": context, "png": png(), "includeTrace": True}
        formula = r"\cos 3u"
        scalar = handwritten(formula, in_blanks={"s1": formula})
        scratch_rows = [[r"\cos 3u+\sin 3u"], [r"\cos 3u-\sin 3u"]]
        scratch = handwritten(candidates=[{"text": r"\begin{pmatrix}" + r"\\".join(row[0] for row in scratch_rows)
                                           + r"\end{pmatrix}", "rows": scratch_rows}])
        full_rows = [[formula], [r"1-\sin 3u"]]
        full = handwritten(candidates=[{"text": r"\begin{pmatrix}" + r"\\".join(row[0] for row in full_rows)
                                        + r"\end{pmatrix}", "rows": full_rows}])
        fragment = handwritten(scratch_rows[0][0])
        for replies, expected in (((scalar,), "ready"), ((scratch, scalar), "ready"),
                                  ((full,), "ready"), ((scratch, full), "ready"),
                                  ((scratch, scratch), "clarify"), ((scratch, fragment), "clarify")):
            with self.subTest(replies=replies):
                self.upstream.replies = map(json.dumps, replies)
                status, result = self.request("/answer-fields", payload, token)
                self.assertEqual((status, result["status"]), (200, expected))
                if expected == "ready":
                    self.assertEqual(result["answers"], [{"id": "s1", "value": r"\cos(3u)"}])
                else:
                    self.assertNotIn("answers", result)
                self.assertEqual("review" in result["trace"], len(replies) == 2)
                self.assertNotIn("mapping", result["trace"])
                text = self.upstream.requests[-1]["body"]["messages"][1]["content"][0]["text"]
                self.assertEqual(json.loads(text)["vectorComponent"],
                                 {"field": "s1", "row": 1, "fixedRows": [None, r"1-\sin(3u)"]})

    def test_compact_map_rejects_missing_occupied_duplicate_and_invalid_values(self):
        context = {"fields": [{"id": "s1", "current": "", "format": "choice", "options": ["a", "b"]},
                              {"id": "s2", "current": "0", "format": "latex"}]}
        for content in ['{}', '{"s1":"a","s2":"1"}', '{"s1":"a","s1":"b"}', '{"s1":"c"}', '{"s1":2}']:
            with self.subTest(content=content), self.assertRaises(ValueError):
                fill_result(content, context)

    def test_empty_field_guides_do_not_discard_a_separately_written_answer(self):
        token = self.login()
        fields = [{"id": "s1", "format": "latex", "current": ""}]
        context = {"question": "Enter the simplified expression.\n[[s1]]", "fields": fields}
        payload = {"context": context, "png": png(), "fieldBoxes": [["s1", 30, 50, 90, 110]]}
        expression = r"\frac{u+5}{3}"
        reading = handwritten(in_blanks={"s1": " "}, candidates=[
            {"text": "w=5u-9", "rows": []},
            {"text": expression, "rows": []},
        ])
        self.upstream.replies = iter([json.dumps(reading)])
        self.assertEqual(self.request("/answer-fields", payload, token),
                         (200, {"status": "ready", "answers": [{"id": "s1", "value": expression}]}))
        self.assertEqual(len(self.upstream.requests), 1)

        reading["candidates"].append({"text": "7u-3", "rows": []})
        self.upstream.replies = map(json.dumps, (reading, {"status": "clarify", "message": "Ambiguous writing"}))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")

    def test_labeled_equation_supplies_only_the_missing_part(self):
        token = self.login()
        field = {"id": "s1", "format": "latex", "current": ""}
        term = r"\frac{e^{-3u}}{u(u+2)}"
        for template, written in (
            ("$F(u) =$\n[[s1]]\n, $u>2$", f"F(u) = {term}"),
            (r"$F(u) = -\dfrac{4}{u+2}\:+\:$" + "\n[[s1]]", f"F = {term}"),
            (r"$F(u) = -\dfrac{4}{u+2}\:+\:$" + "\n[[s1]]", rf"F(u) = -\frac{{4}}{{u+2}} + {term}"),
        ):
            with self.subTest(template=template, written=written):
                self.upstream.replies = iter([json.dumps(handwritten(candidates=[
                    {"text": "3uF + 1 = 2", "rows": [["3uF + 1 = 2"]]},
                    {"text": written, "rows": [[written]]},
                ]))])
                context = {"question": "Express the solution using u.\n" + template, "fields": [field]}
                self.assertEqual(self.request("/answer-fields", {"context": context, "png": png()}, token),
                                 (200, {"status": "ready", "answers": [{"id": "s1", "value": term}]}))
        self.assertEqual(len(self.upstream.requests), 3)

        for template, written in (
            ("F(u) = [[s1]] + 2", f"F(u) = {term}"),
            ("F(u) = [[s1]]", f"F(t) = {term}"),
        ):
            context = {"question": template, "fields": [field]}
            self.upstream.replies = map(json.dumps, (handwritten(written), {"status": "clarify", "message": "Unknown"}))
            status, result = self.request("/answer-fields", {"context": context, "png": png()}, token)
            self.assertEqual((status, result["status"]), (200, "clarify"))

    def test_complete_result_survives_separate_derivation_and_empty_guide(self):
        token = self.login()
        context = {"question": "Enter the expression.\n$Z(v) =$\n[[s1]]",
                   "fields": [{"id": "s1", "format": "latex", "current": ""}]}
        expression = r"\frac{v^2-1}{3(v+2)}"
        self.upstream.replies = map(json.dumps, (handwritten(in_blanks={"s1": ""}, candidates=[
            {"text": "(v+2)Z + 1 = 3v", "rows": [["(v+2)Z + 1 = 3v"]]},
            {"text": expression, "rows": [[expression]]},
        ]),))
        payload = {"context": context, "png": png(), "fieldBoxes": [["s1", 20, 50, 90, 110]]}
        self.assertEqual(self.request("/answer-fields", payload, token),
                         (200, {"status": "ready", "answers": [{"id": "s1", "value": expression}]}))
        self.assertEqual(len(self.upstream.requests), 1)

    def test_contextual_choice_of_final_written_expression_preserves_the_original(self):
        token = self.login()
        context = {"question": "Give the expression in factored form.\n[[s1]]",
                   "fields": [{"id": "s1", "format": "latex", "current": ""}]}
        expression = "(w-5)(w+3)"
        reading = handwritten(candidates=[
            {"text": "w^2-2w-16", "rows": [["w^2-2w-16"]]},
            {"text": expression, "rows": [[expression]]},
        ])
        self.upstream.replies = map(json.dumps, ({**reading, "preferred": 1},))
        self.assertEqual(self.request("/answer-fields", {"context": context, "png": png()}, token),
                         (200, {"status": "ready", "answers": [{"id": "s1", "value": expression}]}))

    def test_rechecks_guide_fragments_against_full_ink_and_rejects_unconfirmed_fragments(self):
        token = self.login()
        fields = [{"id": f"s{i}", "format": "latex", "current": ""} for i in (1, 2)]
        centers = [["s1", 120, 100], ["s2", 120, 520]]
        stem = "Enter a vector.\n<row><cell>[[s1]]</cell></row>\n<row><cell>[[s2]]</cell></row>"
        question = stem + FIELD_LAYOUT_PREFIX + json.dumps(centers) + FIELD_LAYOUT_SUFFIX
        upper, lower = "e^{w}+e^{-2w}", "3e^w-4"
        entries = [{"text": value, "rows": [[value]]} for value in (upper, lower)]
        fragments = handwritten(in_blanks={"s1": "w", "s2": "w"}, candidates=entries)
        reviewed = {**handwritten(candidates=[{"text": f"{upper}; {lower}", "rows": [[upper], [lower]]}]),
                    "overlaps": ["s1", "s2"]}
        located = [{**item, "at": at} for item, at in zip(entries, ([283, 310], [245, 672]))]
        partial_preferred = {**fragments, "candidates": located, "preferred": 0}
        boxes = [[key, x - 20, y - 25, x + 20, y + 25] for key, x, y in centers]
        payload = {"context": {"question": question, "fields": fields}, "png": png(), "fieldBoxes": boxes}
        self.upstream.replies = map(json.dumps, (fragments, reviewed, fragments, fragments,
                                                 partial_preferred, partial_preferred))
        self.assertEqual(self.request("/answer-fields", payload, token),
                         (200, {"status": "ready", "answers": [{"id": "s1", "value": upper}, {"id": "s2", "value": lower}]}))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["answers"],
                         [{"id": "s1", "value": upper}, {"id": "s2", "value": lower}])
        for index in (1, 3):
            text, image = self.upstream.requests[index]["body"]["messages"][1]["content"]
            self.assertEqual(json.loads(text["text"])["previousReading"], fragments)
            self.assertEqual(image["image_url"]["url"], payload["png"])

    def test_single_choice_uses_the_page_letter_without_a_second_model_call(self):
        token = self.login()
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"]}
        context = {"question": "Choose the graph. [[s1]]", "fields": [field]}
        payload = {"context": context, "png": png()}
        for ink, options, expected in (("C", ["a", "b", "c"], "c"), ("b", ["A", "B"], "B")):
            field["options"] = options
            self.upstream.content = json.dumps(handwritten(ink, in_blanks={"s1": ink}))
            self.assertEqual(self.request("/answer-fields", payload, token),
                             (200, {"status": "ready", "answers": [{"id": "s1", "value": expected}]}))
        self.assertEqual(len(self.upstream.requests), 2)
        field["options"] = ["a", "b"]
        for ink in ("A+B", "C", "B=2"):
            self.upstream.replies = map(json.dumps, (handwritten(ink), mapped({"s1": "a"})))
            self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")

    def test_enclosed_option_label_is_preserved_without_computing_the_question(self):
        token = self.login()
        context = {"question": "Select the shape. [[s1]]",
                   "fields": [{"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"]}]}
        payload = {"context": context, "png": png()}
        for ink in ("(B)", "[B]", "<B>", "⟨B⟩", r"\langle B\rangle",
                    r"\left\langle B\right\rangle", r"\boxed{B}"):
            reading = handwritten(ink, in_blanks={"s1": ink}, candidates=[{"text": ink, "rows": [["B"]]}])
            self.upstream.content = json.dumps(reading)
            with self.subTest(ink=ink):
                self.assertEqual(self.request("/answer-fields", payload, token),
                                 (200, {"status": "ready", "answers": [{"id": "s1", "value": "b"}]}))
        self.assertEqual(len(self.upstream.requests), 7)
        for ink in ("(B+C)", "(B=3)", "<B>C", "(B]"):
            self.upstream.replies = map(json.dumps, (handwritten(ink), mapped({"s1": "b"})))
            with self.subTest(ink=ink):
                self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")

    def test_empty_radio_reading_reviews_ink_without_the_question(self):
        token = self.login()
        context = {"question": "Private question. [[s1]]",
                   "fields": [{"id": "s1", "format": "choice", "current": "", "options": ["a", "b"]}]}
        payload = {"context": context, "png": png()}
        for answer in ("(A)", "", "A+B", "C"):
            self.upstream.replies = map(json.dumps, (handwritten(), {"option": answer}))
            state = self.request("/answer-fields", payload, token)[1]
            self.assertEqual(state["status"], "ready" if answer == "(A)" else "clarify")
            if answer == "(A)":
                self.assertEqual(state["answers"], [{"id": "s1", "value": "a"}])
            request = self.upstream.requests[-1]["body"]["messages"][1]["content"]
            self.assertEqual(json.loads(request[0]["text"]), {"options": ["a", "b"]})
            self.assertEqual(request[1]["image_url"]["url"], payload["png"])

    def test_single_choice_matches_written_content_before_option_identifiers(self):
        token = self.login()
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"]}
        context = {"question": "Select an equivalent expression. [[s1]]", "targetIds": ["s1"], "fields": [field]}
        for labels, ink, expected in (
                (["$2x+6$", "$2x+3$", "$x+6$"], "2(x+3)", "a"),
                (["$x^2-4$", "$x^2+4$", "$2x-4$"], "(x-2)(x+2)", "a"),
                (["$3x+2y$", "$2x+3y$", "$3x-2y$"], "2y+3x", "a"),
                (["$x=3$", "$x=2$", "$x=4$"], "2x=4", "b"),
                (["$x<3$", "$x>3$", "$x>4$"], "6<2x", "b"),
                (["Positive", "Negative", "Zero"], "negative", "b"),
                (["$b$", "$x$", "$y$"], "b", "a"),
                (["$1$", "$2$", "$3$"], r"\sin(x)^2+\cos(x)^2", "a"),
                (["$2x+2$", "$2(x+1)$", "$x+2$"], "2x+2", None),
                (["$x+1$", "$x+2$", "$x+3$"], "C16", None),
        ):
            field["optionLabels"] = labels
            self.upstream.content = json.dumps(handwritten(ink))
            with self.subTest(ink=ink):
                status, result = self.request("/answer-fields", {"context": context, "png": png()}, token)
                self.assertEqual(status, 200)
                if expected:
                    self.assertEqual(result, {"status": "ready", "answers": [{"id": "s1", "value": expected}]})
                else:
                    self.assertEqual(result["status"], "clarify")

    def test_choice_content_preserves_domain_and_multiple_written_results(self):
        token = self.login()
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"]}
        context = {"question": "Choose the equivalent expression. [[s1]]", "targetIds": ["s1"], "fields": [field]}
        field["optionLabels"] = ["$x+1$", "$x+2$", "$x+3$"]
        items = [{"text": "x+1", "rows": []}, {"text": "x+2", "rows": []}]
        for reading in (handwritten(candidates=items), {**handwritten(candidates=items), "preferred": 0}):
            self.upstream.content = json.dumps(reading)
            self.assertEqual(self.request("/answer-fields", {"context": context, "png": png()}, token)[1]["status"], "clarify")
        self.upstream.content = json.dumps({**handwritten(candidates=items), "marked": "x+2"})
        self.assertEqual(self.request("/answer-fields", {"context": context, "png": png()}, token)[1]["answers"],
                         [{"id": "s1", "value": "b"}])
        field["optionLabels"] = ["$x+1$", r"$\frac{x^2-1}{x-1}$", "$x-1$"]
        self.upstream.content = json.dumps(handwritten("x+1"))
        self.assertEqual(self.request("/answer-fields", {"context": context, "png": png()}, token)[1]["answers"],
                         [{"id": "s1", "value": "a"}])
        context["question"] = r"Choose an equivalent expression where $x\neq 1$. [[s1]]"
        self.assertEqual(self.request("/answer-fields", {"context": context, "png": png()}, token)[1]["status"], "clarify")
        field["optionLabels"] = ["$2$", "$3$", "$4$"]
        self.upstream.content = json.dumps(handwritten(r"\frac{2(x-1)}{x-1}"))
        self.assertEqual(self.request("/answer-fields", {"context": context, "png": png()}, token)[1]["answers"],
                         [{"id": "s1", "value": "a"}])

    def test_choice_shortcuts_require_a_shared_frame_and_unique_feature(self):
        cases = [
            (["$h(t)=2t+6$", "$h(t)=2t+8$", "$h(t)=3t+6$"], "2(t+3)", {"a"}),
            (["$h(t)=2t+6$", "$g(t)=2t+8$", "$h(t)=3t+6$"], "2(t+3)", set()),
            (["$h(t)=2t+6$", "$h(t)=2(t+3)$", "$h(t)=3t+6$"], "2(t+3)", {"a", "b"}),
            (["$h(t)=2t+6$", "$h(t)=2t+8$", "$h(t)=3t+6$"], "g(t)=2t+6", set()),
            (["$4x+6$", "$4x+8$", "$4x+10$"], "8", {"b"}),
            (["$4x+6$", "$5x+8$", "$4x+10$"], "8", set()),
            (["$4x+6$", "$4x+4$", "$4x+10$"], "4", set()),
            (["$3x+2$", "$5x+2$", "$8x+2$"], "5", {"b"}),
            (["$x^2+1$", "$x^3+1$", "$x^4+1$"], "3", {"b"}),
            (["$45 m$", "$30 m$", "$50 m$"], "45", set()),
            (["$(2,5)$", "$(3,7)$", "$(4,9)$"], "7", {"b"}),
            (["$(2,5)$", "$(3,7)$", "$(7,9)$"], "7", {"b", "c"}),
            (["positive correlation", "negative correlation", "zero correlation"], "negative", {"b"}),
            (["positive correlation", "not positive correlation", "zero correlation"], "correlation", set()),
            (["I and II only", "II only", "III only"], "III", {"c"}),
            (["I and II only", "II only", "III only"], "I I I", {"c"}),
            (["I and II only", "II only", "III only"], "I", set()),
        ]
        for labels, ink, expected in cases:
            with self.subTest(labels=labels, ink=ink):
                self.assertEqual(match_choice_content(dict(zip("abc", labels)), handwritten(ink)["candidates"]), expected)
        with patch("server.run_calculator_worker", side_effect=ValueError("Solver unavailable")):
            labels = {"a": "$h(t)=2t+6$", "b": "$h(t)=2(t+3)$", "c": "$h(t)=3t+6$"}
            self.assertEqual(match_choice_content(labels, handwritten("2(t+3)")["candidates"]), set())
        token = self.login()
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"],
                 "optionLabels": ["$h(t)=2t+6$", "$h(t)=2t+8$", "$h(t)=3t+6$"]}
        self.upstream.content = json.dumps(handwritten("2(t+3)"))
        status, result = self.request("/answer-fields", {"context": {"question": "Choose [[s1]]", "fields": [field]}, "png": png()}, token)
        self.assertEqual((status, result), (200, {"status":"ready", "answers":[{"id":"s1", "value":"a"}]}))
        field["optionLabels"] = ["$(2,5)$", "$(3,7)$", "$(4,9)$"]
        self.upstream.content = json.dumps(handwritten("7"))
        status, result = self.request("/answer-fields", {"context": {"question": "Choose [[s1]]", "fields": [field]}, "png": png()}, token)
        self.assertEqual((status, result), (200, {"status":"ready", "answers":[{"id":"s1", "value":"b"}]}))

    def test_rational_exponent_choice_requires_common_base_and_unique_exponent(self):
        labels = ["$p=q^{1/4}$", r"$p=q^{\dfrac{3}{4}}$", "$p=q^{5/7}$"]
        for options, ink, expected in [
            (labels, r"\frac{6}{8}", {"b"}), (labels, "q^(3/4)", {"b"}),
            (labels, "q^{(5/7)}", {"c"}), (labels, "(5/7)", {"c"}),
            (labels, "p=q^{0.75}", {"b"}), (labels, "3q/4", set()), (labels, "q^3/4", set()),
            (labels, "r^{3/4}", set()), (labels, "r=q^{3/4}", set()),
            ([*labels[:2], "$p=q^{6/8}$"], "0.75", {"b", "c"}),
            ([labels[0], "$p=r^{3/4}$", labels[2]], "3/4", set()),
            ([labels[0], "$r=q^{3/4}$", labels[2]], "3/4", set()),
        ]:
            with self.subTest(options=options, ink=ink):
                self.assertEqual(match_choice_content(dict(zip("abc", options)), handwritten(ink)["candidates"]), expected)
        token = self.login()
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"], "optionLabels": labels}
        self.upstream.content = json.dumps(handwritten(r"\frac{3}{4}"))
        status, result = self.request("/answer-fields", {"context": {"question": "Given positive p and q, choose [[s1]]", "fields": [field]}, "png": png()}, token)
        self.assertEqual((status, result), (200, {"status": "ready", "answers": [{"id": "s1", "value": "b"}]}))

    def test_mixed_choice_can_reassemble_independently_read_fraction_fragments(self):
        token = self.login()
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c", "d"],
                 "optionLabels": [r"$\dfrac{2}{7}$", r"$\dfrac{3x+1}{x+2}$",
                                  r"$\dfrac{5(x+2)}{9}$", r"$\dfrac{4}{5}$"]}
        context = {"question": r"Choose the equivalent expression where $x\ne -2$. [[s1]]",
                   "fields": [field], "targetIds": ["s1"]}
        payload = {"context": context, "png": png()}
        fragments = [{"text": "12", "rows": []}, {"text": "15", "rows": []}]
        for transcription, expected in ((r"\frac{12}{15}", "d"), (r"\frac{4}{5}", None),
                                        ("12", None), (r"\frac{15}{12}", None)):
            self.upstream.replies = map(json.dumps, (handwritten(candidates=fragments), handwritten(transcription)))
            result = self.request("/answer-fields", payload, token)[1]
            with self.subTest(transcription=transcription):
                if expected:
                    self.assertEqual(result["answers"], [{"id": "s1", "value": expected}])
                else:
                    self.assertEqual(result["status"], "clarify")
        reviewed = {**handwritten(candidates=[{"text": r"\frac{12}{15}", "rows": []},
                                              {"text": "x+2", "rows": []}]), "preferred": 0}
        self.upstream.replies = map(json.dumps, (handwritten(candidates=fragments), reviewed))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")
        field["optionLabels"][3] = r"$\dfrac{-4}{5}$"
        negative = [{"text": "-12", "rows": []}, {"text": "15", "rows": []}]
        self.upstream.replies = map(json.dumps, (handwritten(candidates=negative), handwritten(r"-\frac{12}{15}")))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["answers"], [{"id": "s1", "value": "d"}])
        self.upstream.replies = map(json.dumps, (handwritten(candidates=fragments), handwritten(r"-\frac{12}{15}")))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")
        field["optionLabels"][0] = "$12$"
        field["optionLabels"][1] = "$15$"
        self.upstream.replies = map(json.dumps, (handwritten(candidates=fragments), handwritten(r"\frac{12}{15}")))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")

    def test_sized_latex_delimiters_preserve_choice_equivalence(self):
        token = self.login()
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"],
                 "optionLabels": [r"$7\big(\sqrt{2}-3v\big)\big(\sqrt{2}+3v\big)$",
                                  r"$7\Big(\sqrt{2}+3v\Big)^2$", r"$7\bigl(2+9v^2\bigr)$"]}
        context = {"question": "Choose the equivalent expression. [[s1]]", "fields": [field], "targetIds": ["s1"]}
        self.upstream.content = json.dumps(handwritten("7(2-9v^2)"))
        self.assertEqual(self.request("/answer-fields", {"context": context, "png": png()}, token)[1]["answers"],
                         [{"id": "s1", "value": "a"}])
        for size in ("big", "Big", "bigg", "Bigg"):
            self.assertEqual(calculator_notation(f"2\\{size}l[3+x\\{size}r]"), "2*(3+x)")
            self.assertEqual(calculator_notation(f"\\{size}l\\lvert x-1\\{size}r\\rvert"), "abs(x-1)")
            with self.assertRaises(ValueError):
                calculator_notation(f"2\\{size}x")

    def test_single_token_latex_fractions_preserve_following_factors(self):
        token = self.login()
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"]}
        context = {"question": "Choose the equivalent function. [[s1]]", "fields": [field], "targetIds": ["s1"]}
        for command in (r"\frac", r"\dfrac", r"\tfrac"):
            for arguments in ("52", "{5}2", "5{2}", "{5}{2}"):
                notation = command + arguments + "t"
                self.assertEqual(calculator_notation(notation), "((5)/(2))*t")
            field["optionLabels"] = ["$h(t)=2t+3$", "$h(t)=" + command + "52t+3$", "$h(t)=2.5t-3$"]
            for written in ("h(t)=2.5t+3", r"h(t)=\frac{5t+6}{2}"):
                self.upstream.content = json.dumps(handwritten(written))
                with self.subTest(command=command, written=written):
                    self.assertEqual(self.request("/answer-fields", {"context": context, "png": png()}, token)[1]["answers"],
                                     [{"id": "s1", "value": "b"}])
            self.assertEqual(calculator_notation(command + "123x"), "((1)/(2))*3*x")
            self.assertEqual(calculator_notation(command + "1x"), "((1)/(x))")
            self.assertEqual(calculator_notation(command + r"\pi2"), "((π)/(2))")

    def test_symbolic_choice_requires_independent_component_confirmation(self):
        token = self.login()
        correct, wrong = r"p(7+\sqrt{3pq})", r"p(7+\sqrt{3pp})"
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"],
                 "optionLabels": [f"${wrong}$", f"${correct}$", r"$q(7+\sqrt{3pq})$"]}
        context = {"question": "Choose the equivalent expression. [[s1]]", "fields": [field], "targetIds": ["s1"]}
        payload = {"context": context, "png": png(), "reviewPng": png(), "choiceReviewLayout": "components"}
        self.upstream.replies = map(json.dumps, (handwritten(correct), handwritten(correct)))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["answers"], [{"id": "s1", "value": "b"}])
        review = self.upstream.requests[-1]["body"]["messages"]
        self.assertIn("magnified connected components", review[0]["content"])
        self.assertNotIn(correct, review[1]["content"][0]["text"])
        for primary, alternate in ((wrong, correct), (correct, wrong), (correct, "x+2"), ("x+2", correct)):
            self.upstream.replies = map(json.dumps, (handwritten(primary), handwritten(alternate)))
            with self.subTest(primary=primary, alternate=alternate):
                result = self.request("/answer-fields", payload, token)[1]
                self.assertEqual(result["status"], "clarify")
                self.assertNotIn("answers", result)
                self.assertEqual(result["readings"], [primary, alternate])
        self.upstream.replies = iter([json.dumps(handwritten(wrong))])
        self.assertEqual(self.request("/answer-fields", {"context": context, "png": png()}, token)[1]["status"], "clarify")
        self.assertEqual(self.request("/answer-fields", {**payload, "choiceReviewLayout": "unknown"}, token)[0], 400)

    def test_visible_leading_decimal_never_fills_the_integer_distractor(self):
        token = self.login()
        context = {"question": "Choose the matching number. [[s1]]", "fields": [
            {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"],
             "optionLabels": ["$0.7$", "$7$", "$42$"]}], "targetIds": ["s1"]}
        payload = {"context": context, "png": png(), "reviewPng": png()}
        for raised, readings, expected in ((True, ["7"], None), (True, ["0.7", "7."], None),
                                           (True, [".7", "0.7"], "a"), (False, ["7", "7"], "b"),
                                           (False, ["0.7", "0.7"], "a")):
            with self.subTest(raised=raised, readings=readings):
                self.upstream.replies = (json.dumps(handwritten(value)) for value in readings)
                with patch("server.leading_decimal_ink", return_value=raised):
                    result = self.request("/answer-fields", payload, token)[1]
                if expected:
                    self.assertEqual(result["answers"], [{"id": "s1", "value": expected}])
                else:
                    self.assertEqual(result["status"], "clarify")
                    self.assertNotIn("answers", result)
                messages = self.upstream.requests[-1]["body"]["messages"]
                if raised:
                    self.assertIn("leading decimal point", messages[0]["content"])
                    self.assertNotIn("$0.7$", messages[1]["content"][0]["text"])

    def test_leading_decimal_geometry_excludes_a_midpoint_and_integer(self):
        def part(left, top, right, bottom):
            return left, top, right, bottom, {}
        first = part(20, 5, 45, 60)
        second = part(54, 5, 79, 60)
        dot = part(7, 55, 12, 60)
        self.assertTrue(has_leading_decimal_mark([first, dot]))
        self.assertTrue(has_leading_decimal_mark([first, second, dot]))
        self.assertFalse(has_leading_decimal_mark([first]))
        self.assertFalse(has_leading_decimal_mark([first, part(7, 28, 12, 33)]))
        self.assertFalse(has_leading_decimal_mark([first, second, part(47, 28, 51, 33)]))
        self.assertFalse(has_leading_decimal_mark([first, second, part(6, 59, 6, 59)]))
        for value in (".7", "0.7", ".25", "0.25"):
            self.assertTrue(explicit_leading_decimal(value))
        for value in ("7", "7.", "2.7", "2*7"):
            self.assertFalse(explicit_leading_decimal(value))

    def test_fractional_exponent_choice_confirms_placement_without_option_content(self):
        token = self.login()
        power, factor = r"x^{5/7}", r"\frac{5x}{7}"
        context = {"question": "Choose the matching expression. [[s1]]", "fields": [
            {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"],
             "optionLabels": [f"${power}$", f"${factor}$", "$42$"]}], "targetIds": ["s1"]}
        payload = {"context": context, "png": png()}
        for initial, review, raised, expected in ((power, power, True, "a"), (factor, factor, False, "b"),
                                                  (factor, factor, True, None), (factor, power, True, None),
                                                  (power, factor, True, None)):
            with self.subTest(initial=initial, review=review, raised=raised):
                self.upstream.replies = map(json.dumps, (handwritten(initial), handwritten(review)))
                with patch("server.raised_fraction_ink", return_value=raised):
                    result = self.request("/answer-fields", payload, token)[1]
                if expected:
                    self.assertEqual(result["answers"], [{"id": "s1", "value": expected}])
                else:
                    self.assertEqual(result["status"], "clarify")
                    self.assertNotIn("answers", result)
                review_messages = self.upstream.requests[-1]["body"]["messages"]
                self.assertIn("main writing baseline", review_messages[0]["content"])
                self.assertNotIn(power, review_messages[1]["content"][0]["text"])

        split = handwritten(candidates=[{"text": "x", "rows": []}, {"text": "5/7", "rows": []}])
        for confirmation, expected in ((power, "a"), (factor, None)):
            self.upstream.replies = map(json.dumps, (split, handwritten(power), handwritten(confirmation)))
            with patch("server.raised_fraction_ink", return_value=True):
                result = self.request("/answer-fields", payload, token)[1]
            if expected:
                self.assertEqual(result["answers"], [{"id": "s1", "value": expected}])
            else:
                self.assertEqual(result["status"], "clarify")
                self.assertNotIn("answers", result)
        self.upstream.replies = iter([json.dumps(split), json.dumps(split)])
        with patch("server.raised_fraction_ink", return_value=False):
            self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")
        self.upstream.replies = iter([json.dumps(handwritten("b"))])
        with patch("server.raised_fraction_ink", return_value=False):
            self.assertEqual(self.request("/answer-fields", payload, token)[1]["answers"], [{"id": "s1", "value": "b"}])

    def test_fractional_exponent_geometry_and_label_detection(self):
        def component(left, top, right, bottom):
            return left, top, right, bottom, {}
        base = component(8, 55, 40, 125)
        raised = [base, component(52, 12, 72, 44), component(74, 10, 86, 48), component(88, 14, 109, 46)]
        self.assertTrue(has_raised_right_group(raised))
        self.assertTrue(has_raised_right_group(raised + [component(125, 70, 150, 120)]))
        self.assertTrue(has_raised_right_group(raised + [component(39, 110, 42, 124)]))
        flat = [base, component(52, 55, 72, 125), component(74, 55, 86, 125), component(88, 55, 109, 125)]
        far = [base, component(160, 12, 180, 44), component(182, 10, 194, 48), component(196, 14, 217, 46)]
        self.assertFalse(has_raised_right_group(flat))
        self.assertFalse(has_raised_right_group(far))
        self.assertFalse(has_raised_right_group([component(0, 10, 20, 42), component(32, 12, 54, 44),
                                                  component(0, 52, 55, 55), component(12, 66, 31, 95)]))
        for value in (r"$x^{(5/7)}$", r"$x^{\frac{3}{4}}$", r"$x^{5/7}+2$"):
            self.assertTrue(has_fractional_exponent(value))
        for value in (r"$\frac{5x}{7}$", "$x^2/7$", "$7$"):
            self.assertFalse(has_fractional_exponent(value))

    def test_fractional_exponent_case_only_alternatives_require_clarification(self):
        token = self.login()
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"],
                 "optionLabels": ["$x^{5/7}+X$", "$X^{5/7}+X$", "$x^{5/7}+x$"]}
        context = {"question": "Choose the matching expression. [[s1]]", "fields": [field], "targetIds": ["s1"]}
        payload = {"context": context, "png": png()}
        self.upstream.replies = map(json.dumps, (handwritten(r"x^{5/7}+x"), handwritten(r"x^{5/7}+x")))
        with patch("server.raised_fraction_ink", return_value=True):
            result = self.request("/answer-fields", payload, token)[1]
        self.assertEqual(result["status"], "clarify")
        self.assertNotIn("answers", result)
        field["optionLabels"] = ["$x^{5/7}$", "$X^{(5/7)}$", "$q^{5/7}$"]
        self.upstream.replies = map(json.dumps, (handwritten("q^{5/7}"), handwritten("q^{5/7}")))
        with patch("server.raised_fraction_ink", return_value=True):
            self.assertEqual(self.request("/answer-fields", payload, token)[1]["answers"], [{"id": "s1", "value": "c"}])
        self.upstream.replies = iter([json.dumps(handwritten("b"))])
        with patch("server.raised_fraction_ink", return_value=False):
            self.assertEqual(self.request("/answer-fields", payload, token)[1]["answers"], [{"id": "s1", "value": "b"}])

    def test_submission_context_preserves_transcription_and_requires_ink_evidence(self):
        token = self.login()
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"],
                 "optionLabels": ["$s^{3/4}$", "$3s/4$", "$42$"]}
        context = {"question": "Choose the matching expression. [[s1]]", "fields": [field], "targetIds": ["s1"]}
        payload = {"context": context, "png": png(), "includeReadings": True}
        for review, expected in (("s^{3/4}", "a"), ("s^{2/4}", None)):
            with self.subTest(review=review), patch("server.raised_fraction_ink", return_value=True):
                self.upstream.replies = map(json.dumps, (handwritten("S^{3/4}"), handwritten("S^{3/4}"), handwritten(review)))
                status, result = self.request("/answer-fields", payload, token)
                self.assertEqual(status, 200)
                self.assertIn("S^{3/4}", result["readings"])
                if expected:
                    self.assertEqual(result["answers"], [{"id": "s1", "value": expected}])
                else:
                    self.assertEqual(result["status"], "clarify")
                    self.assertNotIn("answers", result)
                messages = self.upstream.requests[-1]["body"]["messages"]
                self.assertIn("notation vocabulary only", messages[0]["content"])
                self.assertIn("s^{3/4}", messages[1]["content"][0]["text"])
        field["optionLabels"] = ["$s^{3/4}$", "$S^{3/4}$", "$42$"]
        self.upstream.replies = map(json.dumps, (handwritten("S^{3/4}"), handwritten("S^{3/4}"), handwritten("s^{3/4}")))
        with patch("server.raised_fraction_ink", return_value=True):
            status, result = self.request("/answer-fields", payload, token)
        self.assertEqual((status, result["status"]), (200, "clarify"))
        self.assertIn("S^{3/4}", result["readings"])
        self.assertNotIn("answers", result)

    def test_mapped_fill_refusal_keeps_independent_readings(self):
        token = self.login()
        context = {"question": "Fill [[s1]], [[s2]]", "fields": [
            {"id": "s1", "format": "latex", "current": ""}, {"id": "s2", "format": "latex", "current": ""}]}
        with patch.object(self.provider, "_recognize_fields", side_effect=lambda *args: (
                args[4].update(reading=json.dumps(handwritten("x+7"))) or {"status": "clarify", "message": "uncertain fields"})):
            status, result = self.request("/answer-fields", {"png": png(), "context": context, "includeReadings": True}, token)
        self.assertEqual((status, result["status"], result["readings"]), (200, "clarify", ["x+7"]))
        self.assertNotIn("answers", result)

    def test_choice_uniform_length_units_allow_only_unique_numeric_content(self):
        token = self.login()
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c", "d", "e"],
                 "optionLabels": [r"$42\:\mathrm{cm}$", r"$36\,\mathrm{cm}$", "$30 \\text{cm}$", "40 cm", r"$45\:\mathrm{cm}$"]}
        context = {"question": "What is the length? [[s1]]", "fields": [field], "targetIds": ["s1"]}
        payload = {"context": context, "png": png()}
        for ink, expected in (("45", "e"), ("45 CM", "e"), (r"45\mathrm{cm}", "e"), ("45 centimeters", "e"),
                              ("45 ft", None), ("45 im", None), ("45m", None)):
            self.upstream.content = json.dumps(handwritten(ink))
            with self.subTest(ink=ink):
                result = self.request("/answer-fields", payload, token)[1]
                if expected:
                    self.assertEqual(result["answers"], [{"id": "s1", "value": expected}])
                else:
                    self.assertEqual(result["status"], "clarify")
        field["optionLabels"] = ["2 ft", "3 ft", r"$\dfrac{9}{2}\:\mathrm{ft}$", "5 ft", "6 ft"]
        self.upstream.content = json.dumps(handwritten("4.5"))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["answers"], [{"id": "s1", "value": "c"}])
        field["optionLabels"] = ["45 cm", "45 ft", "30 cm", "40 cm", "50 cm"]
        self.upstream.content = json.dumps(handwritten("45"))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")
        self.upstream.content = json.dumps(handwritten("45 ft"))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["answers"], [{"id": "s1", "value": "b"}])
        field["optionLabels"] = ["45 cm", "45.0 cm", "30 cm", "40 cm", "50 cm"]
        self.upstream.content = json.dumps(handwritten("45"))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")
        field["optionLabels"] = ["$45m$", "$42m$", "$30m$", "$40m$", "$50m$"]
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")

    def test_choice_area_and_volume_units_require_unique_dimension_and_value(self):
        tokens = [self.login(), self.login(self.bob)]
        area = [r"$12\:\textrm{cm}^2$", r"$15\,\mathrm{cm}^{2}$", "21 cm²"]
        volume = [r"$12\:\textrm{ft}^3$", r"$15\,\text{ft}^{3}$", "21 ft³"]
        constants = [r"$\frac{5\pi}{3} ft$", r"$\frac{7\pi}{3} ft$", r"$\sqrt{3} ft$"]
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"]}
        payload = {"context": {"question": "Choose the measurement. [[s1]]", "fields": [field]}, "png": png()}
        for index, (labels, ink, expected) in enumerate([
            (area, "15", "b"), (area, "15 cm²", "b"), (area, r"15\textrm{cm}^{2}", "b"),
            (area, "15 cm", None), (area, "15 cm³", None), (area, "15 ft²", None),
            (volume, "15", "b"), (volume, "15 ft^3", "b"), (volume, "15 ft²", None),
            (constants, r"\frac{7\pi}{3}", "b"), (constants, "7π/3", "b"),
            (constants, r"\sqrt{3}", "c"), (constants, r"\frac{7\pi}{3} in", None),
            (["15 cm²", "15 cm³", "21 cm²"], "15", None),
            (["15 cm²", "15 cm³", "21 cm²"], "15 cm³", "b"),
            (["15 cm²", "15.0 cm²", "21 cm²"], "15", None),
        ]):
            with self.subTest(labels=labels, ink=ink):
                field["optionLabels"] = labels
                self.upstream.content = json.dumps(handwritten(ink))
                status, result = self.request("/answer-fields", payload, tokens[index % len(tokens)])
                self.assertEqual(status, 200)
                if expected:
                    self.assertEqual(result["answers"], [{"id": "s1", "value": expected}])
                else:
                    self.assertEqual(result["status"], "clarify")

    def test_choice_review_detects_missing_sign_or_decimal_without_solving(self):
        token = self.login()
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"],
                 "optionLabels": ["$-48$", "$-4.8$", "$4.8$"]}
        context = {"question": "[[s1]]", "fields": [field], "targetIds": ["s1"]}
        review_png = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" +
                      b"\0\0\0\rIHDR" + struct.pack(">II", 9, 9) + bytes(20)).decode()
        payload = {"context": context, "png": png(), "reviewPng": review_png}
        self.upstream.replies = map(json.dumps, (handwritten("-48"), handwritten("-4.8")))
        status, result = self.request("/answer-fields", payload, token)
        self.assertEqual((status, result["status"]), (200, "clarify"))
        self.assertEqual(self.upstream.requests[-1]["body"]["messages"][1]["content"][1]["image_url"]["url"], review_png)
        self.upstream.replies = map(json.dumps, (handwritten("-4.8"), handwritten("-4.8")))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["answers"], [{"id": "s1", "value": "b"}])
        self.upstream.replies = map(json.dumps, (handwritten("4.8"), handwritten("-4.8")))
        self.assertEqual(self.request("/answer-fields", {"context": context, "png": png()}, token)[1]["status"], "clarify")

    def test_intermediate_work_without_a_selected_option_stays_unfilled(self):
        token = self.login()
        context = {"question": "Choose the probability. [[s1]] Options: a) 0.4, b) 0.6.",
                   "fields": [{"id": "s1", "format": "choice", "current": "", "options": ["a", "b"]}]}
        self.upstream.replies = map(json.dumps, (handwritten(r"\frac{2}{\sqrt{37}}"), mapped({"s1": "b"})))
        status, result = self.request("/answer-fields", {"context": context, "png": png(), "includeCalculation": True}, token)
        self.assertEqual((status, result["status"]), (200, "clarify"))
        self.assertIn("写下选项编号", result["message"])
        self.assertNotIn("answers", result)

    def test_cas_choice_calculates_from_written_conditions_then_matches_rounded_option(self):
        token = self.login()
        fields = [{"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"]}]
        question = ("Find the result rounded to three decimal places.\n[[s1]]\n"
                    "<row><cell>a</cell><cell>$1.631$</cell></row>\n"
                    "<row><cell>b</cell><cell>$1.632$</cell></row>\n"
                    "<row><cell>c</cell><cell>$1.633$</cell></row>")
        payload = {"png": png(), "context": {"question": question, "fields": fields},
                   "includeCalculation": True, "includeTrace": True}
        formula = r"v_1=2+Ae^{-t}"
        self.upstream.content = json.dumps({"candidates": [{
            "text": formula, "rows": [[formula]], "conditions": ["1=2+A", "t=1"],
        }], "preferred": 0})
        status, result = self.request("/answer-fields", payload, token, timeout=15)
        self.assertEqual(status, 200)
        self.assertEqual(result["answers"], [{"id": "s1", "value": "b", "computedValue": "1.632"}])
        self.assertEqual(result["trace"]["choiceCalculation"]["bindings"], {"A": "-1", "t": "1"})
        self.assertEqual(result["trace"]["choiceCalculation"]["decimalPlaces"], 3)
        self.assertEqual(len(self.upstream.requests), 1)
        self.assertIn('"conditions"', self.upstream.requests[0]["body"]["messages"][0]["content"])

        status, result = self.request("/answer-fields", {**payload, "includeCalculation": False}, token)
        self.assertEqual((status, result["answers"]), (200, [{"id": "s1", "value": "b"}]))
        self.assertEqual(result["trace"]["choiceCalculation"]["display"], "1.632")

    def test_numeric_choices_require_unique_exact_match_and_keep_an_explicit_option(self):
        token = self.login()
        fields = [{"id": "s1", "format": "choice", "current": "", "options": ["a", "b"]}]
        for text, options, expected in (
            (r"\frac{1}{3}", (r"\frac{2}{6}", "0.333"), "a"),
            ("0.332", (r"\frac{1}{3}", "0.333"), None),
            ("0.5", (r"\frac{1}{2}", "0.50"), None),
            ("a+t", ("0.5", "0.8"), None),
            ("B", ("0.5", "0.8"), "b"),
        ):
            with self.subTest(ink=text, options=options):
                table = "\n".join(f"<row><cell>{key}</cell><cell>${value}$</cell></row>"
                                  for key, value in zip(("a", "b"), options))
                payload = {"png": png(), "context": {"question": "Choose the result.\n[[s1]]\n" + table,
                                                      "fields": fields}, "includeCalculation": True}
                self.upstream.content = json.dumps(handwritten(text))
                status, result = self.request("/answer-fields", payload, token, timeout=12)
                self.assertEqual(status, 200)
                if expected:
                    answer = {"id": "s1", "value": expected}
                    if expected == "a":
                        answer["computedValue"] = "1/3"
                    self.assertEqual(result, {"status": "ready", "answers": [answer]})
                else:
                    self.assertEqual(result["status"], "clarify")
                    self.assertNotIn("answers", result)

    def test_numeric_choices_use_question_or_selected_decimal_precision(self):
        token = self.login()
        fields = [{"id": "s1", "format": "choice", "current": "", "options": ["a", "b"]}]
        self.upstream.content = json.dumps(handwritten(r"1-\left(\frac{1}{e}\right)^3"))
        for statement, labels, requested, expected in (
            ("Find the approximate probability.", ("0.950", "0.951"), {}, "0.950"),
            ("Find the approximate probability.", ("0.950", "0.951"), {"decimalPlaces": 2}, "0.950"),
            ("Calculate the result.", ("0.95", "0.951"), {"decimalPlaces": 2}, "0.95"),
            ("Round the result to $4$ decimal places.", ("0.9502", "0.9503"), {"decimalPlaces": 2}, "0.9502"),
        ):
            with self.subTest(statement=statement, labels=labels, requested=requested):
                question = statement + "\n[[s1]]\n" + "\n".join(
                    "<row><cell>%s</cell><cell>$%s$</cell></row>" % (key, value) for key, value in zip("ab", labels)
                )
                payload = {"png": png(), "context": {"question": question, "fields": fields},
                           "includeCalculation": True, **requested}
                status, result = self.request("/answer-fields", payload, token, timeout=20)
                self.assertEqual((status, result), (200, {"status": "ready", "answers": [
                    {"id": "s1", "value": "a", "computedValue": expected},
                ]}))
        status, _ = self.request("/answer-fields", {**payload, "decimalPlaces": True}, token)
        self.assertEqual(status, 400)

    def test_binomial_tail_reviews_the_whole_expression_without_seeing_choices(self):
        token = self.login()
        question = ("Round this sum to $3$ decimal places.\n[[s1]]\n"
                    "<row><cell>a</cell><cell>$0.558$</cell></row>\n"
                    "<row><cell>b</cell><cell>$0.489$</cell></row>")
        fields = [{"id": "s1", "format": "choice", "current": "", "options": ["a", "b"]}]
        payload = {"png": png(), "context": {"question": question, "fields": fields},
                   "includeCalculation": True, "includeTrace": True}
        partial = (r"\binom{12}{10}(0.8)^{10}(0.2)^2+"
                   r"\dbinom{12}{11}(0.8)^{11}(0.2)+\tbinom{12}{12}")
        complete = partial + r"(0.8)^{12}"
        self.upstream.replies = map(json.dumps, (handwritten(partial), handwritten(complete)))
        status, result = self.request("/answer-fields", payload, token, timeout=20)
        self.assertEqual((status, result["status"]), (200, "ready"))
        self.assertEqual(result["answers"], [{"id": "s1", "value": "a", "computedValue": "0.558"}])
        self.assertEqual(result["trace"]["choiceCalculation"]["display"], "1.490")
        self.assertEqual(result["trace"]["choiceReviewCalculation"]["display"], "0.558")
        self.assertNotIn("0.558", json.dumps(self.upstream.requests[1]["body"]["messages"]))
        self.assertNotIn("0.489", json.dumps(self.upstream.requests[1]["body"]["messages"]))

        self.upstream.content = json.dumps(handwritten(partial))
        del self.upstream.replies
        status, result = self.request("/answer-fields", payload, token, timeout=20)
        self.assertEqual((status, result["status"]), (200, "clarify"))
        self.assertIn("1.490", result["message"])
        self.assertNotIn("answers", result)

    def test_finite_operators_keep_bound_indices_and_distant_conditions_separate(self):
        token = self.login()
        expression = r"\sum_{i=0}^{3} \frac{a^i}{e^a i!}"
        self.upstream.content = json.dumps({
            "formulas": [{"latex": expression, "conditions": ["a=8"]}],
        })
        payload = {"png": png(), "outputFormat": "calculator", "formulaMode": "shared", "multipleFormulas": True}
        status, recognized = self.request("/recognize", payload, token, timeout=15)
        self.assertEqual(status, 200)
        self.assertEqual(recognized["latex"], "sum(((a^(i))/(e^(a)*factorial(i))),i,0,3);a=8")
        self.assertEqual(calculator_notation(r"2\sum^4_{k=1}k^2+1"), "2*sum(k^(2),k,1,4)+1")
        self.assertEqual(calculator_notation(r"\prod_{k=1}^3{k+1}+2"), "product(k+1,k,1,3)+2")
        self.assertEqual(calculator_notation(r"(\frac{1}{2}+1)!"), "factorial((((1)/(2))+1))")
        with self.assertRaises(ValueError):
            calculator_notation(r"\sum_{i=0}^3")

        question = ("Evaluate the expression. Round to $3$ decimal places.\n[[s1]]\n"
                    "<row><cell>a</cell><cell>$0.042$</cell></row>\n"
                    "<row><cell>b</cell><cell>$0.043$</cell></row>")
        fields = [{"id": "s1", "format": "choice", "current": "", "options": ["a", "b"]}]
        payload = {"png": png(), "context": {"question": question, "fields": fields}, "includeCalculation": True}
        self.upstream.content = json.dumps(handwritten(candidates=[
            {"text": expression, "rows": []}, {"text": "a=8", "rows": []}, {"text": "i=9", "rows": []},
        ]))
        status, result = self.request("/answer-fields", payload, token, timeout=20)
        self.assertEqual((status, result), (200, {"status": "ready", "answers": [
            {"id": "s1", "value": "a", "computedValue": "0.042"},
        ]}))

        self.upstream.content = json.dumps(handwritten(
            r"\sum_{k=1}^{2} {\sin(\frac{k\pi}{4})}",
        ))
        question = question.replace("0.042", "1.707").replace("0.043", "1.708")
        payload["context"]["question"] = question
        status, result = self.request("/answer-fields", payload, token, timeout=20)
        self.assertEqual((status, result), (200, {"status": "ready", "answers": [
            {"id": "s1", "value": "a", "computedValue": "1.707"},
        ]}))

    def test_interval_choice_compares_center_and_margin_at_the_written_precision(self):
        token = self.login()
        fields = [{"id": "s1", "format": "choice", "current": "", "options": ["a", "b", "c"]}]
        question = ("Choose the confidence interval.\n[[s1]]\n"
                    "<row><cell>a</cell><cell>$2 \\pm 0.666$</cell></row>\n"
                    "<row><cell>b</cell><cell>$3 \\pm 0.667$</cell></row>\n"
                    "<row><cell>c</cell><cell>$2 \\pm 0.667$</cell></row>")
        payload = {"png": png(), "context": {"question": question, "fields": fields},
                   "includeCalculation": True, "includeTrace": True}
        formula = r"q=m\pm\frac{r}{3}"
        self.upstream.content = json.dumps({"candidates": [{
            "text": formula, "rows": [[formula]], "conditions": ["m=2", "r=2"],
        }], "preferred": 0})
        status, result = self.request("/answer-fields", payload, token, timeout=15)
        self.assertEqual(status, 200)
        self.assertEqual(result["answers"], [{"id": "s1", "value": "c", "computedValue": "2 ± 0.667"}])
        self.assertEqual(result["trace"]["choiceCalculation"]["decimalPlaces"], [None, 3])

        original_mode = {**payload, "includeCalculation": False}
        self.upstream.content = json.dumps(handwritten(r"2\pm\frac{2}{3}"))
        status, result = self.request("/answer-fields", original_mode, token, timeout=15)
        self.assertEqual((status, result["answers"]), (200, [{"id": "s1", "value": "c"}]))
        self.assertEqual(result["trace"]["choiceCalculation"]["display"], "2 ± 0.667")
        self.assertNotIn("mapping", result["trace"])

        self.upstream.replies = map(json.dumps, (
            handwritten(candidates=[{"text": "B", "rows": []}, {"text": "6/5", "rows": []}]),
            mapped({"s1": "b"}),
        ))
        status, result = self.request("/answer-fields", original_mode, token, timeout=15)
        self.assertEqual((status, result["answers"]), (200, [{"id": "s1", "value": "b"}]))
        del self.upstream.replies

        self.upstream.content = json.dumps(handwritten(r"2.1\pm\frac{2}{3}"))
        status, result = self.request("/answer-fields", payload, token, timeout=15)
        self.assertEqual((status, result["status"]), (200, "clarify"))
        self.assertNotIn("answers", result)

        duplicate = dict(payload, context={"question": question.replace("0.666", "0.667"), "fields": fields})
        self.upstream.content = json.dumps(handwritten(r"2\pm\frac{2}{3}"))
        status, result = self.request("/answer-fields", {**duplicate, "includeCalculation": False}, token, timeout=15)
        self.assertEqual((status, result["status"]), (200, "clarify"))
        self.assertNotIn("answers", result)

    def test_choice_links_separate_condition_candidates_without_a_heading(self):
        token = self.login()
        field = {"id": "s1", "format": "choice", "current": "", "options": ["a", "b"]}
        context = {"question": "Choose the result.\n[[s1]]\n<row><cell>a</cell><cell>4</cell></row>\n"
                               "<row><cell>b</cell><cell>6</cell></row>", "fields": [field]}
        expressions = ["q=a+t", "7=4+a", "t=1", "w=8"]
        for preferred in ({"preferred": 0}, {}):
            with self.subTest(preferred=preferred):
                self.upstream.content = json.dumps({"candidates": [{"text": row, "rows": [[row]]} for row in expressions],
                                                   **preferred})
                status, result = self.request("/answer-fields", {"context": context, "png": png(),
                                                               "includeCalculation": True}, token, timeout=15)
                self.assertEqual((status, result), (200, {"status": "ready", "answers": [
                    {"id": "s1", "value": "a", "computedValue": "4"},
                ]}))
        self.upstream.content = json.dumps({"candidates": [{"text": row, "rows": [[row]]} for row in ("b", "b=4")], "preferred": 0})
        status, result = self.request("/answer-fields", {"context": context, "png": png(), "includeCalculation": True}, token)
        self.assertEqual((status, result), (200, {"status": "ready", "answers": [{"id": "s1", "value": "b"}]}))

    def test_overlapping_guides_keep_complete_unframed_entries_in_layout_order(self):
        token = self.login()
        fields = [{"id": f"s{i}", "format": "latex", "current": ""} for i in (1, 2)]
        centers = [["s1", 120, 520], ["s2", 120, 100]]
        question = "Enter both expressions.\n[[s2]]\n[[s1]]" + FIELD_LAYOUT_PREFIX + json.dumps(centers) + FIELD_LAYOUT_SUFFIX
        boxes = [[key, x - 20, y - 25, x + 20, y + 25] for key, x, y in centers]
        payload = {"context": {"question": question, "fields": fields}, "png": png(), "fieldBoxes": boxes}
        upper, lower = r"\sin(a)+a^3-4", r"2\sqrt{a}+7"
        reading = handwritten(in_blanks={"s1": "a", "s2": "a"}, candidates=[
            {"text": "x=9", "rows": []},
            {"text": f"{upper}; {lower}", "rows": [[upper], [lower]]},
        ])
        reading["overlaps"] = ["s1", "s2"]
        self.upstream.replies = iter([json.dumps(reading)])
        status, result = self.request("/answer-fields", payload, token)
        self.assertEqual((status, result["status"]), (200, "ready"))
        self.assertEqual({answer["id"]: answer["value"] for answer in result["answers"]},
                         {"s1": lower, "s2": upper})
        self.assertEqual(len(self.upstream.requests), 1)

        # A genuine direct answer takes precedence over a group of similar-looking scratch work.
        reading.pop("overlaps")
        self.upstream.replies = iter([json.dumps(reading)])
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["answers"],
                         [{"id": key, "value": "a"} for key in ("s1", "s2")])

        separated = {"type": "json_object", "candidates": [
            {"text": lower, "rows": [[lower]], "at": [280, 620]},
            {"text": "p=6", "rows": []},
            {"text": upper, "rows": [[upper]], "at": [300, 330]},
        ]}
        self.upstream.replies = iter([json.dumps(separated)])
        self.assertCountEqual(self.request("/answer-fields", payload, token)[1]["answers"],
                              [{"id": "s1", "value": lower}, {"id": "s2", "value": upper}])

        separated["candidates"][2]["at"] = [800, 330]
        self.upstream.replies = map(json.dumps, (separated, {"status": "clarify", "message": "Unrelated entries"}))
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")

    def test_exact_coefficient_mapping_does_not_request_a_second_completion(self):
        token = self.login()
        for template, written, expected in (
            ("[[s1]]z^3-[[s2]]z+[[s3]]", r"-8+4z^3-\frac{z}{7}", ["4", r"\frac{1}{7}", "-8"]),
            ("[[s1]](2a-5)", r"\frac{5-2a}{12}", [r"-\frac{1}{12}"]),
            ("p=[[s1]]u+[[s2]]", "p=7.4u-2", [r"\frac{37}{5}", "-2"]),
        ):
            with self.subTest(template=template):
                self.upstream.requests.clear()
                self.upstream.replies = iter([json.dumps(handwritten("25", marked=written))])
                fields = [{"id": f"s{i+1}", "format": "latex", "current": ""} for i in range(len(expected))]
                payload = {"context": {"question": template, "fields": fields}, "png": png()}
                status, result = self.request("/answer-fields", payload, token)
                self.assertEqual(status, 200)
                self.assertEqual({a["id"]: a["value"] for a in result["answers"]},
                                 dict(zip((field["id"] for field in fields), expected)))
                self.assertEqual(len(self.upstream.requests), 1)
        for template, written in (
            ("[[s1]](x+1)+[[s2]]", "8x+3"),
            ("[[s1]]x^2+[[s2]]x", "5x^2"),
            ("[[s1]]x^2+[[s2]]x", "3x^2+4y"),
            ("[[s1]]x^2+[[s2]]x", "3x^2+4x+7"),
            ("[[s1]]x^2+[[s2]]x", "1/0"),
        ):
            with self.subTest(template=template, written=written):
                self.assertIsNone(match_written_coefficients(written, template, {"s1", "s2"}))

    def test_arranged_entries_follow_visible_field_order_and_ignore_unrelated_candidates(self):
        token = self.login()
        fields = [{"id": f"s{i}", "format": "latex" if i < 4 else "text", "current": ""} for i in range(1, 5)]
        centers = [["s1", 760, 750], ["s2", 100, 110], ["s3", 110, 740], ["s4", 750, 105]]
        question = "Result [[s1]] [[s2]] [[s3]] [[s4]]" + FIELD_LAYOUT_PREFIX + json.dumps(centers) + FIELD_LAYOUT_SUFFIX
        payload = {"context": {"question": question, "fields": fields}, "png": png(), "includeCalculation": True}
        arranged = {"text": "an arranged group", "rows": [[r"\frac{3}{5}", "left"], ["x^2", "-12"]]}
        candidates = [{"text": "3+2=5", "rows": []}, arranged, {"text": "18", "rows": []}]
        self.upstream.replies = iter([json.dumps(handwritten(candidates=candidates))])
        status, result = self.request("/answer-fields", payload, token)
        self.assertEqual((status, result["status"]), (200, "ready"))
        self.assertEqual({a["id"]: a["value"] for a in result["answers"]},
                         {"s1": "-12", "s2": r"\frac{3}{5}", "s3": "x^2", "s4": "left"})
        self.assertEqual(len(self.upstream.requests), 1)
        self.assertEqual(json.loads(self.upstream.requests[0]["body"]["messages"][1]["content"][0]["text"]),
                         {"fieldBoxes": [], "question": "Result [[s1]] [[s2]] [[s3]] [[s4]]",
                          "fields": fields, "targetRows": [2, 2], "fieldPositions": centers})

        other = {"text": "another plausible group", "rows": [["4", "right"], ["x^2", "-11"]]}
        self.upstream.replies = iter([json.dumps(handwritten(candidates=[arranged, other]))])
        status, result = self.request("/answer-fields", payload, token)
        self.assertEqual((status, result["status"]), (200, "clarify"))

    def test_side_by_side_answers_follow_ink_position_and_preserve_ambiguity(self):
        token = self.login()
        fields = [{"id": key, "format": "latex", "current": ""} for key in ("s1", "s2")]
        centers = [["s1", 100, 200], ["s2", 850, 204]]
        layout = FIELD_LAYOUT_PREFIX + json.dumps(centers) + FIELD_LAYOUT_SUFFIX
        stem = r"$g(2)$ = [[s1]] 以及 $g(6)$ = [[s2]]"
        left = {"text": "-7", "rows": [["-7"]], "at": [65, 500]}
        right = {"text": r"\frac{9}{13}", "rows": [[r"\frac{9}{13}"]], "at": [740, 465]}
        payload = {"context": {"question": stem + layout, "fields": fields}, "png": png()}
        for reading in (handwritten(candidates=[right, left], marked="-7"),
                        handwritten(candidates=[right, left], in_blanks={"s2": right["text"]})):
            with self.subTest(reading=reading):
                self.upstream.requests.clear()
                self.upstream.replies = map(json.dumps, (reading,))
                status, result = self.request("/answer-fields", {
                    **payload, "fieldBoxes": [["s2", 715, 430, 900, 510]],
                }, token)
                self.assertEqual((status, result["status"]), (200, "ready"))
                self.assertEqual({a["id"]: a["value"] for a in result["answers"]},
                                 {"s1": "-7", "s2": right["text"]})
                self.assertEqual(len(self.upstream.requests), 1)
        clarify = {"status": "clarify", "message": "Ambiguous ink"}
        for question, candidates in (
            (stem, [left, {**right, "at": [90, 200]}]),
            (stem, [right, left, {"text": "12", "rows": [["12"]], "at": [430, 460]}]),
            (r"$p$ = [[s1]]$x$ + [[s2]]", [right, left]),
        ):
            with self.subTest(question=question, candidates=candidates):
                self.upstream.replies = map(json.dumps, (handwritten(candidates=candidates), clarify))
                ambiguous = {**payload, "context": {"question": question + layout, "fields": fields}}
                self.assertEqual(self.request("/answer-fields", ambiguous, token)[1]["status"], "clarify")

    def test_three_blanks_keep_confirmed_entries_when_mapping_repeats_the_full_batch(self):
        token = self.login()
        fields = [{"id": f"s{i}", "format": "latex", "current": ""} for i in (1, 2, 3)]
        values = dict(zip((f["id"] for f in fields), ("159", "8", "151")))
        question = "Enter the three values: a=[[s1]], b=[[s2]], c=[[s3]]"
        candidates = [{"text": value, "rows": [[value]], "at": [100 + i * 40, 100 + i * 330]}
                      for i, value in enumerate(values.values())]
        payload = {"context": {"question": question, "fields": fields}, "png": png()}
        for boxes, overlaps in (([], []),
                                ([["s1", 50, 30, 300, 200]], []),
                                ([["s1", 50, 30, 300, 200], ["s3", 100, 700, 350, 900]], ["s3"]),
                                ([["s1", 50, 30, 300, 200], ["s3", 100, 700, 350, 900]], [])):
            reading = {**handwritten(candidates=candidates, in_blanks=values), "overlaps": overlaps, "preferred": 0}
            mapping = {"answers": values, "sources": dict(zip(values, range(3)))}
            remaining = {key: i for key, i in mapping["sources"].items()
                         if key not in {box[0] for box in boxes} - set(overlaps)}
            partial_sources = {"answers": values, "sources": remaining}
            proposals = [mapping, {"answers": {**values, "s2": "88"}, "sources": mapping["sources"]}]
            if partial_sources != mapping:
                proposals.append(partial_sources)
            for proposal in proposals:
                with self.subTest(boxes=boxes, overlaps=overlaps, proposal=proposal):
                    self.upstream.replies = map(json.dumps, (reading, proposal))
                    status, result = self.request("/answer-fields", {**payload, "fieldBoxes": boxes}, token)
                    self.assertEqual(status, 200)
                    if proposal in (mapping, partial_sources):
                        self.assertEqual(result["status"], "ready")
                        self.assertEqual({a["id"]: a["value"] for a in result["answers"]}, values)
                    else:
                        self.assertEqual(result["status"], "clarify")
        # A returned full batch must not silently replace an already confirmed value.
        self.upstream.replies = map(json.dumps, (reading, {"answers": {**values, "s1": "15"}, "sources": mapping["sources"]}))
        self.assertEqual(self.request("/answer-fields", {**payload, "fieldBoxes": boxes}, token)[1]["status"], "clarify")

    def test_remaining_cell_can_be_selected_from_a_complete_written_group(self):
        token = self.login()
        fields = [{"id": f"s{i}", "format": "latex", "current": ""} for i in (1, 2)]
        context = {"question": "a=[[s1]], b=[[s2]]", "fields": fields}
        values = {"s1": r"-3e^{-3t}", "s2": "4"}
        reading = handwritten(in_blanks={"s1": values["s1"]}, candidates=[{
            "text": ", ".join(values.values()), "rows": [list(values.values())],
        }])
        for proposal in (mapped(values), mapped({"s2": "4"}), mapped({"s2": "14"})):
            with self.subTest(proposal=proposal):
                self.upstream.replies = map(json.dumps, (reading, proposal))
                status, result = self.request("/answer-fields", {"context": context, "png": png(),
                    "fieldBoxes": [["s1", 0, 0, 180, 200]]}, token)
                self.assertEqual(status, 200)
                if proposal["answers"]["s2"] == "4":
                    self.assertEqual({a["id"]: a["value"] for a in result["answers"]}, values)
                else:
                    self.assertEqual(result["status"], "clarify")

    def test_semantic_mapping_gets_complete_transcription_when_layout_is_not_the_answer(self):
        token = self.login()
        fields = [{"id": f"s{i}", "format": "latex", "current": ""} for i in range(1, 3)]
        centers = [["s1", 100, 100], ["s2", 700, 100]]
        stem = "Enter the coordinates. x=[[s1]], y=[[s2]]"
        question = stem + FIELD_LAYOUT_PREFIX + json.dumps(centers) + FIELD_LAYOUT_SUFFIX
        candidates = [{"text": "y=-4, x=3/7", "rows": [["y=-4", "x=3/7"]]}]
        self.upstream.replies = map(json.dumps, (handwritten(candidates=candidates), mapped({"s1": "3/7", "s2": "-4"})))
        status, result = self.request("/answer-fields", {"context": {"question": question, "fields": fields}, "png": png()}, token)
        self.assertEqual((status, result["status"]), (200, "ready"))
        self.assertEqual(result["answers"], [{"id": "s1", "value": "3/7"}, {"id": "s2", "value": "-4"}])
        inputs = json.loads(self.upstream.requests[1]["body"]["messages"][1]["content"][0]["text"])
        self.assertEqual(inputs["question"], stem)
        self.assertEqual(inputs["fieldRows"], [["s1", "s2"]])
        self.assertEqual(inputs["transcription"]["candidates"], candidates)

    def test_staggered_slots_use_both_axes_and_ignore_unrelated_ink(self):
        token = self.login()
        fields = [{"id": f"s{i}", "format": "latex", "current": ""} for i in (1, 2)]
        centers = [["s1", 920, 120], ["s2", 60, 395]]
        stem = "Enter the remaining terms.\n<row><cell>7u</cell><cell>[[s1]]</cell></row>\n<row><cell>[[s2]]</cell><cell>0</cell></row>"
        question = stem + FIELD_LAYOUT_PREFIX + json.dumps(centers) + FIELD_LAYOUT_SUFFIX
        payload = {"context": {"question": question, "fields": fields}, "png": png(), "includeTrace": True}
        upper, lower, scratch = r"e^{3u-2}", r"4e^{3u}", r"u^2+7"
        uncited = [{"text": value, "rows": [[value]]} for value in (lower, upper, scratch)]
        located = [{**item, "at": at} for item, at in zip(uncited, ([53, 410], [733, 110], [871, 749]))]
        partly_preferred = {**handwritten(candidates=located), "preferred": 1}
        self.upstream.replies = map(json.dumps, (handwritten(candidates=uncited), partly_preferred, partly_preferred))
        status, result = self.request("/answer-fields", payload, token)
        self.assertEqual((status, result["status"]), (200, "ready"))
        self.assertEqual(result["answers"], [{"id": "s1", "value": upper}, {"id": "s2", "value": lower}])
        for request in self.upstream.requests:
            text, ink = request["body"]["messages"][1]["content"]
            self.assertEqual(json.loads(text["text"])["fieldPositions"], centers)
            self.assertEqual(ink["image_url"]["url"], payload["png"])
        self.assertEqual(len(self.upstream.requests), 2)
        self.assertIn("reviewMs", result["trace"])
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["answers"], result["answers"])
        self.assertEqual(len(self.upstream.requests), 3)

    def test_staggered_fields_do_not_inherit_the_order_of_a_grouped_transcription(self):
        token = self.login()
        fields = [{"id": f"s{i}", "format": "latex", "current": ""} for i in (1, 2)]
        centers = [["s1", 950, 85], ["s2", 45, 360]]
        stem = "Fill the two missing terms.\n<row><cell>[[s1]]</cell></row>\n<row><cell>[[s2]]</cell></row>"
        question = stem + FIELD_LAYOUT_PREFIX + json.dumps(centers) + FIELD_LAYOUT_SUFFIX
        payload = {"context": {"question": question, "fields": fields}, "png": png(), "includeTrace": True}
        lower, upper = "3e^{4u}", "(u-v)e^{4u-v}"
        grouped = {**handwritten(candidates=[
            {"text": rf"{lower} \quad {upper}", "rows": [[lower, upper]], "at": [20, 700]},
        ]), "preferred": 0}
        lower_entry = {"text": lower, "rows": [[lower]], "at": [28, 740]}
        upper_entry = {"text": upper, "rows": [[upper]], "at": [327, 375]}
        changed = upper.replace("4u-v", "4u-5")
        combined_column = {**grouped, "candidates": [{**grouped["candidates"][0], "rows": [[lower], [upper]]}]}

        for first, review, expected in (
            (grouped, handwritten(candidates=[lower_entry, upper_entry]), "ready"),
            (combined_column, handwritten(candidates=[upper_entry, lower_entry]), "ready"),
            (grouped, grouped, "clarify"),
            (grouped, handwritten(candidates=[lower_entry, {**upper_entry, "at": [327, 739]}]), "clarify"),
            (grouped, handwritten(candidates=[lower_entry, {**upper_entry, "text": changed, "rows": [[changed]]}]), "clarify"),
        ):
            with self.subTest(first=first, review=review):
                self.upstream.replies = map(json.dumps, (first, review))
                status, result = self.request("/answer-fields", payload, token)
                self.assertEqual((status, result["status"]), (200, expected))
                self.assertIn("review", result["trace"])
                self.assertNotIn("mapping", result["trace"])
                if expected == "ready":
                    self.assertEqual(result["answers"], [{"id": "s1", "value": upper}, {"id": "s2", "value": lower}])
                else:
                    self.assertNotIn("answers", result)
                    self.assertIn("空位", result["message"])
                text, ink = self.upstream.requests[-1]["body"]["messages"][1]["content"]
                body = json.loads(text["text"])
                self.assertEqual(body["staggeredFields"], ["s1", "s2"])
                self.assertEqual(body["previousReading"], first)
                self.assertEqual(ink["image_url"]["url"], payload["png"])
        self.assertEqual(len(self.upstream.requests), 10)

    def test_staggered_pair_uses_a_confirmed_guide_when_reported_vertical_order_is_wrong(self):
        token = self.login()
        fields = [{"id": f"s{i}", "format": "latex", "current": ""} for i in (1, 2)]
        centers = [["s1", 930, 110], ["s2", 70, 390]]
        stem = "Enter the table result.\n<row><cell>[[s1]]</cell></row>\nThen enter the cumulative result.\n[[s2]]"
        question = stem + FIELD_LAYOUT_PREFIX + json.dumps(centers) + FIELD_LAYOUT_SUFFIX
        context = {"question": question, "fields": fields}
        first, second = r"\frac{39}{16}", r"\frac{55}{16}"
        pair = [{"text": first, "rows": [[first]], "at": [817, 261]},
                {"text": second, "rows": [[second]], "at": [23, 214]}]
        reading = handwritten(candidates=pair, in_blanks={"s1": first})
        self.upstream.replies = map(json.dumps, (reading,))
        payload = {"context": context, "png": png(), "fieldBoxes": [["s1", 815, 247, 845, 354]]}
        self.assertEqual(self.request("/answer-fields", payload, token),
                         (200, {"status": "ready", "answers": [{"id": "s1", "value": first}, {"id": "s2", "value": second}]}))
        self.assertEqual(len(self.upstream.requests), 1)

        fragments = handwritten(candidates=[
            {"text": "39", "rows": [["39"]], "at": [817, 261]},
            {"text": "55", "rows": [["55"]], "at": [23, 214]},
            {"text": "16", "rows": [["16"]], "at": [23, 214]},
        ], in_blanks={"s1": "39"})
        self.upstream.replies = map(json.dumps, (fragments, reading))
        self.assertEqual(self.request("/answer-fields", payload, token),
                         (200, {"status": "ready", "answers": [{"id": "s1", "value": first}, {"id": "s2", "value": second}]}))
        self.assertIn("both sides of every fraction bar", self.upstream.requests[-1]["body"]["messages"][0]["content"])

        complete_fractions = {**handwritten(candidates=[
            {"text": first, "rows": [["39"], ["16"]], "at": [817, 261]},
            {"text": second, "rows": [["55"], ["16"]], "at": [23, 420]},
        ], in_blanks={"s1": first}), "overlaps": ["s1"], "preferred": 0}
        prior_calls = len(self.upstream.requests)
        self.upstream.replies = map(json.dumps, (complete_fractions,))
        self.assertEqual(self.request("/answer-fields", payload, token),
                         (200, {"status": "ready", "answers": [{"id": "s1", "value": first}, {"id": "s2", "value": second}]}))
        self.assertEqual(len(self.upstream.requests), prior_calls + 1)

        for bad_reading, box in (
            (reading, ["s1", 420, 247, 451, 354]),
            (reading, ["s1", 815, 490, 845, 535]),
            (handwritten(candidates=[*pair, {"text": "24", "rows": [["24"]], "at": [50, 610]}],
                         in_blanks={"s1": first}), payload["fieldBoxes"][0]),
        ):
            self.upstream.replies = map(json.dumps, (bad_reading, bad_reading))
            status, result = self.request("/answer-fields", {**payload, "fieldBoxes": [box]}, token)
            self.assertEqual((status, result["status"]), (200, "clarify"))
            self.assertNotIn("answers", result)

    def test_independent_candidate_sources_are_grounded_per_field(self):
        token = self.login()
        fields = [{"id": f"s{i}", "format": "latex", "current": ""} for i in (1, 2)]
        context = {"question": "Time [[s1]], distance [[s2]].", "fields": fields}
        reading = handwritten(candidates=[
            {"text": "distance = 19", "rows": [["distance = 19"]]},
            {"text": "time = 4", "rows": [["time = 4"]]},
        ])
        for sources, expected in (({"s1": 1, "s2": 0}, "ready"), ({"s1": 0, "s2": 1}, "clarify"),
                                  ({"s1": 1, "s2": 9}, "clarify"), ({"s1": 1}, "clarify")):
            with self.subTest(sources=sources):
                self.upstream.replies = map(json.dumps, (reading, {
                    "sources": sources, "answers": {"s1": "4", "s2": "19"},
                }))
                status, result = self.request("/answer-fields", {"context": context, "png": png()}, token)
                self.assertEqual((status, result["status"]), (200, expected))
                if expected == "ready":
                    self.assertEqual(result["answers"], [{"id": "s1", "value": "4"}, {"id": "s2", "value": "19"}])

    def test_explicit_labels_identify_values_without_using_written_order(self):
        token = self.login()
        fields = [{"id": "s1", "format": "latex", "current": ""}, {"id": "s2", "format": "text", "current": ""}]
        context = {"question": r"$\alpha=$ [[s1]] ; unit=[[s2]]", "fields": fields}
        reading = handwritten(r"unit = km; \alpha = \sqrt{2}")
        self.upstream.replies = iter([json.dumps(reading)])
        status, result = self.request("/answer-fields", {"context": context, "png": png()}, token)
        self.assertEqual(status, 200)
        self.assertEqual(result["answers"], [{"id": "s1", "value": r"\sqrt{2}"}, {"id": "s2", "value": "km"}])
        self.assertEqual(len(self.upstream.requests), 1)

    def test_answer_calculator_input_is_derived_locally_and_only_for_mathematical_fields(self):
        token = self.login()
        context = {"question": "[[s1]]x^2 + [[s2]]x in [[s3]]",
                   "fields": [{"id": "s1", "format": "latex", "current": ""},
                              {"id": "s2", "format": "latex", "current": ""},
                              {"id": "s3", "format": "text", "current": ""}]}
        boxes = [["s1", 50, 125, 100, 250], ["s2", 300, 125, 370, 250]]
        self.upstream.replies = map(json.dumps, (
            handwritten("x/3 + 5x^2, cm"),
            mapped({"s2": r"\frac{1}{3}", "s1": "5", "s3": "cm"},
                   template="[[s1]]x^2 + [[s2]]x", expression="x/3 + 5x^2"),
        ))
        payload = {"context": context, "png": png(), "fieldBoxes": boxes, "includeCalculation": True}
        status, result = self.request("/answer-fields", payload, token)
        self.assertEqual(status, 200)
        self.assertEqual({a["id"]: a.get("calculation") for a in result["answers"]},
                         {"s1": "5", "s2": "((1)/(3))", "s3": None})
        sent = self.upstream.requests[0]["body"]["messages"][1]["content"][0]
        self.assertEqual(json.loads(sent["text"]), {"fieldBoxes": boxes, **context})
        for invalid in [boxes + [boxes[0]], [["s2", -1, 0, 100, 100]], [["s9", 0, 0, 100, 100]]]:
            self.assertEqual(self.request("/answer-fields", {**payload, "fieldBoxes": invalid}, token)[0], 400)
        self.assertEqual(len(self.upstream.requests), 2)

    def test_answer_fields_validate_question_shape_before_model_call(self):
        token = self.login()
        for q, f in (("Choose [[s1]]", {"id":"s1","format":"choice","options":["a","a"],"current":""}),
                     ("y = [[s2]]", {"id":"s1","format":"latex","current":""}),
                     ("x = [[s1]]", {"id":"s1","format":"latex","current":"0"})):
            self.assertEqual(self.request("/answer-fields", {"png":png(),"context":{"question":q,"fields":[f]}}, token)[0], 400)
        self.assertFalse(self.upstream.requests)
        self.upstream.replies = map(json.dumps, (handwritten("c"), mapped({"s1": "unknown"})))
        field = {"id":"s1","format":"choice","current":"","options":["a","b"]}
        self.assertEqual(self.request("/answer-fields", {"png":png(),"context":{"question":"[[s1]]","fields":[field]}}, token)[1]["status"], "clarify")

    def test_question_derived_answers_and_lossy_excerpts_cannot_pass_as_handwriting(self):
        token = self.login()
        context = {"question": "Evaluate 9 × 7. Result: [[s1]]",
                   "fields": [{"id": "s1", "format": "latex", "current": ""}]}
        payload = {"context": context, "png": png(), "includeTrace": True}
        for written, proposal in ((r"result = -\frac{11}{5}", "63"),
                                  (r"result = -\frac{11}{5}", "11"),
                                  ("result = -511", "511"), ("result = 511", "11")):
            with self.subTest(written=written, proposal=proposal):
                reading = json.dumps(handwritten(written))
                mapping = json.dumps(mapped({"s1": proposal}))
                self.upstream.replies = iter((reading, mapping))
                status, result = self.request("/answer-fields", payload, token)
                self.assertEqual((status, result["status"]), (200, "clarify"))
                self.assertNotIn("answers", result)
                timing = {key: result["trace"].pop(key) for key in ("readingMs", "mappingMs")}
                self.assertTrue(all(isinstance(value, int) and value >= 0 for value in timing.values()))
                self.assertEqual(result["trace"], {"reading": reading, "mapping": mapping, "model": "fixture-vision"})

    def test_standalone_math_field_uses_one_call_for_one_complete_written_expression(self):
        token = self.login()
        field = {"id": "s1", "format": "latex", "current": ""}
        payload = {"png": png(), "context": {"question": "Write your simplified result.\n[[s1]]\nCheck the sign.", "fields": [field]}, "includeTrace": True}
        expression = r"2x+\frac{1}{3}"
        self.upstream.replies = iter((json.dumps(handwritten(expression)),))
        status, result = self.request("/answer-fields", payload, token)
        self.assertEqual((status, result["status"]), (200, "ready"))
        self.assertEqual(result["answers"], [{"id": "s1", "value": expression}])
        self.assertIsInstance(result["trace"]["readingMs"], int)
        self.assertNotIn("mappingMs", result["trace"])
        self.assertGreaterEqual(result["upstreamMs"], result["trace"]["readingMs"])
        self.assertEqual(len(self.upstream.requests), 1)

        self.upstream.replies = map(json.dumps, (handwritten(r"x=2+1"), mapped({"s1": "2+1"})))
        status, result = self.request("/answer-fields", payload, token)
        self.assertEqual((status, result["status"]), (200, "ready"))
        self.assertEqual(result["answers"], [{"id": "s1", "value": "2+1"}])
        self.assertEqual(len(self.upstream.requests), 3)

    def test_group_without_delimiters_can_be_formatted_for_one_target(self):
        token = self.login()
        context = {"question": "Enter the result as a single object: [[s1]]",
                   "fields": [{"id": "s1", "format": "latex", "current": ""}]}
        reading = handwritten(candidates=[{"text": "8 -2\n3 7", "rows": [["8", "-2"], ["3", "7"]]}])
        for value, expected in ((r"\begin{bmatrix}8&-2\\3&7\end{bmatrix}", "ready"),
                                (r"\begin{bmatrix}8&3\\-2&7\end{bmatrix}", "clarify")):
            with self.subTest(value=value):
                self.upstream.replies = map(json.dumps, (reading, mapped({"s1": value})))
                status, result = self.request("/answer-fields", {"context": context, "png": png()}, token)
                self.assertEqual((status, result["status"]), (200, expected))

    def test_derivation_transcribes_both_rows_together_with_a_trailing_operator(self):
        token = self.login()
        data = {"png": png(), "formulaMode": "derivation"}
        self.upstream.content = json.dumps({"previous": r"8\dot{v}+4w=10", "prefix": r"\dot{v}+"})
        status, result = self.request("/recognize", data, token)
        self.assertEqual((status, result["latex"], result["prefixLatex"]), (200, r"8\dot{v}+4w=10", r"\dot{v}+"))
        self.assertEqual(len(self.upstream.requests), 1)
        self.upstream.content = '{"previous":"","prefix":""}'
        status, result = self.request("/recognize", data, token)
        self.assertEqual((status, result["latex"], result["prefixLatex"]), (200, "", ""))
        self.upstream.content = '{"previous":"x=1"}'
        self.assertEqual(self.request("/recognize", data, token)[0], 400)
        self.assertEqual(self.request("/recognize", {**data, "outputFormat": "text"}, token)[0], 400)

    def test_shared_formula_transcribes_with_one_prompt_and_preserves_case(self):
        token = self.login()
        self.upstream.content = r"\frac{X+x}{2}"
        payload = {"png": png(), "formulaMode": "shared"}
        for output_format, latex in (
            ("latex", r"\frac{X+x}{2}"),
            ("inlineMath", r"$\frac{X+x}{2}$"),
            ("calculator", "((X+x)/(2))"),
        ):
            status, result = self.request("/recognize", {**payload, "outputFormat": output_format}, token)
            self.assertEqual((status, result["latex"]), (200, latex))
        self.assertEqual(len(self.upstream.requests), 3)
        first, *other = [request["body"]["messages"] for request in self.upstream.requests]
        self.assertTrue(all(messages == first for messages in other))

    def test_completion_accepts_single_line_and_converts_left_side_for_exact_calculation(self):
        token = self.login()
        payload = {"png": png(), "formulaMode": "completion"}
        for previous, prefix, suffix, calculation in (
            ("", r"\frac{2}{3}+1=", r"\frac{5}{3}", "((2)/(3))+1"),
            ("(x+1)^2", "x^2+2x+", "1", None),
            (r"4\dot{v}+\frac{v}{0.5}=7", r"\dot{v}+", r"\frac{1}{2}v=\frac{7}{4}", None),
            ("", "2+3=5", "", None),
            ("", "", "7", None),
        ):
            fields = dict(previous=previous, prefix=prefix, suffix=suffix)
            if calculation:
                fields["type"] = "json_object"
            self.upstream.content = json.dumps(fields)
            status, result = self.request("/recognize", payload, token)
            self.assertEqual((status, result["latex"], result["prefixLatex"], result["suffixLatex"], result.get("calculation")),
                             (200, previous, prefix, suffix if prefix else "", calculation))
        self.assertEqual(len(self.upstream.requests), 5)

    def test_selection_groups_connected_factors_and_log_terms_before_conversion(self):
        token = self.login()
        entries = [{"latex": "q^{m+3}"}, {"latex": "(s+4)^m", "continues": True},
                   {"latex": r"\ln|s-8|"}, {"latex": r"-\ln\left|s+7\right|", "continues": True},
                   {"latex": "+K", "continues": True}, {"latex": "7", "continues": False}]
        self.upstream.content = json.dumps({"formulas": entries})
        payload = {"png": png(), "formulaMode": "shared", "multipleFormulas": True}
        status, result = self.request("/recognize", {**payload, "outputFormat": "calculator"}, token)
        self.assertEqual(status, 200)
        self.assertEqual(result["formulas"], ["q^(m+3)*(s+4)^(m)", "ln(abs(s-8))-ln(abs(s+7))+K", "7"])
        status, plain = self.request("/recognize", payload, token)
        self.assertEqual(status, 200)
        self.assertEqual(plain["formulas"], result["sourceFormulas"])
        self.assertEqual(plain["formulas"], ["q^{m+3} (s+4)^m", r"\ln|s-8| -\ln\left|s+7\right| +K", "7"])
        self.assertEqual(len(self.upstream.requests), 2)

    def test_split_multiplication_sign_does_not_create_an_extra_result(self):
        token = self.login()
        self.upstream.content = json.dumps({"formulas": [{"latex": r"r^3\cdot"}, {"latex": "(w+5)"},
                                                          {"latex": "(w+9)"}]})
        status, result = self.request("/recognize", {
            "png": png(), "formulaMode": "shared", "multipleFormulas": True, "outputFormat": "calculator",
        }, token)
        self.assertEqual(status, 200)
        self.assertEqual(result["formulas"], ["r^(3)*(w+5)", "(w+9)"])

    def test_rejects_invalid_fragment_boundaries(self):
        for entries in ([{"latex": "x", "continues": True}],
                        [{"latex": "x"}, {"latex": "y", "continues": "false"}],
                        [{"latex": "x", "conditions": ["x=1"]}, {"latex": "y", "continues": True}]):
            self.upstream.content = json.dumps({"formulas": entries})
            with self.subTest(entries=entries), self.assertRaises(ValueError):
                self.provider.recognize_multiple_formulas(png(), "latex")

    def test_calculator_transcribes_numeric_notation_with_its_full_scope(self):
        for source, expected in (
            (r"\frac{18(45\%-20\%)}{\sqrt{0.4}}", "((18*((45/100)-(20/100)))/(sqrt(0.4)))"),
            (r"\sin 37^{\circ}+\cos(0.25)", "sin((37*π/180))+cos(0.25)"),
            (r"\tan(28°)+\cot(90\degree)", "tan((28*π/180))+(cos((90*π/180))/sin((90*π/180)))"),
            (r"\sec 27^\circ", "(1/cos((27*π/180)))"),
            (r"\left|-\frac{1}{5}-10％\right|", "abs(-((1)/(5))-(10/100))"),
            (r"\sqrt[3]{-12}+17\bmod 5", "cbrt(-12)+17 mod 5"),
        ):
            with self.subTest(source=source):
                self.assertEqual(calculator_selection_notation(source), expected)

    def test_weighted_sum_recognition_preserves_each_fraction_and_factor(self):
        # Recorded lower sum yielded 17.7, while the equivalent upper sum
        # yielded 14.2. Exercise the OCR response contract through conversion.
        entries = [r"\frac{9}{10}\times15+\frac{1}{10}\times7",
                   r"15\times\frac{9}{10}+\frac{7}{10}",
                   r"15\times\frac{9}{10}-\frac{7}{10}"]
        self.upstream.content = json.dumps({"f": entries})
        token = self.login()
        status, result = self.request("/recognize", {
            "png": png(), "formulaMode": "shared", "multipleFormulas": True, "outputFormat": "calculator",
        }, token)
        self.assertEqual(status, 200)
        self.assertEqual(result["sourceFormulas"], entries)
        self.assertEqual(result["formulas"], ["((9)/(10))*15+((1)/(10))*7",
                                              "15*((9)/(10))+((7)/(10))",
                                              "15*((9)/(10))-((7)/(10))"])

    def test_flat_fraction_calculation_requires_independent_reading_on_one_expression(self):
        original = r"\frac{2}{7}\times14+\frac{6}{9}\times3"
        alternate = r"\frac{2}{7}\times14+\frac{1}{9}\times3"
        unchanged = [["2", "7"], ["6", "9"]]
        corrected = [["2", "7"], ["1", "9"]]
        for reviewed, digits, expected in (
            ({"f": alternate, "fractions": corrected}, corrected, alternate),
            ({"f": alternate, "fractions": corrected}, unchanged, original),
            ({"f": original, "fractions": unchanged}, unchanged, original),
            ({"f": original, "fractions": unchanged}, corrected, None),
            ({"f": original, "fractions": unchanged}, [], None),
            ({"f": alternate, "fractions": unchanged}, corrected, None),
            ({"f": alternate.replace("14", "15"), "fractions": corrected}, corrected, None),
            ({"f": alternate, "fractions": corrected}, [["2", "7"], ["8", "9"]], None),
        ):
            with self.subTest(reviewed=reviewed, digits=digits):
                barrier = threading.Barrier(2, timeout=2)
                def reply(_png, prompt, _input, **_kwargs):
                    if prompt == MULTIPLE_FORMULA_PROMPT:
                        return json.dumps({"f": original})
                    barrier.wait()
                    if prompt == FLAT_FRACTION_REVIEW_PROMPT:
                        return json.dumps(reviewed)
                    self.assertEqual(prompt, FLAT_FRACTION_DIGITS_PROMPT)
                    return json.dumps({"fractions": digits})
                with patch.object(self.provider, "_formula_completion", side_effect=reply) as read:
                    with patch("server.fraction_ink_layout", return_value=FractionInkLayout(2, False, False)):
                        if expected is None:
                            with self.assertRaises(AmbiguousFractionSelection):
                                self.gateway.recognize_selection(self.provider, "recognize_multiple_formulas", png(), "calculator")
                        else:
                            result = self.provider.recognize_multiple_formulas(png(), "calculator")
                            self.assertEqual(result["sourceFormulas"], [expected])
                            self.assertEqual(result["formulas"], [calculator_selection_notation(expected)])
                    self.assertEqual(read.call_count, 3)
        for entries in ([r"\sqrt{\frac{2}{7}\times\frac{6}{9}}"], [r"\frac{2}{7}", r"\frac{6}{9}"]):
            self.upstream.replies = iter([json.dumps({"f": entries})])
            before = len(self.upstream.requests)
            self.assertEqual(self.provider.recognize_multiple_formulas(png(), "calculator")["sourceFormulas"], entries)
            self.assertEqual(len(self.upstream.requests), before + 1)

    def test_fraction_ink_rejects_incomplete_crossed_shapes_without_guessing(self):
        self.assertFalse(fraction_ink_ambiguous(fraction_ink_png(), 2))
        for direction in ("left", "right", "detached-left", "detached-right"):
            with self.subTest(direction=direction):
                ink = fraction_ink_png(direction)
                self.assertTrue(fraction_ink_ambiguous(ink, 2))
                with patch.object(self.provider, "_formula_completion", return_value=json.dumps({
                    "f": r"\frac{1}{7}+\frac{1}{7}"
                })) as read:
                    with self.assertRaises(AmbiguousFractionSelection):
                        self.gateway.recognize_selection(self.provider, "recognize_multiple_formulas", ink, "calculator")
                    read.assert_called_once()

    def test_recognition_returns_readable_fraction_with_warning_even_if_fill_unsafe(self):
        original = r"\frac{1}{7}+\frac{1}{7}"
        with patch.object(self.provider, "_formula_completion", return_value=json.dumps({"f": original})):
            result = self.provider.recognize_multiple_formulas(fraction_ink_png("left"), "calculator", True)
        self.assertEqual(result["sourceFormulas"], [original])
        self.assertEqual(result["formulas"], [calculator_selection_notation(original)])
        self.assertTrue(result["recognitionWarning"])

    def test_fraction_preflight_overlaps_primary_without_waiting_for_ordinary_ink(self):
        formula = r"\frac{2}{7}+\frac{1}{3}"
        digits = [["2", "7"], ["1", "3"]]
        ready = threading.Event()
        readers = threading.Barrier(2, timeout=2)
        def reply(_png, prompt, _input, **_kwargs):
            if prompt == MULTIPLE_FORMULA_PROMPT:
                self.assertTrue(ready.wait(2), "independent reads must start before the primary returns")
                return json.dumps({"f": formula})
            readers.wait()
            ready.set()
            return json.dumps({"f":formula,"fractions":digits} if prompt==FLAT_FRACTION_REVIEW_PROMPT else {"fractions":digits})
        with patch("server.fraction_ink_layout", return_value=FractionInkLayout(2, False, True)), patch.object(self.provider, "_formula_completion", side_effect=reply) as read:
            self.assertEqual(self.provider.recognize_multiple_formulas(png(), "calculator")["sourceFormulas"], [formula])
            self.assertEqual(read.call_count, 3)

        hold, finished = threading.Event(), threading.Event()
        def later(*_args, **_kwargs):
            try:
                self.assertTrue(hold.wait(2))
                return FractionInkLayout(0, False, False)
            finally:
                finished.set()
        with patch("server.fraction_ink_layout", side_effect=later), patch.object(self.provider, "_formula_completion", return_value='{"f":"3+5"}') as read:
            try:
                self.assertEqual(self.provider.recognize_multiple_formulas(png(), "calculator")["formulas"], ["3+5"])
                self.assertFalse(finished.is_set())
            finally:
                hold.set()
                self.assertTrue(finished.wait(2))
            read.assert_called_once()

    def test_fraction_preflight_geometry_identifies_connected_stacks(self):
        self.assertEqual(fraction_ink_layout(fraction_ink_png())[:3], (2, False, True))
        self.assertEqual(fraction_ink_layout(fraction_ink_png(connector=False)), FractionInkLayout(2, False, False))
        self.assertEqual(fraction_ink_layout(fraction_ink_png(radical=True)), FractionInkLayout(2, False, False))

    def test_fraction_digit_view_preserves_native_pixels_in_order(self):
        original = fraction_ink_png(wide=True)
        layout = fraction_ink_layout(original)
        self.assertIsNotNone(layout.digit_strips)
        image_data = base64.b64decode(original[22:])
        width, height = struct.unpack(">II", image_data[16:24])
        original_pixels = fraction_rgba(image_data, width, height)
        digit_data = base64.b64decode(compact_fraction_digit_view(original, layout.digit_strips)[22:])
        view_width, view_height = struct.unpack(">II", digit_data[16:24])
        self.assertLess(view_width, width)
        self.assertEqual(view_height, height)
        view_pixels = fraction_rgba(digit_data, view_width, view_height)
        gap = max(12, round(height*0.08))
        expected = b"".join((b"\xff"*(4*gap)).join(original_pixels[(y*width+a)*4:(y*width+b)*4]
                                                         for a, b in layout.digit_strips) for y in range(height))
        self.assertEqual(view_pixels, expected)
        stray = fraction_ink_layout(fraction_ink_png(wide=True, stray=True))
        self.assertTrue(stray.likely_flat)
        self.assertIsNone(stray.digit_strips)

    def test_fraction_review_keeps_whole_image_proportions(self):
        raw = base64.b64decode(fraction_ink_png(wide=True)[22:])
        width, height = struct.unpack(">II", raw[16:24])
        pixels = fraction_rgba(raw, width*4, height*4)
        layout = fraction_ink_layout(fraction_png_url(pixels, width*4, height*4))
        self.assertTrue(layout.likely_flat)
        reduced = base64.b64decode(layout.review_png[22:])
        self.assertEqual(struct.unpack(">II", reduced[16:24]), (768, round(768*height/width)))

    def test_fraction_review_reverts_to_original_when_stack_count_differs(self):
        original = png()
        formula = r"\frac{2}{7}+\frac{1}{3}"
        digits = [["2", "7"], ["1", "3"]]
        ready = threading.Event()
        reviewed_images = []

        def reply(image, prompt, _input, **_kwargs):
            if prompt == MULTIPLE_FORMULA_PROMPT:
                self.assertTrue(ready.wait(2))
                return json.dumps({"f": formula})
            if prompt == FLAT_FRACTION_REVIEW_PROMPT:
                reviewed_images.append(image)
                ready.set()
                return json.dumps({"f": formula, "fractions": digits})
            return json.dumps({"fractions": digits})

        layout = FractionInkLayout(3, False, True, "reduced view")
        with patch("server.fraction_ink_layout", return_value=layout), patch.object(self.provider, "_formula_completion", side_effect=reply) as read:
            self.assertEqual(self.provider.recognize_multiple_formulas(original, "calculator")["sourceFormulas"], [formula])
            self.assertEqual(reviewed_images, ["reduced view", original])
            self.assertEqual(read.call_count, 5)

    def test_fraction_component_mask_preserves_color_and_alpha_threshold(self):
        width, height = 8, 8
        gray = bytearray(b"\xff\xff\xff\xff"*width*height)
        color = bytearray(gray)
        for y in (1, 2):
            for x in (1, 2):
                start = (y*width+x)*4
                gray[start:start+4] = b"\xcc\xcc\xcc\xff"
                color[start:start+4] = b"\x00\xff\xff\x80"
        for y in (5, 6):
            for x in (5, 6):
                start = (y*width+x)*4
                gray[start:start+4] = b"\xcd\xcd\xcd\xff"
                color[start:start+4] = b"\x00\x00\x00\x20"
        parts = fraction_ink_components(width, height, gray)
        self.assertEqual(parts, fraction_ink_components(width, height, color))
        self.assertEqual([part[:4] for part in parts], [(1, 1, 2, 2)])

    def test_mixed_selection_retains_the_calculation_for_each_supported_formula(self):
        token = self.login()
        self.upstream.content = json.dumps({"formulas": [{"latex": r"34\%"},
                                                         {"latex": r"\int_0^1 t\,dt"},
                                                         {"latex": r"\cos 17^\circ"}]})
        status, result = self.request("/recognize", {
            "png": png(), "formulaMode": "shared", "multipleFormulas": True, "outputFormat": "calculator",
        }, token)
        self.assertEqual(status, 200)
        self.assertFalse(result["calculatorSupported"])
        self.assertEqual(result["calculatorParts"], ["(34/100)", None, "cos((17*π/180))"])
        self.assertEqual(result["formulas"], result["sourceFormulas"])

    def test_absolute_log_arguments_keep_scope(self):
        for text, expected in (
            (r"-7\ln\left|3y-8\right|+K", "-7*ln(abs(3*y-8))+K"),
            (r"\ln\lvert u-\frac{3}{7}\rvert", "ln(abs(u-((3)/(7))))"),
            (r"ln|y|+\ln\vert z\vert", "ln(abs(y))+ln(abs(z))"),
            (r"\log_{3}|z|", "log_3(abs(z))"),
        ):
            with self.subTest(text=text):
                self.assertEqual(calculator_selection_notation(text), expected)
        for text in (r"\ln|z", r"\ln||", r"\ln\lvert y|", r"\ln|z|+|"):
            with self.subTest(text=text), self.assertRaises(ValueError):
                calculator_notation(text)

    def test_logarithms_with_implicit_arguments(self):
        for text, expected in (
            ("ln2", "ln(2)"), ("ln 12.5", "ln(12.5)"),
            (r"3\ln 5+e", "3*ln(5)+e"), (r"\ln\,\pi", "ln(π)"),
            (r"\ln x^2", "ln(x^(2))"), (r"\ln{2}^3", "ln(2)^(3)"),
            (r"\ln\left(4+1\right)", "ln(4+1)"), (r"\log_{3} 81", "log_3(81)"),
            (r"\operatorname{ln}\sqrt{3}", "ln(sqrt(3))"),
            (r"\ln\frac{4}{3}", "ln(((4)/(3)))"),
            (r"\ln 5/\ln 3", "ln(5)/ln(3)"),
        ):
            with self.subTest(text=text):
                self.assertEqual(calculator_selection_notation(text), expected)
        for text in (r"\ln", r"\ln +2", r"\ln 2x", r"\ln 2^", r"\ln()"):
            with self.subTest(text=text), self.assertRaises(ValueError):
                calculator_notation(text)

    def test_logarithm_calculation_shared_by_selection_and_submission(self):
        token = self.login()
        source = r"\frac{\ln 5}{0.25}"
        expected = "((ln(5))/(0.25))"
        self.upstream.content = source
        status, preview = self.request("/recognize", {"png": png(), "outputFormat": "calculator",
                                                      "formulaMode": "shared"}, token)
        self.assertEqual((status, preview["latex"]), (200, expected))
        self.upstream.content = json.dumps({"formulas": [{"latex": source}, {"latex": "ln2"}]})
        status, batch = self.request("/recognize", {"png": png(), "outputFormat": "calculator",
                                                    "formulaMode": "shared", "multipleFormulas": True}, token)
        self.assertEqual((status, batch["formulas"]), (200, [expected, "ln(2)"]))
        self.upstream.content = json.dumps({"candidates": [{"text": source, "rows": [[source]]}], "preferred": 0})
        context = {"question": "Enter the value.\n[[s1]]",
                   "fields": [{"id": "s1", "format": "latex", "current": ""}]}
        status, result = self.request("/answer-fields", {"png": png(), "context": context,
                                                         "includeCalculation": True}, token)
        self.assertEqual((status, result["status"]), (200, "ready"))
        self.assertEqual(result["answers"][0]["calculation"], expected)
        self.assertEqual(result["answers"][0]["value"], source)

    def test_shared_calculator_notation_keeps_grouping(self):
        for latex, expected in (
            (r"2x_2+\sqrt{(x+1)^2}", "2*x_2+sqrt((x+1)^(2))"),
            (r"\frac{2}{\frac{3}{4}}", "((2)/(((3)/(4))))"),
            (r"\log_{2}(8)+5\%", "log_2(8)+(5/100)"),
            (r"\operatorname{mod}(17,5)", "mod(17,5)"),
            (r"17 \bmod 5", "17 mod 5"),
            (r"\alpha x\leq X", "α*x<=X"),
            (r"e^\theta+\sqrt\beta", "e^(θ)+sqrt(β)"),
            ("e^λ", "e^(λ)"),
            ("0.25⋅3+0.5∙2+1.5·6", "0.25*3+0.5*2+1.5*6"),
            ("2 . 5 + .5", "2*5+.5"),
        ):
            with self.subTest(latex=latex):
                self.assertEqual(calculator_notation(latex), expected)
        for latex in (r"\sqrt{}", r"\frac{1}", r"\int_0^1 x dx", "X+}"):
            with self.subTest(latex=latex):
                with self.assertRaises(ValueError):
                    calculator_notation(latex)

    def test_shared_calculator_keeps_written_values_separate_from_the_expression(self):
        token = self.login()
        examples = (
            (r"\begin{gathered}t^2+\frac{3}{2+5t}-0.79\\t=0.24\end{gathered}", "t^(2)+((3)/(2+5*t))-0.79;t=0.24"),
            (r"\begin{aligned}z&=x+y\\x&=\frac{4}{7}\\y&=-0.5\end{aligned}", "z=x+y;x=((4)/(7));y=-0.5"),
            ("t=1.25\nt^2+1", "t^(2)+1;t=1.25"),
            (r"\begin{gathered}3\begin{pmatrix}a\\2\end{pmatrix}\\a=4\end{gathered}", "3*[[a],[2]];a=4"),
            (r"\begin{gathered}y=\frac{3}{8}+Be^{-t}\\\text{其中 }\frac{1}{8}=\frac{3}{8}+B\end{gathered}",
             "y=((3)/(8))+B*e^(-t);B=-1/4"),
            (r"a+t,\text{其中} a^3=8", "a+t;a=2"),
            (r"q=\left(2\pm\frac{1}{3}\right)", "q=2±((1)/(3))"),
            (r"\pm\sqrt{2}", "0±sqrt(2)"),
            (r"\begin{gathered}3\pm\sqrt{a}\\a=2\end{gathered}", "3±sqrt(a);a=2"),
            (r"\begin{gathered}1-\frac{1+\lambda}{e^\lambda}\\\lambda=3\end{gathered}",
             "1-((1+λ)/(e^(λ)));λ=3"),
        )
        for written, expected in examples:
            with self.subTest(written=written):
                self.assertEqual(calculator_selection_notation(written), expected)
                self.upstream.content = written
                status, result = self.request("/recognize", {"png": png(), "outputFormat": "calculator", "formulaMode": "shared"}, token)
                self.assertEqual((status, result["latex"]), (200, expected))

    def test_submit_keeps_written_conditions_with_the_selected_answer(self):
        token = self.login()
        fields = [{"id": "s1", "format": "latex", "current": ""}]
        payload = {"context": {"question": "Enter the result.\n[[s1]]", "fields": fields}, "png": png()}
        formula = r"\frac{3}{8}+Be^{-t}"
        main = {"text": formula, "rows": [[formula]], "conditions": [r"\frac{1}{8}=\frac{3}{8}+B"]}
        scratch = {"text": "B=9", "rows": [["B=9"]]}
        payload["includeCalculation"] = True
        for conditions, expected in (
            (main["conditions"], {"value": formula, "calculation": "((3)/(8))+B*e^(-t);B=-1/4"}),
            (["B=2"], {"value": formula, "calculation": "((3)/(8))+B*e^(-t);B=2"}),
            ([], {"value": formula, "calculation": "((3)/(8))+B*e^(-t)"}),
        ):
            with self.subTest(conditions=conditions):
                self.upstream.content = json.dumps({"candidates": [{**main, "conditions": conditions}, scratch], "preferred": 0})
                self.assertEqual(self.request("/answer-fields", payload, token),
                                 (200, {"status": "ready", "answers": [{"id": "s1", **expected}]}))
        self.assertIn('"conditions"', self.upstream.requests[-1]["body"]["messages"][0]["content"])

        self.upstream.content = json.dumps({"candidates": [{**main, "conditions": ["B^2=4"]}], "preferred": 0})
        self.assertEqual(self.request("/answer-fields", payload, token)[1]["status"], "clarify")

        self.upstream.content = json.dumps({"candidates": [main, scratch], "preferred": 0})
        self.assertEqual(self.request("/answer-fields", {**payload, "includeCalculation": False}, token),
                         (200, {"status": "ready", "answers": [{"id": "s1", "value": formula}]}))
        self.assertNotIn('"conditions"', self.upstream.requests[-1]["body"]["messages"][0]["content"])

    def test_submit_attaches_conditions_after_matching_a_labeled_formula(self):
        token = self.login()
        fields = [{"id": "s1", "format": "latex", "current": ""}]
        for template, formula, value in (("y=[[s1]]", "y=a+t", "a+t"), ("y=1+[[s1]]", "y=1+a+t", "a+t")):
            with self.subTest(template=template):
                context = {"question": f"Enter the expression.\n${template}$", "fields": fields}
                self.upstream.content = json.dumps(handwritten(candidates=[{
                    "text": formula, "rows": [[formula]], "conditions": ["a=3"],
                }]))
                status, result = self.request("/answer-fields", {"context": context, "png": png(), "includeCalculation": True}, token)
                self.assertEqual((status, result), (200, {"status": "ready", "answers": [
                    {"id": "s1", "value": value, "calculation": "a+t;a=3"},
                ]}))

    def test_cas_uses_unlabeled_conditions_for_the_requested_formula(self):
        token = self.login()
        context = {"question": "Find the expression.\n[[s1]]", "fields": [{"id": "s1", "format": "latex", "current": ""}]}
        rows = ["a+t", "a=b+1", "b=2", "z=9"]
        for candidates in ([{"text": row, "rows": [[row]]} for row in rows],
                           [{"text": r"\\".join(rows), "rows": [[row] for row in rows]}]):
            with self.subTest(candidates=candidates):
                self.upstream.content = json.dumps({"candidates": candidates})
                status, result = self.request("/answer-fields", {"context": context, "png": png(), "includeCalculation": True},
                                              token, timeout=12)
                self.assertEqual((status, result), (200, {"status": "ready", "answers": [
                    {"id": "s1", "value": "a+t", "calculation": "a+t;a=b+1;b=2"},
                ]}))

    def test_ordinary_cas_accepts_conditions_with_or_without_prose(self):
        cases = (
            "q=a+t\na=3\nt=1",
            "a=3\nq=a+t\nt=1",
            r"\begin{gathered}q=a+t\\\text{由初值可得：}a=3\\\text{在此时刻}t=1\\z=9\end{gathered}",
            "q=a+t，按初值代入：a=3，t=1",
            "q=a+t, a=3, t=1",
            r"\begin{gather*}q=a+t\\a=3\\t=1\\z=9\end{gather*}",
            r"\begin{align*}q&=a+t\\a&=3\\t&=1\end{align*}",
        )
        for latex in cases:
            with self.subTest(latex=latex):
                self.assertEqual(calculator_selection_notation(latex), "q=a+t;a=3;t=1")

    def test_calculator_modes_share_exact_algebraic_conditions(self):
        tokens = [self.login(), self.login(self.bob)]
        fields = [{"id": "s1", "format": "latex", "current": ""}]
        payload = {"context": {"question": "Enter the expression.\n[[s1]]", "fields": fields},
                   "png": png(), "includeCalculation": True}
        cases = (
            ("a+b", ["a+b=7", "a-b=1"], "a+b;a=4;b=3"),
            ("a+b", ["a=b+1", "b=7-a"], "a+b;a=4;b=3"),
            ("a+b", ["a^2+b^2=25", "a-b=1", "0<a<5"], "a+b;a=4;b=3"),
            ("a+b", [r"\frac{1}{a}+\frac{1}{b}=\frac{5}{6}", "a-b=1", "b>0"], "a+b;a=3;b=2"),
            ("a+t", ["a^3=8"], "a+t;a=2"),
            ("a+t", ["a^2=2", "a>0"], "a+t;a=sqrt(2)"),
            ("a+t", [r"\sqrt{a}=a-2"], "a+t;a=4"),
            ("a+t", ["a^2=9"], None),
            ("a+b", ["a+b=7"], None),
            ("a+t", [r"\frac{a-1}{a-1}=a"], None),
            ("a+t", ["a=1", "a>2"], None),
        )
        for index, (expression, rows, expected) in enumerate(cases):
            token = tokens[index // 6]
            with self.subTest(conditions=rows):
                self.upstream.content = json.dumps({"candidates": [{
                    "text": expression, "rows": [[expression]], "conditions": rows,
                }], "preferred": 0})
                status, result = self.request("/answer-fields", payload, token, timeout=10)
                self.assertEqual(status, 200)
                if expected is None:
                    self.assertEqual(result["status"], "clarify")
                else:
                    self.assertEqual(result["status"], "ready", result)
                    self.assertEqual(result["answers"][0]["calculation"], expected)
                self.upstream.content = r"\begin{gathered}" + r"\\".join([expression, *rows]) + r"\end{gathered}"
                status, result = self.request("/recognize", {"png": png(), "outputFormat": "calculator",
                                                              "formulaMode": "shared"}, token, timeout=10)
                self.assertEqual(status, 200)
                if expected is None:
                    self.assertFalse(result["calculatorSupported"])
                else:
                    self.assertEqual(result["latex"], expected)

    def test_matrix_notation_preserves_rows_columns_and_cell_structure(self):
        cases = {
            r"\begin{pmatrix}1\\-2\\3\end{pmatrix}-\begin{bmatrix}4\\5\\6\end{bmatrix}":
                "[[1],[-2],[3]]-[[4],[5],[6]]",
            r"\left[\begin{array}{cr}\frac{1}{2}&2\\3&-4\\\end{array}\right]":
                "([[((1)/(2)),2],[3,-4]])",
            r"2\begin{smallmatrix}1&x_2\cr 0&3\end{smallmatrix}": "2*[[1,x_2],[0,3]]",
              r"\begin{aligned}\begin{pmatrix}-2\\0\end{pmatrix}&+0,95\begin{pmatrix}0,3\\0{,}1\end{pmatrix}\\&-\frac{1}{20}\begin{pmatrix}1\\3\end{pmatrix}\cdot2(-2)\end{aligned}":
                  "[[-2],[0]]+0.95*[[0.3],[0.1]]-((1)/(20))*[[1],[3]]*2*(-2)",
              r"0{,}75\cdot\begin{bmatrix}1,25\\-0,4\end{bmatrix}": "0.75*[[1.25],[-0.4]]",
              r"\operatorname{mod}(17,5)": "mod(17,5)",
              r"\begin{pmatrix}2x\\3x^2-2x\end{pmatrix}-y\begin{pmatrix}5\frac{x}{y}\\6x\end{pmatrix}":
                  "[[2*x],[3*x^(2)-2*x]]-y*[[5*((x)/(y))],[6*x]]",
        }
        for latex, expected in cases.items():
            with self.subTest(latex=latex):
                self.assertEqual(calculator_notation(latex), expected)
        for latex in (
            r"\begin{matrix}1&2\\3\end{matrix}",
            r"\begin{matrix}1&\\2&3\end{matrix}",
            r"\begin{matrix}1\end{bmatrix}",
              r"\begin{matrix}1,2,3\\4\end{matrix}",
            r"\begin{vmatrix}1&2\\3&4\end{vmatrix}",
              r"\begin{aligned}1+2\\3+4\end{aligned}",
              r"\begin{gathered}1+2\\x=4\end{gathered}",
        ):
            with self.subTest(latex=latex), self.assertRaises(ValueError):
                calculator_notation(latex)

    def test_shared_calculator_returns_the_original_matrix_layout(self):
        column = r"\begin{pmatrix}1\\2\end{pmatrix}"
        with patch.object(self.gateway.provider, "_compat_completion", return_value=column):
            result = self.gateway.provider.recognize_formula(png(), "calculator")
        self.assertEqual(result["latex"], "[[1],[2]]")
        self.assertEqual(result["sourceLatex"], column)

    def test_shared_calculator_distinguishes_unreadable_from_unsupported(self):
        provider = self.gateway.provider
        with patch.object(provider, "_compat_completion", return_value=r"\int_0^1 x\,dx") as upstream:
            result = provider.recognize_formula(png(), "calculator")
            self.assertEqual(result["latex"], r"\int_0^1 x\,dx")
            self.assertIs(result["calculatorSupported"], False)
            upstream.assert_called_once()
        with patch.object(provider, "_compat_completion", return_value=r"\text{UNREADABLE}"):
            with self.assertRaises(ValueError):
                provider.recognize_formula(png(), "calculator")

    def test_deepseek_formula_uses_fast_mode_then_configured_fallback(self):
        provider = Provider({**self.environment, "ANNOTATION_LLM_BASE_URL": "https://api.deepseek.com",
                             "ANNOTATION_LLM_MODEL": "deepseek-flash",
                             "ANNOTATION_LLM_EXTRA_JSON": '{"thinking":{"type":"enabled"},"reasoning_effort":"low"}'})
        image = png()
        expected = {"latex": "3+7", "model": "deepseek-flash"}
        with patch.object(provider, "_recognize", side_effect=[ValueError("UNREADABLE"), expected, expected, expected, expected]) as transcribe:
            self.assertEqual(provider.recognize(image, "calculator"), expected)
            self.assertEqual(provider.recognize(image, "latex"), expected)
            self.assertEqual(provider.recognize(image, "inlineMath"), expected)
            self.assertEqual(provider.recognize(image, "markdown"), expected)
        self.assertEqual(transcribe.call_args_list, [
            call(image, "calculator", {"thinking": {"type": "disabled"}}, timeout=10),
            call(image, "calculator", provider.extra, timeout=14),
            call(image, "latex", {"thinking": {"type": "disabled"}}, timeout=10),
            call(image, "inlineMath", {"thinking": {"type": "disabled"}}, timeout=10),
            call(image, "markdown", {"thinking": {"type": "disabled"}}, timeout=10),
        ])
        with patch.object(provider, "_recognize", side_effect=TimeoutError) as transcribe:
            with self.assertRaises(TimeoutError):
                provider.recognize(image, "calculator")
            transcribe.assert_called_once()

    def test_invites_are_private_and_session_survives_store_restart(self):
        token = self.login()
        restored = AccessStore(self.store.directory)
        self.assertEqual(restored.session(token)["accountId"], self.alice["accountId"])
        for file in self.store.directory.glob("*"):
            if file.is_file():
                raw = file.read_bytes()
                self.assertNotIn(token.encode(), raw)
                self.assertNotIn(self.alice["inviteCode"].encode(), raw)

    def test_multiple_devices_and_individual_revocation(self):
        first, second, other = self.login(), self.login(), self.login(self.bob)
        self.assertNotEqual(first, second)
        self.assertEqual(self.request("/session", token=first)[0], 200)
        self.store.revoke(self.alice["accountId"])
        self.assertEqual(self.request("/session", token=first)[0], 401)
        self.assertEqual(self.request("/session", token=second)[0], 401)
        self.assertEqual(self.request("/session", token=other)[0], 200)
        self.assertEqual(self.request("/login", {"inviteCode": self.alice["inviteCode"]})[0], 401)

    def test_invalid_invitation_and_anonymous_recognition(self):
        self.assertEqual(self.request("/login", {"inviteCode": "incorrect"})[0], 401)
        self.assertEqual(self.request("/recognize", {"png": png()})[0], 401)
        self.assertEqual(self.upstream.requests, [])

    def test_explicit_provider_shares_session_and_updates_both_image_routes(self):
        self.gateway.ocr_providers["deepseek"] = self.provider
        token = self.login()
        status, session = self.request("/session", token=token)
        self.assertEqual((status, session["ocrProviders"]), (200, ["deepseek"]))
        self.assertEqual(self.request("/recognize", {"png": png(), "provider": "other"}, token)[0], 400)
        self.assertEqual(self.upstream.requests, [])
        status, retired = self.request("/recognize", {"png": png(), "provider": "openai"}, token)
        self.assertEqual((status, retired["provider"]), (200, "deepseek"))
        status, recognized = self.request("/recognize", {"png": png(), "provider": "deepseek"}, token)
        self.assertEqual((status, recognized["provider"]), (200, "deepseek"))
        self.upstream.content = '{"regions":[],"panels":[],"blocked":[],"taskbar":[],"chrome":[]}'
        status, layout = self.request("/whitespace", {"png": png(), "provider": "deepseek"}, token)
        self.assertEqual((status, layout["provider"]), (200, "deepseek"))
        self.assertEqual(len(self.upstream.requests), 3)

    def test_calculator_transcribes_without_evaluating(self):
        token = self.login()
        self.upstream.content = "mod(17,5)+sqrt(4)"
        status, actual = self.request("/recognize", {"png": png(), "outputFormat": "calculator"}, token)
        self.assertEqual(status, 200)
        self.assertEqual(actual["latex"], self.upstream.content)
        prompt = self.upstream.requests[-1]["body"]["messages"][0]["content"]
        self.assertIn("Do not solve", prompt)
        self.assertIn("mod(a,b)", prompt)
        for content in ("UNREADABLE", "1\n2", "\\frac{3}{2}"):
            self.upstream.content = content
            self.assertEqual(self.request("/recognize", {"png": png(), "outputFormat": "calculator"}, token)[0], 400)

    def test_whitespace_is_authenticated_and_preferences_reach_the_prompt(self):
        self.assertEqual(self.request("/whitespace", {"png": png()})[0], 401)
        self.gateway.provider.extra = {"thinking": {"type": "enabled"}, "reasoning_effort": "low"}
        self.gateway.provider.model = "deepseek-flash"
        token = self.login()
        self.upstream.content = json.dumps({"panels": [[250, 200, 750, 800]], "blocked": [], "taskbar": [[0,950,1000,1000]], "chrome": [[0,0,1000,50]]})
        for allowed in (True, False):
            status, value = self.request("/whitespace", {"png": png(), "options": {
                "maxRects": 3, "includeTaskbar": allowed, "includeWindowChrome": allowed}}, token)
            self.assertEqual(status, 200)
            self.assertTrue(0 < len(value["rects"]) <= 3)
            self.assertIn({"x": .225, "y": .175, "width": .55, "height": .65}, value["protected"])
            for r in value["rects"]:
                self.assertTrue(r["x"] + r["width"] <= .25 or r["x"] >= .75 or
                                r["y"] + r["height"] <= .2 or r["y"] >= .8)
                if not allowed:
                    self.assertGreater(r["y"], .05)
                    self.assertLess(r["y"] + r["height"], .95)
            prompt = self.upstream.requests[-1]["body"]["messages"][0]["content"]
            self.assertIn("at most 24", prompt)
            self.assertIn("may be covered" if allowed else "must not be covered", prompt)
            self.assertNotIn(token, prompt)
            self.assertEqual(self.upstream.requests[-1]["body"]["thinking"], {"type": "disabled"})
            self.assertNotIn("reasoning_effort", self.upstream.requests[-1]["body"])
            self.assertEqual(self.upstream.requests[-1]["body"]["max_tokens"], 1200)
        self.assertEqual(self.gateway.provider.extra, {"thinking": {"type": "enabled"}, "reasoning_effort": "low"})

    def test_blank_layout_keeps_content_and_returns_disjoint_regions_within_limit(self):
        blocks = [[0, 0, 1000, 60], [180, 180, 550, 470], [650, 500, 950, 850]]
        result = blank_rectangles(blocks, 5)
        self.assertTrue(0 < len(result) <= 5)
        self.assertGreater(sum(r["width"] * r["height"] for r in result), .35)
        def overlap(a, b):
            return max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
        areas = [[r["x"]*1000, r["y"]*1000, (r["x"]+r["width"])*1000, (r["y"]+r["height"])*1000] for r in result]
        for i, area in enumerate(areas):
            self.assertTrue(all(0 <= n <= 1000 for n in area))
            self.assertTrue(all(overlap(area, other) == 0 for other in blocks + areas[:i]))
        self.assertEqual(blank_rectangles([[0, 0, 1000, 1000]], 5), [])
        self.assertEqual(blank_rectangles([], 1), [{"x": 0, "y": 0, "width": 1, "height": 1}])

    def test_whitespace_rejects_bad_options_and_model_coordinates(self):
        token = self.login()
        for options in ({"maxRects": 0}, {"maxRects": True}, {"maxRects": 21}, {"includeTaskbar": "yes"}):
            self.assertEqual(self.request("/whitespace", {"png": png(), "options": options}, token)[0], 400)
        self.assertEqual(len(self.upstream.requests), 0)
        for boxes in ([[0, 0, 1001, 1000]], [[0, 0, float("nan"), 500]], [[0, 0, 500, 500]] * 33,
                      [[500, 500, 300, 300]], [[False, 0, 500, 500]]):
            self.upstream.content = json.dumps({"panels": [], "blocked": boxes, "taskbar": [], "chrome": []})
            self.assertEqual(self.request("/whitespace", {"png": png()}, token)[0], 400)
        self.upstream.content = '{"panels": [], "blocked": [[0,0,1000,1000]], "taskbar": [], "chrome": []}'
        self.assertEqual(self.request("/whitespace", {"png": png()}, token), (200, {"rects": [], "protected": [{"x": 0, "y": 0, "width": 1, "height": 1}], "solid": [{"x": 0, "y": 0, "width": 1, "height": 1}]}))

    def test_auxiliary_controls_do_not_protect_card_interiors(self):
        token = self.login()
        self.upstream.content = json.dumps({"regions": [[200, 100, 800, 900]], "panels": [], "blocked": [[250, 200, 700, 400], [250, 500, 350, 750]],
            "controls": [[0, 0, 1000, 80]], "chrome": [], "taskbar": []})
        status, value = self.request("/whitespace", {"png": png()}, token)
        self.assertEqual(status, 200)
        self.assertEqual(len(value["protected"]), 2)
        self.assertIn({"x": .2, "y": .1, "width": .6, "height": .8}, value["contentRegions"])
        self.assertEqual(value["solid"], [])
        self.assertTrue(value["unprotected"])
        prompt = self.upstream.requests[-1]["body"]["messages"][0]["content"]
        self.assertIn("Empty space INSIDE a card", prompt)
        self.assertIn("answer choices", prompt)

    def test_only_provider_receives_shared_key_and_only_formula_is_sent(self):
        token = self.login()
        status, value = self.request("/recognize", {"png": png()}, token)
        self.assertEqual(status, 200)
        self.assertIsInstance(value.pop("upstreamMs"), int)
        self.assertEqual(value, {"latex": "\\frac{X+x}{2}", "model": "fixture-vision"})
        upstream = self.upstream.requests[0]
        self.assertEqual(upstream["authorization"], "Bearer fixture-shared-provider-key")
        self.assertEqual(upstream["path"], "/v1/chat/completions")
        self.assertEqual(upstream["body"]["messages"][1]["content"][1]["image_url"]["url"], png())
        self.assertNotIn("\\frac{X+x}{2}", json.dumps(upstream["body"]))
        self.assertNotIn("fixture-shared-provider-key", json.dumps(value))
        self.assertNotIn(token, json.dumps(value))

    def test_unconfigured_provider_has_no_fallback(self):
        self.gateway.provider = Provider({})
        token = self.login()
        self.assertEqual(self.request("/session", token=token)[1]["providerReady"], False)
        self.assertEqual(self.request("/recognize", {"png": png()}, token)[0], 503)
        self.assertEqual(self.upstream.requests, [])

    def test_output_format_selects_server_prompt_and_canonical_markdown(self):
        token = self.login()
        status, value = self.request("/recognize", {"png": png(), "outputFormat": "markdown"}, token)
        self.assertEqual(status, 200)
        self.assertEqual(value["latex"], "$$\n\\frac{X+x}{2}\n$$")
        self.assertEqual(self.upstream.requests[-1]["body"]["messages"][0]["content"], PROMPTS["markdown"])
        self.upstream.content = 'flowchart LR\n a["A"] --> b["B"]'
        status, value = self.request("/recognize", {"png": png(), "outputFormat": "mermaid"}, token)
        self.assertEqual(status, 200)
        self.assertEqual(value["latex"], '```mermaid\nflowchart LR\n a["A"] --> b["B"]\n```')
        self.assertEqual(self.upstream.requests[-1]["body"]["messages"][0]["content"], PROMPTS["mermaid"])
        calls = len(self.upstream.requests)
        for mode in ("ma", "arbitrary prompt", [], None):
            self.assertEqual(self.request("/recognize", {"png": png(), "outputFormat": mode}, token)[0], 400)
        self.assertEqual(len(self.upstream.requests), calls)
        with self.assertRaises(ValueError):
            normalize_output("UNREADABLE", "mermaid")

    def test_auto_transcribes_each_content_type_and_wraps_formula_with_single_dollars(self):
        token = self.login()
        for kind, content, expected in (
                ("text", "Keep the original words.", "Keep the original words."),
                ("markdown", "# Heading\n- Item", "# Heading\n- Item"),
                ("formula", "\\frac{X+x}{2}", "$\\frac{X+x}{2}$"),
                ("mermaid", 'flowchart LR\n a["A"] --> b["B"]', '```mermaid\nflowchart LR\n a["A"] --> b["B"]\n```')):
            self.upstream.content = json.dumps({"type": kind, "content": content})
            status, value = self.request("/recognize", {"png": png(), "outputFormat": "auto"}, token)
            self.assertEqual(status, 200)
            self.assertEqual(value["detectedType"], kind)
            self.assertEqual(value["latex"], expected)
        self.upstream.content = json.dumps({"type": "arbitrary", "content": "bad"})
        self.assertEqual(self.request("/recognize", {"png": png(), "outputFormat": "auto"}, token)[0], 400)

    def test_invalid_images_do_not_consume_provider_calls(self):
        token = self.login()
        for value in ("https://external.example/image.png", "data:image/png;base64,invalid", None):
            self.assertEqual(self.request("/recognize", {"png": value}, token)[0], 400)
        self.assertEqual(self.upstream.requests, [])

    def test_daily_limits_are_shared_and_durable(self):
        self.gateway.daily_global = 1
        token = self.login()
        self.assertEqual(self.request("/recognize", {"png": png()}, token)[0], 200)
        self.gateway.store = AccessStore(self.store.directory)
        other = self.login(self.bob)
        self.assertEqual(self.request("/recognize", {"png": png()}, other)[0], 429)
        self.assertEqual(len(self.upstream.requests), 1)

    def test_rate_limit_stops_further_provider_calls(self):
        token = self.login()
        for _ in range(12):
            self.assertEqual(self.request("/recognize", {"png": png()}, token)[0], 200)
        self.assertEqual(self.request("/recognize", {"png": png()}, token)[0], 429)
        self.assertEqual(len(self.upstream.requests), 12)

    def test_provider_errors_and_partial_results_are_not_success(self):
        token = self.login()
        self.upstream.finish_reason = "length"
        self.assertNotEqual(self.request("/recognize", {"png": png()}, token)[0], 200)
        self.upstream.status = 401
        status, value = self.request("/recognize", {"png": png()}, token)
        self.assertEqual(status, 502)
        self.assertNotIn("fixture-shared-provider-key", json.dumps(value))

    def test_provider_configuration_and_math_grouping(self):
        with self.assertRaises(ValueError):
            Provider({**self.environment, "ANNOTATION_LLM_BASE_URL": "http://external.example/v1"})
        with self.assertRaises(ValueError):
            Provider({**self.environment, "ANNOTATION_LLM_EXTRA_JSON": '{"messages": []}'})
        self.assertEqual(normalize_latex("```latex\n\\frac{X+x}{2}\n```"), "\\frac{X+x}{2}")


if __name__ == "__main__":
    unittest.main()
