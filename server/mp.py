#!/usr/bin/env python3
"""Multiplayer relay pro RC simulátor (rc.oram.cz).

Každý klient posílá ~10× za sekundu polohu svého modelu a server 10× za sekundu
rozešle všem jeden snímek se všemi piloty. Fyzika běží jen u klientů, server nic
nepočítá a nic neukládá: letadla ostatních jsou jen „duchové“ bez kolizí.

Protokol (JSON v textových zprávách):
  server → klient  {"t":"hello","id":7,"h":211}
                   {"t":"w","ts":<ms>,"ps":[{"id":7,"n":"Bystrý Sokol","h":211,
                     "s":{"ts":<ms>,"m":"trainer","p":[x,y,z],"q":[w,x,y,z],
                          "v":[vx,vy,vz],"d":[ail,ele,rud],"r":0.5,"c":0,"k":0}}, ...]}
                   ("s" chybí, když pilot poslední 3 s nic neposlal, třeba je v menu)
  klient → server  {"t":"s", "m":..., "p":..., "q":..., "v":..., "d":..., "r":..., "c":..., "k":...}
                   {"t":"n","n":"Nové jméno"}

Klient se připojuje na /mp?k=<náhodný token záložky>. Když se stejný token připojí znovu
(telefon přešel z Wi-Fi na LTE a staré spojení ještě visí), nové spojení převezme id, barvu
i jméno starého a staré se zavře, takže pilot neuvidí sám sebe jako ducha.

Spuštění: python3 server/mp.py   (MP_HOST, MP_PORT, MP_ORIGINS v prostředí)
"""
import asyncio
import ipaddress
import json
import logging
import math
import os
import re
import signal
import time
import unicodedata
from http import HTTPStatus
from urllib.parse import parse_qs, urlsplit

from websockets.asyncio.server import broadcast, serve

HOST = os.environ.get("MP_HOST", "127.0.0.1")
PORT = int(os.environ.get("MP_PORT", "8061"))
# Povolené Origin hlavičky: produkce a lokální vývoj na libovolném portu. Localhost jen při přímém
# připojení na server (vývoj), ne přes nginx: na produkci tak projde jen stránka z rc.oram.cz.
ORIGINS = [o.strip() for o in os.environ.get("MP_ORIGINS", "https://rc.oram.cz").split(",") if o.strip()]
LOCAL_ORIGIN = re.compile(r"^https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$")

MAX_PLAYERS = int(os.environ.get("MP_MAX", "60"))
# Celá třída nebo domácnost bývá za jednou adresou (NAT), proto velkorysý limit.
MAX_PER_IP = int(os.environ.get("MP_MAX_PER_IP", "24"))
MAX_MSG = 1024            # bajtů na zprávu
TICK = 0.1                # rozesílání snímků
STALE_MS = 3000           # bez stavu déle → pilot je v menu / tab na pozadí
NAME_LEN = 20
MODELS = {"trainer", "aerobat", "glider", "jet"}
TOKEN = re.compile(r"^[A-Za-z0-9_-]{16,64}$")
RATE = 30.0               # zpráv za sekundu (klient posílá ~10)
BURST = 60.0

log = logging.getLogger("rc-mp")
now_ms = lambda: int(time.time() * 1000)


class Player:
    __slots__ = ("id", "ip", "key", "name", "hue", "state", "tokens", "last", "strikes")

    def __init__(self, pid, ip, key):
        self.id, self.ip, self.key = pid, ip, key
        self.name = f"Pilot {pid}"
        self.hue = int(pid * 137.508) % 360   # zlatý úhel: sousední id mají odlišné barvy
        self.state = None
        self.tokens, self.last, self.strikes = BURST, time.monotonic(), 0

    def allow(self):
        t = time.monotonic()
        self.tokens = min(BURST, self.tokens + (t - self.last) * RATE)
        self.last = t
        if self.tokens < 1:
            self.strikes += 1
            return False
        self.tokens -= 1
        return True


players = {}  # ServerConnection → Player
next_id = 1


def clean_name(raw):
    if not isinstance(raw, str):
        return None
    s = unicodedata.normalize("NFC", raw[:200])
    s = "".join(ch for ch in s if not unicodedata.category(ch).startswith(("C", "Z")) or ch == " ")
    s = re.sub(r"\s+", " ", s).strip()[:NAME_LEN].strip()
    return s or None


def vec(a, n, lim, nd):
    if not isinstance(a, list) or len(a) != n:
        return None
    out = []
    for x in a:
        if isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x) or abs(x) > lim:
            return None
        out.append(round(float(x), nd))
    return out


def parse_state(d):
    m = d.get("m")
    p, v = vec(d.get("p"), 3, 1e5, 2), vec(d.get("v"), 3, 500, 2)
    q, dfl = vec(d.get("q"), 4, 2, 6), vec(d.get("d", [0, 0, 0]), 3, 1.5, 2)
    r = d.get("r", 0)
    if m not in MODELS or None in (p, v, q, dfl) or isinstance(r, bool) or not isinstance(r, (int, float)) or not math.isfinite(r):
        return None
    ql = math.sqrt(sum(x * x for x in q))
    if ql < 0.5:
        return None
    return {"m": m, "p": p, "q": [round(x / ql, 4) for x in q], "v": v,
            "d": [max(-1.0, min(1.0, x)) for x in dfl], "r": round(max(0.0, min(1.0, float(r))), 2),
            "c": 1 if d.get("c") else 0, "k": 1 if d.get("k") else 0, "ts": now_ms()}


