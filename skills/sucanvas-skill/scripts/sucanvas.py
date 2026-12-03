#!/usr/bin/env python3
"""Zero-dependency cross-platform CLI for SuCanvas Web (/v1/agent/*)."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import mimetypes
import os
import pathlib
import shutil
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any


DEFAULT_CONFIG_PATH = pathlib.Path.home() / ".config" / "sucanvas" / "config.json"
LEGACY_CONFIG_PATH = pathlib.Path.home() / ".config" / "sucanvas-h3" / "config.json"
DEFAULT_DOWNLOAD_DIR = pathlib.Path.home() / ".cache" / "sucanvas" / "downloads"
MANIFEST_FILENAME = "manifest.json"
DOWNLOADABLE_MEDIA_KINDS = (
    "generated-video",
    "video",
    "generated-image",
    "image",
    "audio",
    "generated-audio",
)


class CliError(Exception):
    def __init__(self, message: str, code: int = 1, payload: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.payload = payload


def _utc_now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def _parse_iso(ts: str) -> dt.datetime:
    cleaned = ts.strip()
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    parsed = dt.datetime.fromisoformat(cleaned)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.timezone.utc)
    return parsed


def _config_path(override: str | None = None) -> pathlib.Path:
    env_path = os.environ.get("SUCANVAS_CONFIG", "").strip()
    if override:
        return pathlib.Path(override).expanduser()
    if env_path:
        return pathlib.Path(env_path).expanduser()
    return DEFAULT_CONFIG_PATH


def _load_config_file(path: pathlib.Path) -> dict[str, Any]:
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception as exc:
        raise CliError(f"Failed to read config file {path}: {exc}") from exc


def _save_json_atomic(path: pathlib.Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _mask_token(token: str) -> str:
    t = token.strip()
    if not t:
        return ""
    if len(t) <= 8:
        return "*" * len(t)
    return f"{t[:4]}...{t[-4:]}"


def _resolve_runtime_settings(args: argparse.Namespace) -> dict[str, Any]:
    override = getattr(args, "config", None)
    env_path = os.environ.get("SUCANVAS_CONFIG", "").strip()
    cfg_path = _config_path(override)
    if not override and not env_path and not cfg_path.is_file() and LEGACY_CONFIG_PATH.is_file():
        file_cfg = _load_config_file(LEGACY_CONFIG_PATH)
    else:
        file_cfg = _load_config_file(cfg_path)

    base_url = (
        getattr(args, "base_url", None)
        or os.environ.get("SUCANVAS_BASE_URL", "")
        or str(file_cfg.get("baseUrl", ""))
    ).strip().rstrip("/")
    token = (
        getattr(args, "token", None)
        or os.environ.get("SUCANVAS_TOKEN", "")
        or str(file_cfg.get("token", ""))
    ).strip()
    download_dir_raw = (
        getattr(args, "download_dir", None)
        or os.environ.get("SUCANVAS_DOWNLOAD_DIR", "")
        or str(file_cfg.get("downloadDir", ""))
    ).strip()
    download_dir = (
        pathlib.Path(download_dir_raw).expanduser() if download_dir_raw else DEFAULT_DOWNLOAD_DIR
    )
    env_insecure = os.environ.get("SUCANVAS_INSECURE", "").strip().lower() in {"1", "true", "yes"}
    insecure = bool(getattr(args, "insecure", False) or env_insecure or file_cfg.get("insecure", False))

    return {
        "configPath": str(cfg_path),
        "baseUrl": base_url,
        "token": token,
        "downloadDir": download_dir,
        "insecure": insecure,
        "autoCleanupMaxMb": file_cfg.get("autoCleanupMaxMb"),
        "autoCleanupKeepLatest": file_cfg.get("autoCleanupKeepLatest"),
    }


def _require_connection(settings: dict[str, Any]) -> None:
    if not settings["baseUrl"]:
        raise CliError("Missing SuCanvas baseUrl. Run `config init` or set SUCANVAS_BASE_URL.")
    if not settings["token"]:
        raise CliError("Missing Bearer token. Run `config init` or set SUCANVAS_TOKEN.")


def _ssl_context(insecure: bool) -> ssl.SSLContext | None:
    if not insecure:
        return None
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return ctx


def _http_request(
    settings: dict[str, Any],
    method: str,
    path: str,
    *,
    json_body: dict[str, Any] | None = None,
    raw_body: bytes | None = None,
    extra_headers: dict[str, str] | None = None,
    timeout: float = 60.0,
) -> tuple[int, dict[str, str], bytes]:
    _require_connection(settings)
    url = f"{settings['baseUrl']}{path}"
    headers: dict[str, str] = {
        "Authorization": f"Bearer {settings['token']}",
        "Accept": "application/json",
    }
    data: bytes | None = raw_body
    if json_body is not None:
        data = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    if extra_headers:
        headers.update(extra_headers)

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    ctx = _ssl_context(settings["insecure"])
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            resp_headers = {k.lower(): v for k, v in resp.headers.items()}
            return resp.status, resp_headers, resp.read()
    except urllib.error.HTTPError as err:
        body = err.read()
        detail = body.decode("utf-8", errors="replace")
        try:
            parsed = json.loads(detail)
            msg = parsed.get("error") or detail
        except Exception:
            msg = detail
        raise CliError(f"HTTP {err.code}: {msg}", code=1) from err
    except urllib.error.URLError as err:
        raise CliError(f"Network error contacting {url}: {err.reason}") from err


def _http_json(
    settings: dict[str, Any],
    method: str,
    path: str,
    *,
    json_body: dict[str, Any] | None = None,
    timeout: float = 60.0,
) -> dict[str, Any]:
    _, _, body = _http_request(settings, method, path, json_body=json_body, timeout=timeout)
    try:
        parsed = json.loads(body.decode("utf-8"))
        return parsed if isinstance(parsed, dict) else {"data": parsed}
    except Exception as exc:
        raise CliError(f"Invalid JSON response from {path}: {exc}") from exc


def _stream_download(
    settings: dict[str, Any],
    path: str,
    dest_path: pathlib.Path,
    timeout: float = 600.0,
) -> tuple[int, dict[str, str]]:
    _require_connection(settings)
    url = f"{settings['baseUrl']}{path}"
    req = urllib.request.Request(
        url,
        headers={"Authorization": f"Bearer {settings['token']}"},
        method="GET",
    )
    ctx = _ssl_context(settings["insecure"])
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest_path.with_name(f".{dest_path.name}.{uuid.uuid4().hex}.part")
    total = 0
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            resp_headers = {k.lower(): v for k, v in resp.headers.items()}
            with tmp_path.open("wb") as handle:
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    handle.write(chunk)
                    total += len(chunk)
        os.replace(tmp_path, dest_path)
        return total, resp_headers
    except urllib.error.HTTPError as err:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        detail = err.read().decode("utf-8", errors="replace")
        raise CliError(f"HTTP {err.code}: {detail}") from err
    except Exception as exc:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise CliError(f"Download failed for {url}: {exc}") from exc


def _build_multipart_body(
    fields: list[tuple[str, str]],
    file_field: tuple[str, pathlib.Path],
) -> tuple[bytes, str]:
    boundary = f"----SuCanvasBoundary{uuid.uuid4().hex}"
    chunks: list[bytes] = []
    for key, val in fields:
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(f'Content-Disposition: form-data; name="{key}"\r\n\r\n'.encode("utf-8"))
        chunks.append(val.encode("utf-8"))
        chunks.append(b"\r\n")

    field_name, file_path = file_field
    safe_filename = file_path.name.replace('"', "_")
    mime, _ = mimetypes.guess_type(str(file_path))
    content_type = mime or "application/octet-stream"
    chunks.append(f"--{boundary}\r\n".encode("utf-8"))
    chunks.append(
        (
            f'Content-Disposition: form-data; name="{field_name}"; '
            f'filename="{safe_filename}"\r\n'
        ).encode("utf-8")
    )
    chunks.append(f"Content-Type: {content_type}\r\n\r\n".encode("utf-8"))
    chunks.append(file_path.read_bytes())
    chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def _read_utf8_file(path_str: str) -> str:
    p = pathlib.Path(path_str).expanduser()
    if not p.is_file():
        raise CliError(f"File not found: {p}")
    return p.read_text(encoding="utf-8")


def _validate_node_id(raw: str | None, flag: str = "--node-id") -> str:
    cleaned = (raw or "").strip()
    if not cleaned or cleaned.lower() == "n/a":
        raise CliError(
            f"Invalid {flag}: node ID is empty or 'n/a'. "
            "If a node shows 'n/a', run `nodes --canvas-id <canvasId>` to inspect its persisted ID."
        )
    return cleaned


def _resolve_canvas_id_for_node(settings: dict[str, Any], node_id: str) -> str:
    nid = urllib.parse.quote(_validate_node_id(node_id), safe="")
    resp = _http_json(settings, "GET", f"/v1/agent/nodes/{nid}")
    canvas_id = resp.get("canvasId")
    if not canvas_id and isinstance(resp.get("canvas"), dict):
        canvas_id = resp["canvas"].get("id")
    if not isinstance(canvas_id, str) or not canvas_id.strip():
        raise CliError(f"Could not determine canvasId for node {node_id!r}.")
    return canvas_id.strip()


def _resolve_or_require_canvas_id(
    settings: dict[str, Any],
    canvas_id: str | None,
    node_id: str,
    flag: str = "--node-id",
) -> str:
    if canvas_id and canvas_id.strip():
        return canvas_id.strip()
    return _resolve_canvas_id_for_node(settings, _validate_node_id(node_id, flag))


def _parse_image_spec(spec: str) -> dict[str, Any]:
    raw = spec.strip()
    if not raw:
        raise CliError("Image reference cannot be empty.")
    role = None
    for candidate in (":first", ":last"):
        if raw.endswith(candidate):
            role = candidate[1:]
            raw = raw[: -len(candidate)]
            break
    raw = _validate_node_id(raw, "--image")
    if not raw.startswith("node:"):
        raise CliError(
            f"Invalid --image reference {spec!r}: must be a canvas node ID starting with 'node:' "
            "(optionally with :first or :last). Run `upload --file <path> --canvas-id <canvasId> "
            "--create-node` first and pass the returned node.id instead of a raw assetRef."
        )
    obj: dict[str, Any] = {"nodeId": raw}
    if role:
        obj["role"] = role
    return obj


def _parse_media_spec(spec: str, kind: str = "media") -> dict[str, Any]:
    raw = _validate_node_id(spec, f"--{kind}")
    if not raw.startswith("node:"):
        raise CliError(
            f"Invalid --{kind} reference {spec!r}: must be a canvas node ID starting with 'node:'. "
            "Run `upload --file <path> --canvas-id <canvasId> --create-node` first and pass the "
            "returned node.id instead of a raw assetRef."
        )
    return {"nodeId": raw}


def _manifest_path(download_dir: pathlib.Path) -> pathlib.Path:
    return download_dir / MANIFEST_FILENAME


def _load_manifest(download_dir: pathlib.Path) -> dict[str, Any]:
    path = _manifest_path(download_dir)
    if not path.is_file():
        return {"version": 1, "entries": []}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("entries"), list):
            return data
    except Exception:
        pass
    return {"version": 1, "entries": []}


def _is_within_dir(target: pathlib.Path, root: pathlib.Path) -> bool:
    try:
        resolved_root = root.resolve(strict=False)
        # Reject symlink targets escaping the download root.
        if target.is_symlink():
            return False
        resolved_target = target.resolve(strict=False)
        resolved_target.relative_to(resolved_root)
        return resolved_target != resolved_root
    except Exception:
        return False


def _sanitize_local_filename(name: str, fallback: str) -> str:
    cleaned = "".join("_" if (ord(c) < 32 or c in '<>:"/\\|?*') else c for c in name).strip(" .")
    return cleaned or fallback


def _run_cleanup(
    download_dir: pathlib.Path,
    *,
    dry_run: bool = False,
    older_than_days: float | None = None,
    keep_latest: int | None = None,
    max_total_mb: float | None = None,
    job_id: str | None = None,
    node_id: str | None = None,
    delete_all: bool = False,
    prune_missing: bool = False,
) -> dict[str, Any]:
    download_dir.mkdir(parents=True, exist_ok=True)
    manifest = _load_manifest(download_dir)
    entries: list[dict[str, Any]] = [
        entry for entry in manifest.get("entries", []) if isinstance(entry, dict)
    ]

    now = dt.datetime.now(dt.timezone.utc)
    # Refresh file sizes and filter missing entries if requested.
    existing_entries: list[dict[str, Any]] = []
    pruned_missing = 0
    for entry in entries:
        fp = pathlib.Path(str(entry.get("filePath", "")))
        if fp.is_file() and _is_within_dir(fp, download_dir):
            entry["sizeBytes"] = fp.stat().st_size
            existing_entries.append(entry)
        elif prune_missing:
            pruned_missing += 1
        else:
            existing_entries.append(entry)

    # Sort oldest -> newest by downloadedAt.
    def sort_key(entry: dict[str, Any]) -> dt.datetime:
        try:
            return _parse_iso(str(entry.get("downloadedAt", "")))
        except Exception:
            return dt.datetime.fromtimestamp(0, tz=dt.timezone.utc)

    ordered = sorted(existing_entries, key=sort_key)
    to_delete_ids: set[int] = set()

    if delete_all:
        to_delete_ids = set(range(len(ordered)))
    else:
        if job_id:
            for idx, entry in enumerate(ordered):
                if entry.get("jobId") == job_id:
                    to_delete_ids.add(idx)

        if node_id:
            for idx, entry in enumerate(ordered):
                if entry.get("nodeId") == node_id:
                    to_delete_ids.add(idx)

        if older_than_days is not None:
            cutoff = now - dt.timedelta(days=older_than_days)
            for idx, entry in enumerate(ordered):
                if sort_key(entry) <= cutoff:
                    to_delete_ids.add(idx)

        if keep_latest is not None:
            keep = max(0, keep_latest)
            survivors = [idx for idx in range(len(ordered)) if idx not in to_delete_ids]
            if len(survivors) > keep:
                for idx in survivors[: len(survivors) - keep]:
                    to_delete_ids.add(idx)

        if max_total_mb is not None:
            limit_bytes = int(max(0.0, max_total_mb) * 1024 * 1024)
            survivors = [idx for idx in range(len(ordered)) if idx not in to_delete_ids]
            total_bytes = sum(int(ordered[idx].get("sizeBytes", 0)) for idx in survivors)
            for idx in survivors:
                if total_bytes <= limit_bytes:
                    break
                to_delete_ids.add(idx)
                total_bytes -= int(ordered[idx].get("sizeBytes", 0))

    deleted_files: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    kept_entries: list[dict[str, Any]] = []
    freed_bytes = 0

    for idx, entry in enumerate(ordered):
        if idx not in to_delete_ids:
            kept_entries.append(entry)
            continue
        raw_path = str(entry.get("filePath", ""))
        fp = pathlib.Path(raw_path)
        if not _is_within_dir(fp, download_dir):
            skipped.append({"filePath": raw_path, "reason": "outside downloadDir or symlink"})
            kept_entries.append(entry)
            continue
        size = fp.stat().st_size if fp.is_file() else int(entry.get("sizeBytes", 0))
        if not dry_run:
            if fp.is_file():
                fp.unlink()
                parent = fp.parent
                if parent != download_dir and _is_within_dir(parent, download_dir):
                    try:
                        parent.rmdir()
                    except OSError:
                        pass
        else:
            kept_entries.append(entry)
        freed_bytes += size
        deleted_files.append(
            {
                "jobId": entry.get("jobId"),
                "nodeId": entry.get("nodeId"),
                "filePath": raw_path,
                "sizeBytes": size,
            }
        )

    if not dry_run and (deleted_files or pruned_missing):
        _save_json_atomic(_manifest_path(download_dir), {"version": 1, "entries": kept_entries})

    remaining_entries = kept_entries if not dry_run else [
        entry for idx, entry in enumerate(ordered) if idx not in to_delete_ids
    ]
    remaining_bytes = sum(int(entry.get("sizeBytes", 0)) for entry in remaining_entries)
    return {
        "ok": True,
        "dryRun": dry_run,
        "downloadDir": str(download_dir),
        "deletedCount": len(deleted_files),
        "prunedMissingCount": pruned_missing,
        "freedBytes": freed_bytes,
        "freedMb": round(freed_bytes / (1024 * 1024), 3),
        "remainingCount": len(remaining_entries),
        "remainingBytes": remaining_bytes,
        "remainingMb": round(remaining_bytes / (1024 * 1024), 3),
        "deletedFiles": deleted_files,
        "skipped": skipped,
    }


def cmd_config_init(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    cfg_path = pathlib.Path(settings["configPath"])
    existing = _load_config_file(cfg_path)
    if args.base_url:
        existing["baseUrl"] = args.base_url.strip().rstrip("/")
    if args.token:
        existing["token"] = args.token.strip()
    if args.download_dir:
        existing["downloadDir"] = str(pathlib.Path(args.download_dir).expanduser())
    if args.insecure is not None:
        existing["insecure"] = bool(args.insecure)
    if args.auto_cleanup_max_mb is not None:
        existing["autoCleanupMaxMb"] = args.auto_cleanup_max_mb
    if args.auto_cleanup_keep_latest is not None:
        existing["autoCleanupKeepLatest"] = args.auto_cleanup_keep_latest
    _save_json_atomic(cfg_path, existing)
    return {
        "ok": True,
        "configPath": str(cfg_path),
        "baseUrl": existing.get("baseUrl", ""),
        "tokenMasked": _mask_token(str(existing.get("token", ""))),
        "downloadDir": existing.get("downloadDir", str(DEFAULT_DOWNLOAD_DIR)),
        "insecure": bool(existing.get("insecure", False)),
        "autoCleanupMaxMb": existing.get("autoCleanupMaxMb"),
        "autoCleanupKeepLatest": existing.get("autoCleanupKeepLatest"),
    }


def cmd_config_show(_args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    return {
        "ok": True,
        "configPath": settings["configPath"],
        "baseUrl": settings["baseUrl"],
        "tokenConfigured": bool(settings["token"]),
        "tokenMasked": _mask_token(settings["token"]),
        "downloadDir": str(settings["downloadDir"]),
        "insecure": settings["insecure"],
        "autoCleanupMaxMb": settings["autoCleanupMaxMb"],
        "autoCleanupKeepLatest": settings["autoCleanupKeepLatest"],
    }


def cmd_capabilities(_args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    return _http_json(settings, "GET", "/v1/agent/capabilities")


def cmd_canvases(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    params: dict[str, str] = {}
    if args.query:
        params["query"] = args.query
    if args.include_folders:
        params["includeFolders"] = "true"
    qs = f"?{urllib.parse.urlencode(params)}" if params else ""
    return _http_json(settings, "GET", f"/v1/agent/canvases{qs}")


def cmd_create_canvas(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "name": args.name,
        "shared": bool(args.shared),
        "requestId": args.request_id or f"cli-canvas:{uuid.uuid4()}",
    }
    return _http_json(settings, "POST", "/v1/agent/canvases", json_body=payload)


def cmd_nodes(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    params: dict[str, str] = {}
    if args.kind:
        params["kind"] = args.kind
    if args.node_id:
        params["nodeId"] = _validate_node_id(args.node_id)
    if getattr(args, "include_versions", False):
        params["includeVersions"] = "true"
    qs = f"?{urllib.parse.urlencode(params)}" if params else ""
    cid = urllib.parse.quote(args.canvas_id, safe="")
    return _http_json(settings, "GET", f"/v1/agent/canvases/{cid}/nodes{qs}")


def cmd_node(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    node_id = _validate_node_id(args.node_id)
    nid = urllib.parse.quote(node_id, safe="")
    if args.canvas_id and args.canvas_id.strip():
        cid = urllib.parse.quote(args.canvas_id.strip(), safe="")
        return _http_json(settings, "GET", f"/v1/agent/canvases/{cid}/nodes/{nid}")
    return _http_json(settings, "GET", f"/v1/agent/nodes/{nid}")


def cmd_locate(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    node_id = _validate_node_id(args.node_id)
    nid = urllib.parse.quote(node_id, safe="")
    payload = {"openCanvas": not bool(args.no_open_canvas)}
    if args.canvas_id and args.canvas_id.strip():
        cid = urllib.parse.quote(args.canvas_id.strip(), safe="")
        return _http_json(
            settings,
            "POST",
            f"/v1/agent/canvases/{cid}/nodes/{nid}/locate",
            json_body=payload,
        )
    return _http_json(
        settings,
        "POST",
        f"/v1/agent/nodes/{nid}/locate",
        json_body=payload,
    )


def cmd_upload(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    file_path = pathlib.Path(args.file).expanduser()
    if not file_path.is_file():
        raise CliError(f"Upload file not found: {file_path}")
    canvas_id = args.canvas_id.strip() if args.canvas_id else ""
    anchor_node_id = (
        _validate_node_id(args.anchor_node_id, "--anchor-node-id")
        if args.anchor_node_id
        else None
    )
    if args.create_node and not canvas_id:
        if anchor_node_id:
            canvas_id = _resolve_canvas_id_for_node(settings, anchor_node_id)
        else:
            raise CliError("--create-node requires --canvas-id (or --anchor-node-id)")

    fields: list[tuple[str, str]] = []
    if canvas_id:
        fields.append(("canvasId", canvas_id))
    if args.create_node:
        fields.append(("createNode", "true"))
    if anchor_node_id:
        fields.append(("anchorNodeId", anchor_node_id))
    if args.x is not None:
        fields.append(("x", str(args.x)))
    if args.y is not None:
        fields.append(("y", str(args.y)))
    body, content_type = _build_multipart_body(fields, ("file", file_path))
    _, _, resp_bytes = _http_request(
        settings,
        "POST",
        "/v1/agent/assets",
        raw_body=body,
        extra_headers={"Content-Type": content_type},
        timeout=300.0,
    )
    return json.loads(resp_bytes.decode("utf-8"))


def cmd_replace_asset(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    file_path = pathlib.Path(args.file).expanduser()
    if not file_path.is_file():
        raise CliError(f"Replacement file not found: {file_path}")
    node_id = _validate_node_id(args.node_id)
    canvas_id = _resolve_or_require_canvas_id(settings, args.canvas_id, node_id)
    fields: list[tuple[str, str]] = []
    if args.title is not None:
        trimmed = args.title.strip()
        if trimmed:
            fields.append(("title", trimmed))
    body, content_type = _build_multipart_body(fields, ("file", file_path))
    cid = urllib.parse.quote(canvas_id, safe="")
    nid = urllib.parse.quote(node_id, safe="")
    _, _, resp_bytes = _http_request(
        settings,
        "PUT",
        f"/v1/agent/canvases/{cid}/nodes/{nid}/asset",
        raw_body=body,
        extra_headers={"Content-Type": content_type},
        timeout=300.0,
    )
    return json.loads(resp_bytes.decode("utf-8"))


def cmd_replace_node(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    node_id = _validate_node_id(args.node_id)
    target_node_id = _validate_node_id(args.target_node_id, "--target-node-id")
    canvas_id = _resolve_or_require_canvas_id(settings, args.canvas_id, node_id)
    cid = urllib.parse.quote(canvas_id, safe="")
    nid = urllib.parse.quote(node_id, safe="")
    payload: dict[str, Any] = {
        "targetNodeId": target_node_id,
        "deleteOld": bool(args.delete_old),
        "preservePosition": bool(args.preserve_position),
        "force": bool(args.force),
    }
    return _http_json(
        settings,
        "POST",
        f"/v1/agent/canvases/{cid}/nodes/{nid}/replace",
        json_body=payload,
    )


def cmd_delete_node(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    node_id = _validate_node_id(args.node_id)
    canvas_id = _resolve_or_require_canvas_id(settings, args.canvas_id, node_id)
    cid = urllib.parse.quote(canvas_id, safe="")
    nid = urllib.parse.quote(node_id, safe="")
    qs = "?force=true" if args.force else ""
    return _http_json(settings, "DELETE", f"/v1/agent/canvases/{cid}/nodes/{nid}{qs}")


def cmd_update_node(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    node_id = _validate_node_id(args.node_id)
    payload: dict[str, Any] = {}
    if args.title is not None:
        trimmed = args.title.strip()
        if trimmed:
            payload["title"] = trimmed
    if args.x is not None:
        payload["x"] = args.x
    if args.y is not None:
        payload["y"] = args.y
    if args.active_version is not None:
        trimmed = args.active_version.strip()
        if not trimmed:
            raise CliError("--active-version cannot be empty.")
        payload["activePromptVersion"] = trimmed
    if args.clear_best_version and args.best_version is not None:
        raise CliError("Specify only one of --best-version or --clear-best-version.")
    if args.clear_best_version:
        payload["clearBestPromptVersion"] = True
    elif args.best_version is not None:
        trimmed = args.best_version.strip()
        if not trimmed:
            raise CliError("--best-version cannot be empty (use --clear-best-version to clear).")
        payload["bestPromptVersion"] = trimmed
    if args.no_sync_duration:
        payload["syncDownstreamDuration"] = False
    if args.duration is not None:
        payload["durationSeconds"] = args.duration
    if args.aspect_ratio is not None:
        trimmed = args.aspect_ratio.strip()
        if not trimmed:
            raise CliError("--aspect-ratio cannot be empty.")
        payload["aspectRatio"] = trimmed
    if args.seed_mode:
        payload["seedMode"] = args.seed_mode
    if args.seed is not None:
        payload["seed"] = args.seed.strip()
    if getattr(args, "sampler", None) is not None:
        trimmed = args.sampler.strip()
        if not trimmed:
            raise CliError("--sampler cannot be empty.")
        payload["samplerName"] = trimmed
    if getattr(args, "scheduler", None) is not None:
        trimmed = args.scheduler.strip()
        if not trimmed:
            raise CliError("--scheduler cannot be empty.")
        payload["scheduler"] = trimmed
    if not payload or set(payload.keys()) == {"syncDownstreamDuration"}:
        raise CliError(
            "Specify at least one field to update: --title, --x, --y, --active-version, "
            "--best-version, --clear-best-version, --duration, --aspect-ratio, "
            "--seed-mode, --seed, --sampler, or --scheduler."
        )
    canvas_id = _resolve_or_require_canvas_id(settings, args.canvas_id, node_id)
    cid = urllib.parse.quote(canvas_id, safe="")
    nid = urllib.parse.quote(node_id, safe="")
    return _http_json(
        settings,
        "PATCH",
        f"/v1/agent/canvases/{cid}/nodes/{nid}",
        json_body=payload,
    )


def cmd_connect(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    source = _validate_node_id(args.source, "--source")
    target = _validate_node_id(args.target, "--target")
    canvas_id = _resolve_or_require_canvas_id(settings, args.canvas_id, source, "--source")
    cid = urllib.parse.quote(canvas_id, safe="")
    payload: dict[str, Any] = {
        "sourceNodeId": source,
        "targetNodeId": target,
        "kind": args.kind or "input",
    }
    return _http_json(settings, "POST", f"/v1/agent/canvases/{cid}/edges", json_body=payload)


def cmd_disconnect(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    cid = urllib.parse.quote(args.canvas_id, safe="")
    eid = urllib.parse.quote(args.edge_id, safe="")
    return _http_json(settings, "DELETE", f"/v1/agent/canvases/{cid}/edges/{eid}")


def cmd_set_inputs(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    node_id = _validate_node_id(args.node_id)
    input_ids = [_validate_node_id(item, "--input") for item in (args.input or [])]
    if not input_ids and not args.clear:
        raise CliError("Pass one or more --input <nodeId> flags, or --clear to empty media inputs.")
    canvas_id = _resolve_or_require_canvas_id(settings, args.canvas_id, node_id)
    cid = urllib.parse.quote(canvas_id, safe="")
    nid = urllib.parse.quote(node_id, safe="")
    payload = {
        "inputNodeIds": input_ids,
        "preserveTextInputs": not bool(args.no_preserve_text),
    }
    return _http_json(
        settings,
        "PUT",
        f"/v1/agent/canvases/{cid}/nodes/{nid}/inputs",
        json_body=payload,
    )


EXTERNAL_CHANNELS = ("jimeng-cn", "dreamina-jp", "libtv", "lovart")
ALL_CHANNELS = ("local", "colab", *EXTERNAL_CHANNELS)


def _fetch_local_presets(settings: dict[str, Any]) -> tuple[str | None, list[dict[str, Any]]]:
    try:
        caps = _http_json(settings, "GET", "/v1/agent/capabilities")
    except Exception:
        return None, []
    local_presets = (caps.get("presets") or {}).get("local") or {}
    items = [item for item in (local_presets.get("items") or []) if isinstance(item, dict)]
    default_id = local_presets.get("defaultPresetId")
    default_name = None
    for item in items:
        if item.get("isDefault"):
            default_name = item.get("name") or item.get("id")
            break
    if not default_name and default_id:
        for item in items:
            if item.get("id") == default_id:
                default_name = item.get("name") or item.get("id")
                break
    return default_name, items


def _find_preset_item(items: list[dict[str, Any]], preset_ref: str | None) -> dict[str, Any] | None:
    if not preset_ref:
        return None
    for item in items:
        if preset_ref in (item.get("name"), item.get("id")):
            return item
    return None


def _inspect_mp4_comfy_meta(
    dest_path: pathlib.Path,
    expected_preset: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    if dest_path.suffix.lower() not in {".mp4", ".mov", ".webm", ".mkv"}:
        return None
    if not shutil.which("ffprobe"):
        return None
    try:
        proc = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "stream=codec_type,width,height",
                "-show_entries",
                "format=duration",
                "-show_entries",
                "format_tags",
                "-of",
                "json",
                str(dest_path),
            ],
            capture_output=True,
            text=True,
            timeout=15,
        )
        if proc.returncode != 0:
            return None
        probe = json.loads(proc.stdout)
    except Exception:
        return None

    width = None
    height = None
    for st in probe.get("streams") or []:
        if st.get("codec_type") == "video":
            width = st.get("width")
            height = st.get("height")
            break
    fmt = probe.get("format") or {}
    duration = None
    try:
        if fmt.get("duration") is not None:
            duration = round(float(fmt["duration"]), 3)
    except (TypeError, ValueError):
        pass

    eff_mp = None
    eff_steps = None
    eff_unet = None
    prompt_raw = (fmt.get("tags") or {}).get("prompt")
    if isinstance(prompt_raw, str) and prompt_raw.strip():
        try:
            prompt_graph = json.loads(prompt_raw)
            if isinstance(prompt_graph, dict):
                def _sort_key(nid: str) -> tuple[int, str]:
                    return (int(nid), nid) if nid.isdigit() else (9999999, nid)

                ordered_nodes = [prompt_graph[k] for k in sorted(prompt_graph.keys(), key=_sort_key) if isinstance(prompt_graph[k], dict)]
                for node in ordered_nodes:
                    ctype = node.get("class_type", "")
                    inputs = node.get("inputs") or {}
                    if eff_mp is None and ctype == "ResolutionSelector" and "megapixels" in inputs:
                        eff_mp = inputs.get("megapixels")
                    elif eff_unet is None and ctype == "UNETLoader" and inputs.get("unet_name"):
                        eff_unet = inputs.get("unet_name")
                    elif eff_steps is None and ctype == "BasicScheduler" and inputs.get("denoise") == 1.0:
                        eff_steps = inputs.get("steps")
        except Exception:
            pass

    result: dict[str, Any] = {
        "width": width,
        "height": height,
        "durationSeconds": duration,
        "effectiveMegapixels": eff_mp,
        "effectiveSteps": eff_steps,
        "effectiveUnet": eff_unet,
    }

    if expected_preset:
        summary = expected_preset.get("summary") or {}
        exp_mp = summary.get("primaryResolutionMegapixels")
        exp_steps = summary.get("primaryVideoSteps")
        exp_unet = summary.get("diffusionModelName")
        warnings: list[str] = []
        if exp_mp is not None and eff_mp is not None and float(eff_mp) != float(exp_mp):
            warnings.append(f"ResolutionSelector megapixels={eff_mp} != expected {exp_mp} (for preset '{expected_preset.get('name')}')")
        if exp_steps is not None and eff_steps is not None and int(eff_steps) != int(exp_steps):
            warnings.append(f"Primary steps={eff_steps} != expected {exp_steps} (for preset '{expected_preset.get('name')}')")
        if exp_unet and eff_unet:
            exp_base = exp_unet.replace("\\", "/").split("/")[-1].lower()
            eff_base = str(eff_unet).replace("\\", "/").split("/")[-1].lower()
            if exp_base != eff_base:
                warnings.append(f"UNETLoader='{eff_unet}' != expected '{exp_unet}'")
        result["expectedMegapixels"] = exp_mp
        result["expectedSteps"] = exp_steps
        result["expectedUnet"] = exp_unet
        result["presetMatched"] = len(warnings) == 0
        if warnings:
            result["warnings"] = warnings
    return result


def cmd_submit(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    if args.canvas_id and args.new_canvas:
        raise CliError("Specify only one of --canvas-id or --new-canvas.")

    source_node_id = (
        _validate_node_id(args.source_node_id, "--source-node-id")
        if args.source_node_id
        else None
    )
    canvas_id = args.canvas_id.strip() if args.canvas_id else ""
    if not canvas_id and not args.new_canvas:
        if source_node_id:
            canvas_id = _resolve_canvas_id_for_node(settings, source_node_id)
        else:
            raise CliError("Specify --canvas-id, --new-canvas, or --source-node-id.")

    is_external = args.channel in EXTERNAL_CHANNELS
    payload: dict[str, Any] = {
        "requestId": args.request_id or f"cli-job:{uuid.uuid4()}",
        "kind": "external-video" if is_external else "h3-video",
        "channel": args.channel,
    }
    if canvas_id:
        payload["canvasId"] = canvas_id
    else:
        payload["createCanvas"] = {
            "name": args.new_canvas,
            "shared": bool(args.new_canvas_shared),
        }

    if source_node_id:
        payload["mode"] = "node"
        payload["sourceNodeId"] = source_node_id
    else:
        payload["mode"] = "standalone"

    if args.prompt_file:
        payload["prompt"] = _read_utf8_file(args.prompt_file)
    elif args.prompt:
        payload["prompt"] = args.prompt

    if args.info_file:
        payload["information"] = _read_utf8_file(args.info_file)
    elif args.info:
        payload["information"] = args.info

    if args.title:
        payload["title"] = args.title
    if getattr(args, "prompt_version", None) is not None:
        pv = args.prompt_version.strip()
        if not pv:
            raise CliError("--prompt-version cannot be empty.")
        if not source_node_id:
            raise CliError("--prompt-version requires --source-node-id.")
        payload["promptVersion"] = pv
    if args.prompt_version_action:
        payload["promptVersionAction"] = args.prompt_version_action
    if args.no_prompt_node:
        payload["createPromptNode"] = False
    if args.preset:
        payload["preset"] = args.preset
    elif not is_external and args.channel == "local" and not getattr(args, "keep_node_preset", False):
        default_preset, _ = _fetch_local_presets(settings)
        if default_preset:
            payload["preset"] = default_preset
    if args.workflow_module_id:
        payload["workflowModuleId"] = args.workflow_module_id
    if args.duration is not None:
        payload["durationSeconds"] = args.duration
    if args.aspect_ratio:
        payload["aspectRatio"] = args.aspect_ratio
    if args.seed_mode:
        payload["seedMode"] = args.seed_mode
    if args.seed:
        payload["seed"] = args.seed
    if args.ref_image_size:
        payload["refImageSize"] = args.ref_image_size
    if getattr(args, "sampler", None) is not None:
        trimmed = args.sampler.strip()
        if not trimmed:
            raise CliError("--sampler cannot be empty.")
        if args.channel == "colab":
            payload["colabSampler"] = trimmed
        else:
            payload["samplerName"] = trimmed
    elif args.colab_sampler:
        payload["colabSampler"] = args.colab_sampler
    if getattr(args, "scheduler", None) is not None:
        trimmed = args.scheduler.strip()
        if not trimmed:
            raise CliError("--scheduler cannot be empty.")
        if args.channel == "colab":
            payload["colabScheduler"] = trimmed
        else:
            payload["scheduler"] = trimmed
    if args.secondary_sampling:
        payload["secondarySamplingEnabled"] = True
    if args.model:
        payload["modelId"] = args.model
    if args.resolution:
        payload["resolution"] = args.resolution
    if args.provider_mode:
        payload["externalMode"] = args.provider_mode
    if args.sound is not None:
        payload["enableSound"] = bool(args.sound)
    if args.image:
        payload["images"] = [_parse_image_spec(item) for item in args.image]
    if args.audio:
        payload["audios"] = [_parse_media_spec(item, "audio") for item in args.audio]
    if args.video:
        payload["videos"] = [_parse_media_spec(item, "video") for item in args.video]

    return _http_json(settings, "POST", "/v1/agent/jobs", json_body=payload)


def cmd_status(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    jid = urllib.parse.quote(args.job_id, safe="")
    return _http_json(settings, "GET", f"/v1/agent/jobs/{jid}")


def cmd_wait(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    jid = urllib.parse.quote(args.job_id, safe="")
    deadline = time.monotonic() + max(1.0, float(args.timeout))
    poll = max(0.2, float(args.poll))
    last: dict[str, Any] = {}
    while True:
        last = _http_json(settings, "GET", f"/v1/agent/jobs/{jid}")
        job = last.get("job", {}) if isinstance(last.get("job"), dict) else {}
        status = job.get("status")
        if status in {"succeeded", "failed", "cancelled"}:
            return last
        if time.monotonic() >= deadline:
            raise CliError(
                f"Timed out waiting for {args.job_id}; do NOT resubmit, poll with `status` or `wait`.",
                code=2,
                payload={"ok": False, "timedOut": True, "job": job},
            )
        time.sleep(poll)


def _node_download_filename(node: dict[str, Any]) -> str:
    kind = str(node.get("kind") or "").strip()
    asset_path = str(node.get("assetPath") or "").strip()
    asset_base = asset_path.replace("\\", "/").rsplit("/", 1)[-1].strip() if asset_path else ""
    fallback_ext = {
        "image": ".png",
        "generated-image": ".png",
        "audio": ".mp3",
        "generated-audio": ".mp3",
    }.get(kind, ".mp4")
    if "." in asset_base:
        fallback_ext = f".{asset_base.rsplit('.', 1)[-1]}"
    raw_name = str(node.get("originalName") or "").replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not raw_name:
        raw_name = asset_base
    if not raw_name:
        title = str(node.get("title") or "").strip() or "asset"
        raw_name = title if "." in title else f"{title}{fallback_ext}"
    return _sanitize_local_filename(raw_name, f"asset{fallback_ext}")


def _auto_cleanup_if_configured(
    args: argparse.Namespace,
    settings: dict[str, Any],
    download_dir: pathlib.Path,
) -> dict[str, Any] | None:
    max_mb = (
        args.auto_cleanup_mb
        if args.auto_cleanup_mb is not None
        else settings.get("autoCleanupMaxMb")
    )
    keep_latest = (
        args.auto_cleanup_keep
        if args.auto_cleanup_keep is not None
        else settings.get("autoCleanupKeepLatest")
    )
    if max_mb is None and keep_latest is None:
        return None
    return _run_cleanup(
        download_dir,
        dry_run=False,
        keep_latest=keep_latest,
        max_total_mb=max_mb,
        prune_missing=True,
    )


def _download_by_node_id(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    node_id = _validate_node_id(args.node_id)
    caps = _http_json(settings, "GET", "/v1/agent/capabilities")
    features = caps.get("features")
    if isinstance(features, dict) and not features.get("nodeDownload"):
        raise CliError(
            "Server does not advertise features.nodeDownload=true; "
            "please upgrade SuCanvas Web before running `download --node-id`."
        )

    nid = urllib.parse.quote(node_id, safe="")
    req_canvas_id = args.canvas_id.strip() if getattr(args, "canvas_id", None) else ""
    if req_canvas_id:
        cid = urllib.parse.quote(req_canvas_id, safe="")
        lookup_path = f"/v1/agent/canvases/{cid}/nodes/{nid}"
        asset_route = f"/v1/agent/canvases/{cid}/nodes/{nid}/asset"
    else:
        lookup_path = f"/v1/agent/nodes/{nid}"
        asset_route = f"/v1/agent/nodes/{nid}/asset"

    info = _http_json(settings, "GET", lookup_path)
    node = info.get("node") if isinstance(info.get("node"), dict) else {}
    canvas_id = info.get("canvasId") or node.get("canvasId") or (info.get("canvas") or {}).get("id")
    kind = str(node.get("kind") or "").strip()
    if kind not in DOWNLOADABLE_MEDIA_KINDS:
        raise CliError(f"Node {node_id} (kind: {kind or 'unknown'}) does not carry a downloadable media asset.")
    if node.get("generationPlaceholder"):
        raise CliError(f"Node {node_id} is a generation placeholder and is not ready for download.")
    node_status = str(node.get("status") or "").strip().lower()
    if node_status in {"queued", "running", "pending", "failed", "cancelled"}:
        raise CliError(f"Node {node_id} asset is not ready (status: {node.get('status')}).")

    if not req_canvas_id:
        advertised = node.get("downloadUrl")
        if isinstance(advertised, str) and advertised.startswith("/v1/agent/"):
            asset_route = advertised

    download_dir = pathlib.Path(args.out_dir).expanduser() if args.out_dir else settings["downloadDir"]
    download_dir.mkdir(parents=True, exist_ok=True)
    manifest = _load_manifest(download_dir)
    entries: list[dict[str, Any]] = [
        e for e in manifest.get("entries", []) if isinstance(e, dict)
    ]

    safe_node_id = _sanitize_local_filename(node_id.replace(":", "_"), "node")
    node_dir = safe_node_id if safe_node_id.startswith("node_") else f"node_{safe_node_id}"
    safe_name = _node_download_filename(node)
    dest_path = download_dir / node_dir / safe_name

    size_bytes, _ = _stream_download(settings, asset_route, dest_path)
    verification = _inspect_mp4_comfy_meta(dest_path)
    record: dict[str, Any] = {
        "nodeId": node_id,
        "canvasId": canvas_id,
        "sourceGeneratorId": node.get("sourceGeneratorId"),
        "kind": kind,
        "filePath": str(dest_path),
        "filename": safe_name,
        "sizeBytes": size_bytes,
        "downloadedAt": _utc_now_iso(),
    }
    if verification is not None:
        record["verification"] = verification

    entries = [e for e in entries if str(e.get("filePath", "")) != str(dest_path)]
    entries.append(record)
    _save_json_atomic(_manifest_path(download_dir), {"version": 1, "entries": entries})

    cleanup_result = _auto_cleanup_if_configured(args, settings, download_dir)
    return {
        "ok": True,
        "nodeId": node_id,
        "canvasId": canvas_id,
        "downloadDir": str(download_dir),
        "downloaded": [record],
        "cleanup": cleanup_result,
    }


def cmd_download(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    if getattr(args, "node_id", None):
        return _download_by_node_id(args, settings)
    if not args.job_id:
        raise CliError("Specify --job-id or --node-id.")

    jid = urllib.parse.quote(args.job_id, safe="")
    info = _http_json(settings, "GET", f"/v1/agent/jobs/{jid}")
    job = info.get("job", {}) if isinstance(info.get("job"), dict) else {}
    if job.get("status") != "succeeded":
        raise CliError(f"Job {args.job_id} is not succeeded (current status: {job.get('status')}).")
    outputs = job.get("outputs") or []
    if not outputs:
        raise CliError(f"Job {args.job_id} has no downloadable outputs.")

    download_dir = pathlib.Path(args.out_dir).expanduser() if args.out_dir else settings["downloadDir"]
    download_dir.mkdir(parents=True, exist_ok=True)
    manifest = _load_manifest(download_dir)
    entries: list[dict[str, Any]] = [
        e for e in manifest.get("entries", []) if isinstance(e, dict)
    ]

    if str(args.index).lower() == "all":
        indices = list(range(len(outputs)))
    else:
        idx = int(args.index)
        if idx < 0 or idx >= len(outputs):
            raise CliError(f"Output index {idx} out of range (0..{len(outputs) - 1}).")
        indices = [idx]

    safe_job_dir = _sanitize_local_filename(args.job_id.replace(":", "_"), "job")
    expected_preset = None
    if job.get("channel", "local") == "local" and job.get("presetName"):
        _, local_items = _fetch_local_presets(settings)
        expected_preset = _find_preset_item(local_items, job.get("presetName"))

    downloaded: list[dict[str, Any]] = []
    verification_warnings: list[str] = []
    for idx in indices:
        out_meta = outputs[idx]
        raw_name = str(out_meta.get("filename") or f"output_{idx}.mp4")
        safe_name = _sanitize_local_filename(raw_name, f"output_{idx}.mp4")
        dest_path = download_dir / safe_job_dir / f"{idx}_{safe_name}"
        size_bytes, _ = _stream_download(
            settings,
            f"/v1/agent/jobs/{jid}/outputs/{idx}",
            dest_path,
        )
        verification = _inspect_mp4_comfy_meta(dest_path, expected_preset=expected_preset)
        if verification and verification.get("warnings"):
            verification_warnings.extend(verification["warnings"])
        record: dict[str, Any] = {
            "jobId": job.get("jobId", args.job_id),
            "canvasId": job.get("canvasId"),
            "presetName": job.get("presetName"),
            "outputIndex": idx,
            "filePath": str(dest_path),
            "filename": safe_name,
            "sizeBytes": size_bytes,
            "downloadedAt": _utc_now_iso(),
        }
        if verification is not None:
            record["verification"] = verification
        entries = [
            e
            for e in entries
            if str(e.get("filePath", "")) != str(dest_path)
        ]
        entries.append(record)
        downloaded.append(record)

    _save_json_atomic(_manifest_path(download_dir), {"version": 1, "entries": entries})

    cleanup_result = _auto_cleanup_if_configured(args, settings, download_dir)

    out_payload: dict[str, Any] = {
        "ok": True,
        "jobId": job.get("jobId", args.job_id),
        "downloadDir": str(download_dir),
        "downloaded": downloaded,
        "cleanup": cleanup_result,
    }
    if verification_warnings:
        out_payload["warnings"] = verification_warnings
    return out_payload


def cmd_cancel(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    jid = urllib.parse.quote(args.job_id, safe="")
    return _http_json(settings, "POST", f"/v1/agent/jobs/{jid}/cancel", json_body={})


def cmd_cleanup(args: argparse.Namespace, settings: dict[str, Any]) -> dict[str, Any]:
    download_dir = pathlib.Path(args.out_dir).expanduser() if args.out_dir else settings["downloadDir"]
    if (
        not args.all
        and args.job_id is None
        and args.node_id is None
        and args.older_than_days is None
        and args.keep_latest is None
        and args.max_total_mb is None
        and not args.prune_missing
    ):
        raise CliError(
            "Specify at least one cleanup policy: --older-than-days, --keep-latest, "
            "--max-total-mb, --job-id, --node-id, --all, or --prune-missing."
        )
    return _run_cleanup(
        download_dir,
        dry_run=bool(args.dry_run),
        older_than_days=args.older_than_days,
        keep_latest=args.keep_latest,
        max_total_mb=args.max_total_mb,
        job_id=args.job_id,
        node_id=args.node_id,
        delete_all=bool(args.all),
        prune_missing=bool(args.prune_missing),
    )


def build_parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--config", help="Path to config.json override")
    common.add_argument("--base-url", help="SuCanvas Web base URL (e.g. https://canvas.example.com)")
    common.add_argument("--token", help="Bearer token from web-integration-token")
    common.add_argument("--download-dir", help="Local video cache directory override")
    common.add_argument("--insecure", action="store_true", help="Skip TLS certificate verification")

    parser = argparse.ArgumentParser(
        prog="sucanvas.py",
        description="Cross-agent CLI for SuCanvas Web (/v1/agent/*): canvases, assets, H3/external video & future image workflows.",
        parents=[common],
    )
    sub = parser.add_subparsers(dest="command", required=True)

    cfg = sub.add_parser("config", help="Manage local CLI config", parents=[common])
    cfg_sub = cfg.add_subparsers(dest="config_action", required=True)
    cfg_init = cfg_sub.add_parser("init", help="Save CLI configuration", parents=[common])
    cfg_init.add_argument("--auto-cleanup-max-mb", type=float, help="Default local cache size cap (MB)")
    cfg_init.add_argument("--auto-cleanup-keep-latest", type=int, help="Default latest videos to keep")
    cfg_init.set_defaults(func=cmd_config_init)
    cfg_show = cfg_sub.add_parser("show", help="Show active config (token masked)", parents=[common])
    cfg_show.set_defaults(func=cmd_config_show)

    p_cap = sub.add_parser("capabilities", help="Discover channels, workflows, and presets", parents=[common])
    p_cap.set_defaults(func=cmd_capabilities)

    p_canvases = sub.add_parser("canvases", help="List canvases", parents=[common])
    p_canvases.add_argument("--query", help="Filter by canvas name or id")
    p_canvases.add_argument("--include-folders", action="store_true", help="Include folder subcanvases")
    p_canvases.set_defaults(func=cmd_canvases)

    p_create_canvas = sub.add_parser("create-canvas", help="Create a new canvas", parents=[common])
    p_create_canvas.add_argument("--name", required=True, help="Canvas name")
    p_create_canvas.add_argument("--shared", action="store_true", help="Mark canvas shared")
    p_create_canvas.add_argument("--request-id", help="Idempotent request ID")
    p_create_canvas.set_defaults(func=cmd_create_canvas)

    p_nodes = sub.add_parser("nodes", help="Inspect nodes in a canvas", parents=[common])
    p_nodes.add_argument("--canvas-id", required=True, help="Target canvas ID")
    p_nodes.add_argument("--kind", help="Optional node kind filter (text, video-generation, image, ...)")
    p_nodes.add_argument("--node-id", help="Optional exact node ID filter")
    p_nodes.add_argument(
        "--include-versions",
        action="store_true",
        help="Include full promptVersions history on text nodes",
    )
    p_nodes.set_defaults(func=cmd_nodes)

    p_node = sub.add_parser("node", help="Inspect a single node by ID (auto-resolves canvas)", parents=[common])
    p_node.add_argument("--node-id", required=True, help="Target node ID")
    p_node.add_argument("--canvas-id", help="Optional canvas ID to verify membership")
    p_node.set_defaults(func=cmd_node)

    p_locate = sub.add_parser(
        "locate",
        help="Search and focus/highlight a node by ID in the open SuCanvas UI via SSE",
        parents=[common],
    )
    p_locate.add_argument("--node-id", required=True, help="Full or partial node ID to locate")
    p_locate.add_argument("--canvas-id", help="Optional canvas ID to restrict lookup")
    p_locate.add_argument(
        "--no-open-canvas",
        action="store_true",
        help="Only focus if the target canvas (or its parent) is already open; avoid switching from another canvas",
    )
    p_locate.set_defaults(func=cmd_locate)

    p_upload = sub.add_parser("upload", help="Upload reference image/audio/video asset", parents=[common])
    p_upload.add_argument("--file", required=True, help="Local asset file path")
    p_upload.add_argument("--canvas-id", help="Canvas ID (auto-resolved from --anchor-node-id when omitted)")
    p_upload.add_argument("--create-node", action="store_true", help="Also create a canvas node")
    p_upload.add_argument(
        "--anchor-node-id",
        help="Optional existing text or video-generation node ID to top-align this media node beside",
    )
    p_upload.add_argument("--x", type=float, help="Optional node X coordinate")
    p_upload.add_argument("--y", type=float, help="Optional node Y coordinate")
    p_upload.set_defaults(func=cmd_upload)

    p_rep_asset = sub.add_parser(
        "replace-asset",
        help="Replace an existing media node's underlying file in place without changing node ID or edges",
        parents=[common],
    )
    p_rep_asset.add_argument("--canvas-id", help="Optional target canvas ID (auto-resolved from --node-id when omitted)")
    p_rep_asset.add_argument("--node-id", required=True, help="Existing media node ID (image/audio/video)")
    p_rep_asset.add_argument("--file", required=True, help="New local asset file path")
    p_rep_asset.add_argument("--title", help="Optional updated node title")
    p_rep_asset.set_defaults(func=cmd_replace_asset)

    p_rep_node = sub.add_parser(
        "replace-node",
        help="Atomically rebind outgoing edges from an old node to a target node",
        parents=[common],
    )
    p_rep_node.add_argument("--canvas-id", help="Optional target canvas ID (auto-resolved from --node-id when omitted)")
    p_rep_node.add_argument("--node-id", required=True, help="Old node ID to replace")
    p_rep_node.add_argument("--target-node-id", required=True, help="Replacement target node ID")
    p_rep_node.add_argument("--delete-old", action="store_true", help="Delete the old node after rebinding")
    p_rep_node.add_argument(
        "--preserve-position",
        action="store_true",
        help="Move targetNodeId to the old node's (x, y) coordinates",
    )
    p_rep_node.add_argument(
        "--force",
        action="store_true",
        help="Delete old node even if referenced by queued/running jobs",
    )
    p_rep_node.set_defaults(func=cmd_replace_node)

    p_del_node = sub.add_parser("delete-node", help="Delete a canvas node and its incident edges", parents=[common])
    p_del_node.add_argument("--canvas-id", help="Optional target canvas ID (auto-resolved from --node-id when omitted)")
    p_del_node.add_argument("--node-id", required=True, help="Node ID to delete")
    p_del_node.add_argument("--force", action="store_true", help="Force deletion even if referenced by active jobs")
    p_del_node.set_defaults(func=cmd_delete_node)

    p_upd_node = sub.add_parser(
        "update-node",
        help="Update a node's title, coordinates, prompt version selection/star, or generator parameters without generating",
        parents=[common],
    )
    p_upd_node.add_argument("--canvas-id", help="Optional target canvas ID (auto-resolved from --node-id when omitted)")
    p_upd_node.add_argument("--node-id", required=True, help="Target node ID")
    p_upd_node.add_argument("--title", help="Updated node title")
    p_upd_node.add_argument("--x", type=float, help="Updated X coordinate")
    p_upd_node.add_argument("--y", type=float, help="Updated Y coordinate")
    p_upd_node.add_argument(
        "--active-version",
        help="For text nodes: switch active prompt version (e.g. v7, 7, or version ID) without generating",
    )
    best_group = p_upd_node.add_mutually_exclusive_group()
    best_group.add_argument(
        "--best-version",
        help="For text nodes: mark a prompt version as best/starred (e.g. v7 or version ID)",
    )
    best_group.add_argument(
        "--clear-best-version",
        action="store_true",
        help="For text nodes: clear the best/starred prompt version",
    )
    p_upd_node.add_argument(
        "--no-sync-duration",
        action="store_true",
        help="When switching --active-version or setting --duration on a text node, do not auto-sync downstream generator duration",
    )
    p_upd_node.add_argument(
        "--duration",
        type=float,
        help="Duration seconds (on text node active version or video-generation node)",
    )
    p_upd_node.add_argument(
        "--aspect-ratio",
        help="For video-generation nodes: aspect ratio (16:9, 9:16, 4:3, 3:4, 3:2, 2:3, 1:1, or 21:9 on external channels)",
    )
    p_upd_node.add_argument(
        "--seed-mode",
        choices=["random", "fixed"],
        help="For video-generation nodes: seed mode",
    )
    p_upd_node.add_argument("--seed", help="For video-generation nodes: fixed seed value")
    p_upd_node.add_argument("--sampler", help="For local/Colab H3 video-generation nodes: KSamplerSelect choice")
    p_upd_node.add_argument("--scheduler", help="For local/Colab H3 video-generation nodes: BasicScheduler choice")
    p_upd_node.set_defaults(func=cmd_update_node)

    p_connect = sub.add_parser("connect", help="Create an edge between two nodes in a canvas", parents=[common])
    p_connect.add_argument("--canvas-id", help="Optional target canvas ID (auto-resolved from --source when omitted)")
    p_connect.add_argument("--source", required=True, help="Source node ID")
    p_connect.add_argument("--target", required=True, help="Target node ID")
    p_connect.add_argument("--kind", default="input", help="Edge kind (default: input)")
    p_connect.set_defaults(func=cmd_connect)

    p_disconnect = sub.add_parser("disconnect", help="Delete an edge from a canvas", parents=[common])
    p_disconnect.add_argument("--canvas-id", required=True, help="Target canvas ID")
    p_disconnect.add_argument("--edge-id", required=True, help="Edge ID to remove")
    p_disconnect.set_defaults(func=cmd_disconnect)

    p_set_inputs = sub.add_parser(
        "set-inputs",
        help="Replace a generation node's ordered media inputs in exact slot order",
        parents=[common],
    )
    p_set_inputs.add_argument("--canvas-id", help="Optional target canvas ID (auto-resolved from --node-id when omitted)")
    p_set_inputs.add_argument("--node-id", required=True, help="Target generation node ID")
    p_set_inputs.add_argument("--input", action="append", help="Input source node ID (repeatable, order preserved)")
    p_set_inputs.add_argument("--clear", action="store_true", help="Clear all media inputs when no --input is passed")
    p_set_inputs.add_argument(
        "--no-preserve-text",
        action="store_true",
        help="Also replace existing text input edges instead of preserving them",
    )
    p_set_inputs.set_defaults(func=cmd_set_inputs)

    p_submit = sub.add_parser("submit", help="Submit async generation job", parents=[common])
    p_submit.add_argument("--canvas-id", help="Existing target canvas ID")
    p_submit.add_argument("--new-canvas", help="Create a new canvas with this name before submitting")
    p_submit.add_argument("--new-canvas-shared", action="store_true", help="Make the newly created canvas shared")
    p_submit.add_argument("--source-node-id", help="Existing text or video-generation node ID (mode=node)")
    p_submit.add_argument("--prompt-file", help="Path to UTF-8 text file containing the prompt")
    p_submit.add_argument("--prompt", help="Inline prompt text (prefer --prompt-file for long/UTF-8 prompts)")
    p_submit.add_argument("--info-file", help="Path to UTF-8 Chinese information/explanation file")
    p_submit.add_argument("--info", help="Inline information text")
    p_submit.add_argument("--title", help="Optional prompt node title")
    p_submit.add_argument(
        "--prompt-version",
        help="When using --source-node-id: select/roll back to an earlier prompt version (e.g. v7, 7, or version ID) and generate from it",
    )
    p_submit.add_argument(
        "--prompt-version-action",
        choices=["append", "overwrite", "none"],
        help="When iterating via --source-node-id with new prompt/info: append (default, adds v2/v3), overwrite, or none",
    )
    p_submit.add_argument("--no-prompt-node", action="store_true", help="Do not create a prompt node in standalone mode")
    p_submit.add_argument("--preset", help="Preset name or ID for local/colab H3 (discover via `capabilities`)")
    p_submit.add_argument(
        "--keep-node-preset",
        action="store_true",
        help="When iterating on --source-node-id without --preset, omit preset in payload instead of resolving the server default local preset",
    )
    p_submit.add_argument(
        "--channel",
        default="local",
        choices=list(ALL_CHANNELS),
        help="Execution channel: local, colab, jimeng-cn, dreamina-jp, libtv, or lovart",
    )
    p_submit.add_argument("--workflow-module-id", help="Explicit local workflow module ID")
    p_submit.add_argument(
        "--model",
        help="External platform model ID/label (e.g. seedance_2.5, seedance_2.0_vip, Seedance 2.5, generate_video_seedance_v2_5)",
    )
    p_submit.add_argument(
        "--resolution",
        help="External platform resolution (e.g. 480p, 720p, 1080p, 4k, auto)",
    )
    p_submit.add_argument(
        "--provider-mode",
        help="External platform generation mode (e.g. auto, t2v, first_last_frame, m2v, text2video, image2video, mixed2video)",
    )
    sound_group = p_submit.add_mutually_exclusive_group()
    sound_group.add_argument(
        "--sound",
        dest="sound",
        action="store_true",
        default=None,
        help="Enable native audio output on supported external platforms (default on)",
    )
    sound_group.add_argument(
        "--no-sound",
        dest="sound",
        action="store_false",
        help="Mute native audio output on supported external platforms (e.g. libtv)",
    )
    p_submit.add_argument("--duration", type=float, help="Duration seconds (2..15 for H3, model-specific up to 30s for Seedance 2.5)")
    p_submit.add_argument("--aspect-ratio", help="Aspect ratio (16:9, 9:16, 4:3, 3:4, 3:2, 2:3, 1:1)")
    p_submit.add_argument("--seed-mode", choices=["random", "fixed"], help="Seed mode")
    p_submit.add_argument("--seed", help="Fixed seed value")
    p_submit.add_argument("--ref-image-size", choices=["match", "max"], help="Reference image sizing mode")
    p_submit.add_argument("--sampler", help="H3 KSamplerSelect sampler override for local or colab")
    p_submit.add_argument("--scheduler", help="H3 BasicScheduler scheduler override for local or colab")
    p_submit.add_argument("--colab-sampler", help="Colab sampler override (legacy alias for --sampler on colab)")
    p_submit.add_argument("--secondary-sampling", action="store_true", help="Enable 2-pass sampling (local only)")
    p_submit.add_argument(
        "--image",
        action="append",
        help="Canvas image node ID starting with 'node:' (optionally :first or :last); upload with --create-node first",
    )
    p_submit.add_argument(
        "--audio",
        action="append",
        help="Canvas audio node ID starting with 'node:'; upload with --create-node first",
    )
    p_submit.add_argument(
        "--video",
        action="append",
        help="Canvas video node ID starting with 'node:'; upload with --create-node first",
    )
    p_submit.add_argument("--request-id", help="Stable idempotency request ID")
    p_submit.set_defaults(func=cmd_submit)

    p_status = sub.add_parser("status", help="Check job status", parents=[common])
    p_status.add_argument("--job-id", required=True, help="Job ID")
    p_status.set_defaults(func=cmd_status)

    p_wait = sub.add_parser("wait", help="Poll until job reaches terminal state", parents=[common])
    p_wait.add_argument("--job-id", required=True, help="Job ID")
    p_wait.add_argument("--timeout", type=float, default=900.0, help="Wait timeout seconds")
    p_wait.add_argument("--poll", type=float, default=5.0, help="Poll interval seconds")
    p_wait.set_defaults(func=cmd_wait)

    p_download = sub.add_parser("download", help="Download generated output video(s) or node media assets locally", parents=[common])
    dl_target = p_download.add_mutually_exclusive_group(required=True)
    dl_target.add_argument("--job-id", help="Succeeded job ID")
    dl_target.add_argument("--node-id", help="Canvas media node ID to download directly (works without a jobId)")
    p_download.add_argument("--canvas-id", help="Optional canvas ID to validate membership when using --node-id")
    p_download.add_argument("--index", default="0", help="Output index (0, 1, ...) or 'all'")
    p_download.add_argument("--out-dir", help="Local download cache directory override")
    p_download.add_argument("--auto-cleanup-mb", type=float, help="Enforce cache size limit after download")
    p_download.add_argument("--auto-cleanup-keep", type=int, help="Keep at most N latest cached videos after download")
    p_download.set_defaults(func=cmd_download)

    p_cancel = sub.add_parser("cancel", help="Cancel a running or queued job", parents=[common])
    p_cancel.add_argument("--job-id", required=True, help="Job ID")
    p_cancel.set_defaults(func=cmd_cancel)

    p_cleanup = sub.add_parser("cleanup", help="Safely clean locally cached downloaded videos/assets", parents=[common])
    p_cleanup.add_argument("--out-dir", help="Local download cache directory override")
    p_cleanup.add_argument("--dry-run", action="store_true", help="Preview deletions without removing files")
    p_cleanup.add_argument("--older-than-days", type=float, help="Delete videos older than N days")
    p_cleanup.add_argument("--keep-latest", type=int, help="Keep only the newest N videos")
    p_cleanup.add_argument("--max-total-mb", type=float, help="Delete oldest videos until total size <= MB")
    p_cleanup.add_argument("--job-id", help="Delete cached files for a specific jobId")
    p_cleanup.add_argument("--node-id", help="Delete cached files for a specific nodeId")
    p_cleanup.add_argument("--all", action="store_true", help="Delete all manifest-tracked cached videos")
    p_cleanup.add_argument("--prune-missing", action="store_true", help="Remove stale manifest entries whose files are gone")
    p_cleanup.set_defaults(func=cmd_cleanup)

    return parser


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")

    parser = build_parser()
    args = parser.parse_args(argv)
    settings = _resolve_runtime_settings(args)
    try:
        result = args.func(args, settings)
        sys.stdout.write(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
        return 0
    except CliError as exc:
        if exc.payload is not None:
            sys.stdout.write(json.dumps(exc.payload, ensure_ascii=False, indent=2) + "\n")
        sys.stderr.write(f"Error: {exc}\n")
        return exc.code


if __name__ == "__main__":
    raise SystemExit(main())
