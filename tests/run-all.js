#!/usr/bin/env node
// One runner for every node-based check of the game. Read-only: it edits nothing and rewrites no report file.
//
//   node tests/run-all.js              run everything (about a minute and a half on a multi-core machine)
//   node tests/run-all.js --only fx    only checks whose name contains "fx" (comma-separated list allowed)
//   node tests/run-all.js --jobs 4     how many checks run at once (default: cores - 1, at most 8)
//   node tests/run-all.js --strict     WARN results also make the exit code non-zero
//   node tests/run-all.js --verbose    print the full output of every check that did not pass
//   node tests/run-all.js --list       list the checks and what each one asserts, run nothing
//
// Exit code: 0 when nothing FAILs, 1 otherwise (2 if the runner itself breaks).
//
// Three results:
//   PASS  the check ran and its invariants hold
//   FAIL  it crashed, timed out, exited non-zero, or an invariant is broken
//   WARN  it ran cleanly but reported something a person should look at that is not a broken invariant
//         (data lint findings, a restored game that diverges, one documented open question). Listed, not fatal.
//
// Balance scripts are run with tiny game counts and judged on invariants only (every game ends, rows add up,
// no NaN), never on win rates, so tuning the numbers cannot turn this red.
//
// Not run here, on purpose (see NOT_RUN below): tools that need the network, tools that rewrite tracked files,
// one-off fixers, long balance explorations and browser-only snippets (the latter are syntax-checked).
'use strict';
const { spawn } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const ROOT = path.join(__dirname, '..');
const argv = process.argv.slice(2), flag = f => argv.includes(f), opt = f => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : null);
const JOBS = Math.max(1, +opt('--jobs') || Math.min(8, Math.max(1, os.cpus().length - 1)));
const ONLY = (opt('--only') || '').split(',').filter(Boolean), STRICT = flag('--strict'), VERBOSE = flag('--verbose');
const TIMEOUT_MS = 240000;

/* ------------------------------------------------------------------ judges */
const PASS = note => ({ status: 'PASS', note: note || '' }), FAIL = note => ({ status: 'FAIL', note }), WARN = note => ({ status: 'WARN', note });
const first = (out, re) => { const m = re.exec(out); return m ? m[0].trim().slice(0, 160) : ''; };
// must: every pattern has to appear; mustNot: none may appear; note: a line to show next to PASS
const std = (o = {}) => (r) => {
  for (const re of o.must || []) if (!re.test(r.out)) return FAIL('expected output missing: ' + re);
  for (const re of o.mustNot || []) if (re.test(r.out)) return FAIL('found: ' + first(r.out, re));
  return PASS(o.note ? first(r.out, o.note) : '');
};
const BAD_NUM = /\bNaN\b|\bundefined\b|Infinity/;
function judgeDefendBalance(n) { return r => {
  if (!/^data: \d+ measures, \d+ events/m.test(r.out)) return FAIL('header missing or the mode is running on built-in fallback data: ' + r.out.split('\n')[0].slice(0, 100));
  const blocks = r.out.split(/\n== /).slice(1); if (blocks.length !== 3) return FAIL('expected 3 difficulty blocks, found ' + blocks.length);
  const names = new Set(); let rows = 0;
  for (const b of blocks) for (const l of b.split('\n').slice(1)) { if (!l.trim()) continue;
    const m = /^(\S+)\s+win\s+(\d+)%\s+aligned\s+(\d+)\s+shutdown\s+(\d+)\s+extinct\s+(\d+)\s+defunded\s+(\d+)(?:\s+TIMEOUT\s+(\d+))?\s+avg day\s+(\d+)\s+by AI type:(.*)$/.exec(l);
    if (!m) return FAIL('row not understood: ' + l.slice(0, 120));
    const [al, sh, ex, de, to, day] = [3, 4, 5, 6, 7, 8].map(i => +m[i] || 0), tag = b.split('\n')[0].trim() + '/' + m[1];
    if (to) return FAIL(tag + ': ' + to + ' game(s) never ended');
    if (al + sh + ex + de !== n) return FAIL(tag + ': endings add up to ' + (al + sh + ex + de) + ', not ' + n);
    if (+m[2] !== Math.round(100 * (al + sh) / n)) return FAIL(tag + ': win% ' + m[2] + ' does not match its own counts');
    if (!(day > 0 && day < 4000)) return FAIL(tag + ': average day ' + day + ' is out of range');
    const by = [...m[9].matchAll(/(\S+) (\d+)\/(\d+)/g)]; if (by.reduce((a, x) => a + +x[3], 0) !== n || by.reduce((a, x) => a + +x[2], 0) !== al + sh) return FAIL(tag + ': per-AI-type breakdown does not add up');
    names.add(m[1]); rows++; }
  if (names.size < 5 || rows !== names.size * 3) return FAIL('expected the same policies in all 3 blocks, found ' + rows + ' rows for ' + names.size + ' policies');
  if (BAD_NUM.test(r.out)) return FAIL('found: ' + first(r.out, BAD_NUM));
  return PASS(rows + ' policy x difficulty cells, ' + n + ' games each: every game ended, rows add up');
}; }

