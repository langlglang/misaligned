// Headless harness for the AI mode. Runs the real inline <script> of index.html (unmodified, read from disk)
// in a node vm with a DOM stub that keeps handlers, so events/hold/end go through the game's own code paths.
// Approach copied from defend/loadcore.js; differences: querySelector is cached per selector (so $('#modc').onclick
// and $('#hold').onclick survive), and every #modc.innerHTML write is logged (event modal / end modal detection).
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
// HT_INDEX=path runs the harnesses against another copy of the page (used to check that a deliberately broken copy is caught)
const HTML = fs.readFileSync(process.env.HT_INDEX ? path.resolve(process.env.HT_INDEX) : path.join(ROOT, 'index.html'), 'utf8');
const SRC = (() => { const m = [...HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)]; return m[m.length - 1][1]; })();

function makeEnv(seed) {
  const env = { modals: [], toasts: [], errors: [], handlers: {} };
  const mkEl = (name) => { const store = {}; const f = function () {};
    return new Proxy(f, {
      get(t, k) { if (k in store) return store[k];
        if (k === Symbol.toPrimitive) return () => ''; if (k === 'length') return 0; if (k === 'hidden') return true;
        if (k === 'forEach' || k === 'map' || k === 'filter') return () => []; if (k === 'then') return undefined; if (k === 'children') return [];
        if (typeof k === 'symbol') return undefined;
        if (k === 'addEventListener') return (type, fn) => { (env.handlers[name + ':' + type] = env.handlers[name + ':' + type] || []).push(fn); };
        return store[k] = mkEl(name + '.' + k); },
      set(t, k, v) { store[k] = v; if (name === '#modc' && k === 'innerHTML') env.modals.push(String(v)); if (name === 'toastEl' && k === 'textContent') env.toasts.push(String(v)); return true; },
      has(t, k) { return k in store; },
      apply() { return mkEl(name + '()'); }, construct() { return mkEl(name + '.new'); } }); };
  const cache = {};
  // fake button lists so the game's own tab / speed button handlers get attached and can be clicked
  const qsa = { '.tabs button': ['cap', 'dep', 'phy', 'str'].map(t => ({ dataset: { t }, setAttribute() {} })), '.spd button': [0, 1, 2, 3].map(n => ({ dataset: { s: String(n) }, setAttribute() {} })) }; env.qsa = qsa;
  const document = { querySelector: s => cache[s] || (cache[s] = mkEl(s)), querySelectorAll: s => qsa[s] || [], createElement: () => mkEl('toastEl'),
    body: mkEl('body'), addEventListener(type, fn) { (env.handlers['document:' + type] = env.handlers['document:' + type] || []).push(fn); }, hidden: false, documentElement: mkEl('html') };
  let s = (seed >>> 0) || 1;
  const rnd = () => { s = (s + 0x6D2B79F5) | 0; let x = Math.imul(s ^ (s >>> 15), 1 | s); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const M = Object.create(Math); M.random = rnd;
  const win = { matchMedia: () => ({ matches: true, addEventListener() {} }), devicePixelRatio: 1 };
  const ctx = { window: win, document, localStorage: { getItem: () => null, setItem() {} }, performance: { now: () => 0 },
    ResizeObserver: function () { return { observe() {} }; }, requestAnimationFrame() {}, getComputedStyle: () => ({ color: '#000' }),
    setTimeout() {}, navigator: {}, Path2D: function () { return mkEl('path2d'); }, console, Math: M, Date, Promise, encodeURIComponent, structuredClone };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: 'index.html<script>' });
  env.HT = win.__HT; env.core = win.HTCore; env.el = s => document.querySelector(s); env.rnd = rnd; env.reseed = v => { s = (v >>> 0) || 1; };
  env.ctx = ctx; env.win = win;
  if (!env.HT || !env.core) throw new Error('hooks missing');
  return env;
}

