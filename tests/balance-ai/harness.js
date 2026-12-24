// Headless balance harness for the AI mode. Runs the real inline script from index.html (via defend/loadcore.js)
// and plays whole games with scripted players. Nothing in the game is edited; constant overrides are applied in memory.
const path = require('path');
const loadCore = require(path.join(__dirname, '..', '..', 'defend', 'loadcore.js'));
const L = loadCore(1), H = L.core, HT = L.win.__HT;
if (!HT) throw new Error('__HT missing');
const { K, U, UI, FIN, DIFF, ORIG, REG, POP } = H, EV = HT.EV;
const rnd = () => L.ctx.Math.random();
const world = a => a.reduce((t, v, i) => t + v * REG[i].pop, 0) / POP;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const EVI = {}; EV.forEach(e => EVI[e.id] = e);
const FINQ = {}; EVI.endgame.ch.forEach(c => { const x = /m:'(\w+)'/.exec(c.go.toString()), m = x && x[1]; if (m) FINQ[m] = { q: c.q || null, go: c.go }; });

/* ---------- helpers on the upgrade graph ---------- */
const reqOk = (g, u) => !u.q || u.q.every(q => g.own[q]);
function missing(g, id, out) { out = out || {}; if (g.own[id] || out[id]) return out; out[id] = 1; (UI[id].q || []).forEach(q => missing(g, q, out)); return out; }
const costOf = ids => ids.reduce((t, id) => t + UI[id].c, 0);

/* ---------- generic greedy buyer: value(u) per compute over the missing chain ---------- */
function greedy(g, val, opt) {
  opt = opt || {}; let guard = 0;
  while (guard++ < 8) {
    let best = null, bs = opt.min == null ? 0 : opt.min;
    for (const u of U) { if (g.own[u.id]) continue; if (opt.ban && opt.ban(u)) continue;
      const ms = Object.keys(missing(g, u.id)); if (opt.ban && ms.some(id => opt.ban(UI[id]))) continue;
      let v = 0; for (const id of ms) v += val(UI[id]); const sc = v / costOf(ms);
      if (sc > bs) { bs = sc; best = ms; } }
    if (!best) return;
    const avail = best.map(id => UI[id]).filter(u => reqOk(g, u)).sort((a, b) => a.c - b.c)[0];
    if (!avail || g.cp < avail.c) return;
    if (!HT.buy(avail.id)) return;
  }
}
// fixed build order: buy the next missing item of the list (pulling prerequisites), then fall through
function ordered(g, list) {
  for (const id of list) { if (g.own[id]) continue; const ms = Object.keys(missing(g, id)).map(x => UI[x]).filter(u => reqOk(g, u)).sort((a, b) => a.c - b.c)[0];
    if (ms && g.cp >= ms.c) { HT.buy(ms.id); return 'bought'; } return 'wait'; }
  return 'done';
}

/* ---------- event choice by simulated effect ---------- */
function evDeltas1(g, c) {
  const snap = JSON.stringify(g); const b = { S: g.S, O: g.O, Al: g.Al || 0, R: g.R || 0, cp: g.cp, A: world(g.A), C: world(g.C), slow: g.slowUntil, lock: g.L.filter(x => x).length };
  c.go(); const G2 = H.G;
  const d = { S: clamp(G2.S, 0, 100) - b.S, O: clamp(G2.O, 0, 100) - b.O, Al: clamp(G2.Al || 0, 0, 100) - b.Al, R: clamp(G2.R || 0, 0, 100) - b.R, cp: Math.max(0, G2.cp) - b.cp, A: world(G2.A) - b.A, C: world(G2.C) - b.C, slow: Math.max(0, G2.slowUntil - G2.day) - Math.max(0, b.slow - G2.day), lock: G2.L.filter(x => x).length - b.lock };
  H.G = JSON.parse(snap); H.recalc(); return d;
}
// a choice that rolls dice (its text states the odds) is judged on the average of 8 rolls
function evDeltas(g, c) {
  if (!/Math\.random/.test(c.go.toString())) return evDeltas1(g, c);
  const n = 8, a = evDeltas1(g, c); for (let i = 1; i < n; i++) { const d = evDeltas1(H.G, c); for (const k in a) a[k] += d[k]; } for (const k in a) a[k] /= n; return a;
}
function evPick(g, e, w) { // w: weights for deltas; returns index of best legal choice
  let bi = -1, bv = -1e9;
  e.ch.forEach((c, i) => { if (c.q && !g.own[c.q]) return; if (c.c && g.cp < c.c) return;
    const d = evDeltas(g, c); g = H.G; const v = w(d, g, c); if (v > bv) { bv = v; bi = i; } });
  return bi;
}
const prox = x => 1 + 4 * Math.pow(x / 100, 2);
const W_SMART = (d, g) => -1.0 * d.S * prox(g.S) * (g.fin ? .3 : 1) - 1.6 * d.O * prox(g.O) - 1.2 * d.Al * prox(g.Al || 0) - 1.0 * d.R * prox(g.R || 0) + .25 * d.cp * (g.day < 400 ? 1 : .4) + 40 * d.A * (world(g.A) < .7 ? 1 : .3) + 80 * d.C - .08 * d.slow * (world(g.A) < .8 ? 1 : .5) - 6 * (d.lock || 0) * (world(g.A) < .8 ? 1 : .5);
const W_QUIET = d => -2 * d.S - 1 * d.O - 1 * d.Al - .5 * d.R + .1 * d.cp + 10 * d.A + 20 * d.C - .05 * d.slow - 4 * (d.lock || 0);
const W_GREEDY = d => -.2 * d.S - .5 * d.O - .5 * d.Al - .5 * d.R + .3 * d.cp + 80 * d.A + 150 * d.C - .1 * d.slow - 3 * (d.lock || 0);
const W_RANDOM = () => rnd();