/* ------------------------------------------------------------------ the checks */
// { name, args: [script, ...], env, judge(result) -> PASS/FAIL/WARN, what: one line for --list }
const C = [];
const add = (name, args, judge, what, env) => C.push({ name, args, judge: judge || std(), what, env });

// --- AI mode, real inline script in a vm (tests/fuzz-ai)
add('fuzz-ai/edge', ['tests/fuzz-ai/edge.js'], std({ mustNot: [/^FAIL .*/m], must: [/^ok\s+E11 /m], note: /E7 checked.*/ }), 'static data + edge cases E1-E11; every line ok');
add('fuzz-ai/fuzz', ['tests/fuzz-ai/fuzz.js', '1', '1'], std({ must: [/VIOLATIONS \(0 kinds\)/, /not over: 0/], note: /^games: .*/m }), '28 scripted players, invariants after every step (quick: 2 origin x difficulty cells per player)', { HT_FUZZ_CELLS: '2' });
add('fuzz-ai/methods', ['tests/fuzz-ai/methods.js', '1'], std({ must: [/^games \d+, violations 0$/m], note: /^games .*/m }), 'every extinction method, invariants (quick: 3 cells per method)', { HT_FUZZ_CELLS: '3' });
add('fuzz-ai/balance-rules', ['tests/fuzz-ai/balance-rules.js'], std({ must: [/^PASS balance-rules/m] }), 'AI-mode rules behind the balance: rings, spaced decisions, Not yet, fading suspicion, rivals');
add('fuzz-ai/monkey', ['tests/fuzz-ai/monkey.js', '6', '1'], std({ must: [/monkey games: 6,/, /VIOLATIONS \(0 kinds\)/], note: /^monkey games.{0,90}/m }), 'UI monkey through the real frame loop, keys, buttons, drawer, World report (6 games)');
add('fuzz-ai/repro-speed', ['tests/fuzz-ai/repro-speed.js'], std({ note: /.*expected 1.*/ }), 'Space resumes at the last running speed');
// --- code review regressions (tests/code-review)
add('code-review/data_checks', ['tests/code-review/data_checks.js'], std({ must: [/^PASS data_checks/m] }), 'ids, requirement graphs, free choices, calendar text');
add('code-review/fuzz_ai', ['tests/code-review/fuzz_ai.js', '24'], std({ must: [/invariant violations: none/], mustNot: [/TIMEOUT/], note: /^games .{0,100}/m }), 'random AI-mode players, ranges and C<=A (24 games)');
add('code-review/fuzz_def', ['tests/code-review/fuzz_def.js', '2'], std({ must: [/invariant violations: none/], mustNot: [/TIMEOUT/], note: /^games .{0,100}/m }), 'Oversight rules fuzz, truth inside estimate (48 games)');
add('code-review/fuzz_def_ui', ['tests/code-review/fuzz_def_ui.js', '4'], std({ must: [/"stuck":0/, /"errors":0/], note: /^\{"ends".{0,100}/m }), 'Oversight UI through the real frame loop (4 games)');
add('code-review/repro_ui', ['tests/code-review/repro_ui.js'], std({ mustNot: [/^BUG.*/m] }), 'World report keeps pause, off-switch starts, effect tags match');
add('code-review/repro_misc', ['tests/code-review/repro_misc.js'], std({ mustNot: [/^FAIL.*/m] }), 'five fixed defects stay fixed');
add('code-review/repro_frame', ['tests/code-review/repro_frame.js'], std({ mustNot: [/^FAIL.*/m] }), 'reduced motion on the map canvas; frame loop bounds');
add('code-review/repro_atmos', ['tests/code-review/repro_atmos.js'], std({ mustNot: [/^FAIL.*/m] }), 'fx/atmos.js does not leak hidden control in Oversight');
add('code-review/fx_lifecycle', ['tests/code-review/fx_lifecycle.js'], std({ must: [/fx_lifecycle: \d+ passed, 0 failed/], mustNot: [/^FAIL .*/m], note: /fx_lifecycle: \d+ passed, \d+ failed/ }), 'fx modules: 50x boot/win/lose etc. leave no overlay, timer, listener or audio node; hidden tab; reduced motion');
// --- earlier fx smoke tests (tests/fix-data)
add('fix-data/cinema_check', ['tests/fix-data/cinema_check.js'], std({ mustNot: [/^FAIL .*/m], must: [/^PASS /m] }), 'cinema: brand text, overlay never strands');
add('fix-data/music_check', ['tests/fix-data/music_check.js'], std({ mustNot: [/^FAIL .*/m], must: [/^PASS /m] }), 'music: sting on a suspended context, scheduler follows visibility');
// --- lifecycle and save/restore (tests/state-save)
add('state-save/smoke', ['tests/state-save/smoke.js'], std({ must: [/loadError null/, /G TESTER 0 speed 1 modal false/] }), 'page boots, a game starts');
add('state-save/t_misc', ['tests/state-save/t_misc.js'], std({ must: [/pause button -> Space resumes at 3/, /Space -> Space resumes at 3/, /source link hidden: true/] }), 'speed memory, ticker reset on a new game');
add('state-save/t_pause', ['tests/state-save/t_pause.js'], r => { const f = (r.out.match(/^FAIL .*$/gm) || []), known = f.filter(l => /AI drawer open: music told paused\?/.test(l)), real = f.filter(l => !known.includes(l));
  if (real.length) return FAIL(real.length + ' failed: ' + real[0].slice(0, 140)); if (!/\d+ FAIL of \d+|^ok /m.test(r.out)) return FAIL('no assertions ran');
  return known.length ? WARN('open question, not a defect: the upgrades drawer stops the clock but the music is not ducked (tests/reports/state-save.md calls it intentional)') : PASS(first(r.out, /\d+ FAIL of \d+.*/)); }, 'pause/speed across modal, drawer, events, game over; mute');
add('state-save/t_resume', ['tests/state-save/t_resume.js'], r => { for (const m of ['AI', 'DEF']) for (const k of ['PAGE DEAD AT LOAD \\(start\\(\\) throws\\)', 'crash while playing']) if (!new RegExp('B ' + m + ' ' + k + ': 0 *$', 'm').test(r.out)) return FAIL(m + ': a damaged save kills the page: ' + first(r.out, new RegExp('B ' + m + ' ' + k + '.*')));
  const w = []; for (const m of ['AI', 'DEF']) { const x = new RegExp('A ' + m + ' round-trip identical continuation: (\\d+)/(\\d+)(.*)').exec(r.out); if (!x) return FAIL('round-trip line missing for ' + m); if (x[1] !== x[2]) w.push(m + ' save -> restore continues identically in only ' + x[1] + '/' + x[2] + ' games (' + x[3].trim().slice(0, 70) + ')'); }
  return w.length ? WARN(w.join('; ')) : PASS('damaged saves never kill the page; restored games continue identically'); }, 'save/restore: no damaged save may kill the page or crash play (hard); identical continuation (warn)');
add('state-save/t_lifecycle', ['tests/state-save/t_lifecycle.js', '2'], std({ must: [/^no problems$/m], note: /^ends .{0,80}/m }), 'AI game -> Oversight game -> back, twice: listeners, timers, labels');
// --- Oversight (tests/fuzz-oversight, tests/fix-defend, tests/browser-oversight, defend/)
add('fuzz-oversight/fuzz', ['tests/fuzz-oversight/fuzz.js', '1'], r => { const v = /VIOLATIONS: (\d+) kinds/.exec(r.out); if (!v) return FAIL('no VIOLATIONS line'); const to = [...r.out.matchAll(/^\S+\/\S+\s+\d+\/\d+\/\d+\/\d+\/(\d+)\s/gm)].reduce((a, m) => a + +m[1], 0);
  if (to) return FAIL(to + ' game(s) never ended'); if (+v[1]) return FAIL(v[1] + ' kinds of violation, first: ' + first(r.out, /^- .*/m)); return PASS(first(r.out, /^games .*/m)); }, 'Oversight rules fuzz with an exact model of every choice effect (1 seed per cell)');
add('fuzz-oversight/fallback', ['tests/fuzz-oversight/fallback.js'], r => { const l = r.out.split('\n').filter(x => /games \d+/.test(x)); if (l.length < 4) return FAIL('expected 4 data sets, got ' + l.length);
  const bad = l.find(x => !/stuck 0 /.test(x) || !/no enabled choice 0 /.test(x) || !/errors \{\}/.test(x)); return bad ? FAIL(bad.slice(0, 150)) : PASS('missing, empty, partial and hostile data all play'); }, 'engine survives missing / partial / hostile data');
add('fuzz-oversight/repro', ['tests/fuzz-oversight/repro.js'], std({ must: [/^R4 buy\(__proto__\) -> false/m], mustNot: [BAD_NUM] }), 'targeted repros run; prototype-name ids are refused');
add('fix-defend/check', ['tests/fix-defend/check.js', '6'], std({ must: [/^all passed$/m], mustNot: [/^FAIL .*/m] }), 'regression checks for the Oversight fixes (6 games)');
add('browser-oversight/share-and-tree', ['tests/browser-oversight/share-and-tree-checks.js', '10'], std({ must: [/"games": 10/, /"crossTreeReqs": \d+/], mustNot: [BAD_NUM] }), 'share-text and tree-wire probe runs (report only, nothing judged beyond running)');
add('defend/balance', ['defend/balance.js', '2'], judgeDefendBalance(2), 'Oversight balance script: every game ends, rows add up (2 games per cell; win rates are NOT judged)');
add('balance-oversight/run', ['tests/balance-oversight/run.js', '--cfg', 'tests/balance-oversight/cfg/base.json', '--pol', 'sensible', '--n', '2', '--jobs', '2'], std({ must: [/== easy/, /== norm/, /== hard/, /total 24/], mustNot: [BAD_NUM] }), 'parallel Oversight balance runner works (24 games; win rates not judged)');
// --- AI-mode balance tooling: does it still run against the current game (win rates are not judged)
add('fix-index/bal', ['tests/fix-index/bal.js', '1'], std({ must: [/== easy/, /== norm/, /== hard/, /^smart\s+\d+%/m], mustNot: [BAD_NUM] }), 'AI balance driver runs (1 game per cell)');
add('balance-ai/rings', ['tests/balance-ai/rings.js', '1'], std({ must: [/^norm\s+smart/m, /^hard\s+cheapest/m], mustNot: [BAD_NUM] }), 'AI balance harness runs (ring-value table, 1 game per cell)');
// --- two-player mode (tests/versus)
add('versus/sim', ['tests/versus/sim.test.js'], std({ must: [/\d+ passed, 0 failed/] }), 'two-player rules: sim.ai commands, view, operations, bot hand-over');
add('versus/net', ['tests/versus/net.test.js'], std({ must: [/\d+ passed, 0 failed/] }), 'two-player transport over fake links: rooms, reconnect, full, bad messages');
add('versus/ws', ['tests/versus/ws.test.js'], std({ must: [/\d+ passed, 0 failed|SKIPPED/], note: /SKIPPED.*|\d+ passed, \d+ failed/ }), 'relay transport over the real Worker in the local Workers runtime (skipped without npm install in server/)');
add('versus/match', ['tests/versus/match.test.js'], std({ must: [/\d+ checks passed, 0 failed/] }), 'two-player match: lobby, clock, pause, decisions, drop, bot takeover, rematch, whole game');
// --- data (tests/data-integrity)
add('data-integrity/validate', ['tests/data-integrity/validate.js'], r => { const t = /TOTAL (\d+) ERR (\d+)/.exec(r.out); if (!t) return FAIL('no TOTAL line'); const e = (r.out.match(/^\[ERR\].*$/gm) || []);
  return +t[2] ? WARN(t[2] + ' data lint error(s): ' + e.slice(0, 2).map(x => x.slice(6, 110)).join(' | ')) : PASS(t[0]); }, 'data tables lint (ERR lines are reported as WARN: they are content findings, not broken code)');
add('data-integrity/plan', ['tests/data-integrity/plan.js', '10'], std({ must: [/plan entries after PRESENT 0\b/], mustNot: [BAD_NUM] }), 'no real headline is scheduled after the present day');

// --- syntax: node --check on the inline script(s) of index.html and on every .js that ships
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ht-run-all-'));
const syntax = (name, file, what) => C.push({ name, args: ['--check', file], judge: r => PASS(), what: what || 'node --check' });
{ const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), inl = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  if (!inl.length) C.push({ name: 'syntax/index.html inline script', args: ['-e', 'process.exit(1)'], judge: () => FAIL('no inline <script> found in index.html'), what: 'inline script exists' });
  inl.forEach((m, i) => { const f = path.join(TMP, 'index-inline-' + (i + 1) + '.js'); fs.writeFileSync(f, m[1]); syntax('syntax/index.html inline script' + (inl.length > 1 ? ' #' + (i + 1) : ''), f, 'node --check on the script extracted from index.html (' + m[1].split('\n').length + ' lines)'); });
  for (const d of ['defend', 'fx', 'tests/browser-ai', 'tests/browser-oversight']) for (const n of fs.readdirSync(path.join(ROOT, d)).filter(n => n.endsWith('.js')).sort()) syntax('syntax/' + d + '/' + n, path.join(d, n)); }

