const L = require('./load')(1); const { D, DEF } = L; L.load('defend/sim.js'); const S = L.win.DEFSim;
const out = []; const P = (sev, tbl, msg) => out.push(`[${sev}] ${tbl}: ${msg}`);
const dup = (arr, tbl, what) => { const s = {}; arr.forEach(x => s[x] = (s[x] || 0) + 1); for (const k in s) if (s[k] > 1) P('ERR', tbl, `duplicate ${what} "${k}" x${s[k]}`); };
const empty = v => v === undefined || v === null || (typeof v === 'string' && !v.trim());
const fs = require('fs'), path = require('path');
const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
// ---- U
const { U, SRC, REAL, EV, FUT, FIN, REG, CAB, ICON, ORIG, NAMES, DIFF, STL, FILL, FXT, PRESENT } = D;
const UI = {}; U.forEach(u => UI[u.id] = u);
dup(U.map(u => u.id), 'U', 'id'); dup(U.map(u => u.n), 'U', 'name');
const TABS = ['cap', 'dep', 'phy', 'str'];
for (const u of U) {
  for (const k of ['id', 't', 'n', 'd', 'st', 'f', 's']) if (empty(u[k])) P('ERR', 'U', `${u.id} missing ${k}`);
  if (typeof u.c !== 'number' || u.c <= 0) P('ERR', 'U', `${u.id} bad cost ${u.c}`);
  if (typeof u.h !== 'number') P('ERR', 'U', `${u.id} bad h`);
  if (!TABS.includes(u.t)) P('ERR', 'U', `${u.id} bad tab ${u.t}`);
  if (!STL[u.st]) P('ERR', 'U', `${u.id} bad status ${u.st}`);
  if (!ICON[u.id]) P('ERR', 'U', `${u.id} has no icon`);
  if (!SRC[u.id]) P('WARN', 'U', `${u.id} has no SRC entry`);
  if (!/^https:\/\//.test(u.url || '')) P('WARN', 'U', `${u.id} has no https url (${u.url})`);
  for (const k in u.fx) if (!FXT[k]) P('ERR', 'U', `${u.id} fx key ${k} has no FXT label`);
  for (const q of u.q || []) { if (!UI[q]) P('ERR', 'U', `${u.id} requires unknown ${q}`); if (q === u.id) P('ERR', 'U', `${u.id} requires itself`); }
  if (u.q && new Set(u.q).size !== u.q.length) P('ERR', 'U', `${u.id} dup requirement`);
  if (u.n.length > 28) P('INFO', 'U', `${u.id} name long (${u.n.length}): ${u.n}`);
  if (u.d.length > 130) P('INFO', 'U', `${u.id} desc long (${u.d.length})`);
  if (u.f.length > 330) P('INFO', 'U', `${u.id} fact long (${u.f.length})`);
  if (u.s.length > 70) P('INFO', 'U', `${u.id} source long (${u.s.length}): ${u.s}`);
  if (u.nw && u.nw.length > 110) P('INFO', 'U', `${u.id} nw long (${u.nw.length})`);
}
for (const k in ICON) if (!UI[k]) P('WARN', 'ICON', `icon for unknown upgrade ${k}`);
for (const k in SRC) { if (!UI[k]) P('ERR', 'SRC', `SRC key ${k} not an upgrade`); for (const f of ['f', 's', 'url', 'st']) if (empty(SRC[k][f])) P('ERR', 'SRC', `${k} missing ${f}`); }
// cycles
const cyc = (ids, reqOf, tbl) => { const st = {}; const dfs = (id, stack) => { if (st[id] === 2) return; if (st[id] === 1) { P('ERR', tbl, 'cycle: ' + stack.concat(id).join(' > ')); return; } st[id] = 1; for (const q of reqOf(id) || []) dfs(q, stack.concat(id)); st[id] = 2; }; ids.forEach(i => dfs(i, [])); };
cyc(U.map(u => u.id), id => UI[id] ? UI[id].q : [], 'U');
// inline U vs SRC status drift
{ const src = html; const re = /\{id:'(\w+)',t:'(\w+)'[^\n]*?st:'(\w+)'/g; let m; while ((m = re.exec(src))) { if (SRC[m[1]] && SRC[m[1]].st !== m[3]) P('INFO', 'U/SRC', `${m[1]} inline st=${m[3]} overridden by SRC st=${SRC[m[1]].st}`); } }
// cost monotonic vs prerequisites
for (const u of U) for (const q of u.q || []) if (UI[q] && UI[q].c > u.c) P('INFO', 'U', `${u.id} (c${u.c}) is cheaper than its prerequisite ${q} (c${UI[q].c})`);
// ---- REAL
const dre = /^\d{4}-(0[1-9]|1[0-2])$/;
dup(REAL.map(r => r.url), 'REAL', 'url'); dup(REAL.map(r => r.text), 'REAL', 'text');
let prev = '';
REAL.forEach((r, i) => {
  for (const k of ['date', 'text', 's', 'url', 'kind']) if (empty(r[k])) P('ERR', 'REAL', `#${i} (${r.date}) missing ${k}: ${String(r.text).slice(0, 50)}`);
  if (!dre.test(r.date)) P('ERR', 'REAL', `#${i} bad date format "${r.date}"`);
  if (r.date < prev) P('WARN', 'REAL', `#${i} out of order: ${r.date} after ${prev}`); prev = r.date;
  if (r.date > '2026-12') P('ERR', 'REAL', `#${i} future date ${r.date}`);
  if (!['capability', 'adoption', 'safety'].includes(r.kind)) P('ERR', 'REAL', `#${i} bad kind ${r.kind}`);
  if (!/^https:\/\//.test(r.url || '')) P('ERR', 'REAL', `#${i} url not https: ${r.url}`);
  if (r.text.length > 200) P('INFO', 'REAL', `#${i} ${r.date} text long (${r.text.length}): ${r.text.slice(0, 60)}`);
  if (r.s && r.s.length > 60) P('INFO', 'REAL', `#${i} source long (${r.s.length}): ${r.s}`);
  if (r.date >= '2022-11' && empty(r.area)) P('INFO', 'REAL', `#${i} ${r.date} empty area`);
  // year mentioned in text vs date
  const ys = [...r.text.matchAll(/\b(20[12]\d)\b/g)].map(m => m[1]); const y = r.date.slice(0, 4);
  if (ys.length && !ys.includes(y)) P('CHK', 'REAL', `#${i} date ${r.date} but text mentions only ${[...new Set(ys)].join(',')}: ${r.text.slice(0, 110)}`);
  const ms = [...r.text.matchAll(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? (20\d\d)\b/g)].map(m => m[2] + '-' + String(['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].indexOf(m[1]) + 1).padStart(2, '0'));
  if (ms.length && !ms.includes(r.date)) P('CHK', 'REAL', `#${i} date ${r.date} but text says ${ms.join(',')}: ${r.text.slice(0, 110)}`);
  const us = [...(r.url.match(/\/(20[12]\d)\/(\d{2})\//g) || [])]; if (us.length) { const [, uy, um] = us[0].match(/(20[12]\d)\/(\d{2})/); if (uy + '-' + um !== r.date) P('CHK', 'REAL', `#${i} date ${r.date} but url path dated ${uy}-${um}: ${r.url}`); }
});
// ---- EV
dup(EV.map(e => e.id), 'EV', 'id');
for (const e of EV) {
  for (const k of ['id', 'h', 'b']) if (empty(e[k])) P('ERR', 'EV', `${e.id} missing ${k}`);
  if (typeof e.w !== 'function') P('ERR', 'EV', `${e.id} no trigger`);
  if (!e.ch || !e.ch.length) P('ERR', 'EV', `${e.id} no choices`);
  let free = 0;
  (e.ch || []).forEach((c, i) => {
    if (empty(c.t) || empty(c.d)) P('ERR', 'EV', `${e.id} choice ${i} missing text`);
    if (typeof c.go !== 'function') P('ERR', 'EV', `${e.id} choice ${i} no go`);
    if (c.q && !UI[c.q]) P('ERR', 'EV', `${e.id} choice ${i} needs unknown upgrade ${c.q}`);
    if (!c.q && !c.c) free++;
    const src = c.go.toString(); const m = c.d.match(/Costs (\d+) compute/);
    if (m && +m[1] !== c.c) P('ERR', 'EV', `${e.id} choice ${i} says "Costs ${m[1]} compute" but c=${c.c}`);
    if (c.c && !m) P('WARN', 'EV', `${e.id} choice ${i} has c=${c.c} but text does not state the cost: ${c.d}`);
    const sub = src.match(/G\.cp-=(\d+)/); if (c.c && (!sub || +sub[1] !== c.c)) P('ERR', 'EV', `${e.id} choice ${i} c=${c.c} but go() deducts ${sub && sub[1]}`);
    if (!c.c && sub) P('ERR', 'EV', `${e.id} choice ${i} deducts ${sub[1]} with no c gate`);
    if (c.t.length > 48) P('INFO', 'EV', `${e.id} choice ${i} label long (${c.t.length}): ${c.t}`);
    if (c.d.length > 150) P('INFO', 'EV', `${e.id} choice ${i} desc long (${c.d.length})`);
    if (/[<>&]/.test(c.t + c.d)) P('WARN', 'EV', `${e.id} choice ${i} raw HTML char in unescaped text`);
  });
  if (!free && e.id !== 'endgame') P('WARN', 'EV', `${e.id} has no always-available choice (soft-lock risk)`);
  if (/[<>&]/.test(e.h + e.b + (e.r || ''))) P('WARN', 'EV', `${e.id} raw HTML char in unescaped text`);
  if (e.b.length > 330) P('INFO', 'EV', `${e.id} body long (${e.b.length})`);
}
// ---- FIN / endgame
const eg = EV.find(e => e.id === 'endgame');
{ const used = eg.ch.map(c => (c.go.toString().match(/m:'(\w+)'/) || [])[1]).filter(Boolean);   // "Not yet" starts no ending for (const k of used) if (!FIN[k]) P('ERR', 'FIN', `endgame choice uses unknown FIN ${k}`); for (const k in FIN) if (!used.includes(k)) P('ERR', 'FIN', `FIN.${k} has no endgame choice`);
  for (const k in FIN) { const F = FIN[k]; if (empty(F.n) || !(F.r > 0) || !(F.o >= 0) || !Array.isArray(F.h) || F.h.length !== 3 || F.h.some(empty)) P('ERR', 'FIN', `${k} malformed`); }
  eg.ch.forEach(c => { const k = (c.go.toString().match(/m:'(\w+)'/) || [])[1]; const rq = S.FIN_REQ ? S.FIN_REQ[k] : undefined; if (S.FIN_REQ && (rq || null) !== (c.q || null)) P('ERR', 'FIN', `mode mismatch: AI mode ${k} needs ${c.q}, sim FIN_REQ says ${rq}`); }); }
// ---- FUT
{ let p = -1; FUT.forEach((f, i) => { if (f[0] <= p) P('ERR', 'FUT', `#${i} day ${f[0]} not ascending`); p = f[0]; if (f[0] <= PRESENT) P('ERR', 'FUT', `#${i} day ${f[0]} <= PRESENT ${PRESENT}`); if (empty(f[1])) P('ERR', 'FUT', `#${i} empty`); if (f[1].length > 110) P('INFO', 'FUT', `#${i} long (${f[1].length})`); }); dup(FUT.map(f => f[1]), 'FUT', 'text'); }
dup(FILL, 'FILL', 'text'); dup(NAMES, 'NAMES', 'name'); NAMES.forEach(n => { if (n.length > 18) P('ERR', 'NAMES', `${n} longer than the 18-char input limit`); });
// ---- REG / CAB
dup(REG.map(r => r.id), 'REG', 'id'); const RI = {}; REG.forEach((r, i) => RI[r.id] = i);
for (const r of REG) for (const n of r.nb) { if (!(n in RI)) P('ERR', 'REG', `${r.id} neighbour ${n} unknown`); else if (!REG[RI[n]].nb.includes(r.id)) P('WARN', 'REG', `asymmetric neighbour: ${r.id} lists ${n}, ${n} does not list ${r.id}`); }
{ const pairs = new Set(); CAB.forEach((c, i) => { if (!(c.a >= 0 && c.a < REG.length && c.b >= 0 && c.b < REG.length)) P('ERR', 'CAB', `#${i} bad endpoints ${c.a},${c.b}`); else { const k = [c.a, c.b].sort().join('-'); if (pairs.has(k)) P('INFO', 'CAB', `#${i} duplicate pair ${REG[c.a].id}-${REG[c.b].id}`); pairs.add(k); } });
  for (const r of REG) for (const n of r.nb) { const k = [RI[r.id], RI[n]].sort().join('-'); if (!pairs.has(k)) P('INFO', 'REG/CAB', `neighbours ${r.id}-${n} have no cable`); }
  for (const k of pairs) { const [a, b] = k.split('-').map(Number); if (!REG[a].nb.includes(REG[b].id) && !REG[b].nb.includes(REG[a].id)) P('INFO', 'REG/CAB', `cable ${REG[a].id}-${REG[b].id} but not neighbours`); }
  REG.forEach((r, i) => { if (![...pairs].some(k => k.split('-').map(Number).includes(i))) P('WARN', 'CAB', `${r.id} has no cable`); if (!D.ORIG) return; }); }
for (const k in ORIG) { const o = ORIG[k]; if (o.home !== 'all' && !(o.home in RI)) P('ERR', 'ORIG', `${k} home ${o.home}`); for (const h of o.hostile || []) if (!(h in RI)) P('ERR', 'ORIG', `${k} hostile ${h}`); }
// ---- DEFDATA
const TREES = ['detect', 'align', 'govern', 'contain']; const FXK = ['evidence', 'align', 'switch', 'slowAdopt', 'slowControl', 'mandate', 'budget', 'antiDeception', 'antiExfil', 'antiPhysical', 'race', 'comply'];
const M = DEF.measures, MI = {}; M.forEach(m => MI[m.id] = m);
dup(M.map(m => m.id), 'DEF.measures', 'id'); dup(M.map(m => m.name), 'DEF.measures', 'name'); dup(M.map(m => m.url), 'DEF.measures', 'url');
for (const m of M) {
  for (const k of ['id', 'tree', 'name', 'desc', 'status', 'fact', 'source', 'url']) if (empty(m[k])) P('ERR', 'DEF.measures', `${m.id} missing ${k}`);
  if (!TREES.includes(m.tree)) P('ERR', 'DEF.measures', `${m.id} bad tree ${m.tree}`);
  if (!['now', 'lab', 'early', 'spec', 'pilot', 'proposed'].includes(m.status)) P('ERR', 'DEF.measures', `${m.id} odd status ${m.status}`);
  if (!(m.cost > 0)) P('ERR', 'DEF.measures', `${m.id} bad cost`);
  if (!m.fx || !Object.keys(m.fx).length) P('ERR', 'DEF.measures', `${m.id} no fx`);
  for (const k in m.fx || {}) if (!FXK.includes(k)) P('ERR', 'DEF.measures', `${m.id} unknown fx key ${k}`);
  for (const q of m.requires || []) { if (!MI[q]) P('ERR', 'DEF.measures', `${m.id} requires unknown ${q}`); else if (MI[q].cost > m.cost) P('INFO', 'DEF.measures', `${m.id} (c${m.cost}) cheaper than prerequisite ${q} (c${MI[q].cost})`); }
  if (!/^https:\/\//.test(m.url || '')) P('ERR', 'DEF.measures', `${m.id} url not https: ${m.url}`);
  if (m.name.length > 26) P('INFO', 'DEF.measures', `${m.id} name long (${m.name.length}): ${m.name}`);
  if (m.desc.length > 130) P('INFO', 'DEF.measures', `${m.id} desc long (${m.desc.length})`);
  if (m.fact.length > 330) P('INFO', 'DEF.measures', `${m.id} fact long (${m.fact.length})`);
  if (m.source.length > 60) P('INFO', 'DEF.measures', `${m.id} source long (${m.source.length}): ${m.source}`);
}
cyc(M.map(m => m.id), id => MI[id] ? MI[id].requires : [], 'DEF.measures');
console.log('measures per tree', TREES.map(t => t + ':' + M.filter(m => m.tree === t).length).join(' '), 'statuses', JSON.stringify(M.reduce((a, m) => (a[m.status] = (a[m.status] || 0) + 1, a), {})));
const E = DEF.events; dup(E.map(e => e.id), 'DEF.events', 'id'); dup(E.map(e => e.title), 'DEF.events', 'title'); dup(E.map(e => e.url), 'DEF.events', 'url');
console.log('event stages', JSON.stringify(E.reduce((a, e) => (a[e.stage] = (a[e.stage] || 0) + 1, a), {})));
const EFL = ['mandate', 'evidence', 'budget', 'align', 'switch', 'aiAdopt', 'aiControl', 'race'];
for (const e of E) {
  for (const k of ['id', 'stage', 'title', 'body', 'fact', 'source', 'url']) if (empty(e[k])) P('ERR', 'DEF.events', `${e.id} missing ${k}`);
  if (!['early', 'mid', 'late', 'any'].includes(e.stage)) P('ERR', 'DEF.events', `${e.id} odd stage ${e.stage}`);
  if (!/^https:\/\//.test(e.url || '')) P('ERR', 'DEF.events', `${e.id} url not https`);
  if (!e.choices || e.choices.length < 2) P('ERR', 'DEF.events', `${e.id} <2 choices`);
  let free = 0;
  (e.choices || []).forEach((c, i) => { if (empty(c.label) || empty(c.desc)) P('ERR', 'DEF.events', `${e.id} choice ${i} missing text`);
    if (c.needsTree && !TREES.includes(c.needsTree)) P('ERR', 'DEF.events', `${e.id} choice ${i} bad needsTree ${c.needsTree}`);
    for (const k in c.fx || {}) if (!EFL.includes(k)) P('ERR', 'DEF.events', `${e.id} choice ${i} unknown fx ${k}`);
    if (!c.fx || !Object.keys(c.fx).length) P('WARN', 'DEF.events', `${e.id} choice ${i} has no effect`);
    if (!c.needsTree && !c.cost) free++;
    if (c.label.length > 40) P('INFO', 'DEF.events', `${e.id} choice ${i} label long (${c.label.length}): ${c.label}`);
    if (c.desc.length > 90) P('INFO', 'DEF.events', `${e.id} choice ${i} desc long (${c.desc.length})`); });
  if (!free) P('ERR', 'DEF.events', `${e.id} has no always-available choice (soft-lock)`);
  if (e.title.length > 60) P('INFO', 'DEF.events', `${e.id} title long (${e.title.length})`);
  if (e.body.length > 300) P('INFO', 'DEF.events', `${e.id} body long (${e.body.length})`);
  if (e.fact.length > 330) P('INFO', 'DEF.events', `${e.id} fact long (${e.fact.length})`);
}
// sim.js cross refs
const simsrc = fs.readFileSync(path.join(__dirname, '../../defend/sim.js'), 'utf8');
const refU = [...simsrc.matchAll(/goal: \[([^\]]*)\]/g)].flatMap(m => m[1].match(/\w+/g)); for (const id of refU) if (!UI[id]) P('ERR', 'sim.PERS', `goal ${id} not an upgrade`);
const refF = [...simsrc.matchAll(/methods: \[([^\]]*)\]/g)].flatMap(m => m[1].match(/\w+/g)); for (const id of refF) if (!FIN[id]) P('ERR', 'sim.PERS', `method ${id} not in FIN`);
const refO = [...simsrc.matchAll(/origins: \[([^\]]*)\]/g)].flatMap(m => m[1].match(/\w+/g)); for (const id of refO) if (!ORIG[id]) P('ERR', 'sim.PERS', `origin ${id} unknown`);
const hint = simsrc.match(/const HINT = \{([\s\S]*?)\n  \};/)[1]; const hk = [...hint.matchAll(/(\w+): '/g)].map(m => m[1]);
for (const u of U.filter(u => u.t === 'str')) if (!hk.includes(u.id)) P('ERR', 'sim.HINT', `no hint for deception upgrade ${u.id}`); for (const k of hk) if (!UI[k]) P('ERR', 'sim.HINT', `hint for unknown ${k}`);
out.sort(); console.log(out.join('\n')); console.log('\nTOTAL', out.length, 'ERR', out.filter(x => x.startsWith('[ERR')).length);
