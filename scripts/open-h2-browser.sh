#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname -- "$0")/.."
case "${1:-}" in
    --native)
        tls_dir=${CDN_TLS_DIR:-${TMPDIR:-/tmp}/coen6861-h2-native}
        certificate=$(cat "$tls_dir/cert.pem")
        ;;
    '')
        certificate=$(docker compose exec -T controller cat /tls/cert.pem)
        ;;
    *)
        echo 'Usage: bash scripts/open-h2-browser.sh [--native]' >&2
        exit 2
        ;;
esac

pin=$(printf '%s\n' "$certificate" | openssl x509 -pubkey -noout | \
    openssl pkey -pubin -outform DER | openssl dgst -sha256 -binary | openssl base64 -A)

chrome=${CDN_CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}
if [ ! -x "$chrome" ]; then
    echo 'Set CDN_CHROME to the path of your Chrome or Chromium executable.' >&2
    exit 1
fi

profile=$(mktemp -d "${TMPDIR:-/tmp}/cdn-h2-chrome.XXXXXX")
trap 'rm -rf -- "$profile"' EXIT
"$chrome" \
    --user-data-dir="$profile" \
    --no-first-run --no-default-browser-check --no-proxy-server --disable-quic \
    --ignore-certificate-errors-spki-list="$pin" \
    https://127.0.0.1:4000/
