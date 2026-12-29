#!/usr/bin/env bash
# Abschlusspruefung: alles auf einmal, mit sauberer Ausgabe.
echo "================= DIENSTE ================="
for u in federwerk.service federwerk-files.service federwerk-backup.timer federwerk-gc-report.timer; do
  printf '  %-32s %-9s %s\n' "$u" "$(systemctl is-enabled $u 2>&1)" "$(systemctl is-active $u 2>&1)"
done
printf '  %-32s %-9s %s\n' federwerk-gc-apply.service "$(systemctl is-enabled federwerk-gc-apply.service)" "nur auf Zuruf"

echo
echo "================= SERVER ================="
curl -s http://127.0.0.1:8080/api/health | sed 's/^/  /'
echo
echo "  Nutzerordner:"
ls -1 /srv/federwerk/data/users/ 2>/dev/null | sed 's/^/    /'

echo
echo "================= ABLAUF AUF DEM QNAP ================="
echo "  Quelle: $(findmnt -no SOURCE,FSTYPE /mnt/qnap/federwerk 2>/dev/null || echo 'NICHT GEMOUNTET')"
echo "  Bind:   $(findmnt -no SOURCE /srv/federwerk/files 2>/dev/null || echo 'NICHT GEBUNDEN')"
du -sh /mnt/qnap/federwerk/* 2>/dev/null | sed 's/^/  /'

echo
echo "================= TIMER ================="
systemctl list-timers --no-pager --no-legend 2>/dev/null | grep -i federwerk | sed 's/^/  /'

echo
echo "================= AUTO-UPDATE ================="
if [ -f /srv/federwerk/deployed.json ]; then
  node -e '
    const s = require("/srv/federwerk/deployed.json");
    const t = new Date(s.at);
    console.log("  aktiv:      " + s.commit.slice(0,8) + "  (" + t.toLocaleString("de-DE") + ")");
    const ageH = (Date.now() - t.getTime()) / 3600000;
    if (ageH > 48) console.log("  WARNUNG:    letztes Update vor " + Math.round(ageH) + " Stunden");
  ' 2>/dev/null || echo "  deployed.json unlesbar"
  echo "  Repo-HEAD:  $(git -C /srv/federwerk/repo log -1 --format='%h %s' 2>/dev/null || echo 'n/a')"
  echo "  neuer:      $(git -C /srv/federwerk/repo fetch -q origin main 2>/dev/null; git -C /srv/federwerk/repo log -1 --format='%h' origin/main 2>/dev/null || echo 'n/a')"
else
  echo "  kein deployed.json - Auto-Update lief noch nie"
fi
systemctl list-timers federwerk-autoupdate.timer --no-pager --no-legend 2>/dev/null | sed 's/^/  /'
echo "  Rollback-Kopie: $(du -sh /srv/federwerk/previous 2>/dev/null | cut -f1 || echo keine)"
echo "  letzter Lauf:"
journalctl -u federwerk-autoupdate -n 6 --no-pager 2>/dev/null | sed 's/^/    /'

echo
echo "================= WAS NOCH FEHLT ================="
[ -f /etc/federwerk/tunnel.env ] && echo "  Tunnel:     tunnel.env vorhanden" || echo "  Tunnel:     kein tunnel.env (setup-tunnel.sh)"
curl -fsS http://127.0.0.1:8080/ >/dev/null 2>&1 && echo "  App-Shell:  ausgeliefert" || echo "  App-Shell:  FEHLT"