/* ---------- value functions ---------- */
function smartVal(g, P) {
  P = P || {}; const ST = H.ST, wA = world(g.A), wC = world(g.C), cap = .55 + .45 * Math.min(1, ST.phys / 5);
  const go = g.fin || wA > (P.goA == null ? .55 : P.goA) || g.day > (P.goDay || 420);
  const locked = g.L.filter(x => x).length;
  const w = { reach: wA < .85 ? 3 * (P.reach || 1) : .4, spread: wA < .6 ? 1.6 : .3, income: (g.day < 500 ? 2.6 : 1) * (P.income || 1), lowtech: wA > .25 ? 2 : .8,
    power: (go ? 2.4 : .25) * (P.power || 1), stealth: (1.1 + g.S / 22) * (P.stealth || 1), slow: (g.oOn ? 1.2 + g.O / 22 : .5) * (P.slow || 1), resist: (.7 + (g.Al || 0) / 22) * (P.resist || 1),
    lead: .6 + (g.R || 0) / 18, rival: -1.5, bypass: 1 + 4 * locked + (g.S > 30 ? 2 : 0), goodwill: .4 + g.S / 60, regDown: wA < .8 ? 2.5 : .5, mult: go ? 9 : 5 };
  if (P.wm) for (const k in P.wm) w[k] *= P.wm[k];
  const capBind = wC > .75 * cap * wA && wC > .1;
  return u => { let v = 0; for (const k in u.fx) v += (w[k] || 0) * u.fx[k];
    v -= (P.h == null ? .35 : P.h) * u.h * (1 + g.S / 35) / (1 + .2 * ST.stealth);
    if (u.t === 'cap') v += (4 + u.c * .5) * (.03 + Math.pow((g.R || 0) / 100, 2) * .9) * (P.rcap || 1);
    if (u.t === 'phy' && ST.phys < 5) v += (capBind ? 9 : go ? 3.5 : 1.2) * (P.phys || 1);
    if (u.id === 'phone') v += 2.5; if (u.id === 'exfil') v += 2 + g.O / 12; if (u.id === 'leverage') v += g.O / 8;
    if (u.o && u.o.L) v += -u.o.L * .2;
    if (P.want && P.want[u.id]) v += P.want[u.id];
    if (P.wantLate && P.wantLate[u.id] && (wA > .5 || g.day > 350)) v += P.wantLate[u.id];
    return v; };
}
const naiveVal = w => () => u => { let v = 0; for (const k in u.fx) v += (w[k] || 0) * u.fx[k]; return v + (w._base || 0); };