def proxied(connection, request):
    # Za nginxem je remote_address vždy 127.0.0.1; skutečnou adresu posílá v X-Real-IP.
    return connection.remote_address[0] in ("127.0.0.1", "::1") and bool(request.headers.get("X-Real-IP"))


def origin_ok(origin, via_proxy):
    if origin is None:
        return False
    return origin in ORIGINS or (not via_proxy and bool(LOCAL_ORIGIN.match(origin)))


def client_ip(connection, request):
    """Adresa pro limit spojení. IPv6 se počítá po /64, ta obvykle patří jedné domácnosti."""
    ip = request.headers.get("X-Real-IP") if proxied(connection, request) else connection.remote_address[0]
    try:
        a = ipaddress.ip_address(ip.strip())
    except ValueError:
        return ip
    if a.version == 6 and a.ipv4_mapped:
        return str(a.ipv4_mapped)
    return str(ipaddress.ip_network(f"{a}/64", strict=False)) if a.version == 6 else str(a)


def client_key(request):
    k = parse_qs(urlsplit(request.path).query).get("k", [""])[0]
    return k if TOKEN.match(k) else None


def find_key(key):
    return next(((w, p) for w, p in players.items() if key and p.key == key), (None, None))


def full(ip, key):
    """Je server nebo limit adresy plný? Spojení, které převezme starší se stejným tokenem, se nepočítá."""
    old, _ = find_key(key)
    others = [p for w, p in players.items() if w is not old]
    return len(others) >= MAX_PLAYERS or sum(1 for p in others if p.ip == ip) >= MAX_PER_IP


def process_request(connection, request):
    path = request.path.split("?")[0]
    if path.endswith("/health"):
        return connection.respond(HTTPStatus.OK, f"ok {len(players)}\n")
    if not origin_ok(request.headers.get("Origin"), proxied(connection, request)):
        return connection.respond(HTTPStatus.FORBIDDEN, "Forbidden origin\n")
    # Plno odmítneme ještě před handshakem: klient pak dostane chybu spojení a čeká čím dál déle,
    # místo aby se každou sekundu znovu připojoval.
    if full(client_ip(connection, request), client_key(request)):
        return connection.respond(HTTPStatus.SERVICE_UNAVAILABLE, "Server full\n")
    return None


async def handler(ws):
    global next_id
    ip, key = client_ip(ws, ws.request), client_key(ws.request)
    if full(ip, key):  # mezitím se mohl připojit někdo další
        await ws.close(1013, "full")
        return
    old_ws, old = find_key(key)
    if old:
        # stejná záložka se připojila znovu: převezme pilota a staré spojení zavřeme
        players.pop(old_ws, None)
        asyncio.create_task(old_ws.close(1000, "replaced"))
        pl = Player(old.id, ip, key)
        pl.name, pl.hue, pl.state = old.name, old.hue, old.state
        log.info("rejoin #%d", pl.id)
    else:
        pl = Player(next_id, ip, key)
        next_id += 1
    players[ws] = pl
    log.info("join #%d, online %d", pl.id, len(players))
    try:
        await ws.send(json.dumps({"t": "hello", "id": pl.id, "h": pl.hue}))
        async for msg in ws:
            if not pl.allow():
                if pl.strikes > 300:
                    await ws.close(1008, "rate")
                    break
                continue
            if not isinstance(msg, str):
                continue
            try:
                d = json.loads(msg)
            except ValueError:
                continue
            if not isinstance(d, dict):
                continue
            t = d.get("t")
            if t == "s":
                st = parse_state(d)
                if st:
                    pl.state = st
            elif t == "n":
                name = clean_name(d.get("n"))
                if name:
                    pl.name = name
    except Exception as e:  # odpojení uprostřed zprávy apod.
        log.debug("conn #%d: %r", pl.id, e)
    finally:
        if players.get(ws) is pl:
            del players[ws]
            log.info("leave #%d, online %d", pl.id, len(players))


def snapshot():
    t = now_ms()
    ps = []
    for pl in players.values():
        e = {"id": pl.id, "n": pl.name, "h": pl.hue}
        if pl.state and t - pl.state["ts"] < STALE_MS:
            e["s"] = pl.state
        ps.append(e)
    return json.dumps({"t": "w", "ts": t, "ps": ps}, separators=(",", ":"), ensure_ascii=False)


async def ticker():
    while True:
        await asyncio.sleep(TICK)
        if players:
            broadcast(list(players), snapshot())


async def main():
    logging.basicConfig(level=os.environ.get("MP_LOG", "INFO"), format="%(asctime)s %(message)s")
    stop = asyncio.get_running_loop().create_future()
    for sig in (signal.SIGTERM, signal.SIGINT):
        asyncio.get_running_loop().add_signal_handler(sig, lambda: stop.done() or stop.set_result(None))
    async with serve(handler, HOST, PORT, process_request=process_request, max_size=MAX_MSG,
                     max_queue=32, ping_interval=20, ping_timeout=20, server_header=None):
        log.info("rc-mp poslouchá na %s:%d", HOST, PORT)
        tick = asyncio.create_task(ticker())
        await stop
        tick.cancel()


if __name__ == "__main__":
    asyncio.run(main())