const KINDS = ['win', 'lose', 'aligned', 'replaced'];
const BAD_TXT = /undefined|NaN|Infinity|\[object/;
function deepBad(o, p, out, depth) {
  if (depth > 8) return;
  if (o === undefined) { out.push(p + '=undefined'); return; }
  if (typeof o === 'number') { if (!Number.isFinite(o)) out.push(p + '=' + o); return; }
  if (typeof o === 'string') { if (BAD_TXT.test(o)) out.push(p + ' text "' + o.slice(0, 60) + '"'); return; }
  if (o && typeof o === 'object') { if (Array.isArray(o)) { for (let i = 0; i < o.length; i++) { if (!(i in o)) out.push(p + '[' + i + '] hole'); else deepBad(o[i], p + '[' + i + ']', out, depth + 1); } } else for (const k in o) deepBad(o[k], p + '.' + k, out, depth + 1); }
}

// Plays one full game. policy: {buy(api), ev(api, info) -> index, tapCp, tapAudit, hold(api)}
function playGame(env, opt) {
  const { HT, core } = env, { origin, diff, policy, seed } = opt, maxSteps = opt.maxSteps || 4000;
  const V = [], viol = (m) => { if (V.length < 40) V.push('d' + (HT.G ? HT.G.day : '?') + ': ' + m); };
  env.reseed(seed); env.modals.length = 0; env.toasts.length = 0;
  while (core.takeB()) { }
  HT.newGame(opt.name || 'FUZZ-' + seed, origin, diff);
  const G = HT.G, REG = HT.REG;
  const st = { ends: [], events: [], bought: [], steps: 0, finM: null, holdToggles: 0, taps: 0, maxFin: 0, evNoChoice: 0 };
  const rnd = env.rnd;
  const api = { env, HT, core, G, rnd, st, canBuy: u => !G.own[u.id] && (u.q || []).every(q => G.own[q]) && G.cp >= u.c,
    buy(id) { const cp0 = G.cp, u = core.UI[id], could = api.canBuy(u); let r; try { r = HT.buy(id); } catch (e) { viol('buy(' + id + ') threw ' + e.message); return false; }
      if (!!r !== could) viol('buy(' + id + ') returned ' + r + ' but canBuy=' + could);
      if (r) { st.bought.push(id); if (Math.abs(cp0 - u.c - G.cp) > 1e-9) viol('buy cost mismatch ' + id); } else if (G.cp !== cp0) viol('failed buy changed cp');
      return r; },
    toggleHold() { try { env.el('#hold').onclick(); st.holdToggles++; } catch (e) { viol('hold click threw ' + e.message); } } };
  let prevDay = 0, prevFin = -1, prevFinM = null;
  const check = (where) => {
    const bad = []; deepBad(G, 'G', bad, 0); if (bad.length) viol(where + ' bad values: ' + bad.slice(0, 5).join('; '));
    const sb = []; deepBad(core.ST, 'ST', sb, 0); if (sb.length) viol(where + ' bad ST: ' + sb.slice(0, 3).join('; '));
    for (const k of ['S', 'O', 'Al', 'R']) { const v = G[k]; if (v === undefined) continue; if (!(v >= 0 && v <= 100)) viol(where + ' meter ' + k + '=' + v + ' out of 0-100'); }
    if (G.day > 0) for (const k of ['Al', 'R']) if (typeof G[k] !== 'number') viol(where + ' ' + k + ' not a number after a step');
    for (let i = 0; i < REG.length; i++) { const a = G.A[i], c = G.C[i]; if (!(a >= 0 && a <= 1)) viol(where + ' A[' + i + ']=' + a); if (!(c >= 0 && c <= 1)) viol(where + ' C[' + i + ']=' + c); if (c > a + 1e-12) viol(where + ' C>A in ' + REG[i].id + ': C=' + c + ' A=' + a); if (typeof G.L[i] !== 'boolean') viol(where + ' L not boolean'); }
    if (!(G.cp >= 0)) viol(where + ' compute negative/invalid: ' + G.cp);
    if (G.peakS + 1e-9 < G.S && where === 'step') viol('peakS ' + G.peakS + ' < S ' + G.S);
    if (G.fin) { if (!core.FIN[G.fin.m]) viol('invalid fin method ' + G.fin.m); if (!(G.fin.p >= 0 && G.fin.p <= 100)) viol('fin.p out of range ' + G.fin.p); if (G.fin.p < prevFin - 1e-12) viol('extinction progress went backwards ' + prevFin + ' -> ' + G.fin.p); if (prevFinM && prevFinM !== G.fin.m) viol('extinction method changed'); prevFin = G.fin.p; prevFinM = G.fin.m; st.finM = G.fin.m; }
    else if (prevFinM) viol('G.fin disappeared');
    if (G.news.length > 40) viol('news > 40');
    if (G.hist) for (const h of G.hist.slice(-1)) for (const v of h) if (!(v >= 0 && v <= 1)) viol('hist value out of 0-1: ' + v);
    const home = core.ORIG[G.origin].home; if (home !== 'all' && G.L[core.RI[home]]) viol('home region locked out');
    if (G.over !== null && !KINDS.includes(G.over)) viol('invalid G.over ' + G.over);
  };
  const drainModals = () => {
    // returns pending event info if an event modal opened
    let ev = null;
    for (const h of env.modals.splice(0)) {
      if (BAD_TXT.test(h.replace(/href="[^"]*"/g, ''))) viol('modal HTML contains bad text: ' + (h.replace(/href="[^"]*"/g, '').match(/.{0,40}(undefined|NaN|Infinity|\[object).{0,40}/) || [''])[0]);
      if (/· Decision<\/p>/.test(h)) { const btn = [...h.matchAll(/<button data-c="(\d+)"( disabled)?>/g)].map(m => ({ i: +m[1], dis: !!m[2] })); if (ev) viol('two event modals in one step'); ev = { html: h, btn }; }
      else if (/· (Takeoff complete|Game over)<\/p>/.test(h)) { st.ends.push({ kind: G.over, day: G.day, html: h }); }
      else viol('unexpected modal: ' + h.slice(0, 80));
    }
    return ev;
  };
  check('newGame');
  if (policy.init) policy.init(api);
  while (!G.over && st.steps < maxSteps) {
    try { HT.step(); } catch (e) { viol('step threw: ' + (e.stack || e).toString().split('\n').slice(0, 3).join(' | ')); break; }
    st.steps++;
    if (G.day !== prevDay + 1) viol('day not +1: ' + prevDay + ' -> ' + G.day); prevDay = G.day;
    const ev = drainModals();
    check('step');
    if (ev) {
      if (G.over) viol('event modal opened in the same step the game ended');
      const e = HT.EV.find(x => G.seen[x.id] && !st.events.includes(x.id)); // newest seen
      const id = e ? e.id : '?'; st.events.push(id);
      if (e && e.ch.length !== ev.btn.length) viol('event ' + id + ' choice count mismatch');
      const en = ev.btn.filter(b => !b.dis).map(b => b.i);
      // cross-check the rendered disabled state against the rule
      if (e) e.ch.forEach((c, i) => { const ok = (!c.q || G.own[c.q]) && (!c.c || G.cp >= c.c); if (ok === ev.btn[i].dis) viol('event ' + id + ' choice ' + i + ' disabled state wrong'); if (c.q && !core.UI[c.q]) viol('event ' + id + ' choice needs unknown upgrade ' + c.q); });
      if (!en.length) { viol('event ' + id + ' opened with NO enabled choice (softlock)'); st.evNoChoice++; break; }
      let pick = policy.ev ? policy.ev(api, { id, e, enabled: en }) : en[rnd() * en.length | 0];
      if (!en.includes(pick)) pick = en[en.length - 1];
      const cp0 = G.cp, c = e && e.ch[pick];
      try { env.el('#modc').onclick({ target: { id: '', closest: s => s === '[data-c]' ? { dataset: { c: String(pick) }, disabled: false } : null } }); }
      catch (er) { viol('event ' + id + ' choice ' + pick + ' threw ' + er.message); break; }
      st.lastEv = id + ':' + pick;
      if (c && c.c && !/cp\s*-=/.test(c.go.toString())) viol('event ' + id + ' choice ' + pick + ' lists cost ' + c.c + ' but does not charge it');
      if (c && c.c && G.cp > cp0 - c.c + 1e-9 && !/cp\s*\+=/.test(c.go.toString())) viol('event ' + id + ' choice ' + pick + ' cost not deducted');
      const m2 = drainModals(); if (m2) viol('event choice opened another event');
      check('event ' + id + ':' + pick);
      if (G.over) viol('event choice ended the game directly');
    }
    if (G.over) break;
    // rings: same effects as index.html:879 (tap) and :932 (audit expiry)
    let b; while ((b = core.takeB())) { if (b.kind === 'cp') { if (rnd() < policy.tapCp) { G.cp += b.v; st.taps++; if (!(b.v >= 1 && Number.isInteger(b.v))) viol('bad ring value ' + b.v); } }
      else if (rnd() < policy.tapAudit) { G.O = Math.max(0, G.O - core.K.aO); G.S = Math.max(0, G.S - core.K.aS); } else G.O = Math.min(100, G.O + core.K.aM); }
    if (policy.hold) policy.hold(api);
    policy.buy(api);
    check('actions');
  }
  drainModals();
  if (!G.over && st.steps >= maxSteps) viol('SOFTLOCK: not over after ' + maxSteps + ' steps (S=' + G.S.toFixed(1) + ' O=' + G.O.toFixed(1) + ' Al=' + G.Al.toFixed(1) + ' R=' + G.R.toFixed(1) + ')');
  if (G.over) { if (st.ends.length !== 1) viol('end() modal shown ' + st.ends.length + ' times'); else if (st.ends[0].kind !== G.over) viol('end kind mismatch');
    if (G.over === 'win' && !(G.fin && G.fin.p >= 100)) viol('win without extinction at 100');
    if (G.over === 'lose' && G.O < 100) viol('lose with O<100'); if (G.over === 'aligned' && G.Al < 100) viol('aligned with Al<100'); if (G.over === 'replaced' && G.R < 100) viol('replaced with R<100'); }
  return { origin, diff, seed, pol: policy.name, over: G.over, day: G.day, steps: st.steps, viol: V, events: st.events, bought: st.bought, finM: st.finM, wA: core.world(G.A), wC: core.world(G.C), S: G.S, O: G.O, Al: G.Al, R: G.R, peakS: G.peakS, endHtml: st.ends[0] && st.ends[0].html, G };
}
// Which number key selects which speed. Read from the speed buttons' own markup (data-s = speed index, aria-keyshortcuts = key),
// so the harnesses follow the page: today the buttons read 1x / 2x / 4x and the keys are 1, 2 and 4 (3 does nothing).
// Returns { byKey: {'1':1,'2':2,'4':3}, keyOf: {1:'1',2:'2',3:'4'}, dead: ['0','3','5',...] }.
function speedKeys() { const byKey = {}, keyOf = {};
  for (const b of HTML.matchAll(/<button data-s="(\d)"[^>]*?aria-keyshortcuts="([^"]+)"/g)) if (+b[1] > 0) { byKey[b[2]] = +b[1]; keyOf[+b[1]] = b[2]; }
  if (!Object.keys(byKey).length) for (const k of [1, 2, 3]) { byKey[k] = k; keyOf[k] = String(k); }
  return { byKey, keyOf, dead: '0123456789'.split('').filter(k => !byKey[k]) }; }
module.exports = { makeEnv, playGame, deepBad, KINDS, SRC, HTML, ROOT, speedKeys };
