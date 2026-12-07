#!/bin/sh
set -eu
umask 077

tls_dir=${1:?Usage: sh scripts/init-tls.sh <certificate-directory>}
mkdir -p -- "$tls_dir"

if [ -s "$tls_dir/cert.pem" ] && [ -s "$tls_dir/key.pem" ]; then
    exit 0
fi
if [ -e "$tls_dir/cert.pem" ] || [ -e "$tls_dir/key.pem" ]; then
    echo "Incomplete TLS certificate in $tls_dir. Supply both cert.pem and key.pem." >&2
    exit 1
fi
if ! command -v openssl >/dev/null 2>&1; then
    echo 'OpenSSL is required to create the local HTTPS certificate.' >&2
    exit 1
fi

work="$tls_dir/.init"
if ! mkdir -- "$work"; then
    echo "TLS initialization is already in progress in $tls_dir." >&2
    exit 1
fi
cleanup() {
    rm -f -- "$work/req.cnf" "$work/gen.log" "$work/key.pem" "$work/cert.pem"
    rmdir -- "$work"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Another launcher may have completed initialization before we took the lock.
if [ -s "$tls_dir/cert.pem" ] && [ -s "$tls_dir/key.pem" ]; then
    exit 0
fi

cat > "$work/req.cnf" <<'CONF'
[req]
prompt = no
distinguished_name = dn
x509_extensions = server

[dn]
CN = COEN-6861 Local CDN

[server]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = DNS:localhost,IP:127.0.0.1
CONF

if ! openssl req -new -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
    -sha256 -days 365 -config "$work/req.cnf" \
    -keyout "$work/key.pem" -out "$work/cert.pem" 2>"$work/gen.log"; then
    cat "$work/gen.log" >&2
    exit 1
fi

chmod 644 "$work/cert.pem"
mv -- "$work/key.pem" "$tls_dir/key.pem"
mv -- "$work/cert.pem" "$tls_dir/cert.pem"
