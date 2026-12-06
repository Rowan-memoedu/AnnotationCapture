"""Regression checks for the existing release channel and draft publication."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import product_release as release
import publish_candidate as publish


class ReleaseTests(unittest.TestCase):
    def test_draft_is_rejected_before_downloading(self):
        record = json.dumps(dict(tag_name="v1.2.3", draft=True, published_at=None)).encode()
        with patch.object(release, "read_public", return_value=record), patch.object(release, "inspect_asset") as download:
            with self.assertRaisesRegex(ValueError, "not published"):
                release.verified_desktop("1.2.3", "a" * 40, False)
            download.assert_not_called()

    def test_service_changes_advance_the_product_and_retain_the_desktop(self):
        source = "a" * 40
        prior = dict(source="b" * 40, version="900.2.1")
        def git(*args):
            return {"rev-parse": source, "merge-base": "",
                    "diff": "gateway/equation_solver.py\nscripts/gateway-deploy.cjs"}[args[0]]
        with patch.object(release, "previous", return_value=("c" * 40, prior)), patch.object(release, "git", side_effect=git):
            result = release.plan()
        self.assertEqual(result["version"], "900.2.2")
        self.assertTrue(result["gateway"])
        self.assertFalse(result["desktop"])

    def test_config_only_deployment_changes_its_receipt(self):
        files = {name: b"first\n" for name in release.GATEWAY_FILES}
        with (patch.object(release, "git", return_value="\n".join(files)),
              patch.object(release, "run", side_effect=lambda *cmd: files[cmd[-1].split(":", 1)[1]])):
            original = release.gateway_identity("a" * 40)
            files["gateway/nginx-location.conf"] = b"second\r\n"
            changed = release.gateway_identity("b" * 40)
            files["gateway/nginx-location.conf"] = b"second\n"
            self.assertEqual(changed, release.gateway_identity("b" * 40))
        self.assertEqual(original["implementationSha256"], changed["implementationSha256"])
        self.assertNotEqual(original["deploymentSha256"], changed["deploymentSha256"])

    def test_mac_installation_policy_reuses_the_published_package(self):
        source = "a" * 40
        prior = dict(source="b" * 40, version="900.2.1")
        def git(*args):
            return {"rev-parse": source, "merge-base": "",
                    "diff": "scripts/install-mac-local.py\nscripts/after-main-sync.ps1"}[args[0]]
        with patch.object(release, "previous", return_value=("c" * 40, prior)), patch.object(release, "git", side_effect=git):
            result = release.plan()
        self.assertFalse(result["desktop"])
        self.assertFalse(result["gateway"])
        self.assertFalse(result["changed"])

    def test_retries_preserve_existing_draft_assets(self):
        source = "d" * 40
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "test.zip").write_bytes(b"first")
            asset = dict(name="test.zip", digest="sha256:" + hashlib.sha256(b"first").hexdigest())
            response = json.dumps(dict(isDraft=True, targetCommitish=source, assets=[asset])).encode()
            with patch.object(publish, "run", return_value=response), patch.object(publish.subprocess, "run") as uploads:
                self.assertEqual(publish.upload_missing("v1.0.0", source, root, ["test.zip"]), {"test.zip"})
                (root / "test.zip").write_bytes(b"changed")
                with self.assertRaisesRegex(ValueError, "differs"):
                    publish.upload_missing("v1.0.0", source, root, ["test.zip"])
                uploads.assert_not_called()


if __name__ == "__main__":
    unittest.main()
