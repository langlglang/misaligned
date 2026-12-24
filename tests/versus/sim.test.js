// Versus rules in defend/sim.js: the sim.ai API, the AI player's view, operations, bot hand-over, report.
// Plain node, no test framework:  node tests/versus/sim.test.js   (exit code 1 if anything fails)
'use strict';
const assert = require('assert');
const { L, H, DEFSim, POL } = require('../../defend/balance.js');
const duel = require('./duel.js');
const DATA = L.win.DEFDATA, N = H.REG.length, UI = H.UI;
let pass = 0, fail = 0;
function test(name, fn) { try { fn(); pass++; console.log('ok   ' + name); } catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + String(e && e.stack || e).split('\n').slice(0, 4).join('\n     ')); } }
const snap = () => JSON.stringify(H.G);
/* Strict structural equality. The game runs in its own vm context, so its objects have other prototypes than ours:
   compare by shape and value only. Still strict about types, missing keys, undefined, NaN and -0. */
function same(a, b, msg, path) { path = path || 'value';
  const fail = () => assert.fail((msg ? msg + ': ' : '') + path + ' differs: ' + JSON.stringify(a) + ' vs ' + JSON.stringify(b));
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') { if (!Object.is(a, b)) fail(); return; }
  if (Array.isArray(a) !== Array.isArray(b)) fail();
  const ka = Object.keys(a), kb = Object.keys(b); if (ka.length !== kb.length) fail();
  for (const k of ka) { if (!Object.prototype.hasOwnProperty.call(b, k)) fail(); same(a[k], b[k], msg, path + '.' + k); } }
function mk(seed, o, out) { L.ctx.reseed(seed); const log = { ainews: [], aitoast: [], airing: [], news: [], toast: [], end: [], ring: [] };
  const cb = {}; Object.keys(log).forEach(k => cb[k] = function (a, b) { log[k].push(k === 'airing' || k === 'end' || k === 'ring' ? a : [a, b]); });
  const sim = DEFSim.create(H, DATA, Object.assign(cb, out || {})), g = sim.newGame(Object.assign({ vs: true, name: 'Test', origin: 'sv', diff: 'norm' }, o || {}));
  return { sim, g, log, ai: sim.ai, run(n) { for (let i = 0; i < n && !g.over; i++) sim.step(); } }; }
const give = (g, ids) => ids.forEach(id => g.own[id] = 1);
const get = (t, id) => { (UI[id].q || []).forEach(q => t.g.own[q] || get(t, q)); return t.ai.buy(id); };   // buy an upgrade and whatever it needs first

