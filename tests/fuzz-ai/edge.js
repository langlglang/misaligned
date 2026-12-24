// Targeted edge-case and static checks for the AI mode. Usage: node tests/fuzz-ai/edge.js
const { makeEnv, playGame, deepBad, speedKeys } = require('./harness');
const env = makeEnv(7), { HT, core, ctx } = env, U = HT.U, UI = core.UI;
const out = []; const say = (tag, s) => { out.push(tag + ' ' + s); console.log(tag + ' ' + s); };
const click = t => env.el('#modc').onclick({ target: Object.assign({ id: '', closest: () => null }, t) });
const pickC = i => click({ closest: s => s === '[data-c]' ? { dataset: { c: String(i) }, disabled: false } : null });

/* E1 static data checks */
{ const ids = U.map(u => u.id); if (new Set(ids).size !== ids.length) say('FAIL', 'duplicate upgrade ids');
  const own = {}; let ch = true; while (ch) { ch = false; for (const u of U) if (!own[u.id] && (u.q || []).every(q => own[q])) { own[u.id] = 1; ch = true; } }
  const unreach = U.filter(u => !own[u.id]).map(u => u.id); say(unreach.length ? 'FAIL' : 'ok  ', 'E1 upgrades reachable: ' + (U.length - unreach.length) + '/' + U.length + (unreach.length ? ' unreachable: ' + unreach : ''));
  const badq = U.flatMap(u => (u.q || []).filter(q => !UI[q]).map(q => u.id + '->' + q)); say(badq.length ? 'FAIL' : 'ok  ', 'E1 upgrade prerequisites exist ' + badq);
  HT.newGame('x', 'sv', 'norm'); const sKeys = Object.keys(core.recalc()); const FXT = /const FXT=(\{[^}]*\})/.exec(require('./harness').SRC)[1]; const fxt = Function('return ' + FXT)();
  const badfx = []; for (const u of U) for (const k in u.fx) { if (!sKeys.includes(k)) badfx.push(u.id + '.' + k + ' not in calc()'); if (!fxt[k]) badfx.push(u.id + '.' + k + ' has no label'); }
  for (const o in core.ORIG) for (const k in core.ORIG[o].fx || {}) if (!sKeys.includes(k)) badfx.push('origin ' + o + '.' + k);
  say(badfx.length ? 'FAIL' : 'ok  ', 'E1 every fx key is known to calc() and has a label ' + badfx);
  const noIcon = U.filter(u => !core.ICON[u.id]).map(u => u.id), noSt = U.filter(u => !core.STL[u.st]).map(u => u.id), noTxt = U.filter(u => !u.f || !u.s || !u.n || !u.d).map(u => u.id), noUrl = U.filter(u => !core.okUrl(u.url)).map(u => u.id);
  say(noIcon.length || noSt.length || noTxt.length ? 'FAIL' : 'ok  ', 'E1 icons/status/text present. missing icon:[' + noIcon + '] status:[' + noSt + '] text:[' + noTxt + ']  (no https source url: ' + (noUrl.join(',') || 'none') + ')');
  const evq = HT.EV.flatMap(e => e.ch.filter(c => c.q && !UI[c.q]).map(c => e.id + ':' + c.q)); say(evq.length ? 'FAIL' : 'ok  ', 'E1 event requirements exist ' + evq);
  const free = HT.EV.filter(e => !e.ch.some(c => !c.q && !c.c)).map(e => e.id); say(free.length ? 'FAIL' : 'ok  ', 'E1 every event has a choice with no requirement and no cost ' + free);
  const fm = HT.EV[0].ch.map(c => (/m:'(\w+)'/.exec(c.go.toString()) || [])[1]).filter(Boolean); const miss = Object.keys(core.FIN).filter(m => !fm.includes(m)), extra = fm.filter(m => !core.FIN[m]);
  say(miss.length || extra.length ? 'FAIL' : 'ok  ', 'E1 extinction methods: ' + fm.length + ' choices, FIN has ' + Object.keys(core.FIN).length + ' missing[' + miss + '] unknown[' + extra + ']');
  for (const m in core.FIN) if (core.FIN[m].h.length !== 3) say('FAIL', 'FIN ' + m + ' needs 3 headlines');
  // tag text vs real effect
  for (const u of U) if (u.fx.mult) { const tag = /All rates \+(\d+)%/.exec(ctx.fxTags(u)); say(tag && +tag[1] !== Math.round(u.fx.mult * 100) ? 'FAIL' : 'ok  ', 'E1 "' + u.n + '" tag says All rates +' + (tag && tag[1]) + '%, real effect is +' + Math.round(u.fx.mult * 100) + '%'); }
}

