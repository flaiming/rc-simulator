// Bezhlavý test fyziky: node test/physics.test.js
require('../sim.js');
const S = globalThis.RCSim, D = 180 / Math.PI;
const dt = 1 / 600;
function euler(P) { // roll, pitch, heading ve stupních
  const f = S.qrot(P.q, [1, 0, 0], [0, 0, 0]), r = S.qrot(P.q, [0, 0, 1], [0, 0, 0]);
  return { pitch: Math.asin(f[1]) * D, roll: -Math.asin(r[1]) * D, hdg: Math.atan2(f[2], f[0]) * D };
}
function run(P, sec, inpFn) { const n = Math.round(sec / dt); for (let i = 0; i < n; i++) S.step(P, inpFn(i * dt), dt); }
function air(id, speed = 15, alt = 80) { // model ve vzduchu v přímém letu směrem -X
  const P = S.create(id); P.p = [300, alt, 0]; P.v = [-speed, 0, 0]; P.rpm = 0.5; return P;
}
const fmt = (P) => { const e = euler(P); return `alt ${P.p[1].toFixed(1)} v ${P.airspeed.toFixed(1)} pitch ${e.pitch.toFixed(1)} roll ${e.roll.toFixed(1)} hdg ${e.hdg.toFixed(0)} w ${P.w.map(x => x.toFixed(2))} ${P.crashed ? 'CRASH ' + P.crashMsg : ''}`; };
let fails = 0; const check = (name, ok, info) => { console.log((ok ? 'OK  ' : 'FAIL') + ' ' + name + '  | ' + info); if (!ok) fails++; };
S.env.windSpeed = 0; S.env.turb = 0; S.env.thermals = false;