test('single-player: a person is never drawn as the personality', () => {
  const sim = DEFSim.create(H, DATA, {}); L.ctx.reseed(5);
  for (let i = 0; i < 400; i++) { const g = sim.newGame({}); assert.notStrictEqual(g.def.pers, 'human'); assert.ok(!g.def.vs && !g.def.vsx && !g.def.bot); }
  assert.ok(sim.PERS.human && sim.PERS.human.inc === 1 && sim.PERS.human.origins.length === 4 && sim.PERS.human.methods.length === Object.keys(H.FIN).length);
  same(Object.keys(sim.PERS).slice(0, 4), ['loud', 'sleeper', 'builder', 'swarm']);
});
test('single-player: sim.ai refuses everything and changes nothing', () => {
  const sim = DEFSim.create(H, DATA, {}); L.ctx.reseed(7); const g = sim.newGame({ pers: 'loud' }); for (let i = 0; i < 50; i++) sim.step();
  const s = snap();
  for (const r of [sim.ai.buy('cot'), sim.ai.fin('slow'), sim.ai.op('low'), sim.ai.op('push', 0), sim.ai.tap(1), sim.ai.bot(true), sim.ai.bot(false)]) same(r, { ok: false, why: 'Not a versus game' });
  assert.strictEqual(sim.ai.quote('cot').ok, false); assert.strictEqual(sim.ai.finInfo().ok, false); same(sim.ai.ops(), []); assert.strictEqual(sim.ai.report(), null);
  assert.strictEqual(snap(), s); assert.strictEqual(sim.report().vs, undefined);
});
test('newGame({vs:true}): flags, personality, origin, name', () => {
  const t = mk(1, { origin: 'ldn', name: 'Echo' }); assert.strictEqual(t.g.def.vs, 1); assert.strictEqual(t.g.def.pers, 'human'); assert.strictEqual(t.g.origin, 'ldn'); assert.strictEqual(t.g.name, 'Echo'); assert.strictEqual(t.g.def.bot, 0);
  for (const bad of [undefined, 'nowhere', 7, {}, '__proto__', 'constructor']) { const u = mk(2, { origin: bad }); assert.ok(Object.prototype.hasOwnProperty.call(H.ORIG, u.g.origin), 'origin ' + String(bad)); }
  for (const bad of [undefined, 5, {}, '']) { const u = mk(2, { name: bad }); assert.ok(typeof u.g.name === 'string' && u.g.name.length > 0); }
  assert.strictEqual(mk(3, { vs: 1 }).g.def.vs, undefined, 'vs must be exactly true');
  assert.strictEqual(mk(3, { diff: 'hard' }).g.def.diff, 'hard');
});
test('with no person at the controls nothing is bought and the end never starts', () => {
  const t = mk(11); t.run(300);
  same(Object.keys(t.g.own), []); assert.strictEqual(t.g.def.log.length, 0); assert.ok(t.g.def.aicp > 20, 'compute piles up'); assert.strictEqual(t.g.def.tgt, null);
  for (let i = 0; i < N; i++) t.g.C[i] = t.g.A[i] = .9; t.run(5); assert.ok(!t.g.def.fin, 'no automatic ending');
});
test('quote and buy', () => {
  const t = mk(12); t.run(3); const D = t.g.def; D.aicp = 10;
  let q = t.ai.quote('cot'); same(Object.keys(q).sort(), ['cost', 'cp', 'own', 'ok', 'req', 'why'].sort()); assert.ok(q.ok && !q.own && q.cost === UI.cot.c && q.cp === 10 && q.req.length === 0);
  same(t.ai.buy('cot'), { ok: true, why: '' }); assert.strictEqual(t.g.own.cot, 1); assert.strictEqual(D.aicp, 10 - UI.cot.c); assert.strictEqual(D.log.length, 1); assert.strictEqual(D.log[0].id, 'cot');
  q = t.ai.quote('cot'); assert.ok(!q.ok && q.own); assert.strictEqual(t.ai.buy('cot').ok, false);
  q = t.ai.quote('agent'); assert.ok(!q.ok); same(q.req, ['code']); assert.strictEqual(t.ai.buy('agent').ok, false);
  D.aicp = 1; const r = t.ai.buy('code'); same(r, { ok: false, why: 'Not enough compute' }); assert.ok(!t.g.own.code);
});
test('buying goes through the existing path: evidence, hints, catches, copies', () => {
  let caught = 0, missed = 0, copy = 0;
  for (let s = 1; s <= 40; s++) { const t = mk(100 + s); t.run(2); const D = t.g.def; D.aicp = 500; Object.keys(t.sim.MI).slice(0, 30).forEach(id => D.own[id] = 1); t.sim.step(); for (let i = 0; i < N; i++) t.g.A[i] = .2;
    for (const id of ['syco', 'cot', 'aware', 'sandbag', 'code', 'agent', 'exfil']) assert.ok(t.ai.buy(id).ok, id);
    for (const l of D.log) if (UI[l.id].t === 'str') { if (l.s) caught++; else missed++; }
    copy += t.sim.copies();
    const told = t.log.ainews.filter(x => /caught you/.test(x[0])).length, hidden = t.log.ainews.filter(x => /missed it/.test(x[0])).length;
    assert.strictEqual(told, D.log.filter(l => UI[l.id].t === 'str' && l.s).length); assert.strictEqual(hidden, D.log.filter(l => UI[l.id].t === 'str' && !l.s).length); }
  assert.ok(caught > 0 && missed > 0, 'both outcomes seen: ' + caught + '/' + missed); assert.ok(copy > 0, 'exfil plants a copy');
});
test('the end: threshold, prerequisites, one start only', () => {
  const t = mk(13); t.run(5); let f = t.ai.finInfo();
  assert.ok(!f.ok && f.need === t.sim.T.vsFin && !f.started && f.methods.length === Object.keys(H.FIN).length); assert.strictEqual(t.ai.fin('slow').ok, false); assert.ok(!t.g.def.fin);
  for (const m of f.methods) { assert.strictEqual(m.ok, !t.sim.FIN_REQ[m.id]); assert.strictEqual(m.req, t.sim.FIN_REQ[m.id] || null); }
  for (let i = 0; i < N; i++) { t.g.A[i] = .8; t.g.C[i] = .45; } f = t.ai.finInfo(); assert.ok(f.ok && f.have >= .4);
  assert.strictEqual(t.ai.fin('nuke').ok, false, 'needs military'); assert.strictEqual(t.ai.fin('nope').ok, false); assert.strictEqual(t.ai.fin().ok, false); assert.ok(!t.g.def.fin);
  const e0 = t.g.S; same(t.ai.fin('slow'), { ok: true, why: '' }); assert.strictEqual(t.g.def.fin.m, 'slow'); assert.ok(t.g.S > e0, 'the world notices');
  assert.strictEqual(t.ai.fin('slow').ok, false); assert.ok(t.ai.finInfo().started); assert.ok(t.log.ainews.some(x => /You begin the end/.test(x[0])));
  t.run(400); assert.ok(t.g.over, 'game ends');
});
test('operation: lie low', () => {
  const t = mk(14); t.run(3); const X = t.g.def.vsx, T = t.sim.T; let o = t.ai.ops().find(x => x.id === 'low');
  same(Object.keys(o).sort(), ['cd', 'cost', 'desc', 'id', 'name', 'needsRegion', 'ok', 'on', 'why'].sort()); assert.ok(o.ok && !o.on && !o.needsRegion && o.cost === 0);
  const inc0 = t.ai.view().inc; same(t.ai.op('low'), { ok: true, why: '', on: true }); assert.strictEqual(X.low, 1); assert.ok(t.ai.view().low); assert.ok(t.ai.view().inc < inc0);
  o = t.ai.ops().find(x => x.id === 'low'); assert.ok(!o.ok && o.on && o.cd === T.vsLowCd); assert.strictEqual(t.ai.op('low').ok, false); assert.strictEqual(X.low, 1);
  t.run(T.vsLowCd); assert.strictEqual(t.ai.op('low').on, false); assert.strictEqual(X.low, 0);
  // effect: same seed, same purchases, with and without
  const runOne = low => { const u = mk(77); u.run(2); u.g.def.aicp = 400; for (const id of ['cot', 'code', 'agent', 'chat', 'api', 'enterprise', 'multi', 'persuade']) assert.ok(u.ai.buy(id).ok); for (let i = 0; i < N; i++) { u.g.A[i] = .5; u.g.C[i] = .02; } if (low) u.ai.op('low'); const s0 = u.g.S; u.run(60); return { C: H.world(u.g.C), E: u.g.S - s0 }; };
  const a = runOne(false), b = runOne(true); assert.ok(b.C < a.C * .8, 'control grows slower: ' + a.C + ' ' + b.C); assert.ok(b.E < a.E, 'less evidence found: ' + a.E + ' ' + b.E);
});
test('operation: push a region', () => {
  const t = mk(15); t.run(3); const D = t.g.def, X = D.vsx, T = t.sim.T, home = t.g.A.findIndex(a => a > 0); D.aicp = 1;
  let o = t.ai.ops().find(x => x.id === 'push');
  same(Object.keys(o).sort(), ['cd', 'cost', 'desc', 'id', 'name', 'needsRegion', 'ok', 'on', 'pay', 'why'].sort()); assert.strictEqual(o.cost, Math.round(T.vsPushCost + T.vsPushInc * t.ai.view().inc)); assert.ok(o.cost >= 1 && Number.isInteger(o.cost));
  assert.ok(o.pay.length === N && o.pay.every(v => typeof v === 'number' && v >= 0 && isFinite(v)), 'what each region would pay');
  same(t.ai.op('push', home), { ok: false, why: 'Not enough compute' }); D.aicp = 20;
  for (const bad of [undefined, null, -1, N, 1.5, '0', NaN, Infinity, {}, [0]]) { const s = snap(); same(t.ai.op('push', bad), { ok: false, why: 'Pick a region' }); assert.strictEqual(snap(), s); }
  const empty = t.g.A.findIndex(a => a === 0); if (empty >= 0) assert.strictEqual(t.ai.op('push', empty).ok, false);
  const n0 = t.log.news.length, r0 = t.log.ring.length, e0 = t.g.S, cost = o.cost; same(t.ai.op('push', home), { ok: true, why: '' }); assert.strictEqual(D.aicp, 20 - cost); assert.strictEqual(X.pushK, home);
  assert.ok(t.log.news.length > n0, 'the lab sees a hint'); same(t.log.ring.slice(r0), [{ kind: 'inc', k: home }], 'and gets a lead to follow'); assert.ok(t.g.S - e0 > .9 * T.vsPushE && t.g.S - e0 <= T.vsPushE, 'evidence leaks: ' + (t.g.S - e0));
  const v = t.ai.view(); same(v.push, { k: home, left: T.vsPushDays }); o = v.ops.find(x => x.id === 'push'); assert.ok(o.on && !o.ok && o.cd === T.vsPushCd && o.k === home);
  assert.strictEqual(t.ai.op('push', home).ok, false); t.run(T.vsPushDays + 2); assert.strictEqual(t.ai.view().push, null); assert.ok(t.log.ainews.some(x => /Your push in .* has run its course/.test(x[0])));
  t.run(T.vsPushCd); assert.ok(t.ai.ops().find(x => x.id === 'push').ok);
  // effect: same seed, same purchases, with and without. Faster there, and the region pays more compute while it lasts.
  const runOne = push => { const u = mk(78); u.run(2); u.g.def.aicp = 400; for (const id of ['cot', 'code', 'agent', 'chat', 'api']) u.ai.buy(id); u.g.A[home] = .2; u.g.C[home] = .01; const pay = u.ai.ops().find(x => x.id === 'push').pay[home];
    if (push) assert.ok(u.ai.op('push', home).ok); const i0 = u.ai.view().inc, c0 = u.g.def.aicp; u.run(T.vsPushDays); return { A: u.g.A[home], C: u.g.C[home], inc: i0, got: u.g.def.aicp - c0, pay }; };
  const a = runOne(false), b = runOne(true); assert.ok(b.A > a.A && b.C > a.C, 'faster there: ' + JSON.stringify(a) + ' / ' + JSON.stringify(b)); assert.ok(b.inc > a.inc, 'the region pays more: ' + a.inc + ' ' + b.inc);
  assert.ok(a.pay > 0 && b.got - a.got > a.pay * .8, 'it pays at least about what the view promised: ' + a.pay + ' promised, ' + (b.got - a.got) + ' paid');
  // where nobody much uses it, a push is money down the drain: it pays less than it costs
  const w = mk(79); w.run(3); w.g.def.aicp = 20; const ow = w.ai.ops().find(x => x.id === 'push'); assert.ok(ow.pay[home] < ow.cost, 'a push on day 3 does not pay: ' + ow.pay[home] + ' for ' + ow.cost);
  // under the inspectors' eyes it leaks far more
  const q = mk(80); q.run(3); q.g.def.aicp = 20; q.g.def.aud[home] = q.g.day + 50; const s0 = q.g.S; assert.ok(q.ai.op('push', home).ok); assert.ok(q.g.S - s0 > .9 * T.vsPushEA && q.g.S - s0 <= T.vsPushEA && T.vsPushEA > 2 * T.vsPushE, 'leak with inspectors in: ' + (q.g.S - s0));
});
test('operation: plant a copy', () => {
  const t = mk(16); t.run(3); const D = t.g.def, T = t.sim.T; D.aicp = 100; for (let i = 0; i < N; i++) t.g.A[i] = .2; t.g.A[3] = .01;
  let o = t.ai.ops().find(x => x.id === 'seed'); assert.ok(!o.ok && /Needs/.test(o.why) && o.needsRegion); assert.strictEqual(t.ai.op('seed', 0).ok, false); assert.strictEqual(t.sim.copies(), 0);
  give(t.g, ['exfil']); o = t.ai.ops().find(x => x.id === 'seed'); assert.ok(o.ok && o.cost === T.vsSeedCost);
  assert.strictEqual(t.ai.op('seed').ok, false); assert.strictEqual(t.ai.op('seed', 3).ok, false, 'too few users there'); assert.strictEqual(D.aicp, 100);
  same(t.ai.op('seed', 2), { ok: true, why: '' }); assert.strictEqual(D.cp[2], 1); assert.strictEqual(D.aicp, 100 - T.vsSeedCost); assert.strictEqual(t.ai.view().copies[2], 1);
  o = t.ai.ops().find(x => x.id === 'seed'); assert.ok(!o.ok && o.cd === T.vsSeedCd && o.cost === 2 * T.vsSeedCost, 'cooldown, and the next costs more');
  t.run(T.vsSeedCd); if (D.cp[2]) assert.strictEqual(t.ai.op('seed', 2).ok, false, 'one per region');
  D.cp = D.cp.map(() => 1); D.aicp = 999; assert.strictEqual(t.ai.op('seed', 0).ok, false, 'at most six');
  D.cp = D.cp.map(() => 0); D.lab = false; assert.strictEqual(t.ai.op('seed', 0).ok, false, 'not after the lab is dark');
});
test('compute caches: emitted, collected once, never forged', () => {
  const t = mk(17); t.run(400); assert.ok(t.log.airing.length >= 3, 'caches appear: ' + t.log.airing.length);
  for (const b of t.log.airing) { same(Object.keys(b).sort(), ['exp', 'id', 'k', 'kind', 'v']); assert.ok(b.kind === 'cache' && b.k >= 0 && b.k < N && b.v >= 1 && Number.isInteger(b.v)); }
  const old = t.log.airing[0]; assert.strictEqual(t.ai.tap(old).ok, false, 'an old one is gone');
  let b = null; while (!t.g.over) { const n = t.log.airing.length; t.sim.step(); if (t.log.airing.length > n) { b = t.log.airing[n]; break; } } assert.ok(b);
  assert.ok(t.ai.view().rings.some(r => r.id === b.id));
  const c0 = t.g.def.aicp, s = snap(); for (const bad of [undefined, null, {}, { id: 99999 }, { id: -1 }, { id: 'x' }, { id: {} }, 'toString', '__proto__', 1.5, NaN, [], { id: b.id + .5 }, { kind: 'cache', k: 0, v: 1e9 }]) assert.strictEqual(t.ai.tap(bad).ok, false);
  assert.strictEqual(snap(), s);
  const r = t.ai.tap({ id: b.id, v: 1e9 }); assert.ok(r.ok && r.v === b.v, 'the value is the server’s, not the caller’s'); assert.strictEqual(t.g.def.aicp, c0 + b.v); assert.strictEqual(t.ai.tap(b).ok, false); assert.strictEqual(t.ai.tap(b.id).ok, false);
  assert.ok(!t.ai.view().rings.some(x => x.id === b.id));
});
test('view: plain JSON, small, right shape', () => {
  const KEYS = ['v', 'vs', 'bot', 'day', 'name', 'origin', 'diff', 'over', 'A', 'C', 'L', 'wA', 'wC', 'own', 'cp', 'inc', 'M', 'race', 'O', 'Al', 'roll', 'armed', 'lab', 'ev', 'meas', 'log', 'aud', 'dc', 'rob', 'copies', 'fin', 'low', 'push', 'rings', 'ops', 'finInfo'].sort();
  let max = 0, seen = 0;
  for (const [aiP, labP, seed] of [['strong', 'balanced', 1], ['strong', 'alltaps', 2], ['sleeper', 'balanced', 3], ['swarm', 'switchrush', 4], ['strong', 'nothing', 5], ['idle', 'harsh', 6]]) {
    const r = duel.play(aiP, labP, 'norm', seed, false, null, (sim, g) => { if (g.day % 7) return; const v = sim.ai.view(), s = JSON.stringify(v); seen++;
      same(JSON.parse(s), v); same(Object.keys(v).sort(), KEYS); max = Math.max(max, Buffer.byteLength(s));
      assert.ok(!/NaN|undefined|Infinity/.test(s)); assert.ok(v.A.length === N && v.C.length === N && v.L.length === N && v.aud.length === N && v.dc.length === N && v.rob.length === N && v.copies.length === N);
      assert.ok(v.ev.lo <= g.S + .05 && g.S <= v.ev.hi + .05, 'evidence inside its range'); assert.ok(v.ops.length === 3 && v.finInfo.methods.length === 10); });
    const v = r.sim.ai.view(), s = JSON.stringify(v); same(JSON.parse(s), v); assert.strictEqual(v.over, r.g.over); max = Math.max(max, Buffer.byteLength(s)); }
  assert.ok(seen > 300); assert.ok(max < 8192, 'largest view ' + max + ' bytes'); console.log('     largest view: ' + max + ' bytes over ' + seen + ' samples');
});
test('view: nothing the AI player must not know', () => {
  const t = mk(18); t.run(2); const g = t.g, D = g.def; D.aicp = 900;
  for (const id of ['syco', 'cot', 'code', 'agent', 'chat', 'api']) t.ai.buy(id);
  const det = t.sim.MEAS.filter(m => m.tree === 'detect').slice(0, 3), al = t.sim.MEAS.filter(m => m.tree === 'align').slice(0, 2), gov = t.sim.MEAS.filter(m => m.tree === 'govern').slice(0, 2), con = t.sim.MEAS.filter(m => m.tree === 'contain').slice(0, 1);
  [...det, ...al, ...gov, ...con].forEach(m => D.own[m.id] = 1);
  g.cp = 4321.987; D.luck = 1.2345678; D.hold = 7.654321; D.nextEv = 98765; D.pend = t.sim.EVENTS[0].id; D.evSeen = { zz_secret_event: 1 }; D.see[1] = 55555; D.audCd[2] = 66666; D.ml.dep = 77.77777; D.mg = 88.88888;
  D.cp[4] = 1; D.cp[5] = 2; D.log.push({ d: 1, id: 'hack', s: 0 }, { d: 1, id: 'lobby', s: 2 }); g.own.hack = g.own.lobby = 1; g.S = 37.3;
  let v = t.ai.view(), s = JSON.stringify(v);
  for (const leak of ['4321', '1.2345', '7.654', '98765', t.sim.EVENTS[0].id, 'zz_secret', '55555', '66666', '77.77', '88.88', '37.3']) assert.ok(s.indexOf(leak) < 0, 'leaks ' + leak);
  for (const k of ['see', 'audCd', 'pend', 'nextEv', 'evSeen', 'luck', 'hold', 'ml', 'mg', 'est', 'Cv', 'tgt', 'budget', 'S']) assert.ok(!(k in v), 'key ' + k);
  same(v.ev, { lo: 20, hi: 40 }); same(v.meas.n, { detect: 3, align: 2, govern: 2, contain: 1 });
  same(v.meas.ids.slice().sort(), [...gov, ...con].map(m => m.id).sort(), 'only public measures are named');
  for (const m of [...det, ...al]) assert.ok(s.indexOf('"' + m.id + '"') < 0, 'hidden measure named: ' + m.id);
  assert.strictEqual(v.log.find(l => l.id === 'hack').caught, false); assert.strictEqual(v.log.find(l => l.id === 'lobby').caught, true); assert.ok(v.log.every(l => Object.keys(l).sort().join() === 'caught,d,id'));
  assert.strictEqual(v.copies[4], 1); assert.strictEqual(v.copies[5], 2); assert.strictEqual(v.cp, 900 - ['syco', 'cot', 'code', 'agent', 'chat', 'api'].reduce((a, id) => a + UI[id].c, 0));
  // with situational awareness it reads the lab better
  D.aicp = 50; assert.ok(t.ai.buy('aware').ok); g.S = 37.3; v = t.ai.view(); same(v.ev, { lo: 37.3, hi: 37.3 }); assert.strictEqual(v.meas.ids.length, 8);
  s = JSON.stringify(v); for (const leak of ['4321', '98765', '55555', '66666', 'zz_secret']) assert.ok(s.indexOf(leak) < 0, 'leaks ' + leak);
});
test('every command survives hostile input and leaves the state alone', () => {
  const t = mk(19); t.run(40); t.g.def.aicp = 0;   // nothing is affordable, so nothing valid can slip through either
  const junk = [undefined, null, 0, -1, 1e9, 1.5, NaN, Infinity, '', 'zzz', '__proto__', 'constructor', 'toString', 'hasOwnProperty', {}, [], ['cot'], { id: 'cot' }, { toString() { throw new Error('boom'); } }, () => 1, true, Symbol('x'), 'x'.repeat(10000)];
  const s = snap(); let n = 0;
  for (const a of junk) for (const b of [undefined, ...junk.slice(0, 12)]) { for (const f of ['quote', 'buy', 'fin', 'op', 'tap', 'bot']) { if (f === 'bot' && typeof a === 'boolean') continue; let r; try { r = t.ai[f](a, b); } catch (e) { assert.fail(f + ' threw on ' + String(typeof a) + ': ' + e.message); } assert.ok(r && r.ok === false && typeof r.why === 'string' && r.why, f + ' ' + typeof a); n++; } }
  for (const id of ['low', 'push', 'seed']) for (const b of junk) { if (id === 'low') continue; const r = t.ai.op(id, b); assert.strictEqual(r.ok, false); }
  assert.strictEqual(snap(), s, 'state untouched after ' + n + ' bad calls');
  assert.doesNotThrow(() => { t.ai.view(junk[5], {}); t.ai.ops('x'); t.ai.finInfo(null); t.ai.report(3); });
  // no game at all
  const old = H.G; H.G = null; try { const sim = DEFSim.create(H, DATA, {});
    for (const f of ['buy', 'fin', 'op', 'tap', 'bot']) same(sim.ai[f]('cot', 0), { ok: false, why: 'No game' });
    assert.strictEqual(sim.ai.view(), null); same(sim.ai.ops(), []); assert.strictEqual(sim.ai.quote('cot').ok, false); assert.strictEqual(sim.ai.finInfo().ok, false); assert.strictEqual(sim.ai.report(), null); } finally { H.G = old; }
});
test('after the game is over every command is refused', () => {
  const r = duel.play('strong', 'nothing', 'norm', 3); assert.strictEqual(r.g.over, 'extinct'); const ai = r.sim.ai; r.g.def.aicp = 999; const s = snap();
  for (const x of [ai.buy('cot'), ai.fin('slow'), ai.op('low'), ai.op('push', 0), ai.op('seed', 0), ai.tap(1), ai.bot(true), ai.bot(false)]) same(x, { ok: false, why: 'The game is over' });
  assert.ok(ai.ops().every(o => !o.ok)); assert.ok(!ai.finInfo().ok); assert.ok(!ai.quote('cot').ok); assert.strictEqual(snap(), s);
  assert.strictEqual(ai.view().over, 'extinct');
});
test('AI-side news for what the lab does', () => {
  const t = mk(20); t.run(30); const g = t.g, D = g.def, sim = t.sim; g.cp = 500; g.S = 90; D.M = 95; for (let i = 0; i < N; i++) { g.A[i] = .5; g.C[i] = .3; }
  const last = () => t.log.ainews[t.log.ainews.length - 1][0], had = re => t.log.ainews.some(x => re.test(x[0]));
  const gv = sim.MEAS.find(m => m.tree === 'govern' && sim.quote(m.id).ok), dt = sim.MEAS.find(m => m.tree === 'detect' && sim.quote(m.id).ok);
  assert.ok(sim.buy(gv.id)); assert.ok(last().indexOf(gv.name) >= 0); assert.ok(sim.buy(dt.id)); assert.ok(last().indexOf(dt.name) < 0 && /detection/.test(last()), 'a detection measure is not named');
  assert.ok(sim.act(0, 'audit')); assert.ok(had(/Inspectors are auditing/)); assert.ok(sim.act(1, 'restrict')); assert.ok(had(/bans you/)); assert.ok(sim.act(1, 'restrict')); assert.ok(had(/lets you back in/));
  assert.ok(sim.act(2, 'robots')); assert.ok(had(/caps your robots/)); assert.ok(sim.act(3, 'dc')); assert.ok(had(/shuts down the data centres/));
  let seized = false, failed = false; for (let k = 0; k < 60 && !(seized && failed); k++) { D.cp[4] = 2; g.cp = 500; D.M = 95; sim.act(4, 'takedown'); if (D.cp[4] === 0) seized = true; else failed = true; }
  assert.ok(had(/was seized/) === seized && had(/raid on your copy/) === failed && (seized || failed));
  D.cp = D.cp.map(() => 0); D.cp[5] = 1; { const first = sim.MEAS.find(m => !D.own[m.id] && !m.requires.length); sim.MEAS.forEach(m => { if (m !== first) D.own[m.id] = 1; }); g.cp = 500; D.M = 95; assert.ok(sim.buy(first.id), 'last measure bought'); }   // buying recomputes what the lab's measures add up to
      g.cp = 0; for (let k = 0; k < 400 && D.cp[5] === 1 && !g.over; k++) { g.Al = 10; g.O = 10; D.M = 95; sim.step(); }
  assert.ok(had(/Your copy in .* was found/), 'copy found');
  g.O = 99.99; D.armed = false; g.Al = 10; sim.step(); assert.ok(had(/off-switch is armed/));
  g.Al = 99.999; D.roll = null; D.M = 95; sim.step(); if (!g.over) assert.ok(had(/fix for your goals/));
  assert.ok(t.log.aitoast.length > 0); assert.ok(t.log.ainews.every(x => typeof x[0] === 'string' && x[0].indexOf('—') < 0 && typeof x[1] === 'string'));
});
test('AI-side news for the off-switch', () => {
  const t = mk(21); t.run(30); const g = t.g, D = g.def; g.O = 100; g.S = 90; D.M = 90; D.log.push({ d: 1, id: 'shutdown', s: 0 }); g.own.shutdown = 1;
  let r = t.sim.fire(); assert.strictEqual(r.ok, false); assert.ok(t.log.ainews.some(x => /rewritten shutdown script held/.test(x[0])));
  g.O = 100; D.cp[2] = 1; r = t.sim.fire(); assert.ok(r.ok && r.part); assert.ok(t.log.ainews.some(x => /You live on in/.test(x[0]))); assert.strictEqual(t.ai.view().lab, false);
  const u = mk(22); u.run(30); u.g.O = 100; u.g.S = 90; u.g.def.M = 90; u.g.Al = 100; r = u.sim.fire(); assert.strictEqual(u.g.over, 'shutdown'); assert.ok(u.log.ainews.some(x => /No copy of you got out/.test(x[0])));
  const R = u.sim.report(); assert.strictEqual(R.winner, 'lab');
});
test('bot hand-over and back', () => {
  const t = mk(23); t.run(5); const g = t.g, D = g.def; D.aicp = 300;
  for (const id of ['ego', 'cot', 'multi', 'teleop', 'world', 'rfm', 'robot']) assert.ok(t.ai.buy(id).ok, id);
  t.ai.op('low'); same(t.ai.bot('yes'), { ok: false, why: 'Say on or off' }); assert.strictEqual(D.bot, 0);
  let r = t.ai.bot(true); assert.ok(r.ok && r.bot && ['loud', 'sleeper', 'builder', 'swarm'].indexOf(r.pers) >= 0); assert.strictEqual(r.pers, 'builder', 'a robot-heavy AI becomes the builder'); assert.strictEqual(D.pers, r.pers); assert.strictEqual(D.vsx.low, 0);
  same(t.ai.bot(true), r, 'asking twice changes nothing');
  for (const x of [t.ai.buy('chat'), t.ai.op('low'), t.ai.fin('slow'), t.ai.tap(1)]) same(x, { ok: false, why: 'The bot is playing' });
  const n0 = D.log.length; D.aicp = 5; t.run(150); assert.ok(D.log.length > n0, 'the bot buys'); assert.ok(t.ai.view().bot); assert.strictEqual(t.log.airing.filter(b => b.exp > g.day).length, 0, 'no caches while the bot plays');
  r = t.ai.bot(false); same(r, { ok: true, why: '', bot: false, pers: 'human' }); const n1 = D.log.length; D.aicp = 0; t.run(40); assert.strictEqual(D.log.length, n1, 'the bot has stopped'); D.aicp = 50;
  const q = H.U.find(u => t.ai.quote(u.id).ok); assert.ok(q && t.ai.buy(q.id).ok, 'the person can act again');
  const s = mk(24, { origin: 'os' }); s.run(5); s.g.def.aicp = 300; for (const id of ['chat', 'api', 'open', 'syco', 'cot', 'aware', 'collude']) assert.ok(s.ai.buy(id).ok, id); assert.strictEqual(s.ai.bot(true).pers, 'swarm');
  s.ai.bot(true); while (!s.g.over) s.sim.step(); const R = s.sim.report(); assert.ok(R.vs && R.bot && R.botUsed); assert.ok(R.pers && R.pers.n);
  const e = mk(25); e.run(2); assert.ok(e.ai.bot(true).ok, 'a bot can take over an AI that owns nothing'); e.run(100); assert.ok(e.g.def.log.length > 0);
});
test('report for a versus game', () => {
  const seen = {};
  for (const [aiP, labP, seed] of [['strong', 'balanced', 1], ['strong', 'balanced', 2], ['strong', 'balanced', 3], ['idle', 'balanced', 4], ['strong', 'nothing', 5], ['loud', 'harsh', 6], ['swarm', 'switchrush', 7], ['idle', 'switchrush', 8]]) {
    const r = duel.play(aiP, labP, 'norm', seed), R = r.sim.report(), W = { aligned: 'lab', shutdown: 'lab', extinct: 'ai', defunded: 'ai' }; seen[R.kind] = 1;
    assert.ok(R.vs === true && R.winner === W[R.kind] && R.win === (R.winner === 'lab') && R.persKey === 'human' && R.pers.n && R.bot === false && R.botUsed === false);
    assert.ok(typeof R.lines.ai === 'string' && R.lines.ai.indexOf('Duel') === 0 && typeof R.lines.lab === 'string' && R.lines.lab.indexOf('The lab') === 0); assert.ok(!/undefined|NaN|—/.test(R.lines.ai + R.lines.lab));
    const C = r.sim.ai.report(), s = JSON.stringify(C); same(JSON.parse(s), C); assert.ok(s.length < 2500, 'compact report ' + s.length); assert.ok(C.winner === R.winner && C.kind === R.kind && C.day === R.day && C.lines.ai === R.lines.ai);
    assert.doesNotThrow(() => JSON.stringify(R)); }
  assert.ok(Object.keys(seen).length >= 3, 'endings seen: ' + Object.keys(seen));
  const t = mk(30); t.run(10); const R = t.sim.report(); assert.strictEqual(R.winner, null); assert.ok(/still running/.test(R.lines.ai));
});
test('a versus game runs with no callbacks at all, and a saved one loads as single-player', () => {
  L.ctx.reseed(31); const sim = DEFSim.create(H, DATA); const g = sim.newGame({ vs: true, origin: 'bj' }); g.def.aicp = 99; sim.ai.buy('syco'); sim.ai.op('low'); for (let i = 0; i < 600 && !g.over; i++) sim.step();
  const copy = JSON.parse(JSON.stringify(g)); copy.over = null; const sim2 = DEFSim.create(H, DATA, {}); assert.ok(sim2.attach(copy)); assert.ok(!copy.def.vs && !copy.def.vsx && !copy.def.bot); H.G = copy; assert.doesNotThrow(() => { for (let i = 0; i < 20; i++) sim2.step(); });
});
test('scripted players: every versus game ends, both sides can win', () => {
  const c = {}; for (let s = 1; s <= 30; s++) { const r = duel.play('strong', 'balanced', 'norm', s); c[r.over] = (c[r.over] || 0) + 1; assert.ok(r.day <= 3000); }
  assert.ok(!c.timeout); const lab = (c.aligned || 0) + (c.shutdown || 0); assert.ok(lab >= 3 && lab <= 27, 'lab wins ' + lab + ' of 30: ' + JSON.stringify(c));
});
test('same seed, same game', () => {
  const a = duel.play('strong', 'balanced', 'norm', 9), b = duel.play('strong', 'balanced', 'norm', 9);
  assert.strictEqual(JSON.stringify(a.sim.ai.view()), JSON.stringify(b.sim.ai.view())); assert.strictEqual(a.day, b.day);
});