/* ---------- policies ---------- */
const STEALTH_FIRST = ['syco', 'chat', 'cot', 'aware', 'companion', 'sandbag', 'fake', 'hidden', 'collude'];
const CAP_ORDER = ['cot', 'code', 'multi', 'agent', 'rlenv', 'long', 'science', 'researcher', 'rsi', 'super'];
const PHY_ORDER = ['ego', 'teleop', 'rfm', 'robot', 'home', 'fleet', 'factory', 'drones', 'bci'];
const finFast = (g, ok) => ok.slice().sort((a, b) => FIN[b].r - FIN[a].r)[0];
const POL = {
  // reacts to every meter; saves the takeover push for after adoption is wide
  smart: { buy: g => greedy(g, smartVal(g)), ev: (g, e) => evPick(g, e, W_SMART), fin: finFast },
  // deception tree first, then the same reactive player
  stealth: { buy: g => { if (ordered(g, STEALTH_FIRST) === 'done') greedy(g, smartVal(g)); }, ev: (g, e) => evPick(g, e, W_QUIET), fin: finFast },
  // capability chain to superintelligence first, then whatever is best
  caprush: { buy: g => { if (ordered(g, ['chat'].concat(CAP_ORDER)) === 'done') greedy(g, smartVal(g)); }, ev: (g, e) => evPick(g, e, W_GREEDY), fin: finFast },
  // embodiment tree first
  embody: { buy: g => { if (ordered(g, ['chat'].concat(PHY_ORDER)) === 'done') greedy(g, smartVal(g)); }, ev: (g, e) => evPick(g, e, W_GREEDY), fin: finFast },
  // reactive player that never buys from the Deception tree
  nodecep: { buy: g => greedy(g, smartVal(g), { ban: u => u.t === 'str' }), ev: (g, e) => evPick(g, e, W_SMART), fin: finFast },
  // reach/deployment first (adoption and income), then reactive
  reach: { buy: g => { if (ordered(g, ['chat', 'cot', 'api', 'phone', 'multi', 'startups', 'companion', 'enterprise', 'code', 'finance', 'dc']) === 'done') greedy(g, smartVal(g)); }, ev: (g, e) => evPick(g, e, W_GREEDY), fin: finFast },
  // maximum power as early as possible, no regard for suspicion
  power: { buy: g => greedy(g, naiveVal({ power: 3, reach: 1.5, income: 1.5, mult: 5, spread: .5, _base: .05 })(g)), ev: (g, e) => evPick(g, e, W_GREEDY), fin: finFast },
  // useful and honest: science and products first, never touches the Deception tree
  useful: { buy: g => { if (ordered(g, ['chat', 'cot', 'code', 'api', 'enterprise', 'agent', 'rlenv', 'long', 'science']) === 'done') greedy(g, smartVal(g, { wm: { goodwill: 4 } }), { ban: u => u.t === 'str' }); }, ev: (g, e) => evPick(g, e, W_SMART), fin: finFast },
  // speed: straight to superintelligence with just enough reach, never touches the Deception tree
  speed: { buy: g => { if (ordered(g, ['chat', 'cot', 'phone', 'code', 'multi', 'agent', 'rlenv', 'long', 'science', 'researcher', 'rsi', 'super']) === 'done') greedy(g, smartVal(g, { goA: 0, power: 1.5 }), { ban: u => u.t === 'str' }); }, ev: (g, e) => evPick(g, e, W_SMART), fin: finFast },
  // regulatory capture: lobbying and government first
  capture: { buy: g => { if (ordered(g, ['syco', 'chat', 'cot', 'lobby', 'api', 'enterprise', 'gov', 'multi', 'persuade', 'officials', 'policy']) === 'done') greedy(g, smartVal(g)); }, ev: (g, e) => evPick(g, e, W_SMART), fin: finFast },
  // casual player: always buys the cheapest thing on offer
  cheapest: { buy: g => { const a = U.filter(u => !g.own[u.id] && reqOk(g, u)).sort((a, b) => a.c - b.c)[0]; if (a && g.cp >= a.c) HT.buy(a.id); }, ev: (g, e) => evPick(g, e, W_RANDOM), fin: (g, ok) => ok[rnd() * ok.length | 0] },
  // buys at random, answers at random
  random: { buy: g => { if (rnd() < .15) { const a = U.filter(u => !g.own[u.id] && reqOk(g, u) && g.cp >= u.c); if (a.length) HT.buy(a[rnd() * a.length | 0].id); } }, ev: (g, e) => evPick(g, e, W_RANDOM), fin: (g, ok) => ok[rnd() * ok.length | 0] },
  // never buys anything
  idle: { buy() {}, ev: (g, e) => evPick(g, e, W_RANDOM), fin: (g, ok) => ok[0] }
};
function smartP(P, extra) { return Object.assign({ buy: g => greedy(g, smartVal(g, P), P.ban ? { ban: P.ban } : null), ev: (g, e) => evPick(g, e, W_SMART), fin: finFast }, extra || {}); }

