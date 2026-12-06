#!/usr/bin/env python3
"""Bezhlavý test multiplayer serveru: server/.venv/bin/python test/mp_test.py

Spustí server/mp.py na volném portu a připojí k němu skriptované klienty.
"""
import asyncio
import json
import os
import socket
import subprocess
import sys
import urllib.request

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
fails = 0


def check(name, ok, info=""):
    global fails
    print(("OK  " if ok else "FAIL") + " " + name + ("  | " + str(info) if info else ""))
    if not ok:
        fails += 1


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


STATE = {"t": "s", "m": "trainer", "p": [10.5, 20.25, -3], "q": [1, 0, 0, 0], "v": [15, 0, 0], "d": [0.1, -0.2, 0], "r": 0.5, "c": 0, "k": 1}


async def until(ws, pred, timeout=2.0):
    """Čte snímky, dokud pred(zpráva) neplatí; vrátí zprávu nebo None."""
    try:
        async with asyncio.timeout(timeout):
            while True:
                m = json.loads(await ws.recv())
                if pred(m):
                    return m
    except TimeoutError:
        return None


def entry(m, pid):
    return next((e for e in m.get("ps", []) if e["id"] == pid), None) if m.get("t") == "w" else None


async def run(url, origin):
    a = await connect(url, origin=origin)
    b = await connect(url, origin=origin)
    ha, hb = json.loads(await a.recv()), json.loads(await b.recv())
    check("hello s id a barvou", ha["t"] == "hello" and hb["id"] != ha["id"] and 0 <= ha["h"] < 360, (ha, hb))
    A, B = ha["id"], hb["id"]

    # stav A dorazí k B
    await a.send(json.dumps(STATE))
    m = await until(b, lambda m: (e := entry(m, A)) is not None and "s" in e)
    s = entry(m, A)["s"] if m else {}
    check("stav A dorazí k B", s.get("p") == [10.5, 20.25, -3.0] and s.get("m") == "trainer" and s.get("k") == 1, s)
    m = await until(b, lambda m: (e := entry(m, B)) is not None)
    check("B bez stavu je v seznamu, ale bez letadla", m is not None and "s" not in entry(m, B))

    # přejmenování, čištění jména
    await a.send(json.dumps({"t": "n", "n": "  Létající‮\x00  Holandan s velmi dlouhým jménem  "}))
    m = await until(b, lambda m: (e := entry(m, A)) is not None and e["n"] != "Pilot %d" % A)
    n = entry(m, A)["n"] if m else None
    check("jméno vyčištěné a zkrácené na 20 znaků", n == "Létající Holandan s", repr(n))
    await a.send(json.dumps({"t": "n", "n": " \t "}))
    await a.send(json.dumps({"t": "n", "n": 123}))
    await asyncio.sleep(0.25)
    m = await until(b, lambda m: entry(m, A) is not None)
    check("prázdné nebo nesmyslné jméno se ignoruje", m and entry(m, A)["n"] == n, m and entry(m, A)["n"])

    # nesmyslná data stav nepřepíšou a spojení přežije
    bad = [
        "neni json", "[1,2,3]", "null", json.dumps({"t": "s"}),
        json.dumps(dict(STATE, p=[float("inf"), 0, 0])), json.dumps(dict(STATE, p=[1, 2])),
        json.dumps(dict(STATE, p=["1", 2, 3])), json.dumps(dict(STATE, p=[True, 2, 3])),
        json.dumps(dict(STATE, q=[0, 0, 0, 0])), json.dumps(dict(STATE, m="ufo")),
        json.dumps(dict(STATE, v=[1e6, 0, 0])), json.dumps(dict(STATE, r="x")),
    ]
    for x in bad:
        await a.send(x)
    await a.send(b"\x00binary")
    await asyncio.sleep(0.25)
    m = await until(b, lambda m: (e := entry(m, A)) is not None and "s" in e)
    s = entry(m, A)["s"] if m else {}
    check("špatná data se zahodí, platí poslední dobrý stav", s.get("p") == [10.5, 20.25, -3.0] and s.get("m") == "trainer", s)

    # normalizace kvaternionu a ořez výchylek
    await a.send(json.dumps(dict(STATE, q=[2, 0, 0, 0], d=[1.4, -1.4, 0], r=7)))
    m = await until(b, lambda m: (e := entry(m, A)) is not None and "s" in e and e["s"]["q"][0] == 1 and e["s"]["d"][0] == 1)
    check("kvaternion normalizovaný, výchylky a otáčky oříznuté", m is not None and entry(m, A)["s"]["r"] == 1)

    # příliš velká zpráva → server spojení zavře
    c = await connect(url, origin=origin)
    await c.recv()
    await c.send(json.dumps({"t": "n", "n": "x" * 3000}))
    try:
        async with asyncio.timeout(2):
            while True:
                await c.recv()
    except ConnectionClosed as e:
        check("příliš velká zpráva zavře spojení (1009)", e.rcvd and e.rcvd.code == 1009, e.rcvd)
    except TimeoutError:
        check("příliš velká zpráva zavře spojení (1009)", False, "nezavřeno")

    # odchod A zmizí ze snímku B
    await a.close()
    m = await until(b, lambda m: m.get("t") == "w" and entry(m, A) is None)
    check("odpojený pilot zmizí", m is not None)

    # zastaralý stav: po 3 s bez zprávy se letadlo skryje
    await b.send(json.dumps(STATE))
    m = await until(b, lambda m: (e := entry(m, B)) is not None and "s" in e)
    check("vlastní stav je ve snímku", m is not None)
    m = await until(b, lambda m: (e := entry(m, B)) is not None and "s" not in e, timeout=4.5)
    check("po 3 s bez stavu letadlo zmizí, pilot zůstane", m is not None)
    await b.close()

    # cizí Origin
    try:
        x = await connect(url, origin="https://evil.example")
        await x.close()
        check("cizí Origin odmítnut", False, "připojeno")
    except InvalidStatus as e:
        check("cizí Origin odmítnut", e.response.status_code == 403, e.response.status_code)

    # limit spojení z jedné IP: sedmé (limit 6 v testu) se odmítne už před handshakem (503), aby klient čekal čím dál déle
    conns = []
    try:
        for _ in range(6):
            w = await connect(url, origin=origin)
            await w.recv()
            conns.append(w)
        try:
            x = await connect(url, origin=origin)
            await x.close()
            check("sedmé spojení z jedné IP odmítnuto (503)", False, "připojeno")
        except InvalidStatus as e:
            check("sedmé spojení z jedné IP odmítnuto (503)", e.response.status_code == 503, e.response.status_code)
    finally:
        for w in conns:
            await w.close()

    # přes nginx (X-Real-IP): stránka z localhostu neprojde, produkční ano
    try:
        x = await connect(url, origin="http://localhost:8000", additional_headers={"X-Real-IP": "203.0.113.5"})
        await x.close()
        check("localhost Origin přes proxy odmítnut", False, "připojeno")
    except InvalidStatus as e:
        check("localhost Origin přes proxy odmítnut", e.response.status_code == 403, e.response.status_code)
    x = await connect(url, origin="https://rc.oram.cz", additional_headers={"X-Real-IP": "203.0.113.5"})
    check("produkční Origin přes proxy projde", json.loads(await x.recv())["t"] == "hello")
    await x.close()

    # IPv6: limit platí pro celou /64, ne pro každou adresu zvlášť
    conns = []
    try:
        for i in range(6):
            w = await connect(url, origin="https://rc.oram.cz", additional_headers={"X-Real-IP": f"2001:db8:1:2::{i + 1:x}"})
            await w.recv()
            conns.append(w)
        try:
            x = await connect(url, origin="https://rc.oram.cz", additional_headers={"X-Real-IP": "2001:db8:1:2:ffff::99"})
            await x.close()
            check("sedmá adresa ze stejné IPv6 /64 odmítnuta", False, "připojeno")
        except InvalidStatus as e:
            check("sedmá adresa ze stejné IPv6 /64 odmítnuta", e.response.status_code == 503, e.response.status_code)
        x = await connect(url, origin="https://rc.oram.cz", additional_headers={"X-Real-IP": "2001:db8:1:3::1"})
        check("jiná IPv6 /64 projde", json.loads(await x.recv())["t"] == "hello")
        await x.close()
    finally:
        for w in conns:
            await w.close()

    # znovupřipojení se stejným tokenem záložky převezme pilota, starý duch zmizí
    key = "tok" + "a1" * 10
    old = await connect(url + "?k=" + key, origin=origin)
    ho = json.loads(await old.recv())
    await old.send(json.dumps({"t": "n", "n": "Věrný Čáp"}))
    await asyncio.sleep(0.2)
    obs = await connect(url, origin=origin)
    await obs.recv()
    new = await connect(url + "?k=" + key, origin=origin)
    hn = json.loads(await new.recv())
    check("stejný token dostane stejné id i barvu", hn["id"] == ho["id"] and hn["h"] == ho["h"], (ho, hn))
    m = await until(obs, lambda m: m.get("t") == "w" and len([e for e in m["ps"] if e["id"] == ho["id"]]) == 1)
    check("po znovupřipojení je pilot ve snímku jen jednou a se jménem", m is not None and entry(m, ho["id"])["n"] == "Věrný Čáp",
          m and m["ps"])
    try:
        async with asyncio.timeout(2):
            while True:
                await old.recv()
    except ConnectionClosed as e:
        check("staré spojení se zavře", e.rcvd is not None and e.rcvd.code == 1000, e.rcvd)
    except TimeoutError:
        check("staré spojení se zavře", False, "nezavřeno")
    await new.close()
    m = await until(obs, lambda m: m.get("t") == "w" and entry(m, ho["id"]) is None)
    check("odchod převzatého pilota ho odebere", m is not None)
    await obs.close()

    # jméno s emoji: řeže se po znacích, ne v půlce emoji
    c = await connect(url, origin=origin)
    hc = json.loads(await c.recv())
    await c.send(json.dumps({"t": "n", "n": "Rychlý Sokol 🦅🦅🦅🦅🦅🦅🦅🦅🦅"}))
    m = await until(c, lambda m: (e := entry(m, hc["id"])) is not None and e["n"].startswith("Rychlý"))
    check("jméno s emoji má 20 znaků", m is not None and entry(m, hc["id"])["n"] == "Rychlý Sokol 🦅🦅🦅🦅🦅🦅🦅", m and entry(m, hc["id"])["n"])
    await c.close()


def main():
    port = free_port()
    env = dict(os.environ, MP_PORT=str(port), MP_LOG="WARNING", MP_MAX_PER_IP="6")
    srv = subprocess.Popen([sys.executable, os.path.join(ROOT, "server", "mp.py")], env=env)
    try:
        base = f"http://127.0.0.1:{port}"
        for _ in range(50):
            try:
                body = urllib.request.urlopen(base + "/mp/health", timeout=1).read().decode()
                break
            except OSError:
                import time
                time.sleep(0.1)
        else:
            check("server nastartoval", False)
            return 1
        check("health endpoint", body.startswith("ok "), body.strip())
        asyncio.run(run(f"ws://127.0.0.1:{port}/mp", "http://localhost:8000"))
    finally:
        srv.terminate()
        srv.wait(5)
    print("Vše v pořádku." if not fails else f"{fails} chyb.")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