const V0 = { trainer: 15, aerobat: 15, glider: 11, jet: 22 }; // rozumná cestovní rychlost
for (const id of ['trainer', 'aerobat', 'glider', 'jet']) {
  console.log('--- ' + id);
  // 1) hands-off
  let P = air(id, V0[id]);
  const thr = id === 'glider' ? 0 : 0.5;
  const trace = [];
  run(P, 30, (t) => { if (Math.abs(t % 5) < dt) trace.push(fmt(P)); return { thr }; });
  trace.forEach(l => console.log('   ' + l));
  check('hands-off 30 s', !P.crashed && P.airspeed > 6 && P.airspeed < (id === 'jet' ? 50 : 35) && Math.abs(euler(P).roll) < 60, fmt(P));
  // 2) výškovka nahoru
  P = air(id, V0[id]); run(P, 2, () => ({ thr: 0.5 })); let p0 = euler(P).pitch;
  run(P, 0.6, () => ({ thr: 0.5, ele: 0.6 }));
  check('výškovka nahoru → nos nahoru', euler(P).pitch > p0 + 5, `pitch ${p0.toFixed(1)} → ${euler(P).pitch.toFixed(1)}`);
  // 3) křidélka doprava
  P = air(id, V0[id]); run(P, 2, () => ({ thr: 0.5 }));
  run(P, 0.6, () => ({ thr: 0.5, ail: 0.6 }));
  check('křidélka doprava → náklon doprava', euler(P).roll > (id === 'glider' ? 10 : 15), `roll ${euler(P).roll.toFixed(1)}`);
  // 4) směrovka doprava
  P = air(id, V0[id]); run(P, 2, () => ({ thr: 0.5 })); let h0 = euler(P).hdg;
  run(P, 1.0, () => ({ thr: 0.5, rud: 0.7 }));
  let dh = euler(P).hdg - h0; if (dh > 180) dh -= 360; if (dh < -180) dh += 360;
  check('směrovka doprava → zatáčí doprava (hdg roste)', dh > 3, `Δhdg ${dh.toFixed(1)}`);
  // 5) pád: volnoběh + přitažená výškovka
  P = air(id, 14, 150); let minV = 99;
  run(P, 6, () => ({ thr: 0, ele: 1 })); 
  run(P, 0.0001, () => ({}));
  const stallAlt = P.p[1];
  run(P, 6, () => ({ thr: 0.3 }));
  check('pád a vybrání', !P.crashed && P.p[1] > 20 && P.airspeed > 7, `po přetažení alt ${stallAlt.toFixed(1)}, po vybrání ${fmt(P)}`);
}
// 6) vzlet z dráhy
for (const id of ['trainer', 'aerobat', 'jet']) {
  const P = S.create(id); run(P, 1, () => ({}));
  const x0 = P.p[0]; let liftX = null;
  run(P, 12, (t) => { if (liftX === null && P.agl > 0.6) liftX = P.p[0]; return { thr: 1, ele: P.airspeed > 9 ? Math.max(-0.5, Math.min(0.5, (12 - euler(P).pitch) * 0.04)) : 0, ail: Math.max(-0.5, Math.min(0.5, -euler(P).roll * 0.03)) }; });
  check(id + ' vzlet do 150 m dráhy', liftX !== null && Math.abs(liftX - x0) < 150 && !P.crashed, `rozjezd ${liftX === null ? '∞' : Math.abs(liftX - x0).toFixed(0)} m, pak ${fmt(P)}`);
}
// 7) stání na zemi bez plynu
for (const id of ['trainer', 'aerobat', 'jet']) {
  const P = S.create(id); run(P, 5, () => ({}));
  check(id + ' stojí v klidu', !P.crashed && Math.hypot(...P.v) < 0.05 && Math.abs(P.w[0]) < 0.01, fmt(P) + ' agl ' + P.agl.toFixed(3));
}
// 8) hod větroně
{ const P = S.create('glider'); run(P, 3, () => ({})); check('větroň po hodu letí', !P.crashed && P.agl > 0.5, fmt(P)); }
{ const P = S.create('glider'); run(P, 6, () => ({ thr: 1, ele: 0.1 })); check('větroň s motorem stoupá', !P.crashed && P.agl > 8, fmt(P)); }
{ const P = air('glider', 10, 100); run(P, 20, () => ({})); const L = 10 * 20 / (100 - P.p[1]); check('větroň klouzavost > 14', L > 14, 'klouzavost ~' + L.toFixed(1)); }
// 9) kroužky
{
  const g = { c: [0, 20, 0], n: [1, 0, 0], r: 4 };
  check('průlet středem kroužku', Math.abs(S.gateCross([-1, 20, 0], [1, 20, 0], g) - 0.5) < 1e-9, '');
  check('průlet opačným směrem', S.gateCross([1, 21, 1], [-1, 21, 1], g) > 0, '');
  check('mimo kroužek se nepočítá', S.gateCross([-1, 20, 5], [1, 20, 5], g) === -1, '');
  check('let rovnoběžně s kroužkem se nepočítá', S.gateCross([0, 20, -1], [0, 20, 1], g) === -1 && S.gateCross([-2, 20, 0], [-1, 20, 0], g) === -1, '');
  for (const id in S.COURSES) for (const [i, k] of [...S.COURSES[id].gates, ...S.COURSES[id].gatesE].entries()) {
    const [x, y, z] = k.c, px = -k.n[2], pz = k.n[0];
    let clear = 99; for (let a = 0; a < Math.PI * 2; a += 0.1) { const s = Math.cos(a) * k.r, h = y + Math.sin(a) * k.r; clear = Math.min(clear, h - S.terrainH(x + px * s, z + pz * s)); }
    const pil = Math.hypot(x, z - 24), field = Math.hypot(x / 1.7, z * 1.1);
    if (clear < 1.5 || pil > 230 || field > 220 || z > 10) check(`${id} kroužek ${i + 1} na rozumném místě`, false, `spodek ${clear.toFixed(1)} m nad zemí, od pilota ${pil.toFixed(0)} m, pole ${field.toFixed(0)}`);
  }
  // START leží ve směru vzletu: rovné stoupání po vzletu jím proletí (oba směry vzletu)
  for (const east of [false, true]) for (const id of ['trainer', 'aerobat', 'glider', 'jet']) {
    const opts = east ? { x: -70, yaw: 0, handX: -2 } : { x: 70, yaw: Math.PI, handX: 2 }, hit = {};
    const P = S.create(id, opts), sgn = east ? 1 : -1;
    for (let i = 0; i < 600 * 15; i++) {
      // stoupání 8° a mírné srovnání na osu STARTu (z = 3), jako když pilot míří na kroužek
      const e = euler(P), p0 = P.p.slice(), lat = sgn * (P.p[2] - 3), latV = sgn * P.v[2]; // kladně = vpravo od směru letu
      const bank = P.agl > 3 ? Math.max(-20, Math.min(20, (Math.max(-3, Math.min(3, -0.3 * lat)) - latV) * 6)) : 0;
      const ail = Math.max(-0.4, Math.min(0.4, (bank - e.roll) * 0.03));
      S.step(P, { thr: 1, ele: P.airspeed > 9 ? Math.max(-0.5, Math.min(0.5, (8 - e.pitch) * 0.04)) : 0, ail }, dt);
      for (const c in S.COURSES) if (!hit[c] && S.gateCross(p0, P.p, (east ? S.COURSES[c].gatesE : S.COURSES[c].gates)[0]) >= 0) hit[c] = true;
    }
    const need = id === 'glider' ? ['easy'] : ['easy', 'medium'];
    check(`${id} po vzletu na ${east ? 'východ' : 'západ'} proletí STARTem`, need.every(c => hit[c]), 'trefil: ' + Object.keys(hit).join(', '));
  }
  check('kroužky drah nad zemí, před plotem a mimo les', true, Object.values(S.COURSES).map(c => c.name + ' ' + c.gates.length).join(', '));
}
console.log(fails ? fails + ' chyb' : 'vše OK'); process.exit(fails ? 1 : 0);
