#!/bin/bash
# Existing LXC installation. Pass a trusted, unpacked build and its full Git SHA.
set -euo pipefail
stage=${1:?release directory}
sha=${2:?commit}
[[ $sha =~ ^[0-9a-f]{40}$ && $EUID = 0 ]]
cd "$(dirname "$0")"
base=/opt/federwerk
app=/srv/federwerk/app
units=/etc/systemd/system
dest=$base/$sha
test ! -e "$dest"
exec 9>/run/federwerk-autoupdate.lock
flock -n 9
test -s "$stage/dist/index.html"
test -s "$stage/helpers/page-render-cli.js"
for name in fwserver fw-backup fw-restore fw-gc bun; do test -x "$stage/$name"; done
install -d -m 755 "$base" "$dest" "$units/federwerk.service.d" "$units/federwerk-backup.service.d"
cp -a "$stage"/{fwserver,fw-backup,fw-restore,fw-gc,bun,helpers,js,node_modules,server} "$dest/"
chown -R root:root "$dest"
chmod -R go-w "$dest"
printf 'FW_VERSION=blood-%s\n' "${sha:0:12}" > "$dest/version.env"
mkdir "$stage/web"
mv "$stage/dist" "$stage/web/dist"
chown -R root:root "$stage/web"
chmod -R a+rX,go-w "$stage/web"
save=$(mktemp -d "$base/rollback.XXXXXXXX")
echo "Rollback: $save"
cp -a /srv/federwerk/deployed.json "$save/"
if test -L "$base/current"; then cp -a "$base/current" "$save/"; fi
for name in federwerk federwerk-backup; do
  conf="$units/$name.service.d/80-blood.conf"
  if test -f "$conf"; then cp "$conf" "$save/$name.conf"; fi
done
"$dest/fw-backup" --out "$save/snapshot" > "$save/backup.log" 2>&1
rollback() {
  trap - ERR
  systemctl stop federwerk || true
  if test -d "$save/app"; then
    if test -d "$app"; then mv "$app" "$stage/failed"; fi
    mv "$save/app" "$app"
  fi
  rm -f "$base/current"
  if test -L "$save/current"; then cp -a "$save/current" "$base/"; fi
  for name in federwerk federwerk-backup; do
    conf="$units/$name.service.d/80-blood.conf"
    if test -f "$save/$name.conf"; then cp "$save/$name.conf" "$conf"; else rm -f "$conf"; fi
  done
  cp "$save/deployed.json" /srv/federwerk/
  systemctl daemon-reload
  systemctl start federwerk
  exit 1
}
trap rollback ERR
systemctl stop federwerk
mv "$app" "$save/app"
mv "$stage/web" "$app"
ln -sfn "$dest" "$base/current"
install -m 644 server.conf "$units/federwerk.service.d/80-blood.conf"
install -m 644 backup.conf "$units/federwerk-backup.service.d/80-blood.conf"
systemctl daemon-reload
systemctl start federwerk
url=http://127.0.0.1:${FW_PORT:-8181}
curl --retry 5 --retry-connrefused --max-time 10 -fsS "$url/api/health" | grep -F "blood-${sha:0:12}"
curl -fsS "$url/" | cmp - "$app/dist/index.html"
printf '{"commit":"%s","runtime":"blood","at":"%s"}\n' "$sha" "$(date -u +%FT%TZ)" > /srv/federwerk/deployed.json
trap - ERR
