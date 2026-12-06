# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@README.md

## Příkazy

- Testy fyziky a kroužků: `node test/physics.test.js` (bez závislostí, exit 1 při chybě)
- Testy multiplayeru: `server/.venv/bin/python test/mp_test.py` (sám spustí `server/mp.py` na volném portu)
- Lokální běh: `python3 -m http.server` + volitelně `server/.venv/bin/python server/mp.py`
- Nasazení: `deploy/deploy.sh` (nejdřív pustí obě sady testů, při selhání nenasadí). Nasazuje na produkci,
  spouštěj jen na výslovný pokyn.

Žádný build, bundler, npm ani linter. Na produkci jdou jen `index.html`, `sim.js` a `og.jpg`
(rsync s `--delete-excluded`), takže nový soubor pro web musí přibýt i do `deploy/deploy.sh`.

## Architektura

- `sim.js` je IIFE, která vystaví `RCSim` na `window` (prohlížeč) nebo `globalThis` (Node, `require` v testu).
  Nesmí sahat na DOM ani three.js, aby šel testovat bezhlavě. Veřejné API je objekt `G.RCSim = {…}` na konci souboru.
- Souřadnice: tělesová soustava +X dopředu, +Y nahoru, +Z doprava; svět Y nahoru jako three.js.
  Kvaterniony jsou pole `[w, x, y, z]`; three.js má pořadí `(x, y, z, w)`, viz převod v `frame()` v `index.html`.
- Stav letadla `P` (`create`/`reset`/`step`) je obyčejný objekt; vítr a čas jsou v globálním `RCSim.env`
  (test v něm vypíná vítr, turbulenci a termiky).
- Fyzika běží s pevným krokem `DT = 1/600` s akumulátorem ve `frame()` v `index.html`; test používá stejný krok.
  Průlet kroužkem se testuje úsečkou poloh před a po snímku (`gateCross`), ne po krocích fyziky.
- `index.html` je jeden soubor (CSS + HTML + jeden velký `<script>`): scéna, modely, kamery, vstupy, zvuk, HUD,
  závod a klient multiplayeru. Nastavení je v localStorage `rcsim.cfg`, nejlepší časy v `rcsim.scores`.
- Multiplayer protokol (JSON zprávy, zkrácené klíče) je popsaný v docstringu `server/mp.py`. Klient a server
  si musí odpovídat: seznam modelů `MODELS` v `mp.py` musí sedět s `RCSim.MODELS` a změnu formátu stavu
  je potřeba promítnout do `parse_state` v `mp.py` i do `mpSend`/`mpUpdate` v `index.html`.

## Konvence

- Komentáře, texty v UI, README i commity jsou česky.
- Když se změní chování popsané v README (modely, dráhy, limity serveru, nasazení), aktualizuj i README.
