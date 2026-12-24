// Versus match logic: two VSMatch objects joined by an in-memory net, the real rules loaded through defend/loadcore.js,
// a fake clock so whole games run at once. Plain node, no framework.
//
//   node tests/versus/match.test.js            exit code 1 if anything fails
//   node tests/versus/match.test.js --verbose  also print every passing check
//   VS_SEED=7 node tests/versus/match.test.js  another seed for the rules' random numbers
'use strict';
const B = require('../../defend/balance.js');          // loads index.html's rules, defend/data.js and defend/sim.js
const { POL, L, H, DEFSim } = B;
const VSMatch = require('../../versus/match.js');
const VERBOSE = process.argv.includes('--verbose');
const K = VSMatch.K, U = H.U, UI = H.UI, N = H.REG.length;

let passed = 0, failed = 0, section = '';
function ok(cond, name, extra) {
  if (cond) { passed++; if (VERBOSE) console.log('  ok   ' + name); }
  else { failed++; console.log('  FAIL [' + section + '] ' + name + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}
const eq = (a, b, name) => ok(a === b, name, { got: a, want: b });
function sec(s) { section = s; console.log('== ' + s); }

/* ---- fake clock ---- */
function Clock() {
  let t = 100000, seq = 0; const q = [];
  return { now: () => t,
    timers: { set(fn, ms) { const id = ++seq; q.push({ id, at: t + Math.max(0, ms || 0), fn }); return id; }, clear(id) { const i = q.findIndex(x => x.id === id); if (i >= 0) q.splice(i, 1); } },
    advance(ms) { const end = t + ms;
      for (;;) { let b = null; for (const x of q) if (x.at <= end && (!b || x.at < b.at || (x.at === b.at && x.id < b.id))) b = x;
        if (!b) break; q.splice(q.indexOf(b), 1); t = Math.max(t, b.at); b.fn(); }
      t = end; } };
}
/* ---- fake net: two sessions with the interface of versus/net.js (section B of the contract) ---- */
function Pair(clock, lat) {
  lat = lat || 10;
  const mk = creator => { const Ls = {};
    const s = { state: 'waiting', rtt: 2 * lat, isCreator: creator, q: [], log: [], lose: 0, other: null,
      on(e, f) { (Ls[e] = Ls[e] || []).push(f); }, off(e, f) { if (Ls[e]) Ls[e] = Ls[e].filter(x => x !== f); },
      emit(e, a) { for (const f of (Ls[e] || []).slice()) f(a); },
      listeners() { let n = 0; for (const k in Ls) n += Ls[k].length; return n; },
      send(type, data) { if (s.state === 'closed') return; const m = JSON.stringify({ type, data }); s.log.push(JSON.parse(m));
        if (s.state !== 'linked') { s.q.push(m); if (s.q.length > 200) s.q.shift(); return; } s.wire(m); },
      wire(m) { if (s.lose > 0) { s.lose--; return; } clock.timers.set(() => { const o = s.other; if (o.state === 'linked' && s.state === 'linked') o.emit('msg', JSON.parse(m)); }, lat); },
      raw(msg) { s.wire(JSON.stringify(msg === undefined ? null : msg)); },          // anything at all, as a hostile page would send it
      close(reason) { if (s.state === 'closed') return; s.state = 'closed'; s.emit('close', { reason: reason || 'closed' }); const o = s.other;
        clock.timers.set(() => { if (o.state !== 'closed') { o.state = 'closed'; o.emit('close', { reason: 'peer' }); } }, lat); } };
    return s; };
  const a = mk(true), b = mk(false); a.other = b; b.other = a;
  return { a, b,
    /* The page on one side ('a' or 'b') is reloaded: its session dies without a word and a new one takes the seat.
       The other side hears 'drop' now, and 'back' {fresh: true} when relink() is called. Returns the new session. */
    reload(side) { const old = this[side], o = old.other, s2 = mk(old.isCreator); old.state = 'closed'; s2.other = o; o.other = s2; this[side] = s2;
      if (o.state === 'linked') { o.state = 'dropped'; o.emit('drop', {}); } return s2; },
    relink(side) { const s2 = this[side], o = s2.other; if (o.state !== 'dropped' || s2.state === 'closed') return; s2.state = o.state = 'linked';
      for (const s of [s2, o]) { const q = s.q; s.q = []; q.forEach(m => s.wire(m)); }
      s2.emit('peer', { resumed: true }); o.emit('back', { fresh: true }); },
    link() { a.state = b.state = 'linked'; for (const s of [a, b]) { const q = s.q; s.q = []; q.forEach(m => s.wire(m)); s.emit('peer', {}); } },
    drop() { for (const s of [a, b]) if (s.state === 'linked') { s.state = 'dropped'; s.emit('drop', {}); } },
    back() { for (const s of [a, b]) if (s.state === 'dropped') s.state = 'linked';
      for (const s of [a, b]) { const q = s.q; s.q = []; q.forEach(m => s.wire(m)); s.emit('back', {}); } },
    quietBack() { for (const s of [a, b]) if (s.state === 'dropped') s.state = 'linked'; } };   // the link works again but nobody was told yet
}
const settle = async () => { for (let i = 0; i < 6; i++) await null; };
const makeSim = out => DEFSim.create(H, L.win.DEFDATA, out);
const rnd = () => L.ctx.Math.random();
const G = () => H.G;

/* ---- scripted players ---- */
function labScript(match, o) {   // the "balanced" lab from defend/balance.js, driven by match events
  const S = { answers: true, day: -1, chosen: 0, rings: 0, on: true, events: [] };
  match.on('ring', b => { if (S.on && match.sim) { S.rings++; if (rnd() < .75) match.sim.tap(b); else match.sim.expire(b); } });
  match.on('event', e => { S.events.push(e); });
  S.beat = () => { const sim = match.sim, g = G(); if (!S.on || !sim || !g || g.over) return;
    if (match.state.phase === 'deciding' && S.answers) { const e = sim.pending(); if (e) { const i = POL.balanced.ev(sim, e); if (i >= 0 && match.choose(i)) S.chosen++; } return; }
    if (match.state.phase !== 'play' || g.day === S.day) return; S.day = g.day; POL.balanced.step(sim, g); };
  return S;
}
function aiScript(match) {       // buys the cheapest thing it can, pushes a region now and then, starts the end as soon as it may
  const S = { busy: false, bought: 0, refused: 0, results: [], taps: 0, tapOk: 0, ops: 0, fin: null, on: true, views: 0 };
  const go = (t, a, then) => { S.busy = true; match.cmd(t, a).then(r => { S.busy = false; S.results.push({ t, a, r }); then && then(r); }); };
  match.on('ring', r => { if (S.on && match.state.role === 'ai') { S.taps++; match.cmd('tap', { rid: r.rid }).then(x => { if (x.ok) S.tapOk++; }); } });
  match.on('view', v => { S.views++; if (!S.on || match.state.role !== 'ai' || S.busy || match.state.phase !== 'play' || v.over) return;
    if (v.finInfo && v.finInfo.ok && !v.fin) { const m = v.finInfo.methods.filter(x => x.ok).sort((p, q) => q.speed - p.speed)[0]; if (m) return go('fin', { m: m.id }, r => { if (r.ok) S.fin = m.id; }); }
    const push = (v.ops || []).find(x => x.id === 'push');
    if (push && push.ok && v.cp >= push.cost + 10 && v.day % 7 === 0) { let k = 0; for (let i = 0; i < N; i++) if (v.A[i] > v.A[k]) k = i; return go('op', { id: 'push', r: k }, r => { if (r.ok) S.ops++; }); }
    const open = U.filter(u => !v.own[u.id] && (u.q || []).every(q => v.own[q])).sort((p, q) => p.c - q.c);
    if (open.length && v.cp >= open[0].c) go('buy', { id: open[0].id }, r => { if (r.ok) S.bought++; else S.refused++; }); });
  return S;
}

async function main() {
  const SEED = +process.env.VS_SEED || 20261215; L.ctx.reseed(SEED);
  const probe = makeSim({});
  const REAL = !!(probe.ai && typeof probe.ai.view === 'function' && typeof probe.ai.buy === 'function');
  console.log('rules: defend/sim.js through defend/loadcore.js, sim.ai ' + (REAL ? 'present (the real thing)' : 'MISSING'));
  if (!REAL) { console.log('FAIL: sim.ai is not in defend/sim.js, the match cannot be tested against the rules'); process.exit(1); }

  const clock = new Clock(), net = Pair(clock);
  const mkMatch = (s, extra) => VSMatch.create(Object.assign({ net: s, core: H, makeSim, now: clock.now, timers: clock.timers, random: rnd }, extra || {}));
  const A = mkMatch(net.a, { autoPump: false });   // creator; hosts game 1 with a hand-driven pump
  let Bm = mkMatch(net.b);                         // joiner; hosts game 2 with the automatic pump
  const all = [A, Bm];
  const ev = { A: {}, B: {} }, cnt = (side, k) => (ev[side][k] || []).length;
  const tap = (m, side) => ['lobby', 'phase', 'view', 'news', 'toast', 'ring', 'event', 'fx', 'emote', 'end', 'net', 'error'].forEach(k => m.on(k, x => (ev[side][k] = ev[side][k] || []).push(x)));
  tap(A, 'A'); tap(Bm, 'B');
  let host = A, labS = null;
  /* run the fake clock; the host of game 1 is pumped by hand, as its page timer would */
  const run = async (ms, step) => { for (let t = 0; t < ms; t += step || 250) { clock.advance(step || 250); if (host === A) A.pump(); if (labS) labS.beat(); await settle(); } };
  const runUntil = async (pred, maxMs) => { let t = 0; while (!pred() && t < maxMs) { await run(250); t += 250; } return pred(); };

  /* ------------------------------------------------------------ lobby */
  sec('lobby');
  eq(A.state.phase, 'lobby', 'starts in the lobby'); eq(A.state.role, 'lab', 'creator defaults to lab'); eq(Bm.state.role, 'ai', 'joiner defaults to AI');
  eq(A.state.them.here, false, 'nobody there before the link');
  A.ready(true); await run(250); eq(A.state.phase, 'lobby', 'no countdown while alone');
  A.ready(false);
  net.link(); await run(250);
  ok(A.state.them.here && Bm.state.them.here, 'both see the other after the link');
  A.setName('  Ada <script>alert(1)</script> Lovelace  '); Bm.setName('Bo\u0000b\n\n'); await run(250);
  eq(A.state.me.name, 'Ada scriptalert1', 'name cleaned and cut to 16'); eq(Bm.state.them.name, 'Ada scriptalert1', 'other side sees the cleaned name'); eq(A.state.them.name, 'Bob', 'control characters removed');
  ok(VSMatch.cleanName('x'.repeat(99)).length === 16 && VSMatch.cleanName(42) === '' && VSMatch.cleanName('Zoë O\'Neil-李') === 'Zoë O\'Neil-李', 'cleanName');
  eq(Bm.setSetting('pace', 'fast'), false, 'joiner cannot change settings'); eq(Bm.setRole('lab'), false, 'joiner cannot set roles');
  eq(A.setSetting('pace', 'warp'), false, 'unknown pace refused'); eq(A.setSetting('speed', 'fast'), false, 'unknown setting refused');
  ok(A.setSetting('pace', 'slow') && A.setSetting('diff', 'hard'), 'creator sets pace and difficulty'); await run(250);
  ok(Bm.state.settings.pace === 'slow' && Bm.state.settings.diff === 'hard', 'joiner sees the settings', Bm.state.settings);
  A.setSetting('pace', 'std'); A.setSetting('diff', 'norm'); await run(250);
  eq(A.aiSetup({ name: 'X', origin: 'sv' }), false, 'the lab cannot set up the AI');
  eq(Bm.aiSetup({ name: 'HAL', origin: 'moon' }), false, 'unknown origin refused');
  ok(Bm.aiSetup({ name: 'HAL 9000 <b>', origin: 'ldn' }), 'AI player names the model and picks an origin'); await run(250);
  ok(A.state.ai.name === 'HAL 9000 b' && A.state.ai.origin === 'ldn', 'lab sees the AI setup', A.state.ai);
  // swap on request
  eq(A.askSwap(), false, 'creator cannot ask for a swap'); ok(Bm.askSwap(), 'joiner asks to swap'); await run(250);
  eq(A.state.swapAsked, true, 'creator sees the request'); A.answerSwap(false); await run(250);
  ok(!A.state.swapAsked && !Bm.state.swapPending && A.state.role === 'lab', 'creator says no');
  Bm.askSwap(); Bm.ready(true); await run(250); A.answerSwap(true); await run(250);
  ok(A.state.role === 'ai' && A.state.them.role === 'lab' && Bm.state.role === 'lab' && Bm.state.them.role === 'ai', 'creator says yes: roles swapped on both sides');
  ok(!Bm.state.me.ready && !A.state.them.ready, 'a role change takes back "ready"'); eq(A.state.ai.name, '', 'AI setup cleared by the swap');
  let r0 = 0; const A2 = { r: () => r0 }, pr = Pair(clock), Mr = VSMatch.create({ net: pr.a, core: H, makeSim, now: clock.now, timers: clock.timers, random: () => A2.r() });
  r0 = .9; Mr.setRole('random'); const first = Mr.state.role; r0 = .1; Mr.setRole('random'); ok(first === 'lab' && Mr.state.role === 'ai', 'setRole("random") uses the injected random'); Mr.destroy();
  // creator = AI, joiner = lab: the joiner hosts. Play a countdown, cancel it, then put the roles back.
  A.ready(true); Bm.ready(true); await run(250);
  ok(A.state.phase === 'countdown' && Bm.state.phase === 'countdown', 'both ready: countdown (started by the joiner, who is the lab)', [A.state.phase, Bm.state.phase]);
  ok(Bm.left() > 2000 && Bm.left() <= 3000 && A.left() > 2000, 'countdown time left is known on both sides');
  A.ready(false); await run(250);
  ok(A.state.phase === 'lobby' && Bm.state.phase === 'lobby', 'un-ready cancels the countdown on both sides');
  A.ready(true); await run(500); eq(Bm.state.phase, 'countdown', 'ready again: countdown again');
  A.setRole('lab'); await run(250);
  ok(A.state.phase === 'lobby' && Bm.state.phase === 'lobby' && A.state.role === 'lab' && Bm.state.role === 'ai', 'creator changes roles during the countdown: back to the lobby');
  await run(4000); ok(A.sim === null && Bm.sim === null && A.state.phase === 'lobby', 'a cancelled countdown starts nothing');
  Bm.aiSetup({ name: 'HAL', origin: 'ldn' }); Bm.ready(true); A.ready(true); await run(500);
  eq(A.state.phase, 'countdown', 'countdown (creator is the lab)'); await run(2000); eq(A.state.phase, 'countdown', 'still counting after 2.5 s');
  await run(750);
  ok(A.state.phase === 'play' && Bm.state.phase === 'play', 'play after 3 s', [A.state.phase, Bm.state.phase]);
  ok(A.sim && !Bm.sim, 'only the lab side has a sim'); ok(G().def.vs === 1 && G().def.pers === 'human', 'a versus game: nobody plays the AI but the AI player');
  ok(G().name === 'HAL' && G().origin === 'ldn', 'the game uses the AI player\'s name and origin', [G().name, G().origin]);
  ok(Bm.view && Bm.view.name === 'HAL' && A.view === null, 'AI side has a view, lab side reads the sim');
  ok(A.state.game === 1 && Bm.state.game === 1, 'game number 1');
  eq(A.stats.bad + Bm.stats.bad, 0, 'an honest lobby produces no bad messages');

  /* ------------------------------------------------------------ clock and view */
  sec('clock and sync');
  let d0 = G().day, v0 = cnt('B', 'view');
  await run(5000); clock.advance(20); await settle();
  ok(G().day - d0 >= 5 && G().day - d0 <= 7, 'std pace: about 1.2 days a second', G().day - d0);
  ok(cnt('B', 'view') - v0 <= 26 && cnt('B', 'view') - v0 >= 5, 'views: at most 5 a second', cnt('B', 'view') - v0);
  eq(Bm.view.day, G().day, 'the AI side has the latest day'); eq(Bm.state.day, G().day, 'state.day follows');
  ok(JSON.stringify(Bm.view).indexOf('"budget"') < 0, 'the view does not carry the lab budget by name');
  d0 = G().day; clock.advance(60000); A.pump(); ok(G().day - d0 <= 3, 'a page that was frozen for a minute plays at most 2 s of it', G().day - d0);
  for (let i = 0; i < 5; i++) A.pump(); ok(G().day - d0 <= 3, 'and the rest does not come later', G().day - d0);
  d0 = G().day; for (let i = 0; i < 5; i++) { clock.advance(1000); A.pump(); } ok(G().day - d0 >= 5 && G().day - d0 <= 7, 'a tab slowed down to one pump a second keeps the normal pace', G().day - d0);
  await run(250);

  /* ------------------------------------------------------------ pause */
  sec('pause');
  eq(A.resume(), false, 'nothing to resume');
  ok(Bm.pause(), 'AI asks for a pause'); await run(250);
  ok(A.state.phase === 'paused' && Bm.state.phase === 'paused' && A.state.pause.by === 'ai' && Bm.state.pause.by === 'ai', 'both paused, by the AI');
  ok(A.state.pauses.ai === 1 && Bm.state.pauses.ai === 1 && Bm.state.pauses.lab === 2, 'one pause used');
  d0 = G().day; await run(10000); eq(G().day, d0, 'the clock stands still');
  ok(Math.abs(Bm.left() - A.left()) < 600 && A.left() > 33000 && A.left() < 36000, 'both know the time left', [A.left(), Bm.left()]);
  eq(A.resume(), false, 'the lab cannot end the AI\'s pause'); await run(250); eq(A.state.phase, 'paused', 'still paused');
  let c0 = (await Bm.cmd('buy', { id: U[0].id })); ok(!c0.ok && c0.why === 'phase', 'no commands while paused', c0);
  const lateP = A.stats.late, badP = A.stats.bad; net.b.send('cmd', { id: 1, t: 'buy', a: { id: U[0].id } }); await run(250);
  ok(A.stats.late === lateP + 1 && A.stats.bad === badP && !G().own[U[0].id] && net.a.log.slice(-1)[0].data.why === 'phase', 'a command that crosses with a pause is refused, not applied, not counted as bad', net.a.log.slice(-1)[0]);
  ok(Bm.resume(), 'the AI ends its own pause'); await run(250); ok(A.state.phase === 'play' && Bm.state.phase === 'play', 'playing again');
  d0 = G().day; await run(2000); ok(G().day > d0 && G().day - d0 <= 4, 'paused time is not caught up', G().day - d0);
  ok(A.pause(), 'the lab pauses'); await run(250); eq(Bm.state.pause && Bm.state.pause.by, 'lab', 'AI sees who paused');
  eq(Bm.resume(), false, 'the AI cannot end the lab\'s pause');
  await run(44000); eq(A.state.phase, 'paused', 'still paused at 44 s'); await run(1250);
  ok(A.state.phase === 'play' && Bm.state.phase === 'play', 'a pause ends by itself after 45 s');
  Bm.pause(); await run(250); Bm.resume(); await run(250);
  ok(Bm.state.pauses.ai === 0 && Bm.pause() === false, 'two pauses each, no more');
  const b0 = A.stats.bad; net.b.raw({ type: 'pause', data: { on: true } }); await run(250);
  ok(A.state.phase === 'play' && A.stats.bad === b0 + 1, 'a third pause sent anyway is ignored and counted');

  /* ------------------------------------------------------------ emotes */
  sec('emotes');
  ok(VSMatch.EMOTES.ai.length === 8 && VSMatch.EMOTES.lab.length === 8, 'eight lines per role');
  ok(Bm.emote(3), 'AI sends an emote'); eq(Bm.emote(4), false, 'second one within 3 s refused'); await run(250);
  const em = (ev.A.emote || []).slice(-1)[0];
  ok(em && em.from === 'ai' && em.id === 3 && em.text === VSMatch.EMOTES.ai[3] && em.mine === false, 'lab receives it with the fixed text', em);
  ok(A.emote(0), 'lab answers'); await run(250); eq((ev.B.emote || []).filter(x => !x.mine).slice(-1)[0].text, VSMatch.EMOTES.lab[0], 'AI receives the lab line');
  eq(Bm.emote(8), false, 'unknown emote refused'); eq(Bm.emote('1'), false, 'non-number refused');
  await run(3000); ok(Bm.emote(7), 'allowed again after 3 s'); await run(250);

  /* ------------------------------------------------------------ decisions */
  sec('decisions');
  labS = labScript(A); labS.answers = false;
  const aiS = aiScript(Bm);
  ok(await runUntil(() => A.state.phase === 'deciding', 120000), 'the sim raises a decision'); await run(250);
  const e1 = A.sim.pending(), aiEv = (ev.B.event || []).slice(-1)[0];
  ok(e1 && A.state.decision.title === e1.title && labS.events.slice(-1)[0] === e1, 'lab gets the whole decision');
  ok(Bm.state.phase === 'deciding' && aiEv && aiEv.title === e1.title && Object.keys(aiEv).sort().join() === 'left,title', 'the AI player learns the title and the time left, nothing else', aiEv);
  ok(Bm.left() > 28000 && Bm.left() <= 30000, 'AI side knows the seconds left', Bm.left());
  d0 = G().day; await run(29000); ok(G().day === d0 && A.state.phase === 'deciding', 'the clock stops for 30 s');
  await run(1250);
  ok(A.state.phase === 'play' && Bm.state.phase === 'play' && !A.sim.pending(), 'time-out: a choice is taken and play resumes');
  const lc = A.state.lastChoice;
  ok(lc && lc.auto === true && lc.id === e1.id && lc.index >= 0 && lc.index < e1.choices.length, 'the choice was an allowed one, picked at random', lc);
  ok((ev.A.toast || []).some(t => /Time ran out/.test(t.text)), 'the lab is told what was chosen');
  // the lab answers through the sim directly (as the Oversight screen does): the next pump notices
  ok(await runUntil(() => A.state.phase === 'deciding', 150000), 'a second decision');
  const e2 = A.sim.pending(); ok(A.sim.choose(e2, POL.balanced.ev(A.sim, e2)), 'lab answers straight through sim.choose');
  await run(500); ok(A.state.phase === 'play' && Bm.state.phase === 'play', 'the match sees it and restarts the clock');
  // and through match.choose
  ok(await runUntil(() => A.state.phase === 'deciding', 150000), 'a third decision');
  eq(A.choose(99), false, 'an impossible choice is refused'); eq(A.state.phase, 'deciding', 'still deciding');
  const e3 = A.sim.pending(); ok(A.choose(POL.balanced.ev(A.sim, e3)) && A.state.phase === 'play' && A.state.lastChoice.auto === false, 'match.choose answers and resumes at once');
  await run(250); eq(Bm.state.phase, 'play', 'AI side resumes');
  labS.answers = true;

  /* ------------------------------------------------------------ commands */
  sec('commands');
  ok(await runUntil(() => aiS.bought >= 2, 600000), 'the scripted AI player buys upgrades through the command channel', aiS.results.slice(-3));
  await run(500); const lastBuy = aiS.results.filter(x => x.t === 'buy' && x.r.ok).slice(-1)[0]; clock.advance(250); await settle();
  ok(G().own[lastBuy.a.id] === 1 && Bm.view.own[lastBuy.a.id] === 1, 'a bought upgrade is in the real game and in the next view');
  aiS.on = false; await run(500);
  let r = await Bm.cmd('buy', {}); ok(!r.ok && r.why === 'bad', 'malformed command refused locally', r);
  r = await Bm.cmd('fly', { id: 'x' }); ok(!r.ok && r.why === 'bad', 'unknown command type refused locally');
  let p = Bm.cmd('buy', { id: 'no_such_upgrade' }), bad0 = A.stats.bad; await run(250); r = await p;
  ok(!r.ok && r.why === 'bad' && A.stats.bad === bad0 + 1, 'unknown upgrade id: refused by the lab side and counted', r);
  const owned = Object.keys(G().own)[0]; p = Bm.cmd('buy', { id: owned }); await run(250); r = await p;
  ok(!r.ok && r.why && r.why !== 'bad', 'a rule refusal comes back with the sim\'s reason', r);
  p = Bm.cmd('op', { id: 'push', r: 999 }); bad0 = A.stats.bad; await run(250); r = await p; ok(!r.ok && r.why === 'bad' && A.stats.bad === bad0 + 1, 'region out of range refused');
  p = Bm.cmd('tap', { rid: 123456 }); await run(250); r = await p; ok(!r.ok && r.why === 'gone', 'tapping a ring that never existed', r);
  // a reply that never comes
  net.b.lose = 1; p = Bm.cmd('buy', { id: owned }); await run(4750); let done = false; p.then(() => { done = true; }); await settle(); eq(done, false, 'no reply yet at 4.75 s');
  await run(500); r = await p; ok(!r.ok && r.why === 'timeout', 'no reply in 5 s resolves {ok:false, why:"timeout"}', r);
  // duplicates
  const okCmd = net.b.log.filter(m => m.type === 'cmd' && m.data.t === 'buy' && m.data.a.id === lastBuy.a.id)[0];
  const cp0 = G().def.aicp, n0 = G().def.log.length, dup0 = A.stats.dup; let late0 = Bm.stats.late; bad0 = A.stats.bad;
  net.b.raw(okCmd); net.b.raw(okCmd); await run(250);
  ok(A.stats.dup === dup0 + 2 && G().def.log.length === n0 && G().def.aicp >= cp0 && A.stats.bad === bad0, 'a repeated command id is not applied twice', [A.stats.dup - dup0, G().def.log.length - n0]);
  eq(Bm.stats.late, late0 + 2, 'its repeated replies are dropped by the AI side');
  // rings
  const ring0 = cnt('B', 'ring'), tap0 = aiS.tapOk; aiS.on = true;
  ok(await runUntil(() => aiS.tapOk > tap0, 900000) && cnt('B', 'ring') > ring0, 'an AI ring arrives and is collected through the lab', [aiS.taps, aiS.tapOk]);
  const lastRing = (ev.B.ring || []).slice(-1)[0]; ok(lastRing && lastRing.rid > 0 && lastRing.kind === 'cache' && lastRing.k >= 0 && lastRing.k < N && lastRing.v > 0, 'ring payload', lastRing);
  ok(cnt('B', 'news') > 0, 'the AI player gets its own news'); ok(cnt('A', 'news') > 0, 'the lab gets the sim\'s news');
  ok((ev.B.news || []).every(n => typeof n.text === 'string' && n.url === ''), 'AI news is text only');

  /* ------------------------------------------------------------ drop and return */
  sec('drop and return');
  await runUntil(() => A.state.phase === 'play', 60000);
  aiS.on = false; await run(500);
  p = Bm.cmd('buy', { id: owned });                 // sent, then the link dies before it arrives
  net.drop(); await settle();
  ok(A.state.phase === 'dropped' && Bm.state.phase === 'dropped', 'both sides: dropped'); eq(A.state.drop.prev, 'play', 'remembers the phase');
  d0 = G().day; await run(20000); eq(G().day, d0, 'the clock stops while the link is down');
  eq(A.botTakeover(), false, 'no bot takeover before 60 s'); ok(A.left() > 39000 && A.left() < 41000, 'time until the bot may take over', A.left());
  r = await Bm.cmd('buy', { id: owned }); eq(r.why, 'phase', 'no new commands while dropped');
  done = false; p.then(() => { done = true; }); await settle(); eq(done, false, 'the command in flight is still waiting (its 5 s only runs while linked)');
  const vN = cnt('B', 'view'); net.back(); await run(250);
  ok(A.state.phase === 'play' && Bm.state.phase === 'play' && A.state.canBot === false, 'link back: both playing again', [A.state.phase, Bm.state.phase]);
  r = await p; ok(!r.ok && r.why !== 'timeout' && r.why !== 'phase', 'the unanswered command was sent again and answered', r);
  ok(cnt('B', 'view') > vN && Bm.view.day >= G().day - 1, 'the latest view is resent');
  d0 = G().day; await run(3000); ok(G().day > d0, 'the clock runs again');
  // dropped while paused: the pause keeps its remaining time
  A.pause(); await run(10000); net.drop(); await run(20000); net.back(); await run(250);
  ok(A.state.phase === 'paused' && Bm.state.phase === 'paused' && A.left() > 34000 && A.left() < 35500 && Bm.left() > 34000, 'a pause survives a drop with its time left', [A.state.phase, A.left(), Bm.left()]);
  A.resume(); await run(250);
  // a message arrives before the net says "back"
  net.drop(); await run(1000); net.quietBack(); net.b.send('emote', { id: 1 }); await run(250);
  ok(A.state.phase === 'play' && Bm.state.phase === 'play', 'a message that gets through counts as the link being back', [A.state.phase, Bm.state.phase]);
  // only one side noticed the drop
  net.b.state = 'dropped'; net.b.emit('drop', {}); eq(Bm.state.phase, 'dropped', 'AI side alone sees a drop'); net.b.state = 'linked'; net.b.emit('back', {}); await run(1250);
  ok(A.state.phase === 'play' && Bm.state.phase === 'play', 'it is synced again when its link returns (the lab answers a request for a sync at most once a second)');
  eq(A.stats.bad, bad0, 'none of this counted as bad messages on the lab side', A.stats.lastBad);

  /* ------------------------------------------------------------ hostile messages */
  sec('hostile messages');
  const snap = () => JSON.stringify([G().own, G().def.own, G().def.fin || null, G().over || null, A.state.phase, A.state.role, A.state.pauses]);
  aiS.on = false; await run(500);
  const cid0 = Math.max(0, ...net.b.log.filter(m => m.type === 'cmd').map(m => m.data.id)), HID = cid0 + 200, FID = cid0 + 400;
  const toLab = [
    null, 7, 'cmd', [], { type: 5, data: {} }, { type: 'cmd' }, { type: 'cmd', data: null }, { type: 'cmd', data: [1, 2] },
    { type: '__proto__', data: {} }, { type: 'constructor', data: {} }, { type: 'toString', data: {} }, { type: 'nonsense', data: {} },
    { type: 'cmd', data: { id: 'x', t: 'buy', a: { id: owned } } }, { type: 'cmd', data: { id: -4, t: 'buy', a: {} } }, { type: 'cmd', data: { id: 1.5, t: 'buy', a: {} } },
    { type: 'cmd', data: { id: HID + 1, t: 'buy', a: { id: '__proto__' } } }, { type: 'cmd', data: { id: HID + 2, t: 'buy', a: { id: { toString: 1 } } } },
    { type: 'cmd', data: { id: HID + 3, t: 'buy', a: null } }, { type: 'cmd', data: { id: HID + 4, t: 'win', a: {} } },
    { type: 'cmd', data: { id: HID + 5, t: 'fin', a: { m: 'constructor' } } }, { type: 'cmd', data: { id: HID + 6, t: 'fin', a: { m: 'x'.repeat(5000) } } },
    { type: 'cmd', data: { id: HID + 7, t: 'op', a: { id: 'push', r: -1 } } }, { type: 'cmd', data: { id: HID + 8, t: 'op', a: { id: 'push', r: 1.5 } } },
    { type: 'cmd', data: { id: HID + 9, t: 'op', a: { id: 'push', r: '2' } } }, { type: 'cmd', data: { id: HID + 10, t: 'op', a: { id: 'nuke_lab' } } },
    { type: 'cmd', data: { id: HID + 11, t: 'tap', a: { rid: 0 } } }, { type: 'cmd', data: { id: HID + 12, t: 'tap', a: { id: 1e12 } } },
    { type: 'pause', data: { on: 'yes' } }, { type: 'pause', data: { on: false } },
    { type: 'view', data: { n: 1e6, v: { day: 1 } } }, { type: 'end', data: { kind: 'extinct', winner: 'ai', days: 1, report: null, bot: false } },
    { type: 'st', data: { phase: 'paused', pauses: { ai: 2, lab: 0 }, pause: { by: 'ai', left: 45000 } } }, { type: 'go', data: { game: 2, name: 'x', origin: 'sv' } },
    { type: 'again', data: {} }, { type: 'bot', data: {} }, { type: 'start', data: { rev: 1, ms: 0 } }, { type: 'sync', data: {} }, { type: 'res', data: { id: 1, ok: true, why: '' } },
    { type: 'rematch', data: { yes: true } }, { type: 'swap', data: {} }, { type: 'emote', data: { id: 99 } }, { type: 'emote', data: { id: -1 } }, { type: 'emote', data: {} },
    { type: 'lobby', data: { rev: 1, game: 1, in: true, name: 'x', ready: true, role: 'lab', settings: { pace: 'fast', diff: 'easy' } } },
    { type: 'lobby', data: { rev: 'x' } }, { type: 'lobby', data: { rev: 1, game: 1, in: true, name: 'n'.repeat(500), ready: true } },
    { type: 'lobby', data: { rev: 1, game: 1, in: true, name: 'x', ready: true, ai: { name: 'x', origin: 'mars' } } }
  ];
  do { labS.on = true; await run(3000); await runUntil(() => A.state.phase === 'play', 60000); labS.on = false; } while (A.state.phase !== 'play');
  let s0 = snap(), dayH = G().day; bad0 = A.stats.bad; const errA = A.stats.err.length;
  for (const m of toLab) net.b.raw(m);
  clock.advance(50); await settle();
  eq(A.stats.bad - bad0, toLab.length, 'every hostile message to the lab is ignored and counted', A.stats.lastBad);
  ok(snap() === s0 && G().day === dayH, 'nothing in the game or the match changed'); eq(A.stats.err.length, errA, 'and nothing threw');
  ok(!({}).polluted && Object.keys(Object.prototype).length === 0, 'no prototype pollution');
  // a flood of valid commands is rate-limited
  clock.advance(1100); await settle(); bad0 = A.stats.bad; for (let i = 0; i < 60; i++) net.b.raw({ type: 'cmd', data: { id: FID + i, t: 'buy', a: { id: owned } } }); clock.advance(50); await settle();
  eq(A.stats.bad - bad0, 60 - K.cmdRate, 'more than 30 commands a second: the rest are refused');
  net.b.raw({ type: 'emote', data: { id: 1 } }); net.b.raw({ type: 'emote', data: { id: 2 } }); bad0 = A.stats.bad; clock.advance(50); await settle(); eq(A.stats.bad - bad0, 1, 'emote spam is dropped');
  // and the other way: a hostile lab page against the AI player's page
  const toAi = [
    { type: 'cmd', data: { id: 5, t: 'buy', a: { id: owned } } }, { type: 'pause', data: { on: true } },
    { type: 'view', data: { n: 'x', v: {} } }, { type: 'view', data: { n: 1e7, v: 'boom' } }, { type: 'view', data: { n: 1e7, v: [1] } },
    { type: 'st', data: { phase: 'over', pauses: { ai: 0, lab: 0 } } }, { type: 'st', data: { phase: 'paused', pauses: { ai: 9, lab: 0 }, pause: { by: 'ai', left: 1 } } },
    { type: 'st', data: { phase: 'paused', pauses: { ai: 0, lab: 0 }, pause: { by: 'me', left: 1 } } }, { type: 'st', data: { phase: 'deciding', pauses: { ai: 0, lab: 0 }, dec: { title: 't', left: 1e9 } } },
    { type: 'end', data: { kind: 'extinct', winner: 'lab', days: 5, report: null, bot: false } }, { type: 'end', data: { kind: 'abandoned', winner: null, days: 5, report: null, bot: false } },
    { type: 'end', data: { kind: 'aligned', winner: 'lab', days: -1, report: null, bot: false } }, { type: 'end', data: { kind: 'aligned', winner: 'lab', days: 5, report: 'x', bot: false } },
    { type: 'news', data: { text: 'x'.repeat(2000), kind: '' } }, { type: 'news', data: { text: { html: '<b>' }, kind: '' } }, { type: 'toast', data: { text: '', kind: '' } },
    { type: 'ring', data: { rid: 1, kind: 'cache', k: 99, v: 1, id: 1, exp: 1 } }, { type: 'ring', data: { rid: 1, kind: 'cache', k: 0, v: Infinity, id: 1, exp: 1 } },
    { type: 'fx', data: { name: 'x', arg: { a: 1 } } }, { type: 'res', data: { id: 'x', ok: true, why: '' } }, { type: 'res', data: { id: 1, ok: 'yes', why: '' } },
    { type: 'sync', data: { game: 1, cid: 0, lobby: { settings: { pace: 'std', diff: 'norm' }, ai: { name: '', origin: '' }, name: '' }, st: null, view: null, end: null } },
    { type: 'again', data: {} }, { type: 'start', data: { rev: 1, ms: 0 } }, { type: 'swap', data: {} }, { type: 'rematch', data: { yes: true } },
    { type: 'lobby', data: { rev: 1, game: 1, in: true, name: 'x', ready: true } }, { type: 'hasOwnProperty', data: {} }
  ];
  const sB = () => JSON.stringify([Bm.state.phase, Bm.state.role, Bm.state.result, Bm.state.pauses, Bm.view && Bm.view.day]);
  s0 = sB(); bad0 = Bm.stats.bad; const errB = Bm.stats.err.length, nB = cnt('B', 'news') + cnt('B', 'toast') + cnt('B', 'ring') + cnt('B', 'fx') + cnt('B', 'end');
  for (const m of toAi) net.a.raw(m);
  clock.advance(50); await settle();
  eq(Bm.stats.bad - bad0, toAi.length, 'every hostile message to the AI side is ignored and counted', Bm.stats.lastBad);
  ok(sB() === s0 && cnt('B', 'news') + cnt('B', 'toast') + cnt('B', 'ring') + cnt('B', 'fx') + cnt('B', 'end') === nB, 'nothing changed and nothing was shown'); eq(Bm.stats.err.length, errB, 'and nothing threw');
  late0 = Bm.stats.late; net.a.raw({ type: 'view', data: { n: 1, v: { day: 0 } } }); clock.advance(50); await settle(); ok(Bm.stats.late === late0 + 1 && Bm.view.day > 0, 'an old view number is dropped');
  clock.advance(1100); await settle(); labS.on = true;

  /* ------------------------------------------------------------ the AI player reloads the page */
  sec('reload');
  const dayR = G().day, ownR = Object.keys(G().own).length;
  const seatB = VSMatch.readSnapshot(JSON.stringify(Bm.snapshot()), H);   // what the AI player's page keeps in sessionStorage: its seat, nothing of the game
  ok(seatB && seatB.role === 'ai' && seatB.creator === false && seatB.game === 1 && !('G' in seatB), 'the AI side snapshot is the seat only');
  Bm.destroy(); eq(net.b.listeners(), 0, 'destroy() unhooks from the net');
  // a page with no snapshot is a stranger in the lobby: a sync does not pull it into a game it never agreed to
  let Bx = mkMatch(net.b); all.push(Bx); await run(1250);
  ok(Bx.state.phase === 'lobby' && Bx.view === null && Bx.stats.bad > 0, 'without its snapshot a fresh page is not synced into a game', [Bx.state.phase, Bx.stats.lastBad]); Bx.destroy();
  Bm = mkMatch(net.b, { restore: seatB }); all.push(Bm); ev.B = {}; tap(Bm, 'B');
  ok(Bm.state.phase === 'lobby' && Bm.restored === 'ai', 'the reloaded page starts in the lobby, on its seat'); await run(1250);
  ok(Bm.state.phase === A.state.phase && Bm.state.phase !== 'lobby' && Bm.state.role === 'ai' && Bm.state.game === 1 && Bm.view && Bm.view.day >= dayR, 'the lab syncs it straight back into the game', [Bm.state.phase, Bm.state.game]);
  ok(Object.keys(Bm.view.own).length === ownR && Bm.state.settings.pace === 'std' && Bm.state.ai.name === 'HAL' && Bm.state.pauses.ai === 0, 'with its upgrades, the settings and the pauses used');
  await runUntil(() => A.state.phase === 'play' && Bm.state.phase === 'play', 60000);
  const aiS2 = aiScript(Bm); aiS2.on = false; p = Bm.cmd('buy', { id: owned }); await run(250); r = await p; aiS2.on = true;
  ok(!r.ok && ['timeout', 'bad', 'rate', 'phase'].indexOf(r.why) < 0, 'its commands are answered: ids carry on after the reload, above everything the old page sent', r);

  /* ------------------------------------------------------------ the whole game */
  sec('whole game');
  const badA = A.stats.bad, badB = Bm.stats.bad, t0 = clock.now();
  ok(await runUntil(() => A.state.phase === 'over', 3600000), 'the game ends', { day: G().day, phase: A.state.phase }); await run(500);
  const RA = A.state.result, RB = Bm.state.result;
  console.log('   game 1: ' + (RA && RA.kind) + ' on day ' + (RA && RA.days) + ', winner ' + (RA && RA.winner) + '; AI bought ' + Object.keys(G().own).length + ' upgrades (' + (aiS.bought + aiS2.bought) + ' by command), ops ' + (aiS.ops + aiS2.ops)
    + ', rings ' + (aiS.tapOk + aiS2.tapOk) + '/' + (aiS.taps + aiS2.taps) + ', end started: ' + (aiS.fin || aiS2.fin || 'no') + '; lab decisions ' + labS.chosen + '; ' + Math.round((clock.now() - t0) / 1000) + ' s of play after the tests above');
  ok(RA && typeof RA.kind === 'string' && RA.kind !== 'abandoned' && RA.kind === G().over, 'the lab side has the result');
  ok(RB && RB.kind === RA.kind && RB.winner === RA.winner && RB.days === RA.days, 'the AI side has the same result', RB && [RB.kind, RB.winner, RB.days]);
  ok(RA.winner === null ? VSMatch.isDraw(RA) && RA.draw === true : RA.winner === (RA.kind === 'aligned' || RA.kind === 'shutdown' ? 'lab' : 'ai') && RA.draw === false, 'winner follows the ending (or nobody won: a draw)', [RA.kind, RA.winner]);
  eq(VSMatch.winnerOf('abandoned'), null, 'abandoned has no winner');
  ok(RA.report && RA.report.kind === RA.kind && Array.isArray(RA.report.mine), 'lab side: the full report');
  ok(RB.report && typeof RB.report === 'object' && RB.report.kind === RA.kind && JSON.stringify(RB.report).length < 48000, 'AI side: a report small enough for the wire', RB.report && JSON.stringify(RB.report).length);
  ok(RB.report.lines && typeof RB.report.lines.ai === 'string' && typeof RB.report.lines.lab === 'string', 'with both players\' summary lines');
  ok(cnt('A', 'end') === 1 && cnt('B', 'end') === 1 && RA.bot === false, 'one end event each'); eq(Bm.view.over, RA.kind, 'the last view shows the end');
  ok(A.stats.bad === badA && Bm.stats.bad === badB, 'honest play produced no bad messages', [A.stats.lastBad, Bm.stats.lastBad]);
  ok(aiS.bought + aiS2.bought >= 5, 'the AI player really played: upgrades bought by command', aiS.bought + aiS2.bought);
  d0 = G().day; await run(3000); eq(G().day, d0, 'nothing runs after the end');
  r = await Bm.cmd('buy', { id: owned }); eq(r.why, 'phase', 'no commands after the end'); eq(A.pause(), false, 'no pause after the end');

  /* ------------------------------------------------------------ rematch */
  sec('rematch');
  ok(A.rematch(), 'the lab asks for a rematch'); await run(250);
  ok(A.state.phase === 'over' && Bm.state.rematch.them === true && Bm.state.phase === 'over', 'one vote is not enough');
  A.rematch(false); await run(250); eq(Bm.state.rematch.them, false, 'a vote can be taken back');
  Bm.rematch(); await run(250); eq(A.state.phase, 'over', 'still one vote'); A.rematch(); await run(250);
  ok(A.state.phase === 'lobby' && Bm.state.phase === 'lobby', 'both agree: back to the lobby', [A.state.phase, Bm.state.phase]);
  ok(A.state.role === 'ai' && Bm.state.role === 'lab' && A.state.them.role === 'lab' && Bm.state.them.role === 'ai', 'roles swapped');
  ok(!A.state.me.ready && !Bm.state.me.ready && A.sim === null && A.state.result === null && A.state.last && A.state.last.kind === RA.kind, 'clean lobby, last result kept');
  eq(Bm.aiSetup({ name: 'X' }), false, 'the new lab cannot set up the AI');
  ok(A.aiSetup({ name: 'Second', origin: 'os' }), 'the new AI player sets up'); A.setSetting('pace', 'fast'); await run(250);
  A.ready(true); Bm.ready(true); await run(250); eq(Bm.state.phase, 'countdown', 'countdown'); host = Bm; labS.on = false; labS = null;
  await run(3250);
  ok(A.state.phase === 'play' && Bm.state.phase === 'play' && Bm.sim && !A.sim, 'game 2: the joiner, now the lab, hosts');
  ok(G().name === 'Second' && G().origin === 'os' && G().day < 5 && A.state.game === 2 && Bm.state.game === 2, 'a new game with the new AI player\'s setup', [G().name, G().origin, G().day]);
  ok(A.view && A.view.name === 'Second' && Bm.view === null, 'the views changed sides');
  ok(A.state.pauses.ai === 2 && Bm.state.pauses.lab === 2, 'pauses are per game');
  d0 = G().day; await run(5000); ok(G().day - d0 >= 11 && G().day - d0 <= 13, 'fast pace, pumped by the match\'s own timer: about 2.4 days a second', G().day - d0);
  const labS2 = labScript(Bm); labS = labS2; const aiS3 = aiScript(A);
  ok(await runUntil(() => aiS3.bought >= 1, 600000), 'commands flow the other way now');
  eq(A.stats.bad + Bm.stats.bad, badA + badB, 'no bad messages through rematch and restart', [A.stats.lastBad, Bm.stats.lastBad]);

  /* ------------------------------------------------------------ the AI player leaves: bot takeover */
  sec('bot takeover');
  await runUntil(() => Bm.state.phase === 'play', 60000);
  net.drop(); await run(30000);
  ok(Bm.state.phase === 'dropped' && !Bm.state.canBot && Bm.botTakeover() === false, 'gone for 30 s: not yet');
  await run(29000); eq(Bm.state.canBot, false, '59 s: not yet'); await run(1250);
  ok(Bm.state.canBot === true && Bm.state.phase === 'dropped', 'gone for 60 s: the lab may hand over to the bot');
  ok((ev.B.phase || []).some(x => x.phase === 'dropped' && x.canBot === true), 'a phase event says so');
  ok(A.state.phase === 'over' && A.state.result.kind === 'abandoned' && A.state.result.winner === null, 'for the AI player the match ended as abandoned', A.state.result);
  eq(net.a.state, 'closed', 'and its link is closed'); eq(A.rematch(), false, 'no rematch after that');
  d0 = G().day; ok(Bm.botTakeover(), 'botTakeover()'); ok(Bm.state.bot === true && Bm.state.phase === 'play' && G().def.bot === 1, 'the bot plays the AI now', [Bm.state.phase, G().def.bot]);
  ok(G().def.pers !== 'human', 'with a personality picked from what it owns: ' + G().def.pers);
  const sentB = Bm.stats.sent; ok(await runUntil(() => Bm.state.phase === 'over', 3600000), 'the lab plays on to the end', { day: G().day });
  ok(G().day > d0 && Bm.state.result.bot === true && Bm.state.result.kind === G().over, 'result marked as finished against the bot', Bm.state.result && [Bm.state.result.kind, Bm.state.result.bot]);
  console.log('   game 2: ' + Bm.state.result.kind + ' on day ' + Bm.state.result.days + ' against the bot (' + G().def.pers + ')');
  ok(Bm.stats.sent - sentB <= 1, 'nothing more is sent to the player who left', Bm.stats.sent - sentB); eq(Bm.rematch(), false, 'no rematch against the bot');
  labS = null;

  /* ------------------------------------------------------------ leaving */
  sec('leaving');
  const mkGame = async (opts) => { const n = Pair(clock), a = mkMatch(n.a, opts), b = mkMatch(n.b); all.push(a, b); n.link(); a.ready(true); b.ready(true); clock.advance(3500); await settle(); return { n, a, b }; };
  let g3 = await mkGame(); ok(g3.a.state.phase === 'play' && g3.b.state.phase === 'play', 'a third room starts');
  let endB = null; g3.b.on('end', x => { endB = x; });
  g3.a.leave(); clock.advance(100); await settle();
  ok(g3.a.state.phase === 'closed' && g3.b.state.phase === 'over' && endB && endB.kind === 'abandoned' && endB.winner === null, 'the lab leaves: abandoned for the AI player', [g3.a.state.phase, g3.b.state.phase]);
  g3 = await mkGame(); g3.n.drop(); clock.advance(59000); await settle(); eq(g3.b.state.phase, 'dropped', 'lab gone 59 s: AI still waiting');
  clock.advance(1500); await settle(); ok(g3.b.state.phase === 'over' && g3.b.state.result.kind === 'abandoned', 'lab gone 60 s: abandoned'); g3.a.destroy();
  g3 = await mkGame(); g3.b.leave(); clock.advance(100); await settle();
  ok(g3.a.state.phase === 'dropped' && g3.a.state.canBot === true, 'the AI player leaves: the lab may take the bot at once', [g3.a.state.phase, g3.a.state.canBot]);
  ok(g3.a.botTakeover() && g3.a.state.phase === 'play' && g3.a.state.bot, 'and plays on'); g3.a.leave();
  g3 = await mkGame(); g3.n.b.close('lost'); clock.advance(100); await settle(); ok(g3.a.state.canBot && g3.b.state.phase === 'over' && g3.b.state.result.kind === 'abandoned', 'the net gives up (close): same policy on both sides'); g3.a.leave();
  const n4 = Pair(clock), a4 = mkMatch(n4.a), b4 = mkMatch(n4.b); all.push(a4, b4); n4.link(); clock.advance(100); b4.leave(); clock.advance(100); await settle();
  ok(a4.state.phase === 'closed' && b4.state.phase === 'closed', 'leaving the lobby closes it for both');
  // a failed sim start does not strand anyone
  const n5 = Pair(clock), a5 = VSMatch.create({ net: n5.a, core: H, makeSim: () => { throw new Error('boom'); }, now: clock.now, timers: clock.timers }), b5 = mkMatch(n5.b); all.push(b5);
  let err5 = null; a5.on('error', e => { err5 = e; }); n5.link(); a5.ready(true); b5.ready(true); clock.advance(3500); await settle();
  ok(a5.state.phase === 'lobby' && b5.state.phase === 'lobby' && err5 && err5.code === 'sim', 'if the sim cannot start both return to the lobby with an error', [a5.state.phase, b5.state.phase]);

  /* ------------------------------------------------------------ junk command ids */
  sec('command ids');
  const adv = async ms => { for (let t = 0; t < ms; t += 250) { clock.advance(250); await settle(); } };
  const cheap = () => U.filter(u => !G().own[u.id] && (u.q || []).every(q => G().own[q])).sort((x, y) => x.c - y.c)[0].id;
  const resFor = (s, id) => s.log.filter(m => m.type === 'res' && m.data.id === id);
  g3 = await mkGame(); await adv(1000);
  p = g3.b.cmd('buy', { id: cheap() }); await adv(250); r = await p;
  ok(r.why !== 'timeout' && r.why !== 'bad', 'an honest command is answered (id 1)', r);
  let badC = g3.a.stats.bad, dupC = g3.a.stats.dup;
  for (const id of [9e15, Number.MAX_SAFE_INTEGER, 1e9, 1002 + K.cmdAhead]) g3.n.b.raw({ type: 'cmd', data: { id, t: 'buy', a: { id: cheap() } } });
  await adv(250);
  eq(g3.a.stats.bad - badC, 4, 'ids far above anything handed out are refused and counted');
  ok(resFor(g3.n.a, 9e15).length === 1 && resFor(g3.n.a, 9e15)[0].data.why === 'bad', 'each gets one reply, so no page waits for nothing');
  p = g3.b.cmd('buy', { id: cheap() }); await adv(250); r = await p;
  ok(r.why !== 'timeout' && r.why !== 'bad' && g3.a.stats.dup === dupC, 'the page that sent them is not locked out: its next command (id 2) is taken', r);
  g3.n.b.raw({ type: 'cmd', data: { id: 9e15, t: 'buy', a: { id: cheap() } } }); await adv(250);
  ok(resFor(g3.n.a, 9e15).length === 2 && g3.a.stats.dup === dupC, 'a junk id is not remembered as seen either');
  // out of order inside the window: each id is taken once
  await adv(1100); let logN = G().def.log.length;
  g3.n.b.raw({ type: 'cmd', data: { id: 9, t: 'buy', a: { id: 'no_such_upgrade' } } }); g3.n.b.raw({ type: 'cmd', data: { id: 5, t: 'buy', a: { id: 'no_such_upgrade' } } }); await adv(250);
  ok(resFor(g3.n.a, 9).length === 1 && resFor(g3.n.a, 5).length === 1 && g3.a.stats.dup === dupC, 'an id below the highest one, never seen, is still taken');
  g3.n.b.raw({ type: 'cmd', data: { id: 5, t: 'buy', a: { id: cheap() } } }); g3.n.b.raw({ type: 'cmd', data: { id: 9, t: 'buy', a: { id: cheap() } } }); await adv(250);
  ok(g3.a.stats.dup === dupC + 2 && resFor(g3.n.a, 5).length === 2 && resFor(g3.n.a, 5)[1].data.why === 'bad' && G().def.log.length === logN, 'seen ids are duplicates: the old reply is repeated, nothing is applied');
  // far below the highest id: older than anything remembered
  g3.n.b.raw({ type: 'cmd', data: { id: 9 + K.cmdAhead, t: 'buy', a: { id: 'no_such_upgrade' } } }); await adv(250);
  g3.n.b.raw({ type: 'cmd', data: { id: 9 + K.cmdAhead - K.cmdBack, t: 'buy', a: { id: cheap() } } }); g3.n.b.raw({ type: 'cmd', data: { id: 3, t: 'buy', a: { id: cheap() } } }); await adv(250);
  ok(g3.a.stats.dup === dupC + 4 && resFor(g3.n.a, 3).length === 0 && G().def.log.length === logN, 'an id 128 or more below the highest one is dropped as a duplicate');
  g3.n.b.raw({ type: 'cmd', data: { id: 10 + K.cmdAhead - K.cmdBack, t: 'buy', a: { id: 'no_such_upgrade' } } }); await adv(250);
  eq(resFor(g3.n.a, 10 + K.cmdAhead - K.cmdBack).length, 1, 'the edge of the window is still inside');
  // many commands: the set of seen ids stays bounded and still catches repeats inside the window
  for (let k = 0; k < 20; k++) { for (let i = 0; i < 25; i++) g3.n.b.raw({ type: 'cmd', data: { id: 2000 + k * 25 + i, t: 'buy', a: { id: 'no_such_upgrade' } } }); await adv(1250); }
  dupC = g3.a.stats.dup; logN = G().def.log.length;   // counted here: the AI may have trained something itself in the long gap above
  for (let i = 0; i < 20; i++) g3.n.b.raw({ type: 'cmd', data: { id: 2499 - i * 6, t: 'buy', a: { id: cheap() } } }); await adv(250);
  ok(g3.a.stats.dup === dupC + 20 && G().def.log.length === logN, '500 commands later, repeats of the last 128 ids are all caught', g3.a.stats.dup - dupC);
  eq(g3.a.stats.err.length + g3.b.stats.err.length, 0, 'nothing threw'); g3.a.leave(); g3.b.destroy();

  /* ------------------------------------------------------------ a draw */
  sec('draw');
  eq(VSMatch.winnerOf('defunded'), 'ai', 'winnerOf by ending'); eq(VSMatch.winnerOf('defunded', null), null, 'winnerOf: a winner that is given as null wins over the ending');
  eq(VSMatch.winnerOf('aligned', 'lab'), 'lab', 'winnerOf: a named winner'); eq(VSMatch.winnerOf('nonsense'), null, 'winnerOf: an unknown ending has no winner');
  ok(VSMatch.isDraw({ kind: 'defunded', winner: null }) && VSMatch.isDraw({ kind: 'timeout', winner: null }) && !VSMatch.isDraw({ kind: 'abandoned', winner: null }) && !VSMatch.isDraw({ kind: 'extinct', winner: 'ai' }) && !VSMatch.isDraw(null), 'isDraw: nobody won and not abandoned');
  // the rules say nobody won (their report has winner null), whatever flag they use for it
  const drawGame = async (mut, how) => { const n = Pair(clock), mkS = out => { const sm = makeSim(out); mut(sm); return sm; };
    const a = mkMatch(n.a, { makeSim: mkS }), b = mkMatch(n.b); all.push(a, b); const E = { a: [], b: [] }; a.on('end', x => E.a.push(x)); b.on('end', x => E.b.push(x));
    n.link(); a.ready(true); b.ready(true); clock.advance(3500); await settle(); await adv(2000);
    how(G()); await adv(500); return { n, a, b, E }; };
  const nullWin = sm => { const rp = sm.report, ar = sm.ai.report; sm.report = () => Object.assign(rp(), { winner: null }); sm.ai.report = () => Object.assign(ar(), { winner: null }); };
  let dg = await drawGame(nullWin, g => { g.def.timeUp = 1; g.over = 'defunded'; });
  ok(dg.a.state.phase === 'over' && dg.b.state.phase === 'over' && dg.E.a.length === 1 && dg.E.b.length === 1, 'time ran out: both sides get one end event', [dg.a.state.phase, dg.b.state.phase]);
  ok(dg.E.a[0].winner === null && dg.E.a[0].draw === true && dg.E.a[0].kind === 'defunded' && VSMatch.isDraw(dg.E.a[0]), 'lab side: nobody won, a draw', dg.E.a[0] && [dg.E.a[0].kind, dg.E.a[0].winner, dg.E.a[0].draw]);
  ok(dg.E.b[0].winner === null && dg.E.b[0].draw === true && dg.E.b[0].kind === 'defunded' && VSMatch.isDraw(dg.E.b[0]) && dg.b.stats.bad === 0, 'AI side: the same, and the message was accepted', dg.E.b[0] && [dg.E.b[0].kind, dg.E.b[0].winner, dg.b.stats.lastBad]);
  ok(dg.a.rematch() && dg.b.rematch(), 'a draw can be followed by a rematch'); await adv(250); ok(dg.a.state.phase === 'lobby' && dg.b.state.phase === 'lobby' && dg.a.state.last.draw === true, 'and both are back in the lobby, the draw remembered');
  dg.a.leave(); dg.b.destroy();
  dg = await drawGame(sm => { const rp = sm.report; sm.report = () => Object.assign(rp(), { draw: true }); }, g => { g.over = 'defunded'; });
  ok(dg.E.a[0] && dg.E.a[0].winner === null && dg.E.b[0] && dg.E.b[0].winner === null, 'a report that says draw:true is a draw too'); dg.a.leave(); dg.b.destroy();
  dg = await drawGame(() => {}, g => { g.over = 'timeout'; });
  ok(dg.E.a[0] && dg.E.a[0].kind === 'timeout' && dg.E.a[0].winner === null && dg.E.a[0].draw && dg.E.b[0] && dg.E.b[0].kind === 'timeout' && dg.E.b[0].winner === null && dg.b.stats.bad === 0, 'an ending with a name of its own and no winner is a draw on both sides', dg.E.b[0] || dg.b.stats.lastBad);
  dg.a.leave(); dg.b.destroy();
  dg = await drawGame(() => {}, g => { g.over = 'extinct'; });
  ok(dg.E.a[0].winner === 'ai' && dg.E.a[0].draw === false && dg.E.b[0].winner === 'ai' && dg.E.b[0].draw === false, 'an ordinary ending still has its winner');
  dg.a.leave(); dg.b.destroy();
  dg = await drawGame(() => {}, () => {}); bad0 = dg.b.stats.bad;
  dg.n.a.raw({ type: 'end', data: { kind: 'aligned', winner: 'ai', days: 3, report: null, bot: false } }); dg.n.a.raw({ type: 'end', data: { kind: 'timeout', winner: 'lab', days: 3, report: null, bot: false } });
  dg.n.a.raw({ type: 'end', data: { kind: 'abandoned', winner: null, days: 3, report: null, bot: false } }); dg.n.a.raw({ type: 'end', data: { kind: '<b>', winner: null, days: 3, report: null, bot: false } }); await adv(250);
  ok(dg.b.stats.bad === bad0 + 4 && dg.b.state.phase === 'play', 'a winner that does not fit the ending, "abandoned" and a kind that is not an id are still refused', dg.b.stats.lastBad);
  dg.a.leave(); dg.b.destroy();

  /* ------------------------------------------------------------ the lab player reloads the page */
  sec('host reload');
  const Store = () => { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); }, size: () => m.size }; };
  const canon = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.keys(x).sort().reduce((o, q) => (o[q] = x[q], o), {}) : x);
  /* One room, played by the two scripts, with the lab on either seat. `when` picks the moment the lab's page is reloaded. */
  const hostReload = async (labIsCreator, when) => {
    const tag = (labIsCreator ? 'lab created the room' : 'lab joined the room') + ', reload while ' + when + ': ';
    const n = Pair(clock), store = Store(), KEY = 'vs.snap';
    const a = mkMatch(n.a), b = mkMatch(n.b); all.push(a, b); n.link(); await adv(250);
    a.setName('Ann'); b.setName('Ben'); if (!labIsCreator) a.setRole('ai'); a.setSetting('pace', 'fast'); await adv(250);
    let lab = labIsCreator ? a : b; const ai = labIsCreator ? b : a, labSide = labIsCreator ? 'a' : 'b';
    ai.aiSetup({ name: 'Echo', origin: 'sv' }); a.ready(true); b.ready(true); await adv(3500);
    ok(lab.state.phase === 'play' && ai.state.phase === 'play' && lab.sim && lab.state.role === 'lab' && lab.state.creator === labIsCreator, tag + 'the game starts', [lab.state.phase, ai.state.phase]);
    let ls = labScript(lab); const as = aiScript(ai), evA = { view: 0, phase: [], end: [] }; ai.on('view', () => evA.view++); ai.on('phase', x => evA.phase.push(x.phase)); ai.on('end', x => evA.end.push(x));
    const go = async ms => { for (let t = 0; t < ms; t += 250) { clock.advance(250); ls.beat(); await settle(); } };
    const until = async (pred, max) => { let t = 0; while (!pred() && t < max) { await go(250); t += 250; } return pred(); };
    ok(await until(() => as.bought >= 2 && G().day > 80, 600000), tag + 'some of the game is played', [as.bought, G().day]);
    if (when === 'paused') { await until(() => lab.state.phase === 'play', 60000); ok(lab.pause(), tag + 'the lab pauses'); await go(10000); }
    else if (when === 'deciding') { ls.answers = false; ok(await until(() => lab.state.phase === 'deciding', 400000), tag + 'a decision is open'); await go(5000); }
    else await until(() => lab.state.phase === 'play', 60000);
    as.on = false; await go(500);
    // what the page keeps: one JSON text in sessionStorage, written by the page once a second and when it is hidden
    store.setItem(KEY, JSON.stringify(lab.snapshot()));
    const text = store.getItem(KEY), day0 = G().day, g0 = canon(G()), v0 = canon(lab.sim.ai.view()), ph0 = lab.state.phase, left0 = lab.left(), cid0 = JSON.parse(text).cid, pend0 = lab.sim.pending();
    ok(text.length < K.snapMax / 4 && JSON.parse(text).G.day === day0 && JSON.parse(text).role === 'lab', tag + 'the snapshot is one JSON text of ' + Math.round(text.length / 1024) + ' KB');
    // the lab's page goes away without a word
    lab.destroy(); n.reload(labSide); H.G = null; await settle();
    eq(ai.state.phase, 'dropped', tag + 'the AI player sees "dropped"');
    await adv(8000);
    // the new page: read the text back, check it, rebuild
    const snapR = VSMatch.readSnapshot(store.getItem(KEY), H);
    ok(snapR && snapR.role === 'lab' && snapR.creator === labIsCreator, tag + 'the stored text passes the checks');
    lab = mkMatch(n[labSide], { restore: snapR }); all.push(lab); ls = labScript(lab); ls.answers = when !== 'deciding';
    const evL = []; lab.on('event', e => evL.push(e));
    ok(lab.restored === 'lab' && lab.restoreError === '' && lab.state.restored === true, tag + 'the match is restored', lab.restoreError);
    ok(lab.state.phase === 'dropped' && lab.state.drop.prev === ph0 && lab.state.role === 'lab' && lab.state.them.role === 'ai' && lab.state.game === 1 && !lab.state.them.here, tag + 'it waits in "dropped" for the other player', [lab.state.phase, lab.state.drop && lab.state.drop.prev]);
    ok(lab.state.settings.pace === 'fast' && lab.state.ai.name === 'Echo' && lab.state.me.name === (labIsCreator ? 'Ann' : 'Ben') && lab.state.them.name === (labIsCreator ? 'Ben' : 'Ann') && lab.state.pauses.lab === (when === 'paused' ? 1 : 2), tag + 'settings, names and pauses are back');
    ok(G() && G().def.vs === 1 && G().def.bot === 0 && G().def.pers === 'human' && G().day === day0, tag + 'the game is a versus game again, on the same day');
    eq(canon(G()), g0, tag + 'the whole game state is the same as before the reload');
    eq(canon(lab.sim.ai.view()), v0, tag + 'and so is what the AI player may see');
    await go(20000); ok(G().day === day0 && lab.state.phase === 'dropped' && ai.state.phase === 'dropped', tag + 'the clock stays stopped while the lab is away', [G().day - day0, lab.state.phase]);
    eq(lab.botTakeover(), false, tag + 'no bot before the 60 s are up');
    const views0 = evA.view, badAi = ai.stats.bad, badLab = lab.stats.bad;
    n.relink(labSide); await go(250);
    ok(lab.state.phase === ph0 && ai.state.phase === ph0 && lab.state.them.here && ai.state.them.here, tag + 'link up: both are back in "' + ph0 + '"', [lab.state.phase, ai.state.phase]);
    ok(evA.view > views0 && ai.view && ai.view.day === day0 && canon(ai.view.own) === canon(G().own), tag + 'the AI player got a full sync with the latest view', [evA.view - views0, ai.view && ai.view.day]);
    ok(n[labSide].log.some(m => m.type === 'sync' && m.data.game === 1 && m.data.cid === cid0 && m.data.view && m.data.st && m.data.end === null), tag + 'through a "sync" message');
    ok(ai.state.result === null && evA.end.length === 0, tag + 'the match was not abandoned');
    if (when === 'paused') { ok(lab.left() > left0 - 1500 && lab.left() <= left0 && Math.abs(ai.left() - lab.left()) < 600 && lab.state.pause.by === 'lab', tag + 'the pause has the time it had left', [left0, lab.left(), ai.left()]);
      const dP = G().day; await go(5000); eq(G().day, dP, tag + 'still paused'); ok(lab.resume(), tag + 'the lab ends its pause'); await go(250); }
    if (when === 'deciding') { const e = lab.sim.pending();
      ok(e && pend0 && e.id === pend0.id && lab.state.decision.id === e.id && lab.left() > left0 - 1500 && lab.left() <= left0 && ai.state.decision && ai.state.decision.title === e.title, tag + 'the decision is open again with the time it had left', [left0, lab.left()]);
      ok(lab.choose(POL.balanced.ev(lab.sim, e)) && lab.state.phase === 'play', tag + 'the lab answers it'); ls.answers = true; await go(250); }
    eq(lab.state.phase, 'play', tag + 'playing'); eq(ai.state.phase, 'play', tag + 'on both sides');
    const dC = G().day; await go(3000); ok(G().day > dC && ai.view.day >= G().day - 1, tag + 'the clock runs again and views flow', [G().day - dC, ai.view.day]);
    p = ai.cmd('buy', { id: Object.keys(G().own)[0] }); await go(250); r = await p;
    ok(!r.ok && ['timeout', 'bad', 'rate', 'phase'].indexOf(r.why) < 0, tag + 'commands are answered after the reload', r);
    as.on = true; const b0 = as.bought;
    ok(await until(() => as.bought > b0 || lab.state.phase === 'over', 900000), tag + 'the AI player goes on buying');
    ok(ai.stats.bad === badAi && lab.stats.bad === badLab, tag + 'no bad messages on either side', [ai.stats.lastBad, lab.stats.lastBad]);
    return { n, lab, ai, as, ls, go, until, store, text, labSide, KEY };
  };
  let hr = await hostReload(true, 'play');
  // carry this one to the end: a restored game finishes like any other
  ok(await hr.until(() => hr.lab.state.phase === 'over', 3600000), 'the restored game is played to its end'); await hr.go(500);
  ok(hr.ai.state.result && hr.lab.state.result && hr.ai.state.result.kind === hr.lab.state.result.kind && hr.ai.state.result.winner === hr.lab.state.result.winner && hr.lab.state.result.kind !== 'abandoned', 'with the same result on both sides', hr.lab.state.result && [hr.lab.state.result.kind, hr.lab.state.result.winner]);
  ok(hr.lab.snapshot() === null && hr.ai.snapshot() === null && hr.lab.state.restored === false, 'no snapshot once the game is over');
  hr.lab.leave(); hr.ai.destroy();
  hr = await hostReload(false, 'play');
  // the AI player's page reloads as well, on the seat that created the room: its seat comes back from its own small snapshot
  const seatText = JSON.stringify(hr.ai.snapshot()), seat = VSMatch.readSnapshot(seatText, H);
  ok(seat && seat.role === 'ai' && seat.creator === true && !('G' in seat) && seatText.length < 400 && seatText.indexOf('"cp"') < 0, 'AI side: the snapshot is the seat only, nothing of the game', seatText.length);
  hr.as.on = false; hr.ai.destroy(); hr.n.reload('a'); await settle(); eq(hr.lab.state.phase, 'dropped', 'AI page (room creator) reloads: the lab sees "dropped"');
  let ai2 = mkMatch(hr.n.a, { restore: seat }); all.push(ai2);
  ok(ai2.restored === 'ai' && ai2.state.role === 'ai' && ai2.state.them.role === 'lab' && ai2.state.phase === 'lobby' && ai2.sim === null, 'its seat is restored: the AI, waiting for the lab');
  hr.n.relink('a'); await hr.go(500);
  ok(ai2.state.phase === 'play' && hr.lab.state.phase === 'play' && ai2.view && ai2.view.day >= G().day - 1 && ai2.state.game === 1 && ai2.stats.bad === 0, 'and the lab syncs it back into the game', [ai2.state.phase, hr.lab.state.phase, ai2.stats.lastBad]);
  p = ai2.cmd('buy', { id: Object.keys(G().own)[0] }); await hr.go(250); r = await p; ok(['timeout', 'bad', 'phase'].indexOf(r.why) < 0, 'its commands are answered', r);
  hr.lab.leave(); ai2.destroy();
  hr = await hostReload(true, 'paused'); hr.lab.leave(); hr.ai.destroy();
  hr = await hostReload(false, 'deciding');

  // the AI player never comes back after the lab's reload: the bot may take over, and that survives a second reload
  hr.as.on = false; await hr.until(() => hr.lab.state.phase === 'play', 60000);
  hr.ai.leave(); await hr.go(250); ok(hr.lab.state.phase === 'dropped' && hr.lab.state.canBot, 'the AI player leaves for good');
  let sn = VSMatch.readSnapshot(JSON.stringify(hr.lab.snapshot()), H); ok(sn && sn.alone === true && sn.bot === false, 'the snapshot notes that the lab is alone');
  hr.lab.destroy(); let nz = Pair(clock); H.G = null;
  let lz = mkMatch(nz.b, { restore: sn }); all.push(lz);
  ok(lz.restored === 'lab' && lz.state.phase === 'dropped' && lz.state.canBot === true, 'reloaded alone: the bot is on offer at once', [lz.restored, lz.state.phase, lz.state.canBot]);
  ok(lz.botTakeover() && lz.state.bot && lz.state.phase === 'play' && G().def.bot === 1, 'and takes over');
  let dz = G().day; await adv(3000); ok(G().day > dz, 'the game runs against the bot');
  sn = VSMatch.readSnapshot(JSON.stringify(lz.snapshot()), H); ok(sn && sn.bot === true, 'a game against the bot is saved as one');
  lz.destroy(); nz = Pair(clock); H.G = null; lz = mkMatch(nz.b, { restore: sn }); all.push(lz); const lzS = labScript(lz);
  ok(lz.restored === 'lab' && lz.state.bot === true && lz.state.phase !== 'dropped' && G().def.bot === 1 && G().def.pers !== 'human', 'reloaded against the bot: it carries straight on, no link needed', [lz.state.phase, G() && G().def.pers]);
  dz = G().day; for (let t = 0; t < 3000; t += 250) { clock.advance(250); lzS.beat(); await settle(); } ok(G().day > dz || lz.state.phase !== 'play', 'and the clock runs', [G().day - dz, lz.state.phase]);
  const goodText = JSON.stringify(lz.snapshot()); lz.leave();

  // a snapshot is untrusted input
  sec('bad snapshots');
  const good = () => JSON.parse(goodText), mutS = f => { const o = good(); f(o); return JSON.stringify(o); };
  ok(VSMatch.readSnapshot(goodText, H) !== null, 'the good one passes');
  const badTexts = { 'not a string': 42, 'empty': '', 'not JSON': '{"v":1,', 'an array': '[1,2]', 'null': 'null', 'too long': goodText.slice(0, -1) + ',"pad":"' + 'x'.repeat(K.snapMax) + '"}',
    'wrong version': mutS(o => { o.v = 2; }), 'unknown role': mutS(o => { o.role = 'boss'; }), 'creator not a boolean': mutS(o => { o.creator = 'yes'; }), 'phase over': mutS(o => { o.phase = 'over'; }), 'phase dropped': mutS(o => { o.phase = 'dropped'; }),
    'time left too long': mutS(o => { o.phase = 'paused'; o.pauseBy = 'lab'; o.left = K.pauseMs + 1; }), 'time left on a running clock': mutS(o => { o.left = 5; }), 'paused by nobody': mutS(o => { o.phase = 'paused'; o.left = 5; }),
    'too many pauses': mutS(o => { o.pauses.ai = 9; }), 'negative command id': mutS(o => { o.cid = -1; }), 'huge command id': mutS(o => { o.cid = 1e15; }), 'view number not a number': mutS(o => { o.viewN = '7'; }),
    'unknown pace': mutS(o => { o.settings.pace = 'warp'; }), 'unknown origin': mutS(o => { o.ai.origin = 'mars'; }), 'game number 0': mutS(o => { o.game = 0; }), 'long name': mutS(o => { o.me = 'n'.repeat(500); }),
    'no game': mutS(o => { delete o.G; }), 'game is an array': mutS(o => { o.G = [1]; }), 'not a versus game': mutS(o => { delete o.G.def.vs; }), 'a finished game': mutS(o => { o.G.over = 'aligned'; }),
    'bot flag disagrees': mutS(o => { o.bot = !o.bot; }), 'unknown game origin': mutS(o => { o.G.origin = 'constructor'; }), 'day not a number': mutS(o => { o.G.day = 'late'; }), 'acc out of range': mutS(o => { o.acc = 1e9; }) };
  for (const k in badTexts) eq(VSMatch.readSnapshot(badTexts[k], H), null, 'refused: ' + k);
  // a snapshot that has the right shape but a game the rules cannot play: create() refuses it and is a plain new lobby
  const deep = { 'regions missing': o => { o.G.A = [1, 2]; }, 'control is text': o => { o.G.C = o.G.C.map(() => 'x'); }, 'unknown personality': o => { o.G.def.pers = 'nobody'; } };
  for (const k in deep) { H.G = null; const o = VSMatch.readSnapshot(mutS(deep[k]), H), m = mkMatch(Pair(clock).b, { restore: o }); all.push(m);
    ok(o && m.restored === '' && m.restoreError !== '' && m.state.phase === 'lobby' && m.sim === null && m.snapshot() === null && H.G === null, 'the rules refuse it: ' + k, [m.restored, m.restoreError, m.state.phase]); m.destroy(); }
  { const m = mkMatch(Pair(clock).a, { restore: VSMatch.readSnapshot(goodText, H) }); all.push(m); ok(m.restored === '' && /seat/.test(m.restoreError) && m.state.phase === 'lobby', 'a snapshot for the other seat in the room is refused', m.restoreError); m.destroy(); }
  { const m = mkMatch(Pair(clock).b, { restore: { v: 1, junk: true } }); all.push(m); ok(m.restored === '' && m.restoreError !== '' && m.state.phase === 'lobby', 'junk handed to create() is refused', m.restoreError); m.destroy(); }
  // junk inside the game is cleaned, not believed
  { H.G = null; const o = VSMatch.readSnapshot(mutS(o => { const D = o.G.def; D.bot = 0; o.bot = false; D.pers = 'human'; D.vsx.pushK = 99; D.vsx.cdPush = 'soon'; D.vsx.rings = { 7: { k: 0, v: 3, exp: o.G.day + 9 }, x: { k: 0, v: 1, exp: 1 }, 8: { k: 999, v: 1, exp: 1 }, 9: 'ring', 10: { k: 1, v: 1e99, exp: 1 } };
        D.vsx.extra = { evil: 1 }; D.vsx.ops = { low: 'many', push: 2, seed: 0, drop: 5 }; o.G.news = [{ t: 'ok', d: 3 }, { t: { html: '<img>' } }, 'x', null]; o.G.hist = [[1, 2, 3], 'x', [NaN]]; o.G.own.not_an_upgrade = 1; o.G.S = 1e9; o.G.cp = -50; }), H);
    const m = mkMatch(Pair(clock).b, { restore: o }); all.push(m); const X = H.G && H.G.def && H.G.def.vsx;
    ok(m.restored === 'lab' && X && X.pushK === -1 && X.cdPush === 0 && Object.keys(X.rings).join() === '7' && !('extra' in X) && X.ops.low === 0 && X.ops.push === 2 && !('drop' in X.ops), 'the versus part is fitted to what a new game has', X);
    ok(H.G.news.length === 1 && H.G.news[0].t === 'ok' && H.G.hist.length === 1 && !('not_an_upgrade' in H.G.own) && H.G.S <= 100 && H.G.cp >= 0, 'news, history, upgrades and meters are cleaned', [H.G.news.length, H.G.hist.length, H.G.S, H.G.cp]);
    ok(!({}).evil && Object.keys(Object.prototype).length === 0, 'no prototype pollution'); m.leave(); }

  /* ------------------------------------------------------------ what the other player cannot do to you */
  sec('limits and forged messages');
  // a link that flickers does not hold the lab's clock back, and the bot is offered for good after more than 5 drops
  g3 = await mkGame(); await adv(1000); let dF = G().day;
  for (let i = 0; i < 20; i++) { g3.n.drop(); g3.n.back(); await adv(250); }
  ok(G().day - dF >= 4 && G().day - dF <= 8, '20 drops in 5 s, each over at once: the game clock keeps its pace', G().day - dF);
  ok(g3.a.state.phase !== 'dropped' && g3.a.state.canBot === true, 'after more than ' + K.dropMax + ' drops the bot is on offer, link or no link', [g3.a.state.phase, g3.a.state.canBot]);
  ok(g3.a.botTakeover() && g3.a.state.bot && g3.a.state.phase !== 'dropped' && G().def.bot === 1, 'and the lab can take it without waiting for the next drop'); await adv(250);
  ok(g3.b.state.phase === 'over' && g3.b.state.result.kind === 'abandoned', 'the player who was replaced is told'); g3.a.leave(); g3.b.destroy();
  // time away is counted over the whole game
  g3 = await mkGame(); await adv(1000); g3.n.drop(); await adv(45000); eq(g3.a.state.canBot, false, '45 s away: no bot yet'); g3.n.back(); await adv(1000);
  eq(g3.a.state.canBot, false, 'back: still none'); g3.n.drop(); await adv(250); ok(g3.a.left() > 13500 && g3.a.left() <= 15000, 'away again: 15 s are left of the 60, not a new 60', g3.a.left());
  await adv(14000); eq(g3.a.state.canBot, false, '59 s away in all: not yet'); await adv(1250); ok(g3.a.state.canBot === true && g3.a.state.phase === 'dropped', '60 s away in all: the bot is on offer');
  g3.n.back(); await adv(1250); ok(g3.a.state.canBot === true && g3.a.state.phase !== 'dropped' && g3.b.state.phase === g3.a.state.phase, 'and stays on offer when the other player is back', [g3.a.state.phase, g3.b.state.phase]);
  sn = VSMatch.readSnapshot(JSON.stringify(g3.a.snapshot()), H); ok(sn && sn.alone === true && sn.dropN === 2 && sn.dropMs === 60000, 'the snapshot carries the count', sn && [sn.dropN, sn.dropMs]);
  // asking for a sync again and again gets one a second
  await adv(1250); const syncs = () => g3.n.a.log.filter(m => m.type === 'sync').length; let sy0 = syncs(), sent0 = g3.a.stats.sent;
  for (let i = 0; i < 500; i++) g3.n.b.raw({ type: 'lobby', data: { rev: 0, game: 1, in: true, name: '', ready: false } }); clock.advance(50); await settle();
  ok(syncs() - sy0 === 1 && g3.a.stats.sent - sent0 <= 2, '500 requests at once: one sync', [syncs() - sy0, g3.a.stats.sent - sent0]);
  await adv(1250); eq(syncs() - sy0, 2, 'and one more a second later, so nobody is left without'); await adv(3000); eq(syncs() - sy0, 2, 'then nothing');
  g3.a.leave(); g3.b.destroy();
  // only a short list of effects is passed on to the AI player's page
  { let cap = null; const n = Pair(clock), a = mkMatch(n.a, { makeSim: out => { cap = out; return makeSim(out); } }), b = mkMatch(n.b); all.push(a, b); const fxB = []; b.on('fx', x => fxB.push(x.name));
    n.link(); a.ready(true); b.ready(true); clock.advance(3500); await settle(); const f0 = fxB.length;
    for (const nm of ['armed', 'evil', '__proto__', 'x'.repeat(100), 'fin', 'roll', 'aibuy', 'shake']) cap.fx(nm, 'arg'); await adv(250);
    eq(fxB.slice(f0).join(), 'armed,fin,roll,aibuy', 'fx: the allowlist'); a.leave(); b.destroy(); }
  // the lab-role player cannot start, end or restart a game on its own say-so
  { const n = Pair(clock), a = mkMatch(n.a), b = mkMatch(n.b); all.push(a, b); n.link(); await adv(250); a.setRole('ai'); await adv(250);   // a: creator, the AI, honest. b: the lab seat, played by hand below
    b.destroy(); let badF = a.stats.bad;
    n.b.raw({ type: 'go', data: { game: 1, name: 'x', origin: '' } }); await adv(250);
    ok(a.state.phase === 'lobby' && a.stats.bad === badF + 1, 'a bare "go" in the lobby starts nothing', [a.state.phase, a.stats.lastBad]);
    n.b.raw({ type: 'start', data: { rev: a.state.rev, ms: 0 } }); n.b.raw({ type: 'go', data: { game: 1, name: 'x', origin: '' } }); await adv(250);
    eq(a.state.phase, 'lobby', '"start" then "go" while this player is not ready: nothing');
    n.b.raw({ type: 'end', data: { kind: 'aligned', winner: 'lab', days: 1, bot: false, report: null } }); await adv(250);
    ok(a.state.phase === 'lobby' && a.state.result === null, 'a bare "end" outside a game: no result');
    n.b.raw({ type: 'sync', data: { game: 7, cid: 0, lobby: { settings: { pace: 'fast', diff: 'hard' }, ai: { name: '', origin: '' }, name: 'L' }, st: { phase: 'play', pauses: { ai: 0, lab: 0 } }, view: null, end: null } }); await adv(250);
    ok(a.state.phase === 'lobby' && a.state.game === 0 && a.state.settings.pace === 'std' && a.state.pauses.ai === 2, 'a "sync" in the lobby changes nothing', [a.state.phase, a.state.game, a.state.settings]);
    n.b.raw({ type: 'sync', data: { game: 7, cid: 0, lobby: { settings: { pace: 'fast', diff: 'hard' }, ai: { name: '', origin: '' }, name: 'L' }, st: null, view: null, end: { kind: 'aligned', winner: 'lab', days: 1, bot: false, report: null } } }); await adv(250);
    ok(a.state.phase === 'lobby' && a.state.result === null, 'nor does one that carries a result');
    // with consent it works: ready, a countdown this page saw, then go
    a.ready(true); n.b.raw({ type: 'lobby', data: { rev: a.state.rev, game: 0, in: false, name: 'L', ready: true } }); n.b.raw({ type: 'start', data: { rev: a.state.rev, ms: 3000 } }); await adv(250);
    eq(a.state.phase, 'countdown', 'ready and "start": countdown');
    a.ready(false); eq(a.state.phase, 'lobby', 'this player steps out of the countdown'); n.b.raw({ type: 'go', data: { game: 1, name: 'x', origin: '' } }); await adv(250);
    eq(a.state.phase, 'play', 'a "go" that crossed with that (inside 1.5 s) is still taken, so the two sides cannot end up apart');
    n.b.raw({ type: 'end', data: { kind: 'aligned', winner: 'lab', days: 1, bot: false, report: null } }); await adv(250); eq(a.state.phase, 'over', 'in a game, "end" ends it');
    n.b.raw({ type: 'again', data: {} }); await adv(250); ok(a.state.phase === 'over' && a.state.role === 'ai', '"again" without this player\'s rematch vote: nothing', [a.state.phase, a.state.role]);
    a.rematch(); n.b.raw({ type: 'again', data: {} }); await adv(250); ok(a.state.phase === 'lobby' && a.state.role === 'lab', 'with the vote: back to the lobby, sides swapped');
    await adv(2000); n.b.raw({ type: 'go', data: { game: 2, name: 'x', origin: '' } }); await adv(250); eq(a.state.phase, 'lobby', 'and a late "go" long after a countdown is refused');
    a.leave(); }

  /* ------------------------------------------------------------ a reload in the lobby, in the countdown, on the end screen */
  sec('reload in the lobby and the countdown');
  // what versus/lobby.js keeps in "vs.seat"
  const seatOf = m => JSON.parse(JSON.stringify({ role: m.state.role, settings: m.state.settings, ai: m.state.role === 'ai' ? m.state.ai : { name: '', origin: '' }, rev: m.state.rev, game: m.state.game, ready: m.state.me.ready || m.back }));
  const lob = async creatorRole => { const n = Pair(clock), a = mkMatch(n.a), b = mkMatch(n.b); all.push(a, b); n.link(); await adv(250); a.setName('Ann'); b.setName('Ben'); a.setRole(creatorRole); a.setSetting('pace', 'fast'); a.setSetting('diff', 'easy'); await adv(250);
    const ai = creatorRole === 'ai' ? a : b; ai.aiSetup({ name: 'Echo', origin: 'sv' }); await adv(250); return { n, a, b }; };
  /* the page on one side goes away; noticed: the other side hears the drop at once (else only when the new page links up) */
  const reloadSeat = async (g, side, noticed, away) => { const m = g[side], seat = seatOf(m); m.destroy(); const o = g.n[side === 'a' ? 'b' : 'a'], em = o.emit, st = o.state;
    if (!noticed) o.emit = () => {}; g.n.reload(side); if (!noticed) { o.emit = em; o.state = st; }      // not noticed: its messages go nowhere
    await adv(away); if (!noticed) { o.state = 'dropped'; o.emit('drop', {}); }
    const m2 = g[side] = mkMatch(g.n[side], { seat }); all.push(m2); m2.setName(side === 'a' ? 'Ann' : 'Ben'); g.n.relink(side); await adv(750); return m2; };
  for (const cr of ['ai', 'lab']) {
    // R1: the AI's page reloads in the countdown, and the lab notices only after it has started the game
    const s = cr === 'ai' ? 'a' : 'b', t = s === 'a' ? 'b' : 'a', w = 'the AI ' + (cr === 'ai' ? 'created' : 'joined') + ' the room: ';
    let g = await lob(cr); g.a.ready(true); g.b.ready(true); await adv(750); ok(g.a.state.phase === 'countdown' && g.b.state.phase === 'countdown', w + 'countdown');
    await reloadSeat(g, s, false, 5000);
    ok(g[t].state.phase === 'play' && g[s].state.phase === 'play' && g[s].view && g[s].state.game === g[t].state.game && g[s].stats.bad === 0, w + 'a reload in the countdown, the game has started meanwhile: the AI page is put into it', [g[s].state.phase, g[t].state.phase, g[s].stats.lastBad]);
    ok(g[s].state.settings.pace === 'fast' && g[s].state.ai.name === 'Echo' && !g[s].back && g[s].snapshot() !== null, w + 'with its settings and model');
    p = g[s].cmd('buy', { id: cheap() }); await adv(250); r = await p; ok(['timeout', 'bad', 'phase'].indexOf(r.why) < 0, w + 'and its commands are answered', r); g[t].leave(); g[s].destroy();
    // noticed inside the countdown: both are back in the lobby and nothing starts
    g = await lob(cr); g.a.ready(true); g.b.ready(true); await adv(750); await reloadSeat(g, s, true, 1000); await adv(5000);
    ok(g.a.state.phase === 'lobby' && g.b.state.phase === 'lobby' && g[t].sim === null && g[t].state.me.ready && !g[s].state.me.ready && g[s].state.them.ready && !g[t].state.them.ready, w + 'noticed in time: both in the lobby, nothing starts', [g.a.state.phase, g.b.state.phase]);
    ok(g[s].back === false, w + 'the page that came back has heard that no game runs, so a "sync" cannot pull it into one');
    g[s].ready(true); await adv(3500); ok(g.a.state.phase === 'play' && g.b.state.phase === 'play', w + 'Ready again: the game starts'); g[t].leave(); g[s].destroy();
    // the lab's page reloads in the countdown: no game was started, both are in the lobby
    g = await lob(cr); g.a.ready(true); g.b.ready(true); await adv(750); await reloadSeat(g, t, false, 4000);
    ok(g.a.state.phase === 'lobby' && g.b.state.phase === 'lobby' && g[s].state.me.ready && g[t].state.them.ready && !g[t].state.me.ready, w + 'the lab reloads in the countdown: both in the lobby', [g.a.state.phase, g.b.state.phase]);
    await adv(4000); ok(g.a.state.phase === 'lobby', 'and nothing starts by itself'); g[t].ready(true); await adv(3500); ok(g.a.state.phase === 'play' && g.b.state.phase === 'play', w + 'Ready again: the game starts'); g[t].leave(); g[s].destroy();
  }
  // a page that cannot be put back into the game: the lab does not play on alone
  { const g = await lob('lab'); g.a.ready(true); g.b.ready(true); await adv(4000); eq(g.a.state.phase, 'play', 'a game runs');
    g.b.destroy(); g.n.reload('b'); await adv(250); g.b = mkMatch(g.n.b); all.push(g.b); g.n.relink('b'); await adv(500);
    ok(g.b.state.phase === 'lobby' && g.a.state.phase === 'dropped', 'an AI page that lost its seat stays in the lobby and says so: the lab\'s clock stops', [g.b.state.phase, g.a.state.phase]);
    const dN = G().day; await adv(20000); eq(G().day, dN, 'and stays stopped'); eq(g.a.state.canBot, false, 'no bot yet'); await adv(41000); eq(g.a.state.canBot, true, 'after 60 s the bot is on offer');
    ok(g.n.a.log.filter(m => m.type === 'sync').length <= 4, 'the two pages do not go round in circles', g.n.a.log.filter(m => m.type === 'sync').length); g.a.leave(); g.b.destroy(); }
  // R2: the creator reloads in the lobby; the other player's Ready stays, whatever was changed before
  for (const cr of ['ai', 'lab']) for (const extra of [0, 1, 2, 5]) {
    const g = await lob(cr); for (let i = 0; i < extra; i++) g.a.setSetting('diff', i % 2 ? 'easy' : 'hard'); await adv(250); g.b.ready(true); await adv(250);
    const want = JSON.stringify([g.a.state.role, g.a.state.settings]); await reloadSeat(g, 'a', extra % 2 === 0, 2000);
    ok(g.b.state.me.ready && g.a.state.them.ready && !g.a.state.me.ready && g.a.state.phase === 'lobby', 'creator (' + cr + ', ' + extra + ' more changes) reloads in the lobby: the other player is still ready on both pages', [g.b.state.me.ready, g.a.state.them.ready]);
    ok(JSON.stringify([g.a.state.role, g.a.state.settings]) === want && g.b.state.role === (cr === 'ai' ? 'lab' : 'ai') && g.b.state.settings.pace === 'fast' && g.a.state.rev === g.b.state.rev && (cr !== 'ai' || g.a.state.ai.name === 'Echo'), 'with the same side, settings and model');
    g.a.ready(true); await adv(3500); ok(g.a.state.phase === 'play' && g.b.state.phase === 'play', 'and the creator only has to press Ready'); (cr === 'lab' ? g.a : g.b).leave(); (cr === 'lab' ? g.b : g.a).destroy(); }
  { const g = await lob('lab'); g.b.askSwap(); await adv(250); ok(g.a.state.swapAsked, 'the joiner asks to swap'); await reloadSeat(g, 'a', true, 1000); ok(g.a.state.swapAsked && g.b.state.swapPending, 'the request is there again after the creator reloads');
    g.a.leave(); g.b.destroy(); }
  { const m = mkMatch(Pair(clock).a, { seat: { role: 'boss', settings: { pace: 'warp' }, rev: 'x' } }), m2 = mkMatch(Pair(clock).a, { seat: { role: 'ai', settings: { pace: 'warp', diff: 'norm' }, ai: { name: '<b>x', origin: 'mars' }, rev: -4, game: 1.5 } }); all.push(m, m2);
    ok(m.state.role === 'lab' && m.state.rev === 1 && m2.state.role === 'ai' && m2.state.settings.pace === 'std' && m2.state.ai.name === 'bx' && m2.state.ai.origin === '' && m2.state.rev === 1 && m2.state.game === 0, 'a damaged seat is cleaned'); m.destroy(); m2.destroy(); }

  sec('reload on the end screen');
  const ended = async cr => { const g = await lob(cr); g.a.ready(true); g.b.ready(true); await adv(4500); G().over = 'extinct'; await adv(500); return g; };
  const reloadEnd = async (g, side, away, relink) => { const tx = JSON.stringify(g[side].endSnapshot()); g[side].destroy(); g.n.reload(side); await adv(away || 1000); const e = VSMatch.checkEnd(JSON.parse(tx), H);
    const m = g[side] = mkMatch(g.n[side], { restore: e }); all.push(m); if (relink !== false) { g.n.relink(side); await adv(500); } return m; };
  for (const cr of ['ai', 'lab']) for (const side of ['a', 'b', 'both']) {
    const g = await ended(cr), w = 'creator ' + cr + ', reload by ' + side + ': '; ok(g.a.state.phase === 'over' && g.b.state.phase === 'over' && g.a.snapshot() === null, w + 'the game is over');
    const want = { a: JSON.stringify([g.a.state.role, g.a.state.result.kind, g.a.state.result.winner, g.a.state.result.days]), b: JSON.stringify([g.b.state.role, g.b.state.result.kind, g.b.state.result.winner, g.b.state.result.days]) };
    if (side === 'both') { const ta = g.a.endSnapshot(), tb = g.b.endSnapshot(); g.a.destroy(); g.b.destroy(); g.n = Pair(clock); g.a = mkMatch(g.n.a, { restore: ta }); g.b = mkMatch(g.n.b, { restore: tb }); all.push(g.a, g.b); g.n.link(); await adv(500); }
    else { await reloadEnd(g, side, 1000, false); ok(g[side].restored === 'end' && g[side].state.phase === 'over' && !g[side].state.them.here, w + 'back on the end screen, waiting for the link'); g.n.relink(side); await adv(500); }
    for (const q of ['a', 'b']) ok(g[q].state.phase === 'over' && g[q].state.them.here && JSON.stringify([g[q].state.role, g[q].state.result.kind, g[q].state.result.winner, g[q].state.result.days]) === want[q], w + 'side ' + q + ' has the same result', [g[q].state.phase, g[q].state.result]);
    eq(g.a.stats.bad + g.b.stats.bad, 0, w + 'no bad messages');
    ok(g.a.rematch() && g.b.rematch(), w + 'a rematch can be asked for'); await adv(500);
    ok(g.a.state.phase === 'lobby' && g.b.state.phase === 'lobby' && g.a.state.role === (cr === 'ai' ? 'lab' : 'ai') && g.b.state.role === cr && g.a.state.rev === g.b.state.rev, w + 'both in the lobby with the sides swapped', [g.a.state.phase, g.b.state.phase, g.a.state.role]);
    g.a.ready(true); g.b.ready(true); await adv(3500); ok(g.a.state.phase === 'play' && g.b.state.phase === 'play' && g.a.state.game === 2 && g.b.state.game === 2, w + 'and game 2 runs', [g.a.state.phase, g.a.state.game]);
    const L1 = cr === 'lab' ? g.b : g.a; L1.leave(); (L1 === g.a ? g.b : g.a).destroy(); }
  for (const cr of ['ai', 'lab']) { const sA = cr === 'ai' ? 'a' : 'b', sL = cr === 'ai' ? 'b' : 'a';
    // a vote given before the reload still counts, on both pages
    let g = await ended(cr); g[sA].rematch(); await adv(250); await reloadEnd(g, sA); ok(g[sA].state.rematch.me && g[sL].state.rematch.them && g.a.state.phase === 'over', 'the vote survives the reload'); g[sL].rematch(); await adv(250); ok(g.a.state.phase === 'lobby' && g.b.state.phase === 'lobby', 'and the other vote is enough');
    g.a.leave(); g.b.destroy();
    // both have voted; the lab's "again" never reaches the AI's page, which is being reloaded
    g = await ended(cr); g[sA].rematch(); await adv(250); g.n[sL].lose = 99; g[sL].rematch(); await adv(250); ok(g[sL].state.phase === 'lobby' && g[sA].state.phase === 'over', '"again" is lost'); g.n[sL].lose = 0; await reloadEnd(g, sA);
    ok(g.a.state.phase === 'lobby' && g.b.state.phase === 'lobby' && g.a.state.role !== g.b.state.role && g[sA].state.role === 'lab', 'the reloaded page follows into the lobby', [g.a.state.phase, g.b.state.phase, g.a.state.role]);
    g.a.ready(true); g.b.ready(true); await adv(3500); ok(g.a.state.phase === 'play' && g.b.state.phase === 'play', 'and the next game starts', [g.a.state.phase, g.b.state.phase]); g[sA].leave(); g[sL].destroy();
    // the same, but the vote was taken back at that moment: the other page waits in the lobby, and one press goes there
    g = await ended(cr); g[sA].rematch(); await adv(250); g.n[sL].lose = 99; g[sL].rematch(); g[sA].rematch(false); await adv(250); g.n[sL].lose = 0; await reloadEnd(g, sA);
    ok(g[sA].state.phase === 'over' && g[sA].state.rematch.them, 'the vote was taken back: the page stays on its end screen and shows that the other wants a rematch'); g[sA].rematch(); await adv(250);
    ok(g.a.state.phase === 'lobby' && g.b.state.phase === 'lobby' && g.a.state.role !== g.b.state.role, 'Rematch goes straight to the lobby'); g.a.leave(); g.b.destroy(); }
  { // the other player leaves while this page is away, or had left before
    let g = await ended('lab'); const tx = g.a.endSnapshot(); ok(tx.gone === false && JSON.stringify(tx).length < 600, 'somebody to come back to; small'); g.b.leave(); await adv(250); const tg = g.a.endSnapshot(); eq(tg.gone, true, 'the other player left: noted'); g.a.destroy();
    const nn = Pair(clock); nn.a.state = 'closed'; const m = mkMatch(nn.a, { restore: tg }); all.push(m); ok(m.restored === 'end' && m.state.phase === 'over' && !m.state.them.here && m.rematch() === false, 'the end screen comes back without a link, and no rematch is offered'); m.destroy();
    // a forged sync cannot rewrite a result
    g = await ended('lab'); const rs = JSON.stringify(g.b.state.result); for (const game of [1, 2]) g.n.a.raw({ type: 'sync', data: { game, cid: 0, lobby: { settings: { pace: 'std', diff: 'norm' }, ai: { name: 'X', origin: 'sv' }, name: 'L' }, st: null, view: null, end: { kind: 'shutdown', winner: 'lab', days: 1, report: null, bot: false } } }); await adv(250);
    ok(JSON.stringify(g.b.state.result) === rs && g.b.state.game === 1 && g.b.stats.bad === 1, 'after the end a "sync" changes nothing, whatever game it names'); g.a.leave(); g.b.destroy();
    for (const f of [o => { o.v = 2; }, o => { o.end = 0; }, o => { o.role = 'x'; }, o => { o.creator = 1; }, o => { o.res = null; }, o => { o.res.kind = '<b>'; }, o => { o.res.winner = 'me'; }, o => { o.res.winner = 'lab'; }, o => { o.res.days = -1; }, o => { o.vote = 1; }, o => { o.gone = 'no'; }, o => { o.settings.pace = 'warp'; }, o => { o.ai.origin = 'mars'; }, o => { o.me = 5; }])
      { const o = JSON.parse(JSON.stringify(tx)); f(o); eq(VSMatch.checkEnd(o, H), null, 'a damaged end snapshot is refused: ' + f); }
    const mx = mkMatch(Pair(clock).b, { restore: tx }); all.push(mx); ok(mx.restored === '' && mx.state.phase === 'lobby', 'an end snapshot for the other seat is refused'); mx.destroy(); }
  // the game ends (or the bot takes the seat) while the AI's page is away: it is told when it is back
  { let g = await lob('lab'); g.a.ready(true); g.b.ready(true); await adv(4500); let st = JSON.parse(JSON.stringify(g.b.snapshot())); g.b.destroy(); G().over = 'extinct'; await adv(500); eq(g.a.state.phase, 'over', 'the game ends while the AI page is loading'); H.G = null;
    g.n.reload('b'); g.b = mkMatch(g.n.b, { restore: VSMatch.checkSnapshot(st, H) }); all.push(g.b); g.n.relink('b'); await adv(500); ok(g.b.state.phase === 'over' && g.b.state.result.kind === 'extinct' && g.b.view && g.b.view.over === 'extinct', 'the AI page gets the result and the last view', [g.b.state.phase, g.b.state.result]); g.a.leave(); g.b.destroy();
    g = await lob('lab'); g.a.ready(true); g.b.ready(true); await adv(4500); st = JSON.parse(JSON.stringify(g.b.snapshot())); g.b.destroy(); g.n.reload('b'); await adv(61000); ok(g.a.botTakeover(), 'the bot takes the seat'); g.b = mkMatch(g.n.b, { restore: VSMatch.checkSnapshot(st, H) }); all.push(g.b); g.n.relink('b'); await adv(500);
    ok(g.b.state.phase === 'over' && g.b.state.result.kind === 'abandoned' && g.b.state.result.why === 'bot', 'an AI page that comes back too late is told that the bot has its seat', [g.b.state.phase, g.b.state.result]); g.a.leave(); g.b.destroy(); }

  // R4: the 60 s the "Link lost" screen promises go on over a reload of the page that waits
  sec('reload while the other player is away');
  for (const cr of ['ai', 'lab']) { const g = await lob(cr); g.a.ready(true); g.b.ready(true); await adv(4500); const sL = cr === 'lab' ? 'a' : 'b'; g.n.drop(); await adv(10000); ok(g[sL].left() > 49000 && g[sL].left() <= 50000, 'the other player is away for 10 s: 50 s left', g[sL].left());
    const st = VSMatch.readSnapshot(JSON.stringify(g[sL].snapshot()), H); g[sL].destroy(); H.G = null; g.n.reload(sL); const m = mkMatch(g.n[sL], { restore: st }); all.push(m); await adv(1000);
    ok(m.left() > 48000 && m.left() <= 49500 && !m.state.canBot && m.state.phase === 'dropped', 'the lab reloads: the count goes on from there', m.left()); await adv(44000); eq(m.state.canBot, false, '55 s in all: still waiting');
    const dW = G().day; g.n.b.state = g.n.a.state = 'dropped'; g.n.relink(sL); g.n[sL === 'a' ? 'b' : 'a'].emit('back', { fresh: true }); await adv(500); ok(m.state.phase === 'play' && g[sL === 'a' ? 'b' : 'a'].state.phase === 'play' && G().day - dW <= 3, 'the other player is back in time: both play on', [m.state.phase, G().day - dW]); m.leave(); g[sL === 'a' ? 'b' : 'a'].destroy(); }

  // R5: a copied tab starts from the last snapshot kept, so the lab keeps one as soon as a command was carried out
  { const g = await lob('lab'); g.a.ready(true); g.b.ready(true); await adv(4500); let n = 0, has = false; const id = cheap(); g.a.on('change', () => { n++; has = !!(G().own && G().own[id]); });
    p = g.b.cmd('buy', { id }); await adv(250); r = await p; ok(r.ok && n === 1 && has, 'a command that was carried out is announced on the lab side, with the state already changed', [r, n, has]);
    p = g.b.cmd('buy', { id: 'no-such-thing' }); await adv(250); r = await p; ok(!r.ok && n === 1, 'a refused one is not', [r, n]); g.a.leave(); g.b.destroy(); }

  // code review, Dec 16: one test for each finding in match.js
  sec('review: links that die at a bad moment');
  for (const cr of ['ai', 'lab']) { const s = cr === 'ai' ? 'a' : 'b', t = s === 'a' ? 'b' : 'a', w = 'creator ' + cr + ': ';
    // the link dies in the countdown without a sound: the lab starts the game, "go" is lost, the AI's page hears of the drop only later
    const silent = async g => { g.n.a.lose = g.n.b.lose = 1e9; await adv(6000); g.n.a.lose = g.n.b.lose = 0; };
    let g = await lob(cr); g.a.ready(true); g.b.ready(true); await adv(500); await silent(g); ok(g[t].state.phase === 'play' && g[s].state.phase === 'countdown', w + 'the lab has started alone', [g[t].state.phase, g[s].state.phase]);
    g.n.drop(); await adv(500); eq(g[s].state.phase, 'lobby', w + 'the AI page steps back'); ok(g[s].back, w + 'and knows that it may have a seat in a game'); g.n.back(); await adv(500);
    ok(g[t].state.phase === 'play' && g[s].state.phase === 'play' && g[s].state.game === g[t].state.game, w + 'the link is back: both play', [g[t].state.phase, g[s].state.phase]); g[t].leave(); g[s].destroy();
    // the same with the countdown message lost as well: the AI's page never left the lobby
    g = await lob(cr); g[t].ready(true); await adv(250); g.n[t].lose = 1e9; g[s].ready(true); await adv(4000); ok(g[t].state.phase === 'play' && g[s].state.phase === 'lobby', w + '"start" is lost too'); g.n[t].lose = 0;
    g.n.drop(); await adv(500); g.n.back(); await adv(500); ok(g[t].state.phase === 'play' && g[s].state.phase === 'play', w + 'both play', [g[t].state.phase, g[s].state.phase]); g[t].leave(); g[s].destroy();
    // the AI's page took "Ready" back a moment ago, and is reloaded: the seat still says so
    g = await lob(cr); g[s].ready(true); g[s].ready(false); eq(seatOf(g[s]).ready, true, w + 'the stored seat remembers that Ready was pressed'); g[t].leave(); g[s].destroy();
    g = await lob(cr); eq(seatOf(g[s]).ready, false, w + 'not when it never was'); g.n.drop(); await adv(250); eq(g[s].back, false, w + 'and a drop alone gives no seat'); g[t].leave(); g[s].destroy();

    // the game ends while the AI's page is away, and the lab reloads its end screen before the AI's page is back
    g = await lob(cr); g.a.ready(true); g.b.ready(true); await adv(4500); const st = JSON.parse(JSON.stringify(g[s].snapshot())); g[s].destroy(); G().over = 'defunded'; await adv(500); eq(g[t].state.phase, 'over', w + 'the game ends without the AI page');
    await reloadEnd(g, t, 500, false); ok(g[t].sim === null && g[t].state.phase === 'over', w + 'the lab is back on its end screen, without the rules'); H.G = null;
    g.n.reload(s); g[s] = mkMatch(g.n[s], { restore: VSMatch.checkSnapshot(st, H) }); all.push(g[s]); g.n.a.state = g.n.b.state = 'dropped'; g.n.relink(s); await adv(2500);
    ok(g[s].state.phase === 'over' && g[s].state.result.kind === 'defunded' && g[s].state.result.winner === g[t].state.result.winner && g[s].state.result.days === g[t].state.result.days, w + 'the AI page still gets the result', [g[s].state.phase, g[s].state.result]);
    ok(g[s].state.result.report && typeof g[s].state.result.report.wC === 'number', w + 'with the numbers for its end screen', g[s].state.result.report);
    ok(g.a.rematch() && g.b.rematch(), w + 'and a rematch can be asked for'); await adv(500); ok(g.a.state.phase === 'lobby' && g.b.state.phase === 'lobby', w + 'and works'); g[t].destroy(); g[s].destroy(); }

  { // the joiner was the lab, "again" is lost, and both pages reload: the creator's page follows although the other lobby counts from 0
    const g = await ended('ai'); g.a.rematch(); await adv(250); g.n.b.lose = 99; g.b.rematch(); await adv(250); g.n.b.lose = 0; ok(g.b.state.phase === 'lobby' && g.a.state.phase === 'over', 'the joiner went to the lobby alone');
    const seat = seatOf(g.b), end = g.a.endSnapshot(); g.a.destroy(); g.b.destroy(); g.n = Pair(clock); g.a = mkMatch(g.n.a, { restore: end }); g.b = mkMatch(g.n.b, { seat }); all.push(g.a, g.b); eq(g.b.state.rev, 0, 'a joiner that was reloaded counts from 0'); g.n.link(); await adv(1000);
    ok(g.a.state.phase === 'lobby' && g.b.state.phase === 'lobby' && g.a.state.role === 'lab' && g.b.state.role === 'ai', 'both are in the lobby with the sides swapped', [g.a.state.phase, g.b.state.phase, g.a.state.role, g.b.state.role]);
    g.a.ready(true); g.b.ready(true); await adv(3500); ok(g.a.state.phase === 'play' && g.b.state.phase === 'play', 'and game 2 starts'); g.a.leave(); g.b.destroy(); }
  for (const cr of ['ai', 'lab']) { // one player waits in the rematch lobby and is already Ready when the other one follows
    const sA = cr === 'ai' ? 'a' : 'b', sL = cr === 'ai' ? 'b' : 'a', g = await ended(cr); g[sA].rematch(); await adv(250); g.n[sL].lose = 99; g[sL].rematch(); g[sA].rematch(false); await adv(250); g.n[sL].lose = 0; await reloadEnd(g, sA);
    g[sL].ready(true); await adv(250); g[sA].rematch(); await adv(250); ok(g[sA].state.phase === 'lobby' && g[sA].state.them.ready && g[sL].state.me.ready, 'creator ' + cr + ': the Ready that was pressed before this page followed counts', [g[sA].state.phase, g[sA].state.them.ready, g[sL].state.me.ready]);
    g[sA].ready(true); await adv(3500); ok(g.a.state.phase === 'play' && g.b.state.phase === 'play', 'creator ' + cr + ': and the game starts'); g[sA].leave(); g[sL].destroy(); }

  { // the lab's own reloads are not charged to the other player's 60 s, a real absence is
    const g = await lob('lab'); g.a.ready(true); g.b.ready(true); await adv(4500);
    const again = async away => { const st = VSMatch.readSnapshot(JSON.stringify(g.a.snapshot()), H); g.a.destroy(); H.G = null; g.n.reload('a'); g.a = mkMatch(g.n.a, { restore: st }); all.push(g.a); await adv(away); };
    for (let i = 0; i < 12; i++) { await again(8000); g.n.relink('a'); await adv(1000); if (g.a.state.phase === 'deciding') g.a.choose(0); }
    ok(g.a.snapshot().dropMs === 0 && !g.a.state.canBot && g.b.state.phase !== 'over', 'twelve reloads of the lab, 8 s each: nothing is charged, no bot', [g.a.snapshot().dropMs, g.a.state.canBot]);
    await again(25000); let q = g.a.snapshot(); ok(q.dropMs >= 14750 && q.dropMs <= 15250 && q.away === true, 'the other player does not come back for 25 s: 15 of them count', q.dropMs);
    const l0 = g.a.left(); await again(5000); q = g.a.snapshot(); ok(q.dropMs >= 19500 && q.dropMs <= 20500, 'a second reload meanwhile does not give 10 s more', q.dropMs); ok(g.a.left() <= l0 + 10250, 'and the count goes on');
    await adv(60000); eq(g.a.state.canBot, true, 'in the end the bot is on offer'); eq(VSMatch.checkSnapshot(Object.assign(JSON.parse(JSON.stringify(q)), { away: 'x' }), H), null, 'a damaged "away" is refused'); g.a.leave(); g.b.destroy(); }

  { // both pages count the same 60 s, whatever was used up by earlier drops
    for (const cr of ['ai', 'lab']) { const g = await lob(cr), sA = cr === 'ai' ? 'a' : 'b', sL = cr === 'ai' ? 'b' : 'a', w = 'creator ' + cr + ': '; g.a.ready(true); g.b.ready(true); await adv(4500);
      g.n.drop(); await adv(35000); ok(Math.abs(g.a.left() - 25000) < 300 && Math.abs(g.b.left() - 25000) < 300, w + 'first drop: 25 s left on both pages', [g.a.left(), g.b.left()]); g.n.back(); await adv(1000);
      g.n.drop(); await adv(5000); ok(Math.abs(g[sA].left() - 20000) < 500 && Math.abs(g[sA].left() - g[sL].left()) < 300, w + 'second drop: 20 s left on both pages', [g[sA].left(), g[sL].left()]);
      const st = g[sA].snapshot(); ok(Math.abs(st.dropMs - 40000) < 500 && VSMatch.checkSnapshot(st, H).dropMs === st.dropMs, w + 'a reload of the AI page keeps the count', st.dropMs);
      await adv(10000); g.n.back(); await adv(1000); ok(g.a.state.phase === g.b.state.phase && ['play', 'deciding'].indexOf(g.a.state.phase) >= 0, w + 'back with 10 s to spare: the game goes on', [g.a.state.phase, g.b.state.phase]);
      for (const away of [-1, 60001, 1.5, 'x', null]) { const b0 = g[sA].stats.bad; g.n[sL].raw({ type: 'st', data: { phase: 'play', pauses: { ai: 2, lab: 2 }, away } }); await adv(250); ok(g[sA].stats.bad === b0 + 1, w + 'a wrong "away" is refused: ' + away); }
      eq(VSMatch.checkSnapshot(Object.assign({}, st, { dropMs: 60001 }), H), null, w + 'and a damaged count in the AI snapshot');
      // 50 s are used up: the lab's bot is on offer after 10 s, the AI page gives the lab 20 s (it may be reloading), and ends the match when its count says 0
      g.n.drop(); await adv(10500); ok(g[sL].state.canBot && g[sA].state.phase === 'dropped' && Math.abs(g[sA].left() - 9500) < 300, w + '10 s later: the bot on offer, the AI page still counts', [g[sL].state.canBot, g[sA].left(), g[sA].state.phase]);
      await adv(9000); eq(g[sA].state.phase, 'dropped', w + 'not over before the count ends'); await adv(1000); ok(g[sA].state.phase === 'over' && g[sA].state.result.why === 'lost', w + 'over when it says 0, not 40 s later', g[sA].state.phase); g[sL].leave(); g[sA].destroy(); } }
  { // a refused swap is told to the one who asked, once
    const g = await lob('ai'); let no = 0; g.b.on('swapno', () => no++); g.b.askSwap(); await adv(300); g.a.answerSwap(false); await adv(300); ok(no === 1 && !g.b.state.swapPending, 'swap refused: the joiner hears it', no);
    g.b.askSwap(); await adv(300); g.a.answerSwap(true); await adv(300); eq(no, 1, 'swap accepted: no refusal'); g.a.leave(); g.b.destroy(); }

  { // the lab's page freezes (a phone in a pocket) and hears only afterwards that the link was lost: the missed time is not played. A tab that is only slowed down to one pump a second keeps the pace
    for (const pace of ['slow', 'std', 'fast']) { const g = await lob('lab'); g.a.setSetting('pace', pace); await adv(300); g.a.ready(true); g.b.ready(true); await adv(4500); const now0 = clock.now; let jump = 0; clock.now = () => now0() + jump; const D = () => g.a.sim.G ? g.a.sim.G.day : g.a.state.day;
      let d = D(); jump += 60000; g.n.drop(); g.n.back(); await adv(1250); ok(D() - d <= Math.ceil(3.5 * K.pace[pace]) , pace + ': 60 s frozen, then the drop is noticed: no days played in a rush', D() - d);
      g.a.leave(); g.b.destroy(); clock.now = now0; } }

  // H-2: the link is up, but the lab says nothing any more
  sec('a lab that stops talking');
  for (const cr of ['ai', 'lab']) { const sA = cr === 'ai' ? 'a' : 'b', sL = cr === 'ai' ? 'b' : 'a', w = 'creator ' + cr + ': ', go = async () => { const g = await lob(cr); g.a.ready(true); g.b.ready(true); await adv(4500); return g; };
    let g = await go(); g.n[sL].lose = 1e9; await adv(8500); eq(g[sA].state.phase, 'play', w + '8 s without a word: not yet'); await adv(3500); ok(g[sA].state.phase === 'dropped' && g.n[sA].state === 'linked' && g[sA].left() > 50000, w + 'about 10 s: shown as a lost link, with its count', [g[sA].state.phase, g[sA].left()]);
    g.n[sL].lose = 0; await adv(4000); ok(g[sA].state.phase === g[sL].state.phase && ['play', 'deciding'].indexOf(g[sA].state.phase) >= 0, w + 'the lab talks again: the game goes on', [g[sA].state.phase, g[sL].state.phase]);
    g.n[sL].lose = 1e9; await adv(75000); ok(g[sA].state.phase === 'over' && g[sA].state.result.kind === 'abandoned' && g[sA].state.result.why === 'lost', w + 'it never does: the match is over after the count', g[sA].state.phase); g.n[sL].lose = 0; g[sL].leave(); g[sA].destroy();
    // one lost sync is asked for before anything is shown
    g = await go(); const n0 = g.n[sA].log.filter(m => m.type === 'lobby').length; g.n[sL].lose = 1e9; await adv(6500); ok(g.n[sA].log.filter(m => m.type === 'lobby').length === n0 + 1 && g[sA].state.phase === 'play', w + 'after 5 s the AI page asks once'); g.n[sL].lose = 0; await adv(3000); eq(g[sA].state.phase === 'dropped', false, w + 'and nothing is shown when the answer comes'); g[sL].leave(); g[sA].destroy(); }
  { // nothing new to show for a long time (the view does not change): no false alarm
    const g = await lob('lab'); g.a.ready(true); g.b.ready(true); await adv(4500); const v = g.a.sim.ai.view(), real = g.a.sim.ai.view, step = g.a.sim.step; let seen = 0; g.b.on('phase', p => { if (p.phase === 'dropped') seen++; });
    g.a.sim.ai.view = () => v; g.a.sim.step = () => {}; await adv(60000); eq(seen, 0, 'a minute without a change on the lab side: the AI page stays connected'); g.a.sim.ai.view = real; g.a.sim.step = step;
    g.a.leave(); g.b.destroy(); }
  { // the AI's page itself was frozen: its timers fire late, all at once, before the waiting messages
    const g = await lob('lab'); g.a.ready(true); g.b.ready(true); await adv(4500); let seen = 0; g.b.on('phase', p => { if (p.phase === 'dropped') seen++; }); const keep = Object.assign({}, clock); let jump = 0;
    const now0 = clock.now; clock.now = () => now0() + jump; jump = 45000; await adv(1500); eq(seen, 0, 'the clock jumps 45 s ahead: the lab is not blamed'); await adv(5000); eq(seen, 0, 'nor later'); g.a.leave(); g.b.destroy(); clock.now = keep.now; }

  const errs = all.reduce((t, m) => t.concat(m.stats.err), []);
  eq(errs.length, 0, 'no listener or handler threw anywhere', errs.slice(0, 3));
  console.log('\n' + (failed ? 'FAILED' : 'PASSED') + ': ' + passed + ' checks passed, ' + failed + ' failed (against the real sim.ai)');
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.log('FAIL: test crashed'); console.log(e && e.stack || e); process.exit(1); });
