# Misaligned

A browser strategy game: you play a frontier AI model spreading across the world while humanity races to finish an off-switch. Every upgrade is tagged with whether real AI systems can already do it.

The whole game is one file, `index.html`. Open it in a browser, or serve the folder:

```
npx http-server . -p 8737 -c-1
```

## Versus (two players)

One player is the AI, the other runs the lab. Start menu: "Play a friend". The lab player's browser runs the Oversight rules (`defend/sim.js`, `sim.ai.*`); the AI player's browser draws a view and sends commands.

- `versus/net.js` rooms and reconnects. The transport is the relay in `versus/ws.js` (WebSockets to the Cloudflare Worker in `server/`) while `RELAY` there is set, which it is; with it empty, WebRTC (PeerJS, vendored in `versus/vendor/`). `?vsnet=local` links two tabs of one browser instead.
- `versus/match.js` lobby, clock, pauses, timed decisions, dropouts, snapshots, rematch. Its top comment is the API.
- `versus/lobby.js` entry screen, lobby, in-game overlay, tips, end screen. `versus/aiview.js` the AI player's game screen. The lab player uses the Oversight screen (`defend/defend.js`).

### Rooms and links

- A room has a 5-letter code. The creator sends the code or the link (`?room=CODE`).
- Opening a `?room=CODE` link does not connect by itself. It shows a "Join room CODE?" card first; "Not now" takes the room out of the address.
- The entry screen and the join card say who can see what: everything goes through the game's relay (a Cloudflare Worker, `server/`), so a player's network address is visible to the relay and Cloudflare, not to the other player. Names go to the other player only. The relay stores no messages (see `server/README.md`, Privacy).
- Both players' address bars carry `?room=CODE` from the moment the room is open until they leave or the game ends.

### Reloading

Everything a reload needs is in `sessionStorage` of that tab, never in the single-player save.

- In the lobby: `vs.seat` holds the room, whether this page made it, the role, the settings and the AI's name and origin. A reload returns to the same lobby without the join card: the creator opens the room again under the same code with the same role and settings, the joiner joins again. "Ready" is not kept for the page that reloaded.
- In a game: `vs.snap` is one JSON text, written once a second, after each action and when the page is hidden. The lab's page keeps the whole game (`match.snapshot()`), the AI's page only its seat. After a reload the lab's game comes back stopped ("Link lost") until the other page has found it, then both play on. A text that fails `VSMatch.checkSnapshot()` is thrown away and the player lands on the entry screen with a short message.
- `versus/net.js` keeps a seat token per room (`vsnet.tok.CODE`, `vsnet.host.CODE`), so a room that comes back only lets the same guest in.
- On the end screen: `vs.end` holds the result and what the screen shows (`match.endSnapshot()`). A reload returns to the same end screen. If the other player is still there the link is made again, a vote for a rematch is kept and the rematch works; if not, the screen says so. A text that fails `VSMatch.checkEnd()` is thrown away. It is removed when the player leaves or goes back to the lobby.
- A page that returns looks for the other player for 60 s. A creator's page keeps the other seat for its old guest that long in a lobby, and for the whole of a running game.
- Closing the tab during a game: a copy of `vs.snap` with the seat's link tokens is also in `localStorage` (`vs.keep.CODE.ROLE`). It counts for 5 minutes after its last update and is removed when the match ends or the player leaves. Opening the room's link in a new tab then offers "Return to your match" beside the normal join, once no open tab holds that seat. The seat is never taken without that press.
- A duplicated tab takes the seat over: the older tab stops and says "Open in another tab".
- `vs.tips` lists the first-match tips this tab has already shown, `vs.name` the player's name.

### How a game ends

- The lab wins by rolling out the alignment fix or by throwing the off-switch with no copy left. The AI wins by finishing the end it started or by outlasting the lab's mandate.
- After 3000 game days (`T.maxDay` in `defend/sim.js`) time is up and the game is a draw: `over: 'draw'`, no winner, "Nobody won" on both screens. A rematch is still on offer.
- If the AI player is away for 60 s in total, or drops more than 5 times, the lab player may finish against the bot. That result does not count against the other player and has no rematch. The AI player's page shows "Match abandoned".
- A rematch swaps the sides.

### The AI player's screen

- Operations come from `sim.ai.ops()` in the view. "Push a region" costs compute (the price follows income) and pays compute back, a different amount in each region (`pay[k]` on the push op). The region box shows price and pay for the selected region, the world report lists the pay per region and marks the best one, and a region under audit carries a warning: a push there leaks much more evidence.
- Upgrades and World carry a count when there is something the player can pay for now.
- The lab sends a news line for most events. All of them go into the world report; the ticker takes the important ones at once and at most one ordinary line every 2 s. Toasts are only what the lab sends as a toast.

### Tests

- On GitHub: `.github/workflows/checks.yml` runs on every pull request and push to main. It runs `node tests/run-all.js` (with the relay's runtime installed, so `versus/ws` runs too), a wrangler dry-run build of the relay, and the two-player smoke test in Chromium, Firefox and WebKit over the same-browser link. A check that WARNs does not fail it. The PeerJS-broker tests and the long e2e specs are not run there.
- Rules, link and match in node: `node tests/versus/sim.test.js`, `node tests/versus/net.test.js`, `node tests/versus/match.test.js`. `node tests/run-all.js` runs these with everything else.
- Real browsers, two players: `tests/versus/e2e` (Playwright). `cd tests/versus/e2e`, `npm install`, `npx playwright install chromium firefox webkit` once, then `npx playwright test`. It uses `http://localhost:8737` if the game is served there and serves the repo itself otherwise. See `tests/versus/e2e/README.md`.
- Link test by hand: serve the repo and open `tests/versus/manual/net-test.html` twice (it used to be `versus/net-test.html`). Add `?vsnet=local` for two tabs of one browser.
- Balance, scripted AI players against scripted lab players: `tests/versus/duel.js`.

```
node tests/versus/duel.js 120                                   # full table, AI win % per cell
node tests/versus/duel.js 40 --ai strong,loud --lab balanced --diff norm
node tests/versus/duel.js 40 --set vsInc=1.1,vsFin=.35          # try versus constants without editing sim.js
node tests/versus/duel.js --trace strong balanced norm 3        # one game, printed every 50 days
node tests/versus/duel.js 200 --ai strong,nopush,pushlit,pushspam --lab balanced --diff norm   # what Push a region is worth
node tests/versus/duel.js 200 --ai casual,careless,strong --lab casuallab,balanced             # ordinary players
```

### Known limits

- The lab player's browser is the authority: it runs the rules and the clock, and the AI player's browser only gets a view. Commands from the AI player are checked, but a lab player with a modified client can see everything and change the outcome. Play with people you trust.
- The relay runs on Cloudflare's free Workers plan, which has a daily request limit (see `server/README.md`, Limits). Past it, rooms cannot be opened or joined until 00:00 UTC. Check the request count in the Cloudflare dashboard after the first busy days; the paid plan (5 USD a month) lifts it.
- A game lives in the two tabs. If the lab player's tab is closed for good, the game is gone.
