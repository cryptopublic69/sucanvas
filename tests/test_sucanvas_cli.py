import datetime as dt
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.parse


CLI_PATH = (
    pathlib.Path(__file__).resolve().parent.parent
    / "skills"
    / "sucanvas-skill"
    / "scripts"
    / "sucanvas.py"
)


class MockState:
    def __init__(self) -> None:
        self.token = "test-bearer-token-123456"
        self.submit_calls = 0
        self.last_submit: dict = {}
        self.last_upload_filename = ""
        self.last_upload_anchor = ""
        self.requests: list[tuple[str, str, dict | str]] = []
        self.poll_counts: dict[str, int] = {}
        self.finish_after_polls = 2
        self.video_bytes = b"\x00\x00\x00\x18ftypmp42cli-test-video"
        self.image_bytes = b"\xff\xd8\xff\xe0CLI-TEST-JPG"
        self.node_download_enabled = True


def make_handler(state: MockState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args) -> None:
            return

        def _send_json(self, status: int, payload: dict) -> None:
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _check_auth(self) -> bool:
            if self.headers.get("Authorization") != f"Bearer {state.token}":
                self._send_json(401, {"ok": False, "error": "unauthorized"})
                return False
            return True

        def do_GET(self) -> None:
            if not self._check_auth():
                return
            unquoted_path = urllib.parse.unquote(self.path.split("?", 1)[0])
            if self.path == "/v1/agent/capabilities":
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "features": {
                            "nodeLookup": True,
                            "nodeLocate": True,
                            "nodeDownload": state.node_download_enabled,
                        },
                        "presets": {
                            "local": {
                                "defaultPresetId": "p1",
                                "items": [{"id": "p1", "name": "电影级预设", "isDefault": True}],
                            }
                        },
                    },
                )
            elif unquoted_path in (
                "/v1/agent/nodes/node:upscale-1/asset",
                "/v1/agent/canvases/canvas:1/nodes/node:upscale-1/asset",
            ):
                state.requests.append(("GET", self.path, {}))
                self.send_response(200)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Content-Length", str(len(state.video_bytes)))
                self.end_headers()
                self.wfile.write(state.video_bytes)
            elif unquoted_path in (
                "/v1/agent/nodes/node:img-ref/asset",
                "/v1/agent/canvases/canvas:1/nodes/node:img-ref/asset",
            ):
                state.requests.append(("GET", self.path, {}))
                self.send_response(200)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(state.image_bytes)))
                self.end_headers()
                self.wfile.write(state.image_bytes)
            elif self.path.startswith("/v1/agent/nodes/") and not unquoted_path.endswith("/asset"):
                raw_id = self.path.split("/v1/agent/nodes/", 1)[1].split("?", 1)[0]
                node_id = urllib.parse.unquote(raw_id) if "urllib" in globals() else raw_id.replace("%3A", ":")
                if not node_id or node_id.lower() == "n/a":
                    self._send_json(400, {"ok": False, "error": "invalid nodeId"})
                    return
                state.requests.append(("GET", self.path, {}))
                node_fixtures = {
                    "node:upscale-1": {
                        "id": "node:upscale-1",
                        "canvasId": "canvas:1",
                        "kind": "generated-video",
                        "title": "超分预览",
                        "status": "idle",
                        "originalName": "Starlight_00025_.mp4",
                        "assetPath": "sucanvas-output://video\\Starlight\\Starlight_00025_.mp4",
                        "sourceGeneratorId": "node:gen1",
                        "generationPlaceholder": False,
                        "downloadUrl": "/v1/agent/nodes/node:upscale-1/asset",
                    },
                    "node:img-ref": {
                        "id": "node:img-ref",
                        "canvasId": "canvas:1",
                        "kind": "image",
                        "title": "参考图",
                        "status": "idle",
                        "originalName": "ref_2k.jpg",
                        "assetPath": "sucanvas-input://sucanvas-imports/asset-1.jpg",
                        "generationPlaceholder": False,
                        "downloadUrl": "/v1/agent/nodes/node:img-ref/asset",
                    },
                    "node:placeholder-1": {
                        "id": "node:placeholder-1",
                        "canvasId": "canvas:1",
                        "kind": "generated-video",
                        "title": "生成中",
                        "status": "running",
                        "generationPlaceholder": True,
                        "downloadUrl": None,
                    },
                    "node:text-only": {
                        "id": "node:text-only",
                        "canvasId": "canvas:1",
                        "kind": "text",
                        "title": "提示词",
                        "status": "idle",
                        "downloadUrl": None,
                    },
                }
                node_obj = node_fixtures.get(
                    node_id,
                    {"id": node_id, "canvasId": "canvas:1", "kind": "image", "title": "Ref"},
                )
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "canvasId": "canvas:1",
                        "canvas": {"id": "canvas:1", "name": "Demo"},
                        "node": node_obj,
                        "incomingEdges": [],
                        "outgoingEdges": [],
                        "relatedNodes": [],
                    },
                )
            elif self.path.startswith("/v1/agent/canvases/") and "/nodes/" in self.path:
                state.requests.append(("GET", self.path, {}))
                raw_id = self.path.rsplit("/nodes/", 1)[1].split("?", 1)[0]
                node_id = raw_id.replace("%3A", ":")
                node_obj = (
                    {
                        "id": "node:img-ref",
                        "canvasId": "canvas:1",
                        "kind": "image",
                        "title": "参考图",
                        "status": "idle",
                        "originalName": "ref_2k.jpg",
                        "assetPath": "sucanvas-input://sucanvas-imports/asset-1.jpg",
                        "generationPlaceholder": False,
                        "downloadUrl": "/v1/agent/nodes/node:img-ref/asset",
                    }
                    if node_id == "node:img-ref"
                    else {"id": node_id, "canvasId": "canvas:1", "kind": "text", "title": "S01"}
                )
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "canvasId": "canvas:1",
                        "canvas": {"id": "canvas:1", "name": "Demo"},
                        "node": node_obj,
                        "incomingEdges": [],
                        "outgoingEdges": [],
                        "relatedNodes": [],
                    },
                )
            elif self.path.startswith("/v1/agent/canvases/") and "/nodes" in self.path:
                state.requests.append(("GET", self.path, {}))
                all_nodes = [
                    {"id": "node:text-1", "canvasId": "canvas:1", "kind": "text", "title": "S01"},
                    {"id": "node:old", "canvasId": "canvas:1", "kind": "image", "title": "Old"},
                ]
                if "nodeId=node%3Atext-1" in self.path or "nodeId=node:text-1" in self.path:
                    all_nodes = [n for n in all_nodes if n["id"] == "node:text-1"]
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "canvas": {"id": "canvas:1", "name": "Demo"},
                        "nodes": all_nodes,
                        "edges": [],
                    },
                )
            elif self.path.startswith("/v1/agent/canvases"):
                self._send_json(
                    200,
                    {"ok": True, "canvases": [{"id": "canvas:1", "name": "Demo"}]},
                )
            elif self.path == "/v1/agent/jobs/job%3A1":
                count = state.poll_counts.get("job:1", 0) + 1
                state.poll_counts["job:1"] = count
                status = "succeeded" if count >= state.finish_after_polls else "running"
                outputs = (
                    [{"filename": "成片_01.mp4", "subfolder": "", "fileType": "output"}]
                    if status == "succeeded"
                    else []
                )
                job_payload = {
                    "jobId": "job:1",
                    "canvasId": state.last_submit.get("canvasId", "canvas:1"),
                    "channel": state.last_submit.get("channel", "local"),
                    "presetName": state.last_submit.get("preset") or "即梦 CN · Seedance 2.5",
                    "status": status,
                    "outputs": outputs,
                }
                if state.last_submit.get("channel") in {"jimeng-cn", "dreamina-jp", "libtv", "lovart"}:
                    job_payload["externalProvider"] = state.last_submit.get("channel")
                    job_payload["externalModelId"] = state.last_submit.get("modelId", "seedance_2.5")
                    job_payload["stageMessage"] = "视频生成完成 · 消耗 35 积分" if status == "succeeded" else "排队中…"
                    job_payload["costCredits"] = 35 if status == "succeeded" else None
                self._send_json(200, {"ok": True, "job": job_payload})
            elif self.path == "/v1/agent/jobs/job%3A1/outputs/0":
                self.send_response(200)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Content-Length", str(len(state.video_bytes)))
                self.end_headers()
                self.wfile.write(state.video_bytes)
            else:
                self._send_json(404, {"ok": False, "error": "not found"})

        def do_POST(self) -> None:
            if not self._check_auth():
                return
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length)
            if self.path == "/v1/agent/canvases":
                data = json.loads(body.decode("utf-8"))
                self._send_json(
                    201,
                    {"ok": True, "created": True, "canvas": {"id": "canvas:new", "name": data["name"]}},
                )
            elif self.path == "/v1/agent/assets":
                text = body.decode("utf-8", errors="replace")
                if 'filename="参考图.png"' in text:
                    state.last_upload_filename = "参考图.png"
                marker = 'name="anchorNodeId"\r\n\r\n'
                if marker in text:
                    state.last_upload_anchor = text.split(marker, 1)[1].split("\r\n", 1)[0]
                self._send_json(
                    201,
                    {
                        "ok": True,
                        "assetRef": "sucanvas-input://sucanvas-imports/asset-1.png",
                        "mediaKind": "image",
                        "filename": "参考图.png",
                        "node": {
                            "id": "node:img-1",
                            "kind": "image",
                            "title": "参考图.png",
                        },
                    },
                )
            elif self.path == "/v1/agent/jobs":
                state.submit_calls += 1
                state.last_submit = json.loads(body.decode("utf-8"))
                self._send_json(
                    202,
                    {
                        "ok": True,
                        "job": {
                            "jobId": "job:1",
                            "requestId": state.last_submit.get("requestId"),
                            "canvasId": state.last_submit.get("canvasId", "canvas:new"),
                            "status": "running",
                        },
                    },
                )
            elif self.path == "/v1/agent/jobs/job%3A1/cancel":
                self._send_json(200, {"ok": True, "job": {"jobId": "job:1", "status": "cancelled"}})
            elif self.path == "/v1/agent/canvases/canvas%3A1/nodes/node%3Aold/replace":
                data = json.loads(body.decode("utf-8"))
                state.requests.append(("POST", self.path, data))
                self._send_json(200, {"ok": True, "replacedNodeId": "node:old", "targetNodeId": data["targetNodeId"], "deletedOld": data["deleteOld"]})
            elif self.path == "/v1/agent/canvases/canvas%3A1/edges":
                data = json.loads(body.decode("utf-8"))
                state.requests.append(("POST", self.path, data))
                self._send_json(201, {"ok": True, "created": True, "edge": {"id": "edge:1", **data}})
            elif self.path.startswith("/v1/agent/nodes/") and self.path.endswith("/locate"):
                raw_id = self.path[len("/v1/agent/nodes/") : -len("/locate")]
                node_id = raw_id.replace("%3A", ":")
                data = json.loads(body.decode("utf-8")) if body else {}
                state.requests.append(("POST", self.path, data))
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "located": True,
                        "broadcast": True,
                        "event": "canvas://node-locate",
                        "canvasId": "canvas:1",
                        "openCanvas": data.get("openCanvas", True),
                        "node": {"id": node_id, "canvasId": "canvas:1", "kind": "image", "title": "Ref"},
                    },
                )
            elif self.path.startswith("/v1/agent/canvases/") and self.path.endswith("/locate") and "/nodes/" in self.path:
                prefix, rest = self.path.split("/nodes/", 1)
                raw_id = rest[: -len("/locate")]
                node_id = raw_id.replace("%3A", ":")
                data = json.loads(body.decode("utf-8")) if body else {}
                state.requests.append(("POST", self.path, data))
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "located": True,
                        "broadcast": True,
                        "event": "canvas://node-locate",
                        "canvasId": "canvas:1",
                        "openCanvas": data.get("openCanvas", True),
                        "node": {"id": node_id, "canvasId": "canvas:1", "kind": "text", "title": "S01"},
                    },
                )
            else:
                self._send_json(404, {"ok": False, "error": "not found"})

        def do_PUT(self) -> None:
            if not self._check_auth():
                return
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length)
            if self.path == "/v1/agent/canvases/canvas%3A1/nodes/node%3Aold/asset":
                state.requests.append(("PUT", self.path, "multipart"))
                self._send_json(200, {"ok": True, "node": {"id": "node:old"}, "previousAssetPath": "sucanvas-input://old.png"})
            elif self.path == "/v1/agent/canvases/canvas%3A1/nodes/node%3Agen1/inputs":
                data = json.loads(body.decode("utf-8"))
                state.requests.append(("PUT", self.path, data))
                self._send_json(200, {"ok": True, "nodeId": "node:gen1", "incomingNodeIds": data["inputNodeIds"]})
            else:
                self._send_json(404, {"ok": False, "error": "not found"})

        def do_PATCH(self) -> None:
            if not self._check_auth():
                return
            length = int(self.headers.get("Content-Length", "0"))
            data = json.loads(self.rfile.read(length).decode("utf-8"))
            prefix = "/v1/agent/canvases/canvas%3A1/nodes/"
            if self.path.startswith(prefix) and "/" not in self.path[len(prefix) :]:
                node_id = self.path[len(prefix) :].replace("%3A", ":")
                state.requests.append(("PATCH", self.path, data))
                self._send_json(200, {"ok": True, "node": {"id": node_id, **data}})
            else:
                self._send_json(404, {"ok": False, "error": "not found"})

        def do_DELETE(self) -> None:
            if not self._check_auth():
                return
            if self.path.startswith("/v1/agent/canvases/canvas%3A1/nodes/node%3Aold"):
                state.requests.append(("DELETE", self.path, {}))
                self._send_json(200, {"ok": True, "deletedNodeId": "node:old", "deletedEdgeIds": ["edge:1"]})
            elif self.path == "/v1/agent/canvases/canvas%3A1/edges/edge%3A1":
                state.requests.append(("DELETE", self.path, {}))
                self._send_json(200, {"ok": True, "deletedEdgeId": "edge:1"})
            else:
                self._send_json(404, {"ok": False, "error": "not found"})

    return Handler


