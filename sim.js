// RC letecký simulátor — fyzikální jádro (bez renderování, běží v prohlížeči i v Node).
// Tělesová soustava: +X dopředu, +Y nahoru, +Z doprava. Svět: Y nahoru (jako three.js).
// Kladné ωx = náklon doprava, kladné ωz = nos nahoru, záporné ωy = zatáčení doprava.
(function (G) {
  'use strict';
  const RHO = 1.225, GRAV = 9.81, D2R = Math.PI / 180;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  // ---------- vektory a kvaterniony (pole) ----------
  function qrot(q, v, o) { // o = q * v * q^-1
    const w = q[0], x = q[1], y = q[2], z = q[3];
    const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
    o[0] = v[0] + w * tx + (y * tz - z * ty);
    o[1] = v[1] + w * ty + (z * tx - x * tz);
    o[2] = v[2] + w * tz + (x * ty - y * tx);
    return o;
  }
  function qrotInv(q, v, o) { return qrot([q[0], -q[1], -q[2], -q[3]], v, o); }
  function cross(a, b, o) { const x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0]; o[0] = x; o[1] = y; o[2] = z; return o; }
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  function norm(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; a[0] /= l; a[1] /= l; a[2] /= l; return a; }
  function qFromYawPitch(yaw, pitch) { // yaw kolem světové Y, pak pitch kolem tělesové Z
    const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
    return [cy * cp, sy * sp, sy * cp, cy * sp];
  }

  // ---------- terén ----------
  function terrainH(x, z) {
    let h = 7 * Math.sin(x * 0.006 + 1.3) * Math.cos(z * 0.005 + 0.4)
      + 3.5 * Math.sin(x * 0.013 + z * 0.009 + 2.0) + 1.6 * Math.sin(x * 0.031 - z * 0.027);
    const rz = z + 430 + 35 * Math.sin(x * 0.004);
    h += 75 * Math.exp(-(rz * rz) / (2 * 95 * 95)) * (0.8 + 0.2 * Math.cos(x * 0.003)) + 8;
    const d = Math.hypot(x / 1.7, z * 1.1);
    return h * smooth(110, 250, d);
  }
  function terrainN(x, z, o) {
    const e = 0.5;
    o[0] = -(terrainH(x + e, z) - terrainH(x - e, z)) / (2 * e); o[1] = 1;
    o[2] = -(terrainH(x, z + e) - terrainH(x, z - e)) / (2 * e);
    return norm(o);
  }

  // ---------- vítr: přízemní gradient, turbulence, svahové stoupání, termiky ----------
  const env = { windFrom: 270, windSpeed: 2, turb: 0.3, thermals: true, t: 0 };
  const THERMALS = [[180, -120, 45, 2.6], [-260, 60, 38, 2.2], [40, -330, 55, 3.0], [-120, -520, 50, 2.8]];
  function windBase(o) {
    const a = env.windFrom * D2R;
    o[0] = -Math.sin(a) * env.windSpeed; o[1] = 0; o[2] = Math.cos(a) * env.windSpeed; return o;
  }
  function windAt(x, y, z, o) {
    const t = env.t, U = env.windSpeed, h = terrainH(x, z), agl = Math.max(y - h, 0.2);
    const g = clamp(Math.log(agl / 0.05) / Math.log(40 / 0.05), 0.15, 1.15);
    windBase(o); const bx = o[0], bz = o[2];
    o[0] *= g; o[2] *= g;
    const T = env.turb * (0.35 * U + 0.4);
    o[0] += T * (Math.sin(x * 0.071 + t * 0.9) * 0.5 + Math.sin(z * 0.043 - t * 1.7 + 1) * 0.35 + Math.sin((x + z) * 0.19 + t * 3.1) * 0.25);
    o[2] += T * (Math.sin(z * 0.067 + t * 1.1 + 2) * 0.5 + Math.sin(x * 0.051 + t * 1.3) * 0.35 + Math.sin((x - z) * 0.17 - t * 2.7) * 0.25);
    o[1] = T * 0.6 * (Math.sin(x * 0.083 + z * 0.061 + t * 1.5) * 0.6 + Math.sin(x * 0.21 - z * 0.17 + t * 3.3) * 0.4);
    // svahové stoupání: vzduch kopíruje terén
    const e = 1.5, hx = (terrainH(x + e, z) - terrainH(x - e, z)) / (2 * e), hz = (terrainH(x, z + e) - terrainH(x, z - e)) / (2 * e);
    o[1] += (bx * hx + bz * hz) * 1.4 * Math.exp(-agl / 60);
    if (env.thermals) {
      for (const th of THERMALS) {
        let cx = th[0] + bx * t, cz = th[1] + bz * t;
        cx = ((cx + 900) % 1800 + 1800) % 1800 - 900; cz = ((cz + 900) % 1800 + 1800) % 1800 - 900;
        const d2 = (x - cx) ** 2 + (z - cz) ** 2, r2 = th[2] * th[2];
        const life = 0.6 + 0.4 * Math.sin(t * 0.02 + th[0]);
        o[1] += th[3] * life * (Math.exp(-d2 / r2) - 0.25 * Math.exp(-d2 / (4 * r2))) * clamp(agl / 25, 0, 1);
      }
    }
    return o;
  }

  // ---------- modely ----------
  const MODELS = {
    trainer: {
      name: 'Trenér', desc: 'Hornoplošník s příďovým podvozkem. Stabilní, odpouští chyby.',
      mass: 1.5, I: [0.10, 0.19, 0.13],
      wing: { x: -0.03, y: 0.14, span: 1.46, chord: 0.23, inc: 2.0, dih: 4, panels: 2, ailFrom: 1, ailMax: 16, stall: 15, cd0: 0.014 },
      stab: { x: -0.78, y: 0.03, span: 0.52, chord: 0.15, inc: 0, max: 18 },
      fin: { x: -0.82, y: 0.13, h: 0.2, chord: 0.17, max: 25 },
      motor: { x: 0.46, Tmax: 11, vp: 24, D: 0.25 },
      body: [0.012, 0.07, 0.06],
      gear: [[0.33, -0.2, 0, 1], [-0.1, -0.2, 0.17, 0], [-0.1, -0.2, -0.17, 0]], torque: 0.001, steer: 22,
      hull: [[0.5, 0.02, 0], [-0.86, 0.06, 0], [-0.88, 0.33, 0], [-0.03, 0.19, 0.72], [-0.03, 0.19, -0.72],
        [-0.78, 0.03, 0.26], [-0.78, 0.03, -0.26], [0.47, -0.12, 0], [0.0, -0.08, 0]],
      launch: 'runway', trimV: 14
    },
    aerobat: {
      name: 'Akrobat', desc: 'Dolnoplošník s ostruhou, symetrický profil, velké výchylky a výkon 2:1.',
      mass: 1.3, I: [0.06, 0.14, 0.10],
      wing: { x: -0.02, y: -0.02, span: 1.22, chord: 0.27, inc: 0.3, dih: 0.5, panels: 2, ailFrom: 0, ailMax: 24, stall: 15, cd0: 0.016, sym: true },
      stab: { x: -0.76, y: 0.04, span: 0.48, chord: 0.17, inc: 0, max: 30 },
      fin: { x: -0.8, y: 0.14, h: 0.23, chord: 0.2, max: 35 },
      motor: { x: 0.42, Tmax: 25, vp: 30, D: 0.28 },
      body: [0.014, 0.09, 0.08],
      gear: [[0.12, -0.21, 0.15, 0], [0.12, -0.21, -0.15, 0], [-0.8, -0.06, 0, 1]], steer: 25, torque: 0.002,
      hull: [[0.46, 0.03, 0], [-0.84, 0.06, 0], [-0.86, 0.37, 0], [-0.02, -0.02, 0.61], [-0.02, -0.02, -0.61],
        [-0.76, 0.04, 0.24], [-0.76, 0.04, -0.24], [0.43, -0.14, 0], [0.43, 0.14, 0], [0.0, 0.12, 0]],
      launch: 'runway', trimV: 17
    },
    glider: {
      name: 'Větroň', desc: 'Elektrovětroň s rozpětím 2,4 m. Startuje z ruky, umí termiku i svah.',
      mass: 1.05, I: [0.17, 0.24, 0.09],
      wing: { x: -0.02, y: 0.07, span: 2.4, chord: 0.19, inc: 2.0, dih: 6, panels: 3, ailFrom: 1, ailMax: 20, stall: 14, cd0: 0.010 },
      stab: { x: -0.98, y: 0.05, span: 0.46, chord: 0.11, inc: 0, max: 15 },
      fin: { x: -1.02, y: 0.13, h: 0.18, chord: 0.14, max: 28 },
      motor: { x: 0.42, Tmax: 7, vp: 20, D: 0.25 },
      body: [0.0025, 0.03, 0.03],
      gear: [[0.18, -0.07, 0, 2], [-0.15, -0.06, 0, 2]], steer: 0, torque: 0.001,
      hull: [[0.44, 0, 0], [-1.05, 0.05, 0], [-1.06, 0.3, 0], [-0.02, 0.2, 1.2], [-0.02, 0.2, -1.2],
        [-0.98, 0.05, 0.23], [-0.98, 0.05, -0.23]],
      launch: 'hand', trimV: 10
    },
    jet: {
      name: 'Stíhačka', desc: 'Proudová stíhačka s dmychadlem a šípovým křídlem. Rychlá a hbitá, bez vrtule ale nemá ofukované kormidlo.',
      mass: 1.5, I: [0.045, 0.14, 0.12],
      wing: { x: 0.12, y: -0.01, span: 0.92, chord: 0.3, inc: 1.0, dih: 1, sweep: 35, panels: 2, ailFrom: 1, ailMax: 16, stall: 17, cd0: 0.012, sym: true },
      stab: { x: -0.6, y: 0.0, span: 0.52, chord: 0.16, inc: 0, max: 16 },
      fin: { x: -0.58, y: 0.16, h: 0.2, chord: 0.2, max: 25 },
      motor: { x: -0.66, Tmax: 16, vp: 90, D: 0.09, jet: true }, // dmychadlo: tah s rychlostí skoro neklesá, proud jde za ocas
      body: [0.004, 0.06, 0.06],
      gear: [[0.36, -0.15, 0, 1], [-0.07, -0.15, 0.14, 0], [-0.07, -0.15, -0.14, 0]], torque: 0, steer: 20,
      hull: [[0.64, 0.0, 0], [-0.7, 0.02, 0], [-0.68, 0.28, 0], [-0.21, -0.01, 0.46], [-0.21, -0.01, -0.46],
        [-0.76, 0.0, 0.26], [-0.76, 0.0, -0.26], [0.3, -0.06, 0], [-0.4, -0.05, 0], [0.28, 0.1, 0]],
      launch: 'runway', trimV: 20
    }
  };

  function surf(r, f, n, area, AR, o) {
    const sp = cross(n, f, [0, 0, 0]);
    return Object.assign({ r, f, n, sp, area, a: 2 * Math.PI * AR / (AR + 2), k: 1 / (Math.PI * 0.8 * AR), tau: 0.5, inc: 0, ctrl: null, wash: 0, stall: 16 * D2R, cd0: 0.012, sym: true }, o);
  }
  // úhel nastavení VOP tak, aby byl model vyvážený při def.trimV (ustálený vodorovný let)
  function trimStab(def, S) {
    const wing = S.filter(s => s.wing), stab = S.filter(s => s.dw);
    const Sw = wing.reduce((a, s) => a + s.area, 0), St = stab.reduce((a, s) => a + s.area, 0);
    const q = 0.5 * RHO * def.trimV ** 2, W = def.mass * GRAV;
    let CLw = W / (q * Sw), xw = wing.reduce((a, s) => a + s.r[0] * s.area, 0) / Sw, xt = stab[0].r[0];
    for (let it = 0; it < 4; it++) {
      const Mw = CLw * q * Sw * xw + (wing[0].cm0 || 0) * q * Sw * wing[0].chord;
      const Lt = -Mw / xt;
      CLw = (W - Lt) / (q * Sw);
      const aBody = CLw / (wing[0].a * Math.cos(def.wing.dih * D2R)) - wing[0].inc;
      const aStab = Lt / (q * St * stab[0].a);
      const inc = aStab - aBody + stab[0].dw * CLw;
      for (const s of stab) s.inc = inc;
    }
  }
  function build(def) {
    const S = [], w = def.wing, AR = w.span / w.chord, half = w.span / 2, pw = half / w.panels;
    const wk = def.motor.jet ? 0 : 1, sw = Math.tan((w.sweep || 0) * D2R); // proud dmychadla nic neofukuje
    for (const s of [1, -1]) for (let i = 0; i < w.panels; i++) {
      const zc = s * (i + 0.5) * pw, G = w.dih * D2R;
      S.push(surf([w.x - Math.abs(zc) * sw, w.y + Math.abs(zc) * Math.tan(G), zc], [1, 0, 0], [0, Math.cos(G), -s * Math.sin(G)], pw * w.chord, AR, {
        inc: w.inc * D2R, stall: w.stall * D2R, cd0: w.cd0, tau: 0.42,
        ctrl: i >= w.ailFrom ? ['ail', -s * w.ailMax * D2R] : null, wash: i === 0 ? 0.3 * wk : 0, inner: i === 0, cm0: w.sym ? 0 : -0.05, chord: w.chord, wing: true
      }));
    }
    const st = def.stab, sAR = st.span / st.chord;
    for (const s of [1, -1]) S.push(surf([st.x, st.y, s * st.span / 4], [1, 0, 0], [0, 1, 0], st.span * st.chord / 2, sAR, {
      inc: st.inc * D2R, ctrl: ['ele', -st.max * D2R], wash: 0.4 * wk, stall: 18 * D2R, dw: 2 / (Math.PI * AR) }));
    trimStab(def, S);
    const fn = def.fin;
    S.push(surf([fn.x, fn.y, 0], [1, 0, 0], [0, 0, 1], fn.h * fn.chord, 2 * fn.h / fn.chord, {
      ctrl: ['rud', -fn.max * D2R], wash: 0.6 * wk, stall: 20 * D2R }));
    const n = def.gear.length, m = def.mass;
    const contacts = [];
    for (const g of def.gear) {
      const k = m * GRAV / (n * 0.012);
      contacts.push({ r: [g[0], g[1], g[2]], kind: g[3] === 2 ? 'skid' : 'wheel', steer: g[3] === 1, k, c: 2 * 0.7 * Math.sqrt(k * m / n) });
    }
    for (const h of def.hull) {
      const k = m * GRAV / 0.006;
      contacts.push({ r: h, kind: 'hull', k, c: 2 * 0.5 * Math.sqrt(k * m * 0.12) });
    }
    return { S, contacts, propA: Math.PI * def.motor.D * def.motor.D / 4 };
  }

  function create(id, opts) {
    const def = MODELS[id], B = build(def);
    const P = {
      id, def, S: B.S, C: B.contacts, propA: B.propA,
      p: [0, 0, 0], v: [0, 0, 0], q: [1, 0, 0, 0], w: [0, 0, 0],
      dfl: { ail: 0, ele: 0, rud: 0 }, rpm: 0, wash: 0, thrust: 0, crashed: false, crashMsg: '',
      onGround: false, airspeed: 0, alpha: 0, agl: 0, gload: 1, propAngle: 0
    };
    reset(P, opts);
    return P;
  }
  function reset(P, opts) {
    const def = P.def, o = opts || {};
    const x = o.x ?? 70, z = o.z ?? 0, yaw = o.yaw ?? Math.PI; // čelem k -X
    P.q = qFromYawPitch(yaw, 0); P.w = [0, 0, 0]; P.rpm = 0; P.crashed = false; P.crashMsg = '';
    P.dfl = { ail: 0, ele: 0, rud: 0 };
    if (def.launch === 'hand' && !o.ground) {
      // hod z ruky vedle pilota
      P.q = qFromYawPitch(yaw, 4 * D2R);
      const f = qrot(P.q, [1, 0, 0], [0, 0, 0]);
      const hx = o.handX ?? 2, hz = o.handZ ?? 16;
      P.p = [hx, terrainH(hx, hz) + 2.0, hz];
      P.v = [f[0] * 10, f[1] * 10 + 0.3, f[2] * 10];
    } else {
      let lo = 0; for (const c of P.C) if (c.kind !== 'hull') lo = Math.min(lo, c.r[1]);
      P.p = [x, terrainH(x, z) - lo + 0.02, z]; P.v = [0, 0, 0];
    }
    P.flightTime = 0;
  }

  // ---------- krok simulace ----------
  const tA = [0, 0, 0], tB = [0, 0, 0], tC = [0, 0, 0], tW = [0, 0, 0], tN = [0, 0, 0];
  function step(P, inp, dt) {
    const def = P.def, q = P.q;
    env.t += dt;
    const Fw = [0, -def.mass * GRAV, 0], Mb = [0, 0, 0];
    // servo zpoždění
    const rate = 7 * dt;
    for (const ch of ['ail', 'ele', 'rud']) {
      const tgt = P.crashed ? P.dfl[ch] : clamp(inp[ch] || 0, -1, 1);
      P.dfl[ch] += clamp(tgt - P.dfl[ch], -rate, rate);
    }
    // motor
    const thr = P.crashed ? 0 : clamp(inp.thr || 0, 0, 1);
    P.rpm += (thr - P.rpm) * Math.min(1, dt / 0.18);
    // vzduch u těžiště
    windAt(P.p[0], P.p[1], P.p[2], tW);
    tA[0] = P.v[0] - tW[0]; tA[1] = P.v[1] - tW[1]; tA[2] = P.v[2] - tW[2];
    const ub = qrotInv(q, tA, [0, 0, 0]);
    const Vf = Math.max(0, ub[0]), m = def.motor;
    const T = m.Tmax * Math.pow(P.rpm, 1.4) * clamp(1 - Vf / m.vp, 0, 1);
    P.thrust = T;
    P.wash = Math.sqrt(Vf * Vf + 2 * T / (RHO * P.propA)) - Vf;
    Mb[0] += -(def.torque ?? 0.004) * T; // reakční moment vrtule
    // trup
    const bf = def.body, fb = [-0.5 * RHO * bf[0] * Math.abs(ub[0]) * ub[0], -0.5 * RHO * bf[1] * Math.abs(ub[1]) * ub[1], -0.5 * RHO * bf[2] * Math.abs(ub[2]) * ub[2]];
    fb[0] += T;
    const Fb = fb; // součet sil v tělesové soustavě
    Mb[1] += 0; Mb[2] += 0;
    // nosné plochy
    let clSum = 0, aSum = 0;
    for (const s of P.S) {
      qrot(q, s.r, tA);
      windAt(P.p[0] + tA[0], P.p[1] + tA[1], P.p[2] + tA[2], tW);
      tA[0] = P.v[0] - tW[0]; tA[1] = P.v[1] - tW[1]; tA[2] = P.v[2] - tW[2];
      const u = qrotInv(q, tA, tB);
      cross(P.w, s.r, tC); u[0] += tC[0] + s.wash * P.wash; u[1] += tC[1]; u[2] += tC[2];
      const us = dot(u, s.sp); u[0] -= us * s.sp[0]; u[1] -= us * s.sp[1]; u[2] -= us * s.sp[2];
      const V2 = dot(u, u); if (V2 < 1e-4) continue;
      const V = Math.sqrt(V2);
      let al = Math.atan2(-dot(u, s.n), dot(u, s.f)) + s.inc;
      if (s.ctrl) al += s.tau * s.ctrl[1] * P.dfl[s.ctrl[0]];
      if (s.dw && aSum) al -= s.dw * clSum / aSum;
      if (al > Math.PI) al -= 2 * Math.PI; else if (al < -Math.PI) al += 2 * Math.PI;
      const aa = Math.abs(al), tst = smooth(s.stall, s.stall + 0.1, aa);
      const lin = s.a * al;
      const CL = lin * (1 - tst) + 1.05 * Math.sin(2 * al) * tst;
      const CD = s.cd0 + s.k * CL * CL + 1.25 * Math.sin(al) ** 2 * tst;
      const qd = 0.5 * RHO * V2 * s.area;
      const d = [-u[0] / V, -u[1] / V, -u[2] / V];
      cross(s.sp, d, tC);
      const F = [qd * (CL * tC[0] + CD * d[0]), qd * (CL * tC[1] + CD * d[1]), qd * (CL * tC[2] + CD * d[2])];
      Fb[0] += F[0]; Fb[1] += F[1]; Fb[2] += F[2];
      cross(s.r, F, tC); Mb[0] += tC[0]; Mb[1] += tC[1]; Mb[2] += tC[2];
      if (s.cm0) Mb[2] += s.cm0 * qd * s.chord;
      if (s.wing) { clSum += CL * s.area; aSum += s.area; }
      if (s.wing && s.r[2] > 0 && s.inner) P.alpha = al;
    }
    qrot(q, Fb, tA); Fw[0] += tA[0]; Fw[1] += tA[1]; Fw[2] += tA[2];
    // kontakt se zemí
    P.onGround = false;
    const steer = (def.steer || 0) * D2R * (P.dfl.rud);
    for (const c of P.C) {
      const pw = qrot(q, c.r, tA); pw[0] += P.p[0]; pw[1] += P.p[1]; pw[2] += P.p[2];
      const h = terrainH(pw[0], pw[2]); let pen = h - pw[1]; if (pen <= 0) continue;
      const N = terrainN(pw[0], pw[2], tN); pen *= N[1];
      cross(P.w, c.r, tB); const vp = qrot(q, tB, [0, 0, 0]); vp[0] += P.v[0]; vp[1] += P.v[1]; vp[2] += P.v[2];
      const vn = dot(vp, N);
      if (!P.crashed) {
        if (c.kind === 'hull' && -vn > 3.2) crash(P, 'Náraz do země (' + (-vn).toFixed(1) + ' m/s)');
        else if (c.kind !== 'hull' && -vn > 4.5) crash(P, 'Tvrdé přistání — podvozek to nevydržel');
        else if (c.kind === 'hull' && !def.motor.jet && c.r[0] > 0.4 && Math.abs(c.r[1]) > 0.1 && P.rpm > 0.15) crash(P, 'Vrtule zasáhla zem');
      }
      let fn = c.k * pen - c.c * vn; if (fn < 0) fn = 0;
      const vt = [vp[0] - vn * N[0], vp[1] - vn * N[1], vp[2] - vn * N[2]];
      const F = [fn * N[0], fn * N[1], fn * N[2]];
      if (c.kind === 'wheel' && !P.crashed) {
        const st = c.steer ? steer : 0;
        const rd = qrot(q, [Math.cos(st), 0, Math.sin(st)], [0, 0, 0]);
        const rn = dot(rd, N); rd[0] -= rn * N[0]; rd[1] -= rn * N[1]; rd[2] -= rn * N[2]; norm(rd);
        const ld = cross(N, rd, [0, 0, 0]);
        const vr = dot(vt, rd), vl = dot(vt, ld);
        const fr = -0.04 * fn * Math.tanh(vr / 0.3), fl = -0.9 * fn * Math.tanh(vl / 0.12);
        for (let i = 0; i < 3; i++) F[i] += fr * rd[i] + fl * ld[i];
      } else {
        const mu = c.kind === 'skid' ? 0.35 : 0.6, vm = Math.hypot(vt[0], vt[1], vt[2]);
        if (vm > 1e-6) { const f = -mu * fn * Math.tanh(vm / 0.15) / vm; for (let i = 0; i < 3; i++) F[i] += f * vt[i]; }
      }
      if (c.kind !== 'hull') P.onGround = true;
      Fw[0] += F[0]; Fw[1] += F[1]; Fw[2] += F[2];
      const fbd = qrotInv(q, F, tC); cross(c.r, fbd, tC); Mb[0] += tC[0]; Mb[1] += tC[1]; Mb[2] += tC[2];
    }
    // integrace (semi-implicitní Euler)
    const I = def.I, w = P.w;
    const Iw = [I[0] * w[0], I[1] * w[1], I[2] * w[2]], gyro = cross(w, Iw, [0, 0, 0]);
    for (let i = 0; i < 3; i++) {
      w[i] += (Mb[i] - gyro[i]) / I[i] * dt;
      w[i] *= 1 - 0.02 * dt;
      P.v[i] += Fw[i] / def.mass * dt;
    }
    if (P.crashed && P.onGround === false) { /* volný pád trosek */ }
    for (let i = 0; i < 3; i++) P.p[i] += P.v[i] * dt;
    const qw = q[0], qx = q[1], qy = q[2], qz = q[3], hx = 0.5 * dt * w[0], hy = 0.5 * dt * w[1], hz = 0.5 * dt * w[2];
    q[0] += -qx * hx - qy * hy - qz * hz; q[1] += qw * hx + qy * hz - qz * hy;
    q[2] += qw * hy + qz * hx - qx * hz; q[3] += qw * hz + qx * hy - qy * hx;
    const ql = Math.hypot(q[0], q[1], q[2], q[3]); for (let i = 0; i < 4; i++) q[i] /= ql;
    // telemetrie
    P.airspeed = Math.hypot(ub[0], ub[1], ub[2]);
    P.agl = P.p[1] - terrainH(P.p[0], P.p[2]);
    const accB = qrotInv(q, [Fw[0], Fw[1] + def.mass * GRAV, Fw[2]], tA);
    P.gload = accB[1] / (def.mass * GRAV);
    P.propAngle += P.rpm * 160 * dt;
    if (!P.onGround && !P.crashed) P.flightTime += dt;
    if (!P.crashed && (Math.abs(P.p[0]) > 2400 || Math.abs(P.p[2]) > 2400)) crash(P, 'Model ztracen z dohledu');
  }
  function crash(P, msg) { P.crashed = true; P.crashMsg = msg; P.crashT = env.t; }

  // ---------- dráhy s kroužky ----------
  // Kroužek: [x, z, výška nad terénem, poloměr, (směr průletu ve stupních: 0 = +X/východ, 90 = +Z/jih)].
  // Bez směru se kroužek natočí podle spojnice sousedních kroužků. Proletět jde oběma směry.
  // Dráhy jsou kreslené pro vzlet na západ (−X); START leží na prodloužení dráhy, kam model po vzletu
  // přirozeně stoupá. Při vzletu na východ se použije zrcadlová verze (gatesE).
  // Všechny leží před plotem (z < 15), do 230 m od pilota a mimo les.
  const COURSE_DEF = {
    easy: { name: 'Lehká', desc: 'Šest velkých kroužků na širokém oválu, mírné zatáčky. START je rovně za vzletem.', gates: [
      [-60, 3, 15, 7, 180], [-140, -45, 18, 7], [-90, -125, 22, 7], [30, -140, 22, 7], [125, -90, 18, 7], [100, -15, 15, 7]] },
    medium: { name: 'Střední', desc: 'Osm kroužků do osmičky, střídá výšku 10 až 32 m a utahuje zatáčky.', gates: [
      [-60, 3, 16, 4.5, 180], [-140, -55, 20, 4.5], [-95, -125, 28, 4.5], [0, -80, 10, 4.5],
      [80, -30, 12, 4.5], [140, -85, 22, 4.5], [80, -140, 32, 4.5], [-30, -60, 16, 4.5]] },
    hard: { name: 'Těžká', desc: 'Stoupavá zatáčka, střemhlav dolů, přemet dvěma kroužky nad sebou (ten zvládne jen akrobat) a nízký slalom nad dráhou.', gates: [
      [-60, 3, 16, 3, 180], [-140, -45, 14, 3], [-110, -115, 30, 3], [-40, -130, 40, 3], [5, -85, 16, 3],
      [60, -75, 8, 3, 0], [60, -75, 26, 3, 180], [140, -45, 8, 3], [95, -15, 5, 3], [50, -40, 5, 3], [5, -15, 5, 3], [-40, -40, 6, 3]] }
  };
  function makeGates(g) {
    return g.map((a, i) => {
      let nx, nz;
      if (a[4] !== undefined) { nx = Math.cos(a[4] * D2R); nz = Math.sin(a[4] * D2R); }
      else { const p = g[Math.max(0, i - 1)], n = g[Math.min(g.length - 1, i + 1)]; nx = n[0] - p[0]; nz = n[1] - p[1]; }
      const l = Math.hypot(nx, nz) || 1;
      return { c: [a[0], terrainH(a[0], a[1]) + a[2], a[1]], n: [nx / l, 0, nz / l], r: a[3], agl: a[2] };
    });
  }
  const COURSES = {};
  for (const id in COURSE_DEF) {
    const c = COURSE_DEF[id], mirror = c.gates.map(a => [-a[0], a[1], a[2], a[3], a[4] === undefined ? undefined : 180 - a[4]]);
    COURSES[id] = { id, name: c.name, desc: c.desc, gates: makeGates(c.gates), gatesE: makeGates(mirror) };
  }
  // Protne úsečka p0→p1 rovinu kroužku uvnitř jeho poloměru? Vrací podíl délky úsečky (0..1), jinak -1.
  function gateCross(p0, p1, g) {
    const c = g.c, n = g.n;
    const s0 = (p0[0] - c[0]) * n[0] + (p0[1] - c[1]) * n[1] + (p0[2] - c[2]) * n[2];
    const s1 = (p1[0] - c[0]) * n[0] + (p1[1] - c[1]) * n[1] + (p1[2] - c[2]) * n[2];
    if (s0 === s1 || (s0 > 0 && s1 > 0) || (s0 < 0 && s1 < 0)) return -1;
    const t = s0 / (s0 - s1);
    const d = Math.hypot(p0[0] + (p1[0] - p0[0]) * t - c[0], p0[1] + (p1[1] - p0[1]) * t - c[1], p0[2] + (p1[2] - p0[2]) * t - c[2]);
    return d <= g.r ? t : -1;
  }

  G.RCSim = { MODELS, COURSES, gateCross, env, terrainH, terrainN, windAt, windBase, create, reset, step, qrot, qrotInv, D2R };
})(typeof window !== 'undefined' ? window : globalThis);
