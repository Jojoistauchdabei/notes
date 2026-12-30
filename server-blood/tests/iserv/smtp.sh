#!/bin/sh
# Mailversand gegen einen lokalen SMTP-Server mit echtem TLS: eigener Netz- und
# Mount-Namensraum, damit Port 465/587 und ein Wegwerf-CA-Buendel ohne root gehen.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cd "$dir"
openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -subj /CN=Test-CA -days 2 2>/dev/null
openssl req -newkey rsa:2048 -nodes -keyout srv.key -out srv.csr -subj /CN=localhost 2>/dev/null
printf 'subjectAltName=IP:127.0.0.1,DNS:localhost,DNS:school.example,DNS:cloudfiles.school.example' > ext
openssl x509 -req -in srv.csr -CA ca.pem -CAkey ca.key -CAcreateserial -extfile ext -days 2 -out srv.pem 2>/dev/null
printf '127.0.0.1 localhost\n93.184.216.34 school.example cloudfiles.school.example falsch.example\n10.0.0.7 intern.example\n' > hosts
bundle=$(readlink -f /etc/ssl/certs/ca-certificates.crt)
export SMTP_DIR="$dir" NODE_EXTRA_CA_CERTS="$dir/ca.pem"
unshare -rmn sh -c 'ip link set lo up && ip addr add 93.184.216.34/32 dev lo && ip addr add 10.0.0.7/32 dev lo && mount --bind "$1/hosts" /etc/hosts && mount --bind "$1/ca.pem" "$2" && exec node "$3/compare.mjs" "$4" smtp' sh "$dir" "$bundle" "$here" "${1:-/tmp/iserv-server}"
