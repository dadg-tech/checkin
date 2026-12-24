# Local Russian STT sidecar (GigaAM v3)

Optional local speech-to-text sidecar for voice notes. It runs GigaAM v3 via
`onnx-asr` on CPU with `int8` quantization, converts uploads to 16 kHz mono WAV
with `ffmpeg`, and uses Silero VAD chunking for recordings longer than 25 s.
Audio stays on the server, so the app requires no external consent prompt.

## Enable

In `deploy/selfhost/.env`, set:

```sh
LOCAL_STT_URL=http://127.0.0.1:8081/v1/audio/transcriptions
```

Then start the optional profile and wait for the health check:

```sh
docker compose --profile stt up -d --build
docker compose ps stt
```

The first start downloads the ONNX weights into the `stt_cache` volume
(`/cache/huggingface`), so it needs outbound HTTPS to Hugging Face once. The
service listens only on host loopback `127.0.0.1:8081` (published through the
shared Caddy network namespace) and expects roughly 500 MB–1 GB RAM.

`LOCAL_STT_URL` takes priority over `WHISPER_MODEL_PATH` and
`OPENAI_TRANSCRIBE_MODEL`. Leaving it empty disables the sidecar.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `GIGAAM_MODEL` | `gigaam-v3-e2e-rnnt` | Model name passed to `onnx-asr` |
| `GIGAAM_QUANTIZATION` | `int8` | ONNX quantization |
| `STT_PORT` | `8081` | Internal listen port |
| `STT_MAX_AUDIO_BYTES` | `10485760` | Upload size limit (10 MiB) |

Endpoints: `GET /health` returns `{"status":"ok","model":"..."}` and
`POST /v1/audio/transcriptions` accepts multipart field `file` and returns
`{"text":"..."}`.
