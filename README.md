# RC letecký simulátor

3D simulátor RC modelů letadel v prohlížeči (žánr FMS). Bez buildu: `index.html` + `sim.js`,
three.js r160 z CDN.

- `sim.js` — fyzikální jádro bez renderování: 6DOF, každá nosná plocha zvlášť (přetažení, vývrtky),
  vrtulový proud na ocasních plochách, downwash, automatické vyvážení VOP, kontakt se zemí,
  vítr s turbulencí, svahové stoupání a termiky. Modely: Trenér, Akrobat, Větroň a Stíhačka (`jet`: dmychadlo bez
  ofukování kormidel, šípové křídlo s panely posunutými dozadu, tah s rychlostí skoro neklesá).
  Taky tři dráhy s kroužky (`COURSES`: lehká, střední, těžká) a test průletu `gateCross`.
  START leží na prodloužení vzletové dráhy; při vzletu na východ (vítr od východu) se dráha zrcadlí (`gatesE`).
- `index.html` — scéna, modely, kamery (pilot se zoomem / za modelem / z kabiny), ovládání
  (klávesnice, virtuální páky, gamepad typu 8BitDo/Xbox se standardním rozložením, USB vysílačka s mapováním os a kalibrací), zvuk, nastavení v localStorage.
  Úvodní menu: modely s náhledy (vykreslené při načtení do obrázků v samostatném malém rendereru), Vzlétnout a Nastavení,
  pod tím ovládání (vždy viditelné) a sbalená sekce s výběrem dráhy a tabulkou nejlepších časů. Jméno pilota a původní zadání jsou v Nastavení.
  Na telefonu (dotyková obrazovka nebo malý displej) je v liště jen Menu, Kamera a Znovu, telemetrie na šířku jde do jednoho řádku,
  páky jsou větší a po stisku Vzlétnout se stránka přepne na celou obrazovku (kde to prohlížeč umí, iPhone ne).
  Závod v kroužcích: stopky běží od prvního do posledního kroužku, kroužky jdou popořadě, havárie pokus ruší.
  Pět nejlepších časů pro každou dráhu a model se ukládá do localStorage (`rcsim.scores`).
- `server/mp.py` — multiplayer relay (Python, knihovna `websockets`). Klienti posílají 10× za sekundu polohu,
  server 10× za sekundu rozešle snímek se všemi piloty. Nic nepočítá ani neukládá: modely ostatních jsou
  jen duchové bez kolizí a vítr i kroužky má každý svoje. Pilot v menu, v nastavení nebo v pauze ostatním po 3 s zmizí.
  Jméno se na začátku vylosuje (přídavné jméno + pták), dá se změnit v Nastavení a ukládá se
  v `rcsim.cfg`. Limity: 60 pilotů, 24 spojení z jedné IP, u IPv6 z jedné /64 (`MP_MAX`, `MP_MAX_PER_IP`), zpráva max. 1 kB.
  Když je plno, server odmítne spojení už před handshakem (HTTP 503) a klient zkouší znovu čím dál řidčeji (až po 30 s).
  Origin jen rc.oram.cz, localhost jen při přímém připojení (vývoj), ne přes nginx.
  Každá záložka posílá v adrese náhodný token (`/mp?k=…`): po výpadku sítě nové spojení převezme id, barvu i jméno
  a staré se zavře, takže pilot neuvidí sám sebe jako ducha.
  Když server neběží, simulátor funguje dál a jen napíše, že se létá samo. `?mp=0` multiplayer vypne,
  `?mp=ws://…` připojí jinam.
- `test/mp_test.py` — test serveru se skriptovanými klienty: `server/.venv/bin/python test/mp_test.py`
- `test/physics.test.js` — bezhlavé testy fyziky a kroužků (průlet, poloha nad terénem a mimo les): `node test/physics.test.js`

Spuštění lokálně: `python3 -m http.server` v této složce a otevřít `http://localhost:8000`.
Multiplayer lokálně: jednou `python3 -m venv server/.venv && server/.venv/bin/pip install -r server/requirements.txt`,
pak vedle webu spustit `server/.venv/bin/python server/mp.py` (port 8061, stránka na localhostu se připojí sama).
Druhého pilota vyzkoušíte v dalším okně prohlížeče (ne v tabu na pozadí, ten nekreslí, a tak ani neposílá polohu).

## Nasazení

Běží na **https://rc.oram.cz** (VPS `flaim@oram.cz`):

| | |
|---|---|
| Soubory | `/www/rc-simulator` (`index.html`, `sim.js` a náhled pro sdílení `og.jpg` 1200×630, vyrenderovaný ze scény) |
| nginx | `/etc/nginx/sites-available/rc.oram.cz.conf` (vzor `deploy/nginx.conf` + TLS od certbotu), `Cache-Control: no-cache` |
| Multiplayer | `/www/rc-mp` (`mp.py`, `venv/`), systemd služba `rc-mp` jako uživatel `rc-mp`, 127.0.0.1:8061; nginx `location /mp` → WebSocket |
| TLS | Let's Encrypt přes `certbot --nginx --account df4d…` (stejný ACME účet jako ostatní weby), obnova automaticky |

**Aktualizace** (z Macu): `deploy/deploy.sh` — spustí testy fyziky i multiplayeru, nahraje web a kód serveru přes rsync
a když se `mp.py` změnil, restartuje `rc-mp` (zeptá se na sudo heslo). Nginx ani systemd unit nemění.

**Multiplayer poprvé** (jednorázově, po prvním `deploy/deploy.sh`):
`ssh -t flaim@oram.cz sudo bash /www/rc-mp/setup-mp.sh` — vytvoří uživatele `rc-mp`, venv, nainstaluje a spustí
službu a do `/etc/nginx/sites-available/rc.oram.cz.conf` vloží `location /mp` (záloha, `nginx -t`, při chybě vrátí
původní). Stejný příkaz znovu i po změně `deploy/rc-mp.service` nebo `server/requirements.txt`.
Kontrola: `curl https://rc.oram.cz/mp/health` vrátí `ok <počet připojených>`, log: `journalctl -u rc-mp`.