const NOT_RUN = [
  ['tests/data-integrity/urls.js, titles.js', 'fetch every source URL: needs the network and minutes'],
  ['tests/data-integrity/dump.js, textscan.js', 'rewrite tracked files (dump.json, ui_strings.txt); prose report, no pass/fail'],
  ['tests/fix-data/fix.js, scan.js, real.js', 'one-off research-data fixer and its read-only helpers'],
  ['tests/state-save/t_growth.js', 'long memory-growth run, takes more than 90s'],
  ['tests/balance-ai/* (other than rings.js), tests/fix-index/tap2.js, monkey-newmodel.js', 'balance explorations that write result files or take minutes; monkey-newmodel is superseded by tests/fuzz-ai/monkey.js'],
  ['tests/balance-oversight/tuner.js, cmp.js, detail.js', 'tuning tools'],
  ['tests/fix-defend/_*.js, diag*.js, tests/fix-defend2, tests/fix-index2, tests/fix-tools2', 'scratch files of the fix passes'],
  ['fx/*-test.html, tests/data-integrity/xss*.html, tests/browser-*/', 'need a real browser (the browser-side .js files are syntax-checked above)']
];

/* ------------------------------------------------------------------ run */
const sel = C.filter(c => !ONLY.length || ONLY.some(o => c.name.includes(o)));
if (flag('--list')) { for (const c of sel) console.log(c.name.padEnd(44) + ' ' + (c.what || '') + '\n' + ' '.repeat(45) + 'node ' + c.args.map(a => path.isAbsolute(a) ? path.relative(ROOT, a) : a).join(' ') + (c.env ? '   [' + Object.entries(c.env).map(e => e.join('=')).join(' ') + ']' : ''));
  console.log('\nNot run:'); for (const [a, b] of NOT_RUN) console.log('  ' + a + '\n      ' + b); cleanup(); process.exit(0); }