def run_cli(args: list[str], env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(CLI_PATH), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
        check=False,
    )


class TestSucanvasCli(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        self.state = MockState()
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.state))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        port = self.server.server_address[1]
        self.base_url = f"http://127.0.0.1:{port}"
        self.cfg_path = self.root / "cfg" / "config.json"
        self.dl_dir = self.root / "downloads"
        self.env = os.environ.copy()
        self.env["SUCANVAS_CONFIG"] = str(self.cfg_path)
        self.env.pop("SUCANVAS_TOKEN", None)
        self.env.pop("SUCANVAS_BASE_URL", None)

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def test_end_to_end_cli_and_safe_cleanup(self) -> None:
        # 1. Config init + show masks token.
        res = run_cli(
            [
                "config",
                "init",
                "--base-url",
                self.base_url,
                "--token",
                self.state.token,
                "--download-dir",
                str(self.dl_dir),
            ],
            self.env,
        )
        self.assertEqual(res.returncode, 0, res.stderr)
        show = run_cli(["config", "show"], self.env)
        self.assertEqual(show.returncode, 0, show.stderr)
        self.assertNotIn(self.state.token, show.stdout)
        self.assertEqual(json.loads(show.stdout)["tokenMasked"], "test...3456")

        # 2. Capabilities + canvases + upload (UTF-8 Chinese filename).
        cap = run_cli(["capabilities"], self.env)
        self.assertEqual(cap.returncode, 0, cap.stderr)
        self.assertEqual(json.loads(cap.stdout)["presets"]["local"]["items"][0]["name"], "电影级预设")

        ref_file = self.root / "参考图.png"
        ref_file.write_bytes(b"png-bytes")
        up = run_cli(
            [
                "upload",
                "--file",
                str(ref_file),
                "--canvas-id",
                "canvas:1",
                "--create-node",
                "--anchor-node-id",
                "node:text-1",
            ],
            self.env,
        )
        self.assertEqual(up.returncode, 0, up.stderr)
        self.assertEqual(self.state.last_upload_filename, "参考图.png")
        self.assertEqual(self.state.last_upload_anchor, "node:text-1")
        uploaded_node_id = json.loads(up.stdout)["node"]["id"]

        # 3. Submit via UTF-8 prompt file & preset using node: ID (and role suffix).
        prompt_file = self.root / "prompt.txt"
        prompt_file.write_text("夕阳下的海边漫步，中文与 English 混合", encoding="utf-8")
        sub = run_cli(
            [
                "submit",
                "--canvas-id",
                "canvas:1",
                "--prompt-file",
                str(prompt_file),
                "--preset",
                "电影级预设",
                "--image",
                f"{uploaded_node_id}:first",
                "--request-id",
                "req-utf8-1",
            ],
            self.env,
        )
        self.assertEqual(sub.returncode, 0, sub.stderr)
        self.assertEqual(self.state.submit_calls, 1)
        self.assertEqual(self.state.last_submit["preset"], "电影级预设")
        self.assertEqual(
            self.state.last_submit["images"],
            [{"nodeId": "node:img-1", "role": "first"}],
        )
        self.assertIn("夕阳下", self.state.last_submit["prompt"])

        # 4. Wait timeout returns exit code 2 and does NOT re-submit.
        self.state.finish_after_polls = 99
        wait_timeout = run_cli(["wait", "--job-id", "job:1", "--timeout", "0.5", "--poll", "0.2"], self.env)
        self.assertEqual(wait_timeout.returncode, 2)
        self.assertEqual(self.state.submit_calls, 1)

        # 5. Wait succeeds and download writes manifest + MP4.
        self.state.finish_after_polls = 1
        wait_ok = run_cli(["wait", "--job-id", "job:1", "--timeout", "5", "--poll", "0.2"], self.env)
        self.assertEqual(wait_ok.returncode, 0, wait_ok.stderr)

        dl = run_cli(["download", "--job-id", "job:1"], self.env)
        self.assertEqual(dl.returncode, 0, dl.stderr)
        dl_data = json.loads(dl.stdout)
        saved_path = pathlib.Path(dl_data["downloaded"][0]["filePath"])
        self.assertTrue(saved_path.is_file())
        self.assertEqual(saved_path.read_bytes(), self.state.video_bytes)

        # 6. Cleanup: dry-run preserves files; outside paths are rejected; policies remove old/excess files.
        outside_file = self.root / "important_outside.mp4"
        outside_file.write_bytes(b"do-not-delete")
        extra_old = self.dl_dir / "old_job" / "old.mp4"
        extra_old.parent.mkdir(parents=True, exist_ok=True)
        extra_old.write_bytes(b"x" * 2048)

        manifest_file = self.dl_dir / "manifest.json"
        manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
        old_time = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=10)).isoformat()
        manifest["entries"].append(
            {
                "jobId": "job:old",
                "filePath": str(extra_old),
                "sizeBytes": 2048,
                "downloadedAt": old_time,
            }
        )
        manifest["entries"].append(
            {
                "jobId": "job:escape",
                "filePath": str(outside_file),
                "sizeBytes": 13,
                "downloadedAt": old_time,
            }
        )
        manifest_file.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")

        dry = run_cli(["cleanup", "--dry-run", "--older-than-days", "5"], self.env)
        self.assertEqual(dry.returncode, 0, dry.stderr)
        dry_data = json.loads(dry.stdout)
        self.assertEqual(dry_data["deletedCount"], 1)
        self.assertEqual(len(dry_data["skipped"]), 1)
        self.assertTrue(extra_old.is_file())
        self.assertTrue(outside_file.is_file())

        real = run_cli(["cleanup", "--older-than-days", "5"], self.env)
        self.assertEqual(real.returncode, 0, real.stderr)
        real_data = json.loads(real.stdout)
        self.assertEqual(real_data["deletedCount"], 1)
        self.assertFalse(extra_old.exists())
        self.assertTrue(outside_file.is_file())
        self.assertTrue(saved_path.is_file())

        keep0 = run_cli(["cleanup", "--keep-latest", "0"], self.env)
        self.assertEqual(keep0.returncode, 0, keep0.stderr)
        self.assertFalse(saved_path.exists())
        self.assertTrue(outside_file.is_file())

    def test_new_canvas_node_mode_cancel_and_quota_cleanup(self) -> None:
        run_cli(
            [
                "config",
                "init",
                "--base-url",
                self.base_url,
                "--token",
                self.state.token,
                "--download-dir",
                str(self.dl_dir),
            ],
            self.env,
        )
        # 1. Submit with --new-canvas
        new_sub = run_cli(
            [
                "submit",
                "--new-canvas",
                "新建画布任务",
                "--prompt",
                "A calm lake at dawn",
                "--preset",
                "电影级预设",
                "--request-id",
                "req-new-canvas-1",
            ],
            self.env,
        )
        self.assertEqual(new_sub.returncode, 0, new_sub.stderr)
        self.assertEqual(self.state.last_submit["createCanvas"]["name"], "新建画布任务")
        self.assertEqual(self.state.last_submit["mode"], "standalone")

        # 2. Submit with --source-node-id (node mode) + prompt version iteration
        node_sub = run_cli(
            [
                "submit",
                "--canvas-id",
                "canvas:1",
                "--source-node-id",
                "node:text-1",
                "--prompt",
                "Updated v2 prompt",
                "--prompt-version-action",
                "append",
                "--preset",
                "电影级预设",
                "--request-id",
                "req-node-1",
            ],
            self.env,
        )
        self.assertEqual(node_sub.returncode, 0, node_sub.stderr)
        self.assertEqual(self.state.last_submit["mode"], "node")
        self.assertEqual(self.state.last_submit["sourceNodeId"], "node:text-1")
        self.assertEqual(self.state.last_submit["prompt"], "Updated v2 prompt")
        self.assertEqual(self.state.last_submit["promptVersionAction"], "append")

        # 3. Cancel job
        cancel = run_cli(["cancel", "--job-id", "job:1"], self.env)
        self.assertEqual(cancel.returncode, 0, cancel.stderr)
        self.assertEqual(json.loads(cancel.stdout)["job"]["status"], "cancelled")

        # 4. Quota cleanup: --max-total-mb and --job-id
        self.dl_dir.mkdir(parents=True, exist_ok=True)
        f1 = self.dl_dir / "j1" / "clip1.mp4"
        f2 = self.dl_dir / "j2" / "clip2.mp4"
        f3 = self.dl_dir / "j3" / "clip3.mp4"
        for f in (f1, f2, f3):
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(b"a" * (1024 * 1024))  # 1 MiB each
        t0 = dt.datetime.now(dt.timezone.utc)
        manifest = {
            "version": 1,
            "entries": [
                {"jobId": "job:a", "filePath": str(f1), "sizeBytes": 1048576, "downloadedAt": (t0 - dt.timedelta(hours=3)).isoformat()},
                {"jobId": "job:b", "filePath": str(f2), "sizeBytes": 1048576, "downloadedAt": (t0 - dt.timedelta(hours=2)).isoformat()},
                {"jobId": "job:c", "filePath": str(f3), "sizeBytes": 1048576, "downloadedAt": (t0 - dt.timedelta(hours=1)).isoformat()},
            ],
        }
        (self.dl_dir / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

        cap_clean = run_cli(["cleanup", "--max-total-mb", "2.1"], self.env)
        self.assertEqual(cap_clean.returncode, 0, cap_clean.stderr)
        self.assertEqual(json.loads(cap_clean.stdout)["deletedCount"], 1)
        self.assertFalse(f1.exists())
        self.assertTrue(f2.exists())
        self.assertTrue(f3.exists())

        by_job = run_cli(["cleanup", "--job-id", "job:b"], self.env)
        self.assertEqual(by_job.returncode, 0, by_job.stderr)
        self.assertEqual(json.loads(by_job.stdout)["deletedCount"], 1)
        self.assertFalse(f2.exists())
        self.assertTrue(f3.exists())

    def test_external_provider_channels_submit_wait_and_download(self) -> None:
        run_cli(
            [
                "config",
                "init",
                "--base-url",
                self.base_url,
                "--token",
                self.state.token,
                "--download-dir",
                str(self.dl_dir),
            ],
            self.env,
        )
        for ch in ("jimeng-cn", "dreamina-jp", "libtv", "lovart"):
            self.state.poll_counts.clear()
            sub = run_cli(
                [
                    "submit",
                    "--canvas-id",
                    "canvas:1",
                    "--source-node-id",
                    "node:text-1",
                    "--channel",
                    ch,
                    "--model",
                    "seedance_2.5",
                    "--resolution",
                    "720p",
                    "--provider-mode",
                    "m2v",
                    "--no-sound",
                    "--duration",
                    "8",
                    "--aspect-ratio",
                    "16:9",
                    "--prompt",
                    "External platform smoke prompt",
                    "--request-id",
                    f"req-ext-{ch}",
                ],
                self.env,
            )
            self.assertEqual(sub.returncode, 0, sub.stderr)
            self.assertEqual(self.state.last_submit["kind"], "external-video")
            self.assertEqual(self.state.last_submit["channel"], ch)
            self.assertEqual(self.state.last_submit["modelId"], "seedance_2.5")
            self.assertEqual(self.state.last_submit["resolution"], "720p")
            self.assertEqual(self.state.last_submit["externalMode"], "m2v")
            self.assertIs(self.state.last_submit["enableSound"], False)
            self.assertNotIn("preset", self.state.last_submit)

        self.state.finish_after_polls = 1
        wait_res = run_cli(["wait", "--job-id", "job:1", "--timeout", "5", "--poll", "0.2"], self.env)
        self.assertEqual(wait_res.returncode, 0, wait_res.stderr)
        wait_data = json.loads(wait_res.stdout)
        self.assertEqual(wait_data["job"]["costCredits"], 35)

        dl = run_cli(["download", "--job-id", "job:1"], self.env)
        self.assertEqual(dl.returncode, 0, dl.stderr)
        dl_path = pathlib.Path(json.loads(dl.stdout)["downloaded"][0]["filePath"])
        self.assertEqual(dl_path.read_bytes(), self.state.video_bytes)

        help_res = run_cli(["--help"], self.env)
        self.assertEqual(help_res.returncode, 0, help_res.stderr)
        self.assertIn("sucanvas.py", help_res.stdout)

    def test_submit_rejects_raw_asset_ref_for_media(self) -> None:
        run_cli(
            [
                "config",
                "init",
                "--base-url",
                self.base_url,
                "--token",
                self.state.token,
                "--download-dir",
                str(self.dl_dir),
            ],
            self.env,
        )
        for flag in ("--image", "--audio", "--video"):
            res = run_cli(
                [
                    "submit",
                    "--canvas-id",
                    "canvas:1",
                    "--prompt",
                    "test",
                    "--preset",
                    "电影级预设",
                    flag,
                    "sucanvas-input://sucanvas-imports/asset-1.png",
                ],
                self.env,
            )
            self.assertNotEqual(res.returncode, 0)
            self.assertIn("node:", res.stderr)
            self.assertIn("--create-node", res.stderr)
        self.assertEqual(self.state.submit_calls, 0)

    def test_canvas_node_and_edge_maintenance_subcommands(self) -> None:
        run_cli(
            [
                "config",
                "init",
                "--base-url",
                self.base_url,
                "--token",
                self.state.token,
                "--download-dir",
                str(self.dl_dir),
            ],
            self.env,
        )
        img_file = self.root / "ref_v2.png"
        img_file.write_bytes(b"PNGV2")

        r1 = run_cli(
            ["replace-asset", "--canvas-id", "canvas:1", "--node-id", "node:old", "--file", str(img_file), "--title", "V2"],
            self.env,
        )
        self.assertEqual(r1.returncode, 0, r1.stderr)

        r2 = run_cli(
            [
                "replace-node",
                "--canvas-id",
                "canvas:1",
                "--node-id",
                "node:old",
                "--target-node-id",
                "node:new",
                "--delete-old",
                "--preserve-position",
            ],
            self.env,
        )
        self.assertEqual(r2.returncode, 0, r2.stderr)
        self.assertEqual(json.loads(r2.stdout)["targetNodeId"], "node:new")

        r3 = run_cli(
            ["update-node", "--canvas-id", "canvas:1", "--node-id", "node:old", "--title", "Moved", "--x", "120", "--y", "300"],
            self.env,
        )
        self.assertEqual(r3.returncode, 0, r3.stderr)

        r4 = run_cli(
            ["connect", "--canvas-id", "canvas:1", "--source", "node:new", "--target", "node:gen1"],
            self.env,
        )
        self.assertEqual(r4.returncode, 0, r4.stderr)

        r5 = run_cli(
            ["set-inputs", "--canvas-id", "canvas:1", "--node-id", "node:gen1", "--input", "node:new", "--input", "node:keep"],
            self.env,
        )
        self.assertEqual(r5.returncode, 0, r5.stderr)
        self.assertEqual(json.loads(r5.stdout)["incomingNodeIds"], ["node:new", "node:keep"])

        r6 = run_cli(
            ["disconnect", "--canvas-id", "canvas:1", "--edge-id", "edge:1"],
            self.env,
        )
        self.assertEqual(r6.returncode, 0, r6.stderr)

        r7 = run_cli(
            ["delete-node", "--canvas-id", "canvas:1", "--node-id", "node:old", "--force"],
            self.env,
        )
        self.assertEqual(r7.returncode, 0, r7.stderr)

    def test_direct_node_lookup_and_auto_resolved_canvas_id(self) -> None:
        run_cli(
            [
                "config",
                "init",
                "--base-url",
                self.base_url,
                "--token",
                self.state.token,
                "--download-dir",
                str(self.dl_dir),
            ],
            self.env,
        )

        # Direct node lookup without --canvas-id
        n1 = run_cli(["node", "--node-id", "node:old"], self.env)
        self.assertEqual(n1.returncode, 0, n1.stderr)
        n1_data = json.loads(n1.stdout)
        self.assertEqual(n1_data["canvasId"], "canvas:1")
        self.assertEqual(n1_data["node"]["id"], "node:old")

        # Scoped node lookup with --canvas-id
        n2 = run_cli(["node", "--canvas-id", "canvas:1", "--node-id", "node:text-1"], self.env)
        self.assertEqual(n2.returncode, 0, n2.stderr)
        self.assertEqual(json.loads(n2.stdout)["node"]["id"], "node:text-1")

        # Filtered nodes list via --node-id
        n3 = run_cli(["nodes", "--canvas-id", "canvas:1", "--node-id", "node:text-1"], self.env)
        self.assertEqual(n3.returncode, 0, n3.stderr)
        self.assertEqual([n["id"] for n in json.loads(n3.stdout)["nodes"]], ["node:text-1"])

        # Omitting --canvas-id auto-resolves via /v1/agent/nodes/{nodeId}
        u1 = run_cli(["update-node", "--node-id", "node:old", "--title", "AutoTitle"], self.env)
        self.assertEqual(u1.returncode, 0, u1.stderr)
        self.assertEqual(json.loads(u1.stdout)["node"]["title"], "AutoTitle")

        img_file = self.root / "参考图.png"
        img_file.write_bytes(b"PNG-AUTO")
        ra1 = run_cli(["replace-asset", "--node-id", "node:old", "--file", str(img_file)], self.env)
        self.assertEqual(ra1.returncode, 0, ra1.stderr)

        up1 = run_cli(["upload", "--file", str(img_file), "--create-node", "--anchor-node-id", "node:text-1"], self.env)
        self.assertEqual(up1.returncode, 0, up1.stderr)
        self.assertEqual(self.state.last_upload_anchor, "node:text-1")

        sub1 = run_cli(["submit", "--source-node-id", "node:text-1", "--prompt", "v2"], self.env)
        self.assertEqual(sub1.returncode, 0, sub1.stderr)
        self.assertEqual(self.state.last_submit["canvasId"], "canvas:1")
        self.assertEqual(self.state.last_submit["mode"], "node")
        self.assertEqual(self.state.last_submit["sourceNodeId"], "node:text-1")

        d1 = run_cli(["delete-node", "--node-id", "node:old"], self.env)
        self.assertEqual(d1.returncode, 0, d1.stderr)

        # Rejects 'n/a' node IDs cleanly before making HTTP mutations
        bad1 = run_cli(["node", "--node-id", "n/a"], self.env)
        self.assertNotEqual(bad1.returncode, 0)
        self.assertIn("n/a", bad1.stderr)

        bad2 = run_cli(["submit", "--canvas-id", "canvas:1", "--prompt", "x", "--image", "n/a"], self.env)
        self.assertNotEqual(bad2.returncode, 0)
        self.assertIn("n/a", bad2.stderr)

    def test_locate_node_command_global_and_scoped(self) -> None:
        run_cli(
            [
                "config",
                "init",
                "--base-url",
                self.base_url,
                "--token",
                self.state.token,
                "--download-dir",
                str(self.dl_dir),
            ],
            self.env,
        )

        loc1 = run_cli(["locate", "--node-id", "node:old"], self.env)
        self.assertEqual(loc1.returncode, 0, loc1.stderr)
        loc1_data = json.loads(loc1.stdout)
        self.assertTrue(loc1_data["located"])
        self.assertTrue(loc1_data["broadcast"])
        self.assertTrue(loc1_data["openCanvas"])
        self.assertEqual(loc1_data["node"]["id"], "node:old")
        self.assertEqual(
            self.state.requests[-1],
            ("POST", "/v1/agent/nodes/node%3Aold/locate", {"openCanvas": True}),
        )

        loc2 = run_cli(
            ["locate", "--canvas-id", "canvas:1", "--node-id", "node:text-1", "--no-open-canvas"],
            self.env,
        )
        self.assertEqual(loc2.returncode, 0, loc2.stderr)
        loc2_data = json.loads(loc2.stdout)
        self.assertFalse(loc2_data["openCanvas"])
        self.assertEqual(loc2_data["node"]["id"], "node:text-1")
        self.assertEqual(
            self.state.requests[-1],
            ("POST", "/v1/agent/canvases/canvas%3A1/nodes/node%3Atext-1/locate", {"openCanvas": False}),
        )

        bad_loc = run_cli(["locate", "--node-id", "n/a"], self.env)
        self.assertNotEqual(bad_loc.returncode, 0)
        self.assertIn("n/a", bad_loc.stderr)

    def test_prompt_version_control_and_generator_patch_cli(self) -> None:
        run_cli(
            [
                "config",
                "init",
                "--base-url",
                self.base_url,
                "--token",
                self.state.token,
                "--download-dir",
                str(self.dl_dir),
            ],
            self.env,
        )

        # nodes --include-versions
        n_res = run_cli(
            ["nodes", "--canvas-id", "canvas:1", "--kind", "text", "--include-versions"],
            self.env,
        )
        self.assertEqual(n_res.returncode, 0, n_res.stderr)
        self.assertIn("includeVersions=true", self.state.requests[-1][1])

        # update-node switching active & best prompt version with --no-sync-duration
        u_txt = run_cli(
            [
                "update-node",
                "--canvas-id",
                "canvas:1",
                "--node-id",
                "node:text-1",
                "--active-version",
                "v7",
                "--best-version",
                "v7",
                "--no-sync-duration",
            ],
            self.env,
        )
        self.assertEqual(u_txt.returncode, 0, u_txt.stderr)
        self.assertEqual(
            self.state.requests[-1],
            (
                "PATCH",
                "/v1/agent/canvases/canvas%3A1/nodes/node%3Atext-1",
                {
                    "activePromptVersion": "v7",
                    "bestPromptVersion": "v7",
                    "syncDownstreamDuration": False,
                },
            ),
        )

        # update-node --clear-best-version
        u_clr = run_cli(
            [
                "update-node",
                "--canvas-id",
                "canvas:1",
                "--node-id",
                "node:text-1",
                "--clear-best-version",
            ],
            self.env,
        )
        self.assertEqual(u_clr.returncode, 0, u_clr.stderr)
        self.assertEqual(self.state.requests[-1][2], {"clearBestPromptVersion": True})

        # update-node on video-generation node parameters
        u_gen = run_cli(
            [
                "update-node",
                "--canvas-id",
                "canvas:1",
                "--node-id",
                "node:gen1",
                "--duration",
                "13",
                "--aspect-ratio",
                "16:9",
                "--seed-mode",
                "fixed",
                "--seed",
                "42",
                "--sampler",
                "res_2s",
                "--scheduler",
                "karras",
            ],
            self.env,
        )
        self.assertEqual(u_gen.returncode, 0, u_gen.stderr)
        self.assertEqual(
            self.state.requests[-1],
            (
                "PATCH",
                "/v1/agent/canvases/canvas%3A1/nodes/node%3Agen1",
                {
                    "durationSeconds": 13.0,
                    "aspectRatio": "16:9",
                    "seedMode": "fixed",
                    "seed": "42",
                    "samplerName": "res_2s",
                    "scheduler": "karras",
                },
            ),
        )

        # submit --source-node-id --prompt-version v7 --sampler --scheduler
        sub_v7 = run_cli(
            [
                "submit",
                "--canvas-id",
                "canvas:1",
                "--source-node-id",
                "node:text-1",
                "--prompt-version",
                "v7",
                "--sampler",
                "dpmpp_2m",
                "--scheduler",
                "beta",
                "--request-id",
                "req-v7",
            ],
            self.env,
        )
        self.assertEqual(sub_v7.returncode, 0, sub_v7.stderr)
        self.assertEqual(self.state.last_submit["mode"], "node")
        self.assertEqual(self.state.last_submit["sourceNodeId"], "node:text-1")
        self.assertEqual(self.state.last_submit["promptVersion"], "v7")
        self.assertEqual(self.state.last_submit["samplerName"], "dpmpp_2m")
        self.assertEqual(self.state.last_submit["scheduler"], "beta")

        # submit --channel colab --sampler --scheduler routes to colabSampler & colabScheduler
        sub_colab = run_cli(
            [
                "submit",
                "--canvas-id",
                "canvas:1",
                "--source-node-id",
                "node:text-1",
                "--channel",
                "colab",
                "--sampler",
                "lcm",
                "--scheduler",
                "simple",
                "--request-id",
                "req-colab-sampling",
            ],
            self.env,
        )
        self.assertEqual(sub_colab.returncode, 0, sub_colab.stderr)
        self.assertEqual(self.state.last_submit["channel"], "colab")
        self.assertEqual(self.state.last_submit["colabSampler"], "lcm")
        self.assertEqual(self.state.last_submit["colabScheduler"], "simple")

        # submit --prompt-version without --source-node-id fails cleanly
        bad_sub = run_cli(
            ["submit", "--canvas-id", "canvas:1", "--prompt", "hi", "--prompt-version", "v7"],
            self.env,
        )
        self.assertNotEqual(bad_sub.returncode, 0)
        self.assertIn("--source-node-id", bad_sub.stderr)

    def test_download_and_cleanup_by_node_id(self) -> None:
        cfg_res = run_cli(
            [
                "config",
                "init",
                "--base-url",
                self.base_url,
                "--token",
                self.state.token,
                "--download-dir",
                str(self.dl_dir),
            ],
            self.env,
        )
        self.assertEqual(cfg_res.returncode, 0, cfg_res.stderr)

        # 1) Direct download by node ID for a web upscale video without jobId.
        dl_vid = run_cli(["download", "--node-id", "node:upscale-1"], self.env)
        self.assertEqual(dl_vid.returncode, 0, dl_vid.stderr)
        dl_vid_out = json.loads(dl_vid.stdout)
        self.assertTrue(dl_vid_out["ok"])
        self.assertEqual(dl_vid_out["nodeId"], "node:upscale-1")
        self.assertEqual(dl_vid_out["canvasId"], "canvas:1")
        rec = dl_vid_out["downloaded"][0]
        self.assertEqual(rec["filename"], "Starlight_00025_.mp4")
        self.assertEqual(rec["kind"], "generated-video")
        self.assertEqual(rec["sourceGeneratorId"], "node:gen1")
        vid_path = pathlib.Path(rec["filePath"])
        self.assertEqual(vid_path.parent.name, "node_upscale-1")
        self.assertEqual(vid_path.read_bytes(), self.state.video_bytes)

        # 2) Canvas-verified download by node ID for an imported image node.
        dl_img = run_cli(
            ["download", "--node-id", "node:img-ref", "--canvas-id", "canvas:1"],
            self.env,
        )
        self.assertEqual(dl_img.returncode, 0, dl_img.stderr)
        dl_img_out = json.loads(dl_img.stdout)
        img_path = pathlib.Path(dl_img_out["downloaded"][0]["filePath"])
        self.assertEqual(img_path.name, "ref_2k.jpg")
        self.assertEqual(img_path.read_bytes(), self.state.image_bytes)
        self.assertIn(
            ("GET", "/v1/agent/canvases/canvas%3A1/nodes/node%3Aimg-ref/asset", {}),
            self.state.requests,
        )

        # 3) Placeholder / non-media / uncapable server fail clearly.
        bad_ph = run_cli(["download", "--node-id", "node:placeholder-1"], self.env)
        self.assertNotEqual(bad_ph.returncode, 0)
        self.assertIn("placeholder", bad_ph.stderr.lower())

        bad_txt = run_cli(["download", "--node-id", "node:text-only"], self.env)
        self.assertNotEqual(bad_txt.returncode, 0)
        self.assertIn("does not carry a downloadable media asset", bad_txt.stderr)

        self.state.node_download_enabled = False
        bad_cap = run_cli(["download", "--node-id", "node:upscale-1"], self.env)
        self.assertNotEqual(bad_cap.returncode, 0)
        self.assertIn("features.nodeDownload", bad_cap.stderr)
        self.state.node_download_enabled = True

        # 4) Cleanup filters strictly by --node-id without deleting other manifest files.
        cl_dry = run_cli(["cleanup", "--dry-run", "--node-id", "node:upscale-1"], self.env)
        self.assertEqual(cl_dry.returncode, 0, cl_dry.stderr)
        cl_dry_out = json.loads(cl_dry.stdout)
        self.assertEqual(cl_dry_out["deletedCount"], 1)
        self.assertTrue(vid_path.is_file())

        cl_real = run_cli(["cleanup", "--node-id", "node:upscale-1"], self.env)
        self.assertEqual(cl_real.returncode, 0, cl_real.stderr)
        cl_real_out = json.loads(cl_real.stdout)
        self.assertEqual(cl_real_out["deletedCount"], 1)
        self.assertEqual(cl_real_out["deletedFiles"][0]["nodeId"], "node:upscale-1")
        self.assertFalse(vid_path.exists())
        self.assertTrue(img_path.is_file())


if __name__ == "__main__":
    unittest.main()