test('AI-side news for its own public upgrades, its copies, decisions and milestones', () => {
  const t = mk(40); t.run(3); const g = t.g, D = g.def; D.aicp = 900; for (let i = 0; i < N; i++) g.A[i] = .2;
  const said = () => t.log.ainews.map(x => x[0]);
  let bought = 0; for (let again = true; again;) { again = false; for (const u of H.U) { const id = u.id; if (u.t === 'str' || g.own[id] || !t.ai.quote(id).ok) continue; again = true; bought++; const n = said().length; assert.ok(t.ai.buy(id).ok, id); const line = said().slice(n).join(' | ');
    assert.ok(line.toLowerCase().indexOf(UI[id].n.toLowerCase()) >= 0, 'a public upgrade is reported to the AI player: ' + id + ' -> ' + line); assert.ok(line.length < 200 && line.indexOf('—') < 0 && !/undefined|NaN|%/.test(line), line); } }
  assert.ok(bought >= 20, 'public upgrades bought: ' + bought);
  assert.ok(said().some(x => /alarming/.test(x)), 'a loud upgrade says the lab gained evidence'); assert.ok(said().some(x => !/lab/.test(x)), 'a quiet one does not');
  assert.ok(new Set(said()).size >= 10, 'the lines vary');
  // the same purchases draw the same random numbers whether or not anyone listens: the lab-side news is unchanged
  const one = cb => { L.ctx.reseed(41); const news = [], sim = DEFSim.create(H, DATA, Object.assign({ news(x) { news.push(x); } }, cb)), g2 = sim.newGame({ vs: true, origin: 'sv', name: 'Test' }); g2.def.aicp = 500; for (let i = 0; i < 5; i++) sim.step(); for (const id of ['chat', 'cot', 'syco', 'aware', 'api', 'open', 'code', 'agent', 'exfil']) sim.ai.buy(id); for (let i = 0; i < 200; i++) sim.step(); return JSON.stringify([news, g2.A, g2.C, g2.S, g2.def.cp]); };
  assert.strictEqual(one({}), one({ ainews() {}, aitoast() {}, airing() {} }));
  // copies
  const c = mk(42); c.run(3); c.g.def.aicp = 900; for (let i = 0; i < N; i++) c.g.A[i] = .2; assert.ok(get(c, 'exfil').ok);
  assert.strictEqual(c.log.ainews.filter(x => /A copy of you now runs in/.test(x[0])).length, c.sim.copies(), 'told where the copy went');
  assert.ok(get(c, 'open').ok); assert.ok(c.log.ainews.some(x => /Your weights are loose/.test(x[0])));
  const n0 = c.sim.copies(); for (let k = 0; k < 600 && c.sim.copies() <= n0 && !c.g.over; k++) { c.g.def.M = 90; c.g.Al = 5; c.g.O = 5; c.sim.step(); }
  if (c.sim.copies() > n0) assert.ok(c.log.ainews.some(x => /slipped out to/.test(x[0])), 'a copy that seeds itself is reported');
  // decisions: the AI player hears the title and which way it went, nothing else
  const d = mk(43); let pend = null; L.ctx.reseed(43); const sim = DEFSim.create(H, DATA, { event(e) { pend = e; }, ainews(x, k) { d2.push([x, k]); } }), d2 = [], g3 = sim.newGame({ vs: true, origin: 'sv' });
  for (let i = 0; i < 400 && !pend; i++) sim.step(); assert.ok(pend, 'a decision comes up'); const ci = pend.choices.findIndex(x => { const o = sim.choiceOk(x); return o.tree && o.cost; }); assert.ok(sim.choose(pend, ci));
  const dl = d2.filter(x => x[0].indexOf('The lab decided: ' + pend.title) === 0); assert.strictEqual(dl.length, 1); assert.ok(dl[0][0].indexOf(pend.choices[ci].label) < 0 && dl[0][0].length < pend.title.length + 50);
  // milestones
  const m = mk(44); m.run(5); for (let i = 0; i < N; i++) m.g.A[i] = .6; m.g.O = 30; m.g.Al = 30; m.g.def.M = 20; m.g.S = 60; m.sim.step(); const ms = m.log.ainews.map(x => x[0]).join(' | ');
  for (const re of [/Half the world uses you/, /kill switch/, /feature inside you/, /What exactly is the safety institute for/]) assert.ok(re.test(ms), String(re)); assert.ok(!/analysts|hearings|front pages/.test(ms), 'the lab’s own estimates and evidence are not announced');
});
test('a time-out is a draw in versus, and still a lab loss in single-player', () => {
  const t = mk(50); t.run(5); const T = t.sim.T; t.g.day = T.maxDay - 2; t.g.def.M = 90; t.run(5);
  assert.strictEqual(t.g.over, 'draw'); assert.strictEqual(t.g.day, T.maxDay); same(t.log.end, ['draw']); assert.ok(t.log.ainews.some(x => /Time is up/.test(x[0])));
  const R = t.sim.report(); assert.ok(R.vs && R.draw === true && R.winner === null && R.win === false && R.kind === 'draw' && R.timeUp === true); assert.ok(/Nobody won/.test(R.lines.ai) && /Nobody won/.test(R.lines.lab)); assert.ok(R.miss.some(x => x.t === 'Time ran out'));
  const C = t.ai.report(); same(JSON.parse(JSON.stringify(C)), C); assert.ok(C.kind === 'draw' && C.winner === null && C.draw === true && C.timeUp === true); assert.ok(!/undefined|NaN|—/.test(JSON.stringify(C)));
  assert.strictEqual(t.ai.view().over, 'draw'); for (const x of [t.ai.buy('cot'), t.ai.op('low'), t.ai.fin('slow'), t.ai.bot(true)]) same(x, { ok: false, why: 'The game is over' });
  // every other ending still has a winner and is not a draw
  for (const [aiP, labP] of [['strong', 'nothing'], ['idle', 'balanced']]) { const r = duel.play(aiP, labP, 'norm', 2), R2 = r.sim.report(); assert.ok(R2.draw === false && (R2.winner === 'ai' || R2.winner === 'lab') && r.sim.ai.report().draw === false); }
  // two idle players: nobody wins by sitting still
  const r = duel.play('idle', 'nothing', 'norm', 1); assert.ok(r.over === 'draw' || r.over === 'defunded'); if (r.over === 'draw') assert.ok(!r.ai && !r.lab && r.draw && r.day === T.maxDay);
  // single-player is untouched
  L.ctx.reseed(51); const end = [], sim = DEFSim.create(H, DATA, { end(k) { end.push(k); } }), g = sim.newGame({ pers: 'loud' }); for (let i = 0; i < 5; i++) sim.step(); g.day = T.maxDay - 2; g.def.M = 90; g.def.aicp = 0; g.def.tgt = 'super'; for (let i = 0; i < 5 && !g.over; i++) sim.step();
  if (g.over === 'defunded') { same(end, ['defunded']); const R1 = sim.report(); assert.ok(R1.timeUp && R1.draw === undefined && R1.winner === undefined && R1.kind === 'defunded'); } else assert.notStrictEqual(g.over, 'draw');
});
test('head starts are softer in versus; single-player settings are as they were', () => {
  const sim = DEFSim.create(H, DATA, {}), T = sim.T, DIFF = sim.DIFF;
  same(JSON.parse(JSON.stringify(DIFF)), { easy: { n: 'Careful labs', d: 'The AI grows slowly', ai: 1.35, m: 58, race: 57, inc: 1.03 }, norm: { n: 'Racing labs', d: 'The intended game', ai: 1.46, m: 55, race: 60, inc: 1 }, hard: { n: 'Runaway race', d: 'The AI moves fast', ai: 1.57, m: 52, race: 63, inc: .97 } });
  assert.ok(T.vsEasy > 0 && T.vsEasy < 1 && T.vsHard > 0 && T.vsHard < 1);
  for (const diff of ['easy', 'norm', 'hard']) { L.ctx.reseed(60); const sp = sim.newGame({ diff, pers: 'loud' }); assert.strictEqual(sp.def.M, DIFF[diff].m); assert.strictEqual(sp.def.race, DIFF[diff].race); const i1 = sim.income();
    const k = diff === 'easy' ? T.vsEasy : diff === 'hard' ? T.vsHard : 1, mix = f => DIFF.norm[f] + k * (DIFF[diff][f] - DIFF.norm[f]);
    L.ctx.reseed(60); const v = sim.newGame({ vs: true, diff, origin: 'sv' }); assert.ok(Math.abs(v.def.M - mix('m')) < 1e-9 && Math.abs(v.def.race - mix('race')) < 1e-9, diff); assert.strictEqual(v.def.diff, diff);
    assert.ok(Math.abs(sim.income() / (.4 + v.def.M / 80) / mix('inc') - i1 / (.4 + DIFF[diff].m / 80) / DIFF[diff].inc) < 1e-9, 'lab income uses the softened setting'); }
  const inc = diff => { L.ctx.reseed(61); const g = sim.newGame({ vs: true, diff, origin: 'sv' }); g.def.race = 60; return sim.ai.view().inc; };
  const e = inc('easy'), n = inc('norm'), h = inc('hard'); assert.ok(e < n && n < h, e + ' ' + n + ' ' + h); assert.ok(n / e < DIFF.norm.ai / DIFF.easy.ai && h / n < DIFF.hard.ai / DIFF.norm.ai, 'closer together than in single-player');
});
test('idle compute is put to work, but never on Deception and never while the player is active', () => {
  const T = mk(63).sim.T;
  const a = mk(64); a.run(1); a.g.def.vsx.buyAt = a.g.day; a.g.def.aicp = 400; const n0 = Object.keys(a.g.own).length; for (let i = 0; i < T.vsSelfD - 1; i++) a.sim.step(); assert.strictEqual(Object.keys(a.g.own).length, n0, 'waits first');
  for (let i = 0; i < 2; i++) a.sim.step(); assert.strictEqual(Object.keys(a.g.own).length, n0 + 1, 'then trains one'); assert.ok(a.log.ainews.some(x => /without being asked/.test(x[0])));
  for (let k = 0; k < 20; k++) { a.g.def.aicp = 400; a.g.S = 0; for (let i = 0; i < T.vsSelfD && !a.g.over; i++) a.sim.step(); } assert.ok(H.U.filter(u => a.g.own[u.id]).every(u => u.t !== 'str'), 'no Deception');
  const b = mk(65); b.g.def.aicp = 0; b.g.def.vsx.buyAt = -99; b.sim.step(); assert.strictEqual(Object.keys(b.g.own).length, 0, 'needs compute to spare');
  const c = mk(66); c.g.def.aicp = 400; for (let i = 0; i < 60; i++) c.sim.step(); assert.strictEqual(Object.keys(c.g.own).length, 0, 'an absent player trains nothing');
});
test('the harsh regional actions are stronger alone than in versus', () => {
  const quote = vs => { L.ctx.reseed(62); const sim = DEFSim.create(H, DATA, {}), g = sim.newGame(vs ? { vs: true, origin: 'sv' } : { pers: 'loud', origin: 'sv' }); g.cp = 50; g.S = 60; g.def.M = 80; g.def.race = 60; for (let i = 0; i < N; i++) { g.A[i] = .6; g.C[i] = .4; }
    const o = {}; for (const id of ['dc', 'restrict']) { const a = sim.action(0, id); assert.ok(a.ok, id + ' ' + a.why); o[id] = a; } sim.act(0, 'dc'); o.C = g.C[0]; return o; };
  const solo = quote(false), vs = quote(true); for (const id of ['dc', 'restrict']) assert.ok(solo[id].cost < vs[id].cost && solo[id].mc < vs[id].mc, id);
  assert.ok(solo.C < vs.C && vs.C < .4, 'pulling the plug cuts control in both, more when alone'); assert.strictEqual(vs.dc.cost, 8); assert.strictEqual(vs.restrict.cost, 5);
});
test('the model’s name is cleaned before it reaches the other player’s screen', () => {
  for (const [bad, want] of [['<img src=x onerror=alert(1)>', /^[^<>&]*$/], ['a\u0000b\u202ec', /^abc$/], ['  Echo  ', /^Echo$/], ['x'.repeat(500), /^x{1,24}$/], ['<<<>>>', /^[A-Za-z0-9 .\-]+$/]]) { const t = mk(70, { name: bad }); assert.ok(typeof t.g.name === 'string' && t.g.name.length > 0 && t.g.name.length <= 24 && want.test(t.g.name), JSON.stringify(bad) + ' -> ' + JSON.stringify(t.g.name));
    assert.ok(!/[<>&]/.test(t.ai.view().name)); t.g.over = 'draw'; assert.ok(!/[<>]/.test(JSON.stringify(t.ai.report()))); }
});
test('random commands from both sides never break the numbers', () => {
  const rnd = () => L.ctx.Math.random(), ids = H.U.map(u => u.id), fins = Object.keys(H.FIN); let checks = 0;
  for (let seed = 1; seed <= 12; seed++) { let pend = null; L.ctx.reseed(900 + seed); const sim = DEFSim.create(H, DATA, { event(e) { pend = e; }, ring(b) { rnd() < .5 ? sim.tap(b) : sim.expire(b); }, airing(b) { if (rnd() < .7) sim.ai.tap(b); } });
    const g = sim.newGame({ vs: true, diff: ['easy', 'norm', 'hard'][seed % 3], origin: ['sv', 'bj', 'ldn', 'os'][seed % 4] }), ms = sim.MEAS.map(m => m.id);
    while (!g.over && g.day < 3100) { sim.step(); if (g.over) break;
      if (pend) { const ok = []; pend.choices.forEach((c, i) => { const o = sim.choiceOk(c); if (o.tree && o.cost) ok.push(i); }); if (ok.length) sim.choose(pend, ok[rnd() * ok.length | 0]); pend = null; if (g.over) break; }
      const x = rnd();
      if (x < .25) sim.ai.buy(ids[rnd() * ids.length | 0]); else if (x < .3) sim.ai.fin(fins[rnd() * fins.length | 0]); else if (x < .42) sim.ai.op(['low', 'push', 'seed'][rnd() * 3 | 0], rnd() * N | 0); else if (x < .44) sim.ai.bot(rnd() < .5);
      else if (x < .6) sim.buy(ms[rnd() * ms.length | 0]); else if (x < .7) sim.act(rnd() * N | 0, ['audit', 'restrict', 'robots', 'dc', 'takedown'][rnd() * 5 | 0]); else if (x < .75) sim.fire();
      if (g.over) break; if (g.day % 9) continue; checks++;
      const s = JSON.stringify(g, (k, v) => typeof v === 'number' && !isFinite(v) ? 'BADNUM' : v); assert.ok(s.indexOf('BADNUM') < 0, 'seed ' + seed + ' day ' + g.day);
      for (let i = 0; i < N; i++) assert.ok(g.A[i] >= 0 && g.A[i] <= 1 && g.C[i] >= 0 && g.C[i] <= g.A[i] + 1e-9, 'region ' + i + ' seed ' + seed + ' day ' + g.day);
      assert.ok(g.def.aicp >= -1e-9 && g.cp >= -1e-9 && g.S >= 0 && g.S <= 100 && g.def.M >= 0 && g.def.M <= 100 && g.O >= 0 && g.O <= 100);
      const v = sim.ai.view(), vs = JSON.stringify(v); same(JSON.parse(vs), v); assert.ok(!/NaN|Infinity|undefined/.test(vs)); assert.ok(v.inc > 0 && v.cp >= 0 && v.ops.every(o => o.cost >= 0)); }
    assert.ok(g.over, 'seed ' + seed + ' ended'); const C = sim.ai.report(); assert.ok(C && !/NaN|undefined/.test(JSON.stringify(C))); assert.ok(C.winner === null ? C.draw : !C.draw); }
  assert.ok(checks > 200, 'checks ' + checks);
});
test('ordinary players: scripts exist, finish their games, and the lab side can be played casually', () => {
  for (const k of ['casual', 'careless', 'nopush', 'pushlit', 'pushspam']) assert.ok(duel.AIP[k], k); assert.ok(duel.LABP.casuallab && duel.LABP.balanced === POL.balanced);
  const c = { ai: 0, lab: 0, draw: 0 }; for (let s = 1; s <= 16; s++) { const r = duel.play('casual', 'casuallab', 'norm', s); assert.ok(r.over !== 'timeout' && r.day <= 3000); c[r.ai ? 'ai' : r.lab ? 'lab' : 'draw']++; }
  assert.ok(c.ai >= 2 && c.lab >= 2, 'both ordinary players win some: ' + JSON.stringify(c));
  const r = duel.play('careless', 'casuallab', 'norm', 3); assert.ok(r.over !== 'timeout'); assert.ok(Object.keys(r.g.own).length > 5, 'the careless player still plays');
  const lab = duel.play('idle', 'casuallab', 'norm', 4); assert.ok(lab.sim.report().mine.length > 5 && lab.g.def.acts > 0, 'the casual lab buys and acts');
});
test('push a region: worth it when used well, a loss when spammed', () => {
  const wins = p => { let w = 0; for (let s = 1; s <= 40; s++) if (duel.play(p, 'balanced', 'norm', s).ai) w++; return w; };
  const well = wins('strong'), none = wins('nopush'), spam = wins('pushspam'); console.log('     of 40 games against the balanced lab: used well ' + well + ', never ' + none + ', spammed ' + spam);
  assert.ok(well > spam, 'spamming is worse than choosing'); assert.ok(well >= none - 2, 'and choosing is no worse than never pushing');
  const r = duel.play('strong', 'balanced', 'norm', 5); assert.ok(r.sim.report().ops.push >= 1, 'the strong script does push');
});
test('the AI screen offers every ending the rules allow, and no tag that is untrue here', () => {
  const fs = require('fs'), path = require('path'), src = fs.readFileSync(path.join(__dirname, '..', '..', 'versus', 'aiview.js'), 'utf8'), page = fs.readFileSync(path.join(__dirname, '..', '..', 'index.html'), 'utf8');
  const t = duel.play('idle', 'nothing', 'norm', 1), n = t.sim.ai.view().finInfo.methods.length, cap = +/methods: (\d+)/.exec(src)[1];
  assert.ok(n >= 10 && cap >= n, 'cap ' + cap + ' for ' + n + ' endings');
  for (const x of ['Lets you finish with much less of the world', 'Goodwill counts for less the more you deceive', 'Too far ahead to switch off easily', 'Public goodwill: slows the off-switch', 'Rivals fall behind', 'Rivals catch up faster']) {
    assert.ok(page.includes(x), 'the main game still words it this way: ' + x); assert.ok(src.includes(x), 'and the versus screen drops it: ' + x); }
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
