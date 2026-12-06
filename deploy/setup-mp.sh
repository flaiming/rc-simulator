#!/usr/bin/env bash
# Jednorázová instalace multiplayer serveru na oram.cz. Spouští se jako root na serveru
# až potom, co deploy/deploy.sh nahrál kód do /www/rc-mp:
#   ssh -t flaim@oram.cz sudo bash /www/rc-mp/setup-mp.sh
# Skript jde spustit opakovaně: co už je hotové, přeskočí.
set -euo pipefail

APP=/www/rc-mp
NGINX=/etc/nginx/sites-available/rc.oram.cz.conf
[ "$(id -u)" = 0 ] || { echo "Spusťte jako root (sudo)."; exit 1; }
[ -f "$APP/mp.py" ] || { echo "$APP/mp.py chybí, nejdřív spusťte deploy/deploy.sh na Macu."; exit 1; }

echo "=== Systémový uživatel rc-mp ==="
id rc-mp >/dev/null 2>&1 || useradd --system --user-group --no-create-home --home-dir /nonexistent \
  --shell /usr/sbin/nologin --comment "rc.oram.cz multiplayer" rc-mp

echo "=== Python venv ==="
if [ ! -x "$APP/venv/bin/python" ]; then
  command -v python3 >/dev/null || apt-get install -y python3
  python3 -m venv "$APP/venv" || { apt-get install -y python3-venv && python3 -m venv "$APP/venv"; }
fi
"$APP/venv/bin/pip" install -q --upgrade -r "$APP/requirements.txt"
chown -R flaim:flaim "$APP"; chmod -R go-w "$APP"; chmod -R o+rX "$APP"

echo "=== systemd ==="
install -o root -g root -m 644 "$APP/rc-mp.service" /etc/systemd/system/rc-mp.service
systemctl daemon-reload
systemctl enable rc-mp
systemctl restart rc-mp
# Python s websockets startuje na pomalém disku i pár sekund: zkoušet až 10 s
up=
for i in $(seq 20); do curl -fsS http://127.0.0.1:8061/mp/health && { up=1; break; }; sleep 0.5; done
[ -n "$up" ] || { journalctl -u rc-mp -n 30 --no-pager; exit 1; }

echo "=== nginx: location /mp ==="
if grep -q "location /mp" "$NGINX"; then
  echo "už je nastaveno"
else
  cp -a "$NGINX" "$NGINX.bak-mp"
  python3 - "$NGINX" <<'PY'
import re, sys
f = sys.argv[1]; s = open(f).read()
block = """    # multiplayer: WebSocket na server/mp.py (systemd rc-mp)
    location /mp {
        proxy_pass http://127.0.0.1:8061;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;
    }

"""
m = re.search(r"^[ \t]*location / \{", s, re.M)
if not m:
    sys.exit("V " + f + " chybí 'location / {', blok vložte ručně podle deploy/nginx.conf.")
open(f, "w").write(s[:m.start()] + block + s[m.start():])
PY
  if nginx -t; then
    systemctl reload nginx
    rm -f "$NGINX.bak-mp"
  else
    echo "nginx -t neprošel, vracím původní konfiguraci."
    mv "$NGINX.bak-mp" "$NGINX"; exit 1
  fi
fi
curl -fsS https://rc.oram.cz/mp/health && echo "Hotovo: multiplayer běží na wss://rc.oram.cz/mp"