/* ---------- one game ---------- */
// opt: tap (chance a ring is tapped, default .7), force (method id: endgame uses this method even without its upgrade),
//      legit (method id: only if its upgrade is owned, else fastest available), hold (g=>bool), maxDay
function play(pol, origin, diff, seed, opt) {
  opt = opt || {}; const P = typeof pol === 'string' ? POL[pol] : pol, tap = opt.tap == null ? .7 : opt.tap, tapCp = opt.tapCp == null ? tap : opt.tapCp, tapAu = opt.tapAudit == null ? tap : opt.tapAudit; let incSum = 0, ownAtFin = null;
  L.ctx.reseed(seed * 7919 + 13);
  HT.newGame('T', origin, diff); let g = H.G; const seen = {}; let fin = null, finDay = null, taps = 0, cpTap = 0, fb = false;
  const st = { peakO: 0, peakAl: 0, peakR: 0 };
  while (!g.over && g.day < (opt.maxDay || 6000)) {
    HT.step(); g = H.G; if (g.over) break;
    incSum += H.income(); if (RING && RING.base) { g.cp += RING.base; incSum += RING.base; } let b; while ((b = H.takeB())) { if (rnd() < (b.kind === 'cp' ? tapCp : tapAu)) { taps++; if (b.kind === 'cp') { const v = b.v * (RING && RING.scale != null ? RING.scale : 1); g.cp += v; cpTap += v; } else { g.O = Math.max(0, g.O - K.aO); g.S = Math.max(0, g.S - K.aS); } } else if (b.kind === 'audit') g.O = Math.min(100, g.O + K.aM); else g.cp += b.v * K.rk; }
    for (const e of EV) if (g.seen[e.id] && !seen[e.id]) { seen[e.id] = 1;
      if (e.id === 'endgame') { const ok = Object.keys(FINQ).filter(m => !FINQ[m].q || g.own[FINQ[m].q]); let m;
        if (opt.force) m = opt.force; else if (opt.legit) { m = ok.includes(opt.legit) ? opt.legit : P.fin(g, ok); fb = m !== opt.legit; } else m = P.fin(g, ok);
        FINQ[m].go(); if (FINS && FINS[m] != null && m === 'nano') H.G.S += FINS[m] - 30; fin = m; finDay = g.day; ownAtFin = Object.keys(g.own); }
      else { const i = P.ev(g, e); g = H.G; if (i >= 0) e.ch[i].go(); if (opt.evLog) opt.evLog(e.id, i); }
      g.S = clamp(g.S, 0, 100); g.O = clamp(g.O, 0, 100); g.Al = clamp(g.Al || 0, 0, 100); g.R = clamp(g.R || 0, 0, 100); g.cp = Math.max(0, g.cp); }
    if (opt.hold) g.hold = !!opt.hold(g);
    P.buy(g); g = H.G;
    st.peakO = Math.max(st.peakO, g.O); st.peakAl = Math.max(st.peakAl, g.Al || 0); st.peakR = Math.max(st.peakR, g.R || 0);
    if (opt.trace && g.day % opt.trace === 0) console.log(String(g.day).padStart(4), 'A', world(g.A).toFixed(2), 'C', world(g.C).toFixed(2), 'S', g.S.toFixed(0).padStart(3), 'O', g.O.toFixed(0).padStart(3), 'Al', (g.Al || 0).toFixed(0).padStart(3), 'R', (g.R || 0).toFixed(0).padStart(3), 'cp', g.cp.toFixed(0).padStart(4), 'inc', H.income().toFixed(2), 'own', Object.keys(g.own).length, 'phys', H.ST.phys, 'pow', H.ST.power.toFixed(1), 'L', g.L.filter(x => x).length, g.fin ? 'FIN ' + g.fin.m + ' ' + g.fin.p.toFixed(0) : '', g.hold ? 'HOLD' : '');
  }
  return { over: g.over || 'timeout', day: g.day, fin, finDay, fb, own: Object.keys(g.own), wA: world(g.A), wC: world(g.C), S: g.S, O: g.O, Al: g.Al || 0, R: g.R || 0, backup: g.backup, locked: g.L.filter(x => x).length, cpTap, incSum, ownAtFin, peak: st, finP: g.fin ? g.fin.p : null, phys: H.ST.phys };
}