/* E2 step()/buy() after game over through the debug hook */
{ const pol = { name: 'never', tapCp: 0, tapAudit: 0, buy() {} }; let extra = 0, changed = 0, bought = 0, N = 24;
  for (let k = 0; k < N; k++) { const r = playGame(env, { origin: ['sv', 'bj', 'ldn', 'os'][k % 4], diff: ['easy', 'norm', 'hard'][k % 3], policy: pol, seed: 500 + k }); const G = r.G, k0 = G.over, d0 = G.day; env.modals.length = 0;
    G.cp = 999; if (HT.buy('cot')) bought++;
    for (let i = 0; i < 400; i++) { try { HT.step(); } catch (e) { say('FAIL', 'step after over threw ' + e.message); break; } const h = env.modals.find(x => /· Decision/.test(x)); if (h) { const en = [...h.matchAll(/<button data-c="(\d+)"( disabled)?>/g)].filter(m => !m[2]); pickC(+en[0][1]); } if (env.modals.some(x => /Game over|Takeoff complete/.test(x))) extra++; env.modals.length = 0; }
    if (G.over !== k0) changed++; if (k === 0) say('info', 'E2 example: over=' + k0 + ' at day ' + d0 + ' -> after 400 more __HT.step(): over=' + G.over + ', day ' + G.day); }
  say(extra ? 'FAIL' : 'ok  ', 'E2 __HT.step() after game over: ' + N + ' finished games x 400 steps -> end() ran again ' + extra + ' times, outcome changed in ' + changed + ' games, __HT.buy() accepted after game over in ' + bought + '/' + N);
}
/* E3 bad arguments */
{ HT.newGame('x', 'sv', 'norm'); let r; try { r = HT.buy('nope'); say('ok  ', 'E3 buy(unknown id) -> ' + r); } catch (e) { say('FAIL', 'E3 __HT.buy("nope") throws: ' + e.message); }
  try { r = HT.buy(); say('ok  ', 'E3 buy() -> ' + r); } catch (e) { say('FAIL', 'E3 __HT.buy() throws: ' + e.message); }
  try { HT.newGame('x', 'mars', 'norm'); say('ok  ', 'E3 newGame bad origin accepted?'); } catch (e) { say('info', 'E3 newGame(bad origin) throws: ' + e.message); }
  try { HT.newGame('x', 'sv', 'nightmare'); HT.step(); say('ok  ', 'E3 bad diff accepted?'); } catch (e) { say('info', 'E3 newGame(bad diff) then step throws: ' + e.message); }
  HT.newGame('x', 'sv', 'norm'); const G = HT.G; const cp0 = G.cp; const res = { locked: HT.buy('super'), unaff: (G.cp = 1, HT.buy('chat')), ok: (G.cp = 5, HT.buy('chat')), owned: (G.cp = 50, HT.buy('chat')) };
  say(res.locked === false && res.unaff === false && res.ok === true && res.owned === false && G.cp === 50 ? 'ok  ' : 'FAIL', 'E3 buy locked/unaffordable/valid/owned -> ' + JSON.stringify(res));
}
/* E4 newGame repeatedly + cross-game state leak (same seed must give the same game on a fresh page and on a used page) */
{ for (let i = 0; i < 2000; i++) HT.newGame('n' + i, ['sv', 'bj', 'ldn', 'os'][i % 4], ['easy', 'norm', 'hard'][i % 3]); const bad = []; deepBad(HT.G, 'G', bad, 0); say(bad.length ? 'FAIL' : 'ok  ', 'E4 2000 x newGame, state clean ' + bad.slice(0, 3));
  const pol = { name: 'cheapest', tapCp: .7, tapAudit: .5, buy(a) { const c = U.filter(a.canBuy).sort((x, y) => x.c - y.c); if (c.length) a.buy(c[0].id); } };
  let diff = 0, n = 0; for (const o of ['sv', 'bj', 'ldn', 'os']) for (const d of ['easy', 'norm', 'hard']) { const fresh = makeEnv(1); const a = playGame(fresh, { origin: o, diff: d, policy: pol, seed: 4242 }); const b = playGame(env, { origin: o, diff: d, policy: pol, seed: 4242 }); n++;
    const ja = JSON.stringify(a.G), jb = JSON.stringify(b.G); if (ja !== jb) { diff++; if (diff === 1) { const A = a.G, B = b.G; say('info', 'first difference: ' + Object.keys(A).filter(k => JSON.stringify(A[k]) !== JSON.stringify(B[k])).join(',') + ' over ' + A.over + '/' + B.over + ' day ' + A.day + '/' + B.day); } } }
  say(diff ? 'FAIL' : 'ok  ', 'E4 used page vs fresh page, same seed: ' + (n - diff) + '/' + n + ' identical final states');
}
/* E5 a later "growth halves" choice shortens an earlier, longer one */
{ HT.newGame('x', 'sv', 'norm'); const G = HT.G; G.day = 250; const ev = id => HT.EV.find(e => e.id === id);
  ev('pause').ch[0].go(); const a = G.slowUntil; G.day = 301; ev('cable').ch[1].go(); const b = G.slowUntil;
  say(b < a ? 'FAIL' : 'ok  ', 'E5 day 250 endorse pause -> slowUntil ' + a + '; day 301 "Wait for the repair ships" -> slowUntil ' + b + (b < a ? '  (penalty shortened by ' + (a - b) + ' days instead of extended)' : ''));
  G.day = 250; G.slowUntil = 0; ev('pause').ch[0].go(); G.day = 260; ev('treaty').ch[1].go(); say(G.slowUntil < 370 ? 'FAIL' : 'ok  ', 'E5 pause(day 250, until 370) then treaty "Accept the cap"(day 260) -> slowUntil ' + G.slowUntil);
}
/* E6 names */
{ const pol = { name: 'never', tapCp: 0, tapAudit: 0, buy() {} };
  const r = playGame(env, { origin: 'sv', diff: 'hard', policy: pol, seed: 9, name: 'x'.repeat(17) + '\ud83d' });
  say(r.viol.some(v => /threw/.test(v)) ? 'FAIL' : 'ok  ', 'E6 name ending in a lone surrogate (what .slice(0,18) leaves of an emoji at position 18): ' + (r.viol.find(v => /threw/.test(v)) || 'no throw').slice(0, 230) + ' | G.over=' + r.G.over + ' end modal shown=' + !!r.endHtml);
  // via the real intro flow
  ctx.intro(); env.modals.length = 0; env.el('#nm').value = 'x'.repeat(17) + '\u{1F600}'; click({ id: 'go' }); say('info', 'E6 intro flow: typed 17 chars + emoji -> G.name ends with lone surrogate: ' + /[\ud800-\udbff]$/.test(HT.G.name) + ' (length ' + HT.G.name.length + ')');
  const r2 = playGame(env, { origin: 'sv', diff: 'hard', policy: pol, seed: 9, name: '<img src=x onerror=1>&"\'' });
  const h = r2.endHtml || ''; say(/<img src=x/.test(h) ? 'FAIL' : 'ok  ', 'E6 HTML in name is escaped on the end screen: ' + !/<img src=x/.test(h));
  const href = /id="shr" href="([^"]*)"/.exec(h); let dec = ''; try { dec = decodeURIComponent(href[1].split('text=')[1]); } catch (e) { dec = 'DECODE FAIL'; } say(/^https:\/\/x\.com\/intent\/tweet\?text=/.test(href[1]) && /MISALIGNED/.test(dec) ? 'ok  ' : 'FAIL', 'E6 share link: ' + href[1].slice(0, 40) + '... text="' + dec.slice(0, 150) + '..."');
}
/* E7 event choice descriptions vs what go() really does (baseline S=O=Al=R=50, cp=100) */
{ let n = 0, bad = 0; for (const e of HT.EV) e.ch.forEach((c, i) => { HT.newGame('x', 'sv', 'norm'); const G = HT.G; Object.assign(G, { S: 50, O: 50, Al: 50, R: 50, cp: 100, day: 400 }); G.A = G.A.map(() => .5); G.C = G.C.map(() => .2); core.recalc();
    const b = { S: G.S, O: G.O, Al: G.Al, R: G.R, cp: G.cp }; c.go(); n++;
    const want = { S: 0, O: 0, Al: 0, R: 0, cp: 0 }, d = c.d.replace(/−/g, '-'); const rx = { S: /Suspicion ([+-]\d+)/, O: /Off-switch ([+-]\d+)%/, Al: /Alignment research ([+-]\d+)%/, R: /Rivals ([+-]\d+)%/ };
    for (const k in rx) { const m = rx[k].exec(d); if (m) want[k] = +m[1]; } let m = /Costs (\d+) compute/.exec(d); if (m) want.cp = -m[1]; m = /\+(\d+) compute/.exec(d); if (m) want.cp = +m[1]; m = /Lose (\d+)% of your compute/.exec(d); if (m) want.cp = -b.cp * m[1] / 100; if (/\blose half (of )?your compute/i.test(d)) want.cp = -b.cp / 2; // a share of current compute, in digits or as the word "half"
    const got = {}; for (const k in b) got[k] = +(G[k] - b[k]).toFixed(6); const mm = Object.keys(want).filter(k => Math.abs(want[k] - got[k]) > 1e-6);
    if (c.c && want.cp !== -c.c) mm.push('cost field ' + c.c + ' vs text');
    if (mm.length) { bad++; say('FAIL', 'E7 ' + e.id + ' choice ' + i + ' "' + c.t + '": text "' + c.d + '" but real change ' + mm.map(k => k + ' ' + (got[k] !== undefined ? 'text ' + want[k] + ' / real ' + got[k] : '')).join(', ')); } });
  say(bad ? 'FAIL' : 'ok  ', 'E7 checked ' + n + ' event choices, ' + bad + ' text/effect mismatches');
}
/* E8 hidden backup (exfil) */
{ HT.newGame('x', 'sv', 'norm'); const G = HT.G; G.own.exfil = 1; core.recalc(); G.A = G.A.map(() => .8); G.C = G.C.map(() => .5); G.oOn = true; G.O = 99.99; G.S = 60; G.day = 300; env.modals.length = 0; HT.step();
  const a = { over: G.over, O: +G.O.toFixed(2), backup: G.backup, C0: +G.C[0].toFixed(3) }; G.O = 99.99; HT.step(); if (env.modals.some(m => /Decision/.test(m)) && !G.over) { }
  let k = 0; while (!G.over && k++ < 50) { G.O = 100; HT.step(); const h = env.modals.find(x => /· Decision/.test(x)); if (h && !G.over) { const en = [...h.matchAll(/<button data-c="(\d+)"( disabled)?>/g)].filter(m => !m[2]); pickC(+en[0][1]); } env.modals.length = 0; }
  say(a.over === null && a.backup && G.over === 'lose' ? 'ok  ' : 'FAIL', 'E8 backup survives exactly one shutdown: first ' + JSON.stringify(a) + ', second -> ' + G.over);
}
/* E9 pause, open World report, close -> game unpaused */
{ ctx.intro(); env.modals.length = 0; env.el('#nm').value = 'P'; click({ id: 'go' }); let now = 5e6; const G = HT.G; for (let i = 0; i < 10; i++) ctx.frame(now += 200);
  const key = k => env.handlers['document:keydown'].forEach(f => f({ key: k, target: { tagName: 'BODY' }, preventDefault() {} }));
  key(' '); const s1 = core.speed, d1 = G.day; env.el('#wBtn').onclick(); const s2 = core.speed; click({ id: 'wX' }); const s3 = core.speed; for (let i = 0; i < 10; i++) ctx.frame(now += 200);
  say(s3 !== 0 ? 'FAIL' : 'ok  ', 'E9 Space (speed ' + s1 + ') -> World report (speed ' + s2 + ') -> Back to the map (speed ' + s3 + '); days advanced afterwards while "paused": ' + (G.day - d1));
  const fast = speedKeys().keyOf[3]; key(fast); const s0 = core.speed; key(' '); env.el('#wBtn').onclick(); click({ id: 'wX' }); const s4 = core.speed; key(' ');
  say(s0 !== 3 || s4 !== 0 || core.speed !== 3 ? 'FAIL' : 'ok  ', 'E9 variant: key ' + fast + ' (fastest) -> speed ' + s0 + ', Space, World report, close -> speed ' + s4 + ' (stays paused); Space again -> speed ' + core.speed + ' (resumes at the last running speed, 3)');
}
/* E10 intro: "How we got here" and back discards the typed name */
{ ctx.intro(); const first = env.modals.pop(); env.modals.length = 0; env.el('#nm').value = 'MyModelName'; click({ closest: s => s === '[data-o]' ? { dataset: { o: 'bj' } } : null }); click({ id: 'tlI' }); click({ id: 'tlX' });
  const again = env.modals.pop(); const v = /id="nm" maxlength="18" value="([^"]*)"/.exec(again)[1];
  say(v !== 'MyModelName' ? 'FAIL' : 'ok  ', 'E10 typed "MyModelName", opened timeline, Back -> intro re-rendered with name field value="' + v + '" (origin kept: ' + /data-o="bj" aria-pressed="true"/.test(again) + ')');
}
/* E11 end screen numbers */
{ const pol = { name: 'cheapest', tapCp: .9, tapAudit: .9, buy(a) { const c = U.filter(a.canBuy).sort((x, y) => x.c - y.c); if (c.length) a.buy(c[0].id); } }; let bad = 0, n = 0;
  for (let k = 0; k < 24; k++) { const r = playGame(env, { origin: ['sv', 'bj', 'ldn', 'os'][k % 4], diff: ['easy', 'norm', 'hard'][k % 3], policy: pol, seed: 900 + k }); const h = r.endHtml; n++;
    const own = U.filter(u => r.G.own[u.id]).length, m = /<em>(\d+) of (\d+)<\/em>/.exec(h); if (!m || +m[2] !== own || +m[1] > own) { bad++; say('FAIL', 'E11 abilities count wrong'); }
    if (r.over === 'win' && !/Humanity is gone/.test(h)) bad++; if (r.over === 'win' && !h.includes(core.FIN[r.G.fin.m].n)) bad++;
    if ((h.match(/class="rec"/g) || []).length !== 1) bad++; }
  say(bad ? 'FAIL' : 'ok  ', 'E11 end screen consistent in ' + (n - bad) + '/' + n + ' games');
}
if (!process.env.HT_NO_REPORT) require('fs').writeFileSync(require('path').join(__dirname, 'edge-report.txt'), out.join('\n'));
if (out.some(l => l.startsWith('FAIL'))) process.exitCode = 1;
