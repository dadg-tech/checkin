#!/usr/bin/env python3
"""Loopback-only speech-to-text sidecar for Check-in using GigaAM v3 on ONNX."""

from __future__ import annotations

import json
import logging
import os
import subprocess
import tempfile
import threading
import wave
from email.parser import BytesParser
from email.policy import default as email_policy
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import onnx_asr

MODEL_NAME = os.environ.get("GIGAAM_MODEL", "gigaam-v3-e2e-rnnt").strip() or "gigaam-v3-e2e-rnnt"
QUANTIZATION = os.environ.get("GIGAAM_QUANTIZATION", "int8").strip() or "int8"
HOST = os.environ.get("STT_HOST", "127.0.0.1").strip() or "127.0.0.1"
PORT = int(os.environ.get("STT_PORT", "8081"))
MAX_AUDIO_BYTES = int(os.environ.get("STT_MAX_AUDIO_BYTES", str(10 * 1024 * 1024)))
MAX_BODY_BYTES = MAX_AUDIO_BYTES + (256 * 1024)
MAX_AUDIO_SECONDS = int(os.environ.get("STT_MAX_AUDIO_SECONDS", "120"))
SOCKET_TIMEOUT_SECONDS = float(os.environ.get("STT_SOCKET_TIMEOUT", "30"))
VAD_MAX_SECONDS = 25.0
REQUEST_SLOTS = threading.Semaphore(2)

logging.basicConfig(
    level=os.environ.get("STT_LOG_LEVEL", "INFO").upper(),
    format="%(asctime)s %(levelname)s %(message)s",
)


def extract_file_part(content_type: str, body: bytes) -> bytes:
    message = BytesParser(policy=email_policy).parsebytes(
        b"Content-Type: "
        + content_type.encode("latin-1", "replace")
        + b"\r\nMIME-Version: 1.0\r\n\r\n"
        + body
    )
    if not message.is_multipart():
        raise ValueError("expected multipart/form-data")
    for part in message.iter_parts():
        if part.get_param("name", header="content-disposition") != "file":
            continue
        if part.is_multipart():
            raise ValueError("nested multipart file part is not supported")
        payload = part.get_payload(decode=True)
        if payload is None:
            raw = part.get_payload()
            if isinstance(raw, str):
                payload = raw.encode("utf-8")
            elif isinstance(raw, (bytes, bytearray)):
                payload = bytes(raw)
            else:
                raise ValueError("invalid file part payload")
        return payload
    raise ValueError("missing file field")


class Transcriber:
    def __init__(self) -> None:
        logging.info("loading %s (quantization=%s)", MODEL_NAME, QUANTIZATION)
        model = onnx_asr.load_model(MODEL_NAME, quantization=QUANTIZATION or None)
        vad = onnx_asr.load_vad("silero")
        self._direct = model
        self._vad = model.with_vad(vad)
        self._lock = threading.Lock()
        logging.info("model ready")

    def transcribe(self, audio: bytes) -> str:
        with self._lock:
            with tempfile.TemporaryDirectory(prefix="stt-") as work:
                source = Path(work) / "input"
                target = Path(work) / "audio.wav"
                source.write_bytes(audio)
                proc = subprocess.run(
                    [
                        "ffmpeg",
                        "-hide_banner",
                        "-loglevel",
                        "error",
                        "-y",
                        "-protocol_whitelist",
                        "file",
                        "-t",
                        str(MAX_AUDIO_SECONDS),
                        "-i",
                        str(source),
                        "-vn",
                        "-sn",
                        "-dn",
                        "-ac",
                        "1",
                        "-ar",
                        "16000",
                        str(target),
                    ],
                    capture_output=True,
                    timeout=30,
                    check=False,
                )
                if proc.returncode != 0 or not target.is_file() or target.stat().st_size == 0:
                    detail = proc.stderr.decode("utf-8", "replace").strip().splitlines()
                    raise RuntimeError(detail[-1] if detail else "ffmpeg conversion failed")

                with wave.open(str(target), "rb") as wav:
                    duration = wav.getnframes() / float(wav.getframerate() or 1)

                if duration > VAD_MAX_SECONDS:
                    parts = [
                        segment.text.strip()
                        for segment in self._vad.recognize(str(target))
                        if segment.text and segment.text.strip()
                    ]
                    text = " ".join(parts)
                else:
                    text = str(self._direct.recognize(str(target)) or "")
                return " ".join(text.split())


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "checkin-stt"
    transcriber: Transcriber

    def _send_json(self, status: int, payload: dict[str, object]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        if path == "/health":
            self._send_json(200, {"status": "ok", "model": MODEL_NAME})
            return
        self._send_json(404, {"error": "not found"})

    def setup(self) -> None:
        super().setup()
        self.connection.settimeout(SOCKET_TIMEOUT_SECONDS)

    def do_POST(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        if path != "/v1/audio/transcriptions":
            self.close_connection = True
            self._send_json(404, {"error": "not found"})
            return
        if not REQUEST_SLOTS.acquire(blocking=False):
            self.close_connection = True
            self._send_json(503, {"error": "stt busy"})
            return
        try:
            self._handle_transcribe()
        finally:
            REQUEST_SLOTS.release()

    def _handle_transcribe(self) -> None:
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
        except ValueError:
            length = 0
        if length <= 0:
            self.close_connection = True
            self._send_json(400, {"error": "empty request body"})
            return
        if length > MAX_BODY_BYTES:
            self.close_connection = True
            self._send_json(413, {"error": "audio too large"})
            return
        body = self.rfile.read(length)
        content_type = self.headers.get("Content-Type", "")
        if not content_type.lower().startswith("multipart/form-data"):
            self._send_json(400, {"error": "expected multipart/form-data"})
            return
        try:
            audio = extract_file_part(content_type, body)
        except ValueError as exc:
            self._send_json(400, {"error": str(exc)})
            return
        if len(audio) == 0:
            self._send_json(400, {"error": "empty audio file"})
            return
        if len(audio) > MAX_AUDIO_BYTES:
            self._send_json(413, {"error": "audio too large"})
            return
        try:
            text = self.transcriber.transcribe(audio)
        except Exception:
            logging.exception("transcription failed")
            self._send_json(500, {"error": "transcription failed"})
            return
        self._send_json(200, {"text": text})

    def log_message(self, fmt: str, *args: object) -> None:
        logging.info("%s - %s", self.address_string(), fmt % args)


def main() -> None:
    Handler.transcriber = Transcriber()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    logging.info("checkin stt listening on %s:%d", HOST, PORT)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