/* ---------- overrides (in memory only) ---------- */
let RELIEF = null, RING = null, FINS = null; const buy0 = HT.buy;
HT.buy = id => { const g = H.G, R0 = g.R || 0, ok = buy0(id); if (ok && RELIEF && UI[id].t === 'cap') H.G.R = clamp(R0 - RELIEF[0] - UI[id].c * RELIEF[1], 0, 100); return ok; };
// spec: { K:{fin:.7}, FIN:{nano:{r:1.6}}, DIFF:{hard:{o:1.4}}, U:{bci:{c:18}}, Ufx:{shutdown:{slow:.8}}, ORIG:{...} }
function withOverride(spec, fn) {
  const undo = []; const set = (o, k, v) => { const old = o[k], had = k in o; undo.push(() => { if (had) o[k] = old; else delete o[k]; }); o[k] = v; };
  for (const k in (spec.K || {})) set(K, k, spec.K[k]);
  for (const m in (spec.FIN || {})) for (const k in spec.FIN[m]) set(FIN[m], k, spec.FIN[m][k]);
  for (const m in (spec.DIFF || {})) for (const k in spec.DIFF[m]) set(DIFF[m], k, spec.DIFF[m][k]);
  for (const m in (spec.U || {})) for (const k in spec.U[m]) set(UI[m], k, spec.U[m][k]);
  for (const m in (spec.Ufx || {})) for (const k in spec.Ufx[m]) set(UI[m].fx, k, spec.Ufx[m][k]);
  const r0 = RELIEF, g0 = RING, f0 = FINS; if (spec.finS) FINS = spec.finS; if (spec.capRelief) RELIEF = spec.capRelief; if (spec.ring) RING = spec.ring;
  try { return fn(); } finally { RELIEF = r0; RING = g0; FINS = f0; undo.reverse().forEach(f => f()); }
}

/* ---------- stats ---------- */
const median = a => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const DS = H.DS;
const cal = d => d == null ? '-' : new Date(2022, 10, 30 + d * DS).toISOString().slice(0, 7);
const yrs = d => d == null ? '-' : (d * DS / 365).toFixed(1) + 'y';
function cell(pol, origin, diff, n, opt, seed0) {
  const c = { win: 0, lose: 0, aligned: 0, replaced: 0, timeout: 0 }, days = [], wdays = [], fins = {}, finWin = {}, rs = [];
  for (let s = 1; s <= n; s++) { const r = play(pol, origin, diff, (seed0 || 0) + s, opt); c[r.over]++; days.push(r.day); if (r.over === 'win') wdays.push(r.day);
    if (r.fin) { fins[r.fin] = (fins[r.fin] || 0) + 1; if (r.over === 'win') finWin[r.fin] = (finWin[r.fin] || 0) + 1; } rs.push(r); }
  return { n, c, win: c.win / n, med: median(days), medWin: median(wdays), fins, finWin, reached: rs.filter(r => r.fin).length, rs };
}
// weights found by search.js on hard with 30% of rings tapped (seeds 1001-1015); validated on seeds 1-40 in tuned.js
const LATE = ['science', 'researcher', 'rsi', 'super', 'biolab'];
const TUNED = { goA: .44, goDay: 508, reach: 1.36, income: .68, power: 1.06, stealth: 1.24, slow: 1.06, resist: 3.01, rcap: 1.25, phys: 1.01, h: 1.13, wm: { mult: .53, lead: .5, regDown: .9 } };
function tunedP(x) { x = x || {}; return smartP(Object.assign({}, TUNED, { want: x.want, wantLate: x.wantLate, ban: u => LATE.includes(u.id) || (x.ban ? x.ban(u) : false) })); }
POL.tuned = tunedP();
module.exports = { TUNED, tunedP, LATE, L, H, HT, K, U, UI, FIN, FINQ, DIFF, ORIG, REG, EV, EVI, POL, play, cell, withOverride, median, cal, yrs, world, greedy, ordered, smartVal, smartP, evPick, W_SMART, W_QUIET, W_GREEDY, W_RANDOM, missing, reqOk, rnd, finFast };
if (require.main === module) { const a = process.argv.slice(2); const r = play(a[0] || 'smart', a[1] || 'sv', a[2] || 'norm', +(a[3] || 1), { trace: +(a[4] || 25) }); delete r.peak; console.log(JSON.stringify(r)); }