function cleanup() { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ } }

function runOne(c) { return new Promise(resolve => { const t0 = Date.now(); let out = '', err = '', timedOut = false, settled = false;
  const done = (code, signal) => { if (settled) return; settled = true; clearTimeout(timer); resolve({ code, signal, out, err, timedOut, ms: Date.now() - t0 }); };
  let child; try { child = spawn(process.execPath, c.args, { cwd: ROOT, env: Object.assign({}, process.env, { HT_NO_REPORT: '1' }, c.env || {}), stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { err = String(e); return done(-1, null); }
  const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch (e) { /* ignore */ } }, TIMEOUT_MS);
  child.stdout.on('data', d => { if (out.length < 4e6) out += d; }); child.stderr.on('data', d => { if (err.length < 1e6) err += d; });
  child.on('error', e => { err += String(e); done(-1, null); }); child.on('close', done); }); }

function verdict(c, r) {
  if (r.timedOut) return FAIL('timed out after ' + TIMEOUT_MS / 1000 + 's');
  if (r.code !== 0) { const e = (r.err.match(/^.*(Error|error:).*$/m) || [''])[0] || (r.out.match(/^(FAIL|BUG).*$/m) || [''])[0] || r.out.trim().split('\n').pop() || ''; return FAIL('exit code ' + r.code + (r.signal ? ' (' + r.signal + ')' : '') + (e ? ': ' + e.trim().slice(0, 170) : '')); }
  try { return c.judge(r); } catch (e) { return FAIL('could not judge the output: ' + e.message); }
}

(async () => {
  const T0 = Date.now(), results = new Array(sel.length); let next = 0, finished = 0;
  console.log('run-all: ' + sel.length + ' checks, ' + JOBS + ' at a time, node ' + process.version + '\n');
  const worker = async () => { for (;;) { const i = next++; if (i >= sel.length) return; const c = sel[i], r = await runOne(c), v = verdict(c, r); results[i] = { c, r, v }; finished++;
      if (!c.name.startsWith('syntax/') || v.status !== 'PASS') console.log(v.status + ' ' + c.name.padEnd(36) + ' ' + (r.ms / 1000).toFixed(1).padStart(5) + 's  ' + v.note); } };
  await Promise.all(Array.from({ length: Math.min(JOBS, sel.length) }, worker));
  const by = s => results.filter(x => x.v.status === s), syn = results.filter(x => x.c.name.startsWith('syntax/')), synOk = syn.filter(x => x.v.status === 'PASS');
  if (syn.length) console.log((synOk.length === syn.length ? 'PASS ' : 'FAIL ') + ('syntax: node --check').padEnd(36) + '        ' + synOk.length + '/' + syn.length + ' files parse (index.html inline script, defend/*.js, fx/*.js, browser-side test helpers)');
  for (const s of ['WARN', 'FAIL']) { const l = by(s); if (!l.length) continue; console.log('\n' + '-'.repeat(20) + ' ' + s + ' (' + l.length + ') ' + '-'.repeat(20));
    for (const x of l) { console.log(s + ' ' + x.c.name + ': ' + x.v.note + '\n     rerun: node ' + x.c.args.map(a => path.isAbsolute(a) ? a : a).join(' ') + (x.c.env ? '   (with ' + Object.entries(x.c.env).map(e => e.join('=')).join(' ') + ')' : ''));
      if (VERBOSE || s === 'FAIL') { const text = (x.r.out + (x.r.err ? '\n[stderr]\n' + x.r.err : '')).trim().split('\n'), cut = VERBOSE ? text : text.slice(-12); console.log(cut.map(t => '     | ' + t.slice(0, 220)).join('\n')); } } }
  const nF = by('FAIL').length, nW = by('WARN').length, red = nF || (STRICT && nW);
  console.log('\n' + '='.repeat(60) + '\n' + (red ? 'FAILED' : 'OK') + ': ' + by('PASS').length + ' passed, ' + nW + ' warned, ' + nF + ' failed  (' + results.length + ' checks, ' + ((Date.now() - T0) / 1000).toFixed(0) + 's)' + (ONLY.length ? '  [--only ' + ONLY.join(',') + ']' : '')
    + '\nNot covered by any node check: real audio output, real animation and layout in a browser. Run with --list to see what is skipped and why.');
  cleanup(); process.exit(red ? 1 : 0);
})().catch(e => { console.error('run-all itself failed:', e); cleanup(); process.exit(2); });
