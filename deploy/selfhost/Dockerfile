FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c AS runtime-base
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        ca-certificates curl tzdata poppler-utils tesseract-ocr tesseract-ocr-eng tesseract-ocr-rus \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o 10001 -g 10001 /state/garage
# Both scheduled and manual reminder delivery honor sending/uncertain.
# Remove this capability if either path stops using the outbox.
LABEL org.checkin.reminders.outbox="1"
ENV DATA_DIR=/state/garage WEB_DIST_DIR=/srv/web
ENTRYPOINT ["/usr/local/bin/checkin"]
CMD ["serve"]

# Fast CI artifact promotion target: reuses the verified binary and web/dist
# without recompiling Node or Go inside Docker.
FROM runtime-base AS prebuilt
ARG CHECKIN_BIN=checkin
ARG WEB_DIST=web/dist
COPY ${CHECKIN_BIN} /usr/local/bin/checkin
COPY ${WEB_DIST} /srv/web
USER 10001:10001

# Full source-build stages remain the default target for local/selfhost docker compose builds.
FROM --platform=$BUILDPLATFORM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS frontend
WORKDIR /build/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY shared/ /build/shared/
COPY scripts/radar-compiler.mjs /build/scripts/
COPY server/internal/banknotice/merchants.json /build/server/internal/banknotice/
COPY server/internal/domain/operations.json /build/server/internal/domain/
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.26.12-alpine@sha256:d8fb4fff81351d1107e8cf6e1e542e556dcb78bb55e70631c65813e4a4e685dd AS backend
ENV GOTOOLCHAIN=local
WORKDIR /build
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
ARG TARGETOS
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -o /checkin ./cmd/server

FROM runtime-base AS source
COPY --from=backend /checkin /usr/local/bin/checkin
COPY --from=frontend /build/web/dist /srv/web
USER 10001:10001
