#!/usr/bin/env bash
# Nahraje simulátor na https://rc.oram.cz (server flaim@oram.cz).
#   web:         /www/rc-simulator (statické soubory, servíruje nginx)
#   multiplayer: /www/rc-mp (server/mp.py, systemd služba rc-mp)
# Nginx a systemd nastavuje jednorázově deploy/setup-mp.sh (viz README, sekce Nasazení).
set -euo pipefail
cd "$(dirname "$0")/.."

HOST="${DEPLOY_HOST:-flaim@oram.cz}"
DEST=/www/rc-simulator
MP=/www/rc-mp

node test/physics.test.js >/dev/null || { echo "Testy fyziky neprošly, nenasazuji."; exit 1; }
if [ -x server/.venv/bin/python ]; then
  server/.venv/bin/python test/mp_test.py >/dev/null || { echo "Testy multiplayeru neprošly, nenasazuji."; exit 1; }
else
  echo "Upozornění: server/.venv chybí, testy multiplayeru přeskočeny (viz README)."
fi
ssh "$HOST" "mkdir -p $DEST"
# Na serveru jsou jen tyhle tři soubory; --delete-excluded smaže všechno ostatní (staré a přejmenované soubory).
rsync -rlt --delete-excluded --chmod=D755,F644 --include 'index.html' --include 'sim.js' --include 'og.jpg' --exclude '*' ./ "$HOST:$DEST/"
echo "Nasazeno: https://rc.oram.cz/"

# Multiplayer server: chyba tady nasazení webu neshodí, jen se vypíše, co udělat.
if ! ssh "$HOST" "mkdir -p $MP"; then
  echo "Složku $MP nejde vytvořit. Jednorázově: ssh -t $HOST 'sudo install -d -o flaim -g flaim $MP' a deploy spustit znovu."
  exit 0
fi
# venv na serveru (/www/rc-mp/venv) se nemaže, proto bez --delete
if ! out=$(rsync -rlt --chmod=D755,F644 --itemize-changes server/mp.py server/requirements.txt deploy/rc-mp.service deploy/setup-mp.sh "$HOST:$MP/"); then
  echo "Nahrání kódu multiplayeru selhalo."; exit 1
fi
if grep -q '^<f' <<<"$out"; then
  if ssh "$HOST" "systemctl is-enabled --quiet rc-mp 2>/dev/null"; then
    echo "Kód multiplayeru se změnil, restartuji službu rc-mp (sudo):"
    ssh -t "$HOST" "sudo systemctl restart rc-mp"
  else
    echo "Multiplayer ještě není nainstalovaný: ssh -t $HOST sudo bash $MP/setup-mp.sh"
  fi
fi
