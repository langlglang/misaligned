// Rules behind the AI-mode balance: rings are a bonus, decisions are spaced, "Not yet" comes back, suspicion fades, a loss says why.
// node tests/fuzz-ai/balance-rules.js
const assert = require('assert'), T = require('../balance-ai/harness'), { H, HT, K, EVI, DIFF } = T;
const ok = (n, f) => { f(); console.log('ok   ' + n); };
const fresh = d => { T.L.ctx.reseed(5); HT.newGame('T', 'sv', d || 'norm'); return H.G; };
ok('a missed ring costs a player little', () => { assert.ok(K.rk >= .8 && K.rk < 1); assert.ok(K.aO + K.aM <= 1, 'one audit is worth at most 1% of off-switch either way'); });
ok('suspicion fades, fastest in the trusting world', () => { const drop = d => { const g = fresh(d); g.S = 50; for (let i = 0; i < 30; i++) HT.step(); return 50 - H.G.S; }; const e = drop('easy'), n = drop('norm'); assert.ok(n > 1 && e > n, e + ' ' + n); });
ok('decisions come at least K.eg days apart; the endgame does not wait', () => { let last = -1e9, n = 0; const P = T.POL.smart; for (let s = 1; s <= 6; s++) { last = -1e9; T.play(Object.assign({}, P, { ev: (g, e) => { if (last > g.day) last = -1e9; assert.ok(g.day - last >= K.eg, e.id + ' came ' + (g.day - last) + ' days after another'); last = g.day; n++; return T.evPick(g, e, T.W_SMART); } }), 'sv', 'norm', s); } assert.ok(n > 30, 'saw ' + n + ' decisions');
  const g = fresh(); g.own.super = 1; g.A = g.A.map(() => 1); g.C = g.C.map(() => .9); g.evAt = 1e9; HT.step(); assert.strictEqual(H.G.pend, 'endgame'); });
ok('"Not yet" asks again later, and an ending can be chosen then', () => { const g = fresh(); g.own.super = 1; g.A = g.A.map(() => 1); g.C = g.C.map(() => .9); HT.step(); assert.strictEqual(g.pend, 'endgame'); const no = EVI.endgame.ch.find(c => c.t === 'Not yet'); no.go(); g.pend = null; assert.ok(!g.fin);
  let d = 0; while (H.G.pend !== 'endgame' && d < 100) { H.G.S = H.G.O = H.G.Al = H.G.R = 0; H.G.pend = null; HT.step(); d++; } assert.ok(d >= 38 && d <= 41, 'asked again after ' + d); EVI.endgame.ch.find(c => c.t !== 'Not yet' && !c.q).go(); assert.ok(H.G.fin); HT.step(); H.G.pend = null; for (let i = 0; i < 60 && !H.G.over; i++) { H.G.O = H.G.Al = H.G.R = 0; HT.step(); assert.notStrictEqual(H.G.pend, 'endgame'); } });
ok('a lab that neglects Capabilities can be overtaken', () => { const g = fresh(); let d = 0; while (!H.G.over && d++ < 900) { H.G.Al = H.G.O = H.G.S = 0; HT.step(); } assert.strictEqual(H.G.over, 'replaced'); });
console.log('PASS balance-rules');
