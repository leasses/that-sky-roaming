#!/usr/bin/env python3
"""Sanitize Sky capture fixtures for public release.

This script redacts player IDs, session tokens, UGC IDs, device/tracing
metadata, and timestamps from HAR and NDJSON files while preserving packet
structure and lengths.

Usage:
    python tools/sanitize_captures.py docs/capture/fixtures
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any

UUID_RE = re.compile(
    r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b"
)
SSU_RE = re.compile(r'"ssu"\s*:\s*"[^"]*"')
LOCAL_PATH_RE = re.compile(r"[A-Za-z]:\\[^\s\"'<>|]+")

SENSITIVE_HEADER_NAMES = {
    "user-id",
    "x-user-id",
    "session",
    "x-session-token",
    "x-session-id",
    "x-sky-level-id",
    "trace-id",
    "authorization",
    "cookie",
    "set-cookie",
    "x-amz-id-2",
    "x-amz-request-id",
    "etag",
    "date",
    "last-modified",
}

SENSITIVE_JSON_KEYS = {
    "user",
    "user_id",
    "userid",
    "session",
    "session_token",
    "session_id",
    "x-session-id",
    "x-user-id",
    "user-id",
    "x-sky-level-id",
    "trace-id",
    "authorization",
    "cookie",
    "set-cookie",
    "recording_id",
    "stid",
}

REDACTED = "<redacted>"
GENERIC_UA = "Sky-Live-Android/sanitized"
EPOCH_SSU = "1970-01-01T00:00:00.000Z"


class Redactor:
    """Per-file UUID pseudonymizer that preserves 36-char UUID length."""

    def __init__(self) -> None:
        self._next = 1
        self._map: dict[str, str] = {}

    def uuid(self, value: str) -> str:
        if value not in self._map:
            self._map[value] = (
                f"c{self._next:07d}-0000-4000-8000-"
                f"{self._next:012d}"
            )
            self._next += 1
        return self._map[value]

    def text(self, value: str) -> str:
        value = UUID_RE.sub(lambda m: self.uuid(m.group(0)), value)
        value = SSU_RE.sub(f'"ssu":"{EPOCH_SSU}"', value)
        value = LOCAL_PATH_RE.sub("<LOCAL_ROOT>", value)
        return value


def redact_json(obj: Any, redactor: Redactor) -> Any:
    if isinstance(obj, dict):
        out: dict[str, Any] = {}
        for key, value in obj.items():
            lower = key.lower()
            if lower in SENSITIVE_JSON_KEYS:
                out[key] = REDACTED
            else:
                out[key] = redact_json(value, redactor)
        return out
    if isinstance(obj, list):
        return [redact_json(item, redactor) for item in obj]
    if isinstance(obj, str):
        return redactor.text(obj)
    return obj


def sanitize_har(path: Path) -> None:
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    redactor = Redactor()
    log = data.get("log", {})
    for entry in log.get("entries", []):
        request = entry.get("request", {})
        response = entry.get("response", {})

        # URL
        if isinstance(request.get("url"), str):
            request["url"] = redactor.text(request["url"])

        # Request headers
        for header in request.get("headers", []):
            name = str(header.get("name", "")).lower()
            if name in SENSITIVE_HEADER_NAMES:
                header["value"] = REDACTED
            elif name == "user-agent":
                header["value"] = GENERIC_UA

        # Request body
        post_data = request.get("postData")
        if isinstance(post_data, dict) and isinstance(post_data.get("text"), str):
            post_data["text"] = redactor.text(post_data["text"])

        # Proxy / trace metadata
        for field in ("serverIPAddress", "_id", "pageref"):
            if field in entry:
                entry[field] = REDACTED

        # Response headers
        for header in response.get("headers", []):
            name = str(header.get("name", "")).lower()
            if name in SENSITIVE_HEADER_NAMES:
                header["value"] = REDACTED

        # Response body: length-preserving redaction only
        content = response.get("content")
        if isinstance(content, dict) and isinstance(content.get("text"), str):
            content["text"] = redactor.text(content["text"])

    path.write_text(
        json.dumps(data, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def sanitize_ndjson(path: Path) -> None:
    redactor = Redactor()
    lines: list[str] = []
    for raw_line in path.read_text(encoding="utf-8-sig").splitlines():
        if not raw_line.strip():
            lines.append(raw_line)
            continue
        try:
            obj = json.loads(raw_line)
        except json.JSONDecodeError:
            lines.append(redactor.text(raw_line))
            continue
        obj = redact_json(obj, redactor)
        lines.append(json.dumps(obj, ensure_ascii=False, separators=(",", ":")))
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def sanitize_markdown(path: Path) -> None:
    redactor = Redactor()
    text = path.read_text(encoding="utf-8-sig")
    text = redactor.text(text)
    text = text.replace("D:\\sky\\", "<LOCAL_ROOT>\\")
    path.write_text(text, encoding="utf-8")


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__)
        return 2
    root = Path(argv[1])
    if not root.is_dir():
        print(f"[sanitize] not a directory: {root}")
        return 2

    har_count = 0
    ndjson_count = 0
    md_count = 0
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        suffix = path.suffix.lower()
        if suffix == ".har":
            sanitize_har(path)
            har_count += 1
        elif suffix == ".ndjson":
            sanitize_ndjson(path)
            ndjson_count += 1
        elif suffix == ".md":
            sanitize_markdown(path)
            md_count += 1

    print(
        f"[sanitize] redacted {har_count} HAR, "
        f"{ndjson_count} NDJSON, {md_count} Markdown files"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
