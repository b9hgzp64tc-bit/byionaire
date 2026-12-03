# CLAUDE.md – Who Wants To Be A BYIONAIRE

A live, multiplayer Christmas quiz for a work party. The **host screen** looks like *Who Wants To Be A Millionaire* and goes on the big screen. **Players** join on their phones by scanning a QR code or typing a PIN, like Kahoot. Points depend on how quickly someone gives the right answer. Questions are grouped into **rounds** (5 × 6), each opened by a title screen.

## Stack
- **Node.js 18+**, **Express** (static files plus the QR route), **Socket.IO 4** (all real-time game traffic), **qrcode** (QR codes generated on the server as PNGs).
- The frontend is plain HTML, CSS and JS with **no build step and no framework**. Keep it that way.
- Fonts are bundled in `public/fonts` (Cinzel for display, Montserrat for body; SIL OFL) with `@font-face` in style.css – **no external requests**, so the game runs on an offline network. Don't add CDN links. Sound effects and the host's tension music (`Sfx.startBed/intensify/stopBed`, an original piece – never add the real Millionaire music) are made with WebAudio, so there are no audio files.
- **All state is held in memory** (`games` Map in `server.js`). There is no database. Restarting the server wipes any game in progress.

## Commands
```bash
npm install
npm start          # http://localhost:3000  (host: /host)
npm run party      # macOS: same, wrapped in `caffeinate` so the laptop doesn't sleep
npm test           # spawns server on :3999 + host + 12 bot players, plays every question end to end (~30s)
```
Run `npm test` after any change to `server.js` or `questions.json`.

## Layout
```
server.js            game engine + HTTP + sockets (single file, ~400 lines)
questions.json       the 30 questions in 5 rounds (validated at startup – server refuses to boot if invalid)
public/index.html    player (phone) page        → player.js
public/host.html     host (big screen) page     → host.js
public/shared.js     esc(), logoHTML(), audienceHTML() (vote bar chart), Sky (snow/confetti canvas), Sfx (WebAudio sounds), LETTERS, ordinal(), fmt()
public/style.css     all styling for both pages (body.host / body.player)
test/simulate.js     end-to-end bot test
render.yaml          Render.com blueprint (deploys from the GitHub repo)
public/fonts/        bundled woff2 fonts + OFL licences
settings.example.json  copy to settings.json (gitignored) to set HOST_PASSWORD / WIFI_* without env vars
README.md            setup, MacBook Wi-Fi setup, GitHub + Render deploy steps, running the night
```

## Game flow (server is the source of truth)
`lobby → round → reading → answering → reveal → leaderboard → [round →] reading … → final`

- `round`: title card ("Round 2 of 5 – Around the World") shown before the first question of each round for `ROUND_SECONDS`, then moves on by itself. The host can skip it with next.

- `reading`: the question is shown and the answers are hidden for `READ_SECONDS`, after which it moves on by itself.
- `answering`: the clock runs for the question's `time`. The reveal happens when the timer ends, when every **connected** player has answered (after a 600ms pause), or when the host presses next ("Stop the clock").
- **Auto mode** (`g.auto`, starts from `AUTO_ADVANCE`): `reveal` and `leaderboard` get timers (`REVEAL_SECONDS`, `BOARD_SECONDS`) that call `next(g)`, so the host doesn't have to click. Starting the game from the lobby is always manual. Turning auto off cancels the current countdown.
- `reveal`: **scores are only applied at this point**, so nothing on a phone gives the answer away early. Don't move score updates into `player:answer`.
- `host:next` moves the game on: lobby→question, round→reading, reading→answering, answering→reveal, reveal→leaderboard, leaderboard→next question, or →final after the last question.
- Each transition calls `broadcast(g)`. That sends `hostView` to the host and a personal `playerView` to each player. Clients redraw everything from these snapshots, which is also how reconnecting works. **Put new state into the view functions rather than adding one-off events.**

## Socket events
| From | Event | Notes |
|---|---|---|
| host | `host:create {password}` | checks `HOST_PASSWORD` → `{pin, hostToken}` |
| host | `host:resume {pin, hostToken}` | the host page saves this in localStorage `byi:host` |
| host | `host:next`, `host:end`, `host:kick(playerId)`, `host:auto(bool)` | `host:auto` switches auto mode for this game (`auto` in hostView) |
| player | `player:join {pin, name}` | names are cleaned, max 16 chars, no duplicates regardless of case |
| player | `player:resume {pin, playerId}` | the phone saves this in localStorage `byi:player` |
| player | `player:answer(0-3)`, `player:fifty`, `player:audience` | one answer per question; 50:50 and Ask the Audience can each be used once per game |
| server | `host:state`, `player:state`, `host:answered {count}`, `player:kicked` | |

Every client→server event takes an ack callback that returns `{ok, error?}`. Wrap callbacks with `safeCb`.

## Lifelines (once per player per game, only while the clock runs and before answering)
- **50:50** removes two wrong answers on that player's phone only (`g.hidden`).
- **Ask the Audience** shows that player a bar chart of how everyone else has voted on this question *so far* (`g.audience`, snapshot taken when used; cleared each question). It is refused, and not used up, while nobody has voted yet.
- Separately, after every reveal the host screen shows "How the room voted" as a bar chart built from `distribution`.

## Scoring (constants at top of server.js)
- Correct answer: `1000 − 500 × (ms / limit)`, so an instant answer scores 1000 and one on the buzzer scores 500. Doubled when `double: true`.
- Streak bonus: `+100 × (streak − 1)`, capped at +500.
- A wrong answer or no answer scores 0 and resets the streak.
- Players with the same score share a rank. Ties are ordered by who joined first.

## questions.json format
```json
{ "round": "Christmas Warm-Up", "category": "Christmas Films", "question": "…?", "answers": ["A","B","C","D"], "correct": 1, "time": 20, "double": false }
```
- `round` is the round name. Questions in the same round must be next to each other (validated). Shuffling happens **within** a round only, and answers are shuffled per question.
- There must be exactly 4 answers. `correct` counts from **0** (A=0 … D=3).
- `time` and `double` are optional. Keep the `double` final question last, because shuffling keeps double questions at the end.
- When adding questions, **check facts carefully** and keep the mix of roughly half Christmas, half general knowledge. Avoid questions whose answers change over time.

## Environment variables
`PORT` (3000), `HOST_PASSWORD` (`byionaire`, **must be changed in production**), `ANSWER_SECONDS` (20), `READ_SECONDS` (4), `ROUND_SECONDS` (5), `SHUFFLE_QUESTIONS` (on), `AUTO_ADVANCE` (on), `REVEAL_SECONDS` (7), `BOARD_SECONDS` (8), `SHUFFLE_ANSWERS` (on; A–D positions are reshuffled each game and `correct` is remapped – so `correct` in questions.json is only the position in the file), `PUBLIC_URL` (auto from request headers; set it if the QR code shows the wrong host), `MAX_PLAYERS` (300), `WIFI_NAME` / `WIFI_PASSWORD` (optional – when set, the lobby shows a two-step join: Wi-Fi QR at `/qr/wifi.png`, then the game QR). All can also come from `settings.json`; real env vars win.

## Conventions & gotchas
- **Escape all user text** (player names) with `esc()` before it goes into `innerHTML`. Names are also stripped of `<>` and control characters on the server.
- **Phone look** (body.player): studio-style backdrop (inline SVG `.p-stage` in index.html), purple logo ring (`logoHTML('… purple')`), purple question bar `.p-q`, violet rounded 2×2 answers `.ans` built by `answersHTML()` in player.js (states `.selected` orange, `.correct` green, `.wrong` red, `.dim`, `.gone`). Inspired by the Millionaire layout, but no real logos or set images.
- **Host** answer boxes are hexagons made by stacking `clip-path: var(--hex)` on `.hexbox > .in`. The outer layer is the silver border and the inner layer is the fill. States are `.selected` (orange, locked in), `.correct` (green, plus `.flash`), `.dim` and `.gone` (removed by 50:50). `.hexline` draws the Millionaire-style horizontal rule behind each box.
- The host redraws a question screen only when `state:qIndex` changes. Within a question it updates the existing DOM so the CSS animations aren't restarted.
- The player redraws only when `state:qIndex:answered:hidden:audience` changes.
- Countdown timers on both clients run from `remainingMs` in the snapshot plus `performance.now()`. They don't use wall-clock time, so differences between phone clocks don't matter.
- The server re-sends the same snapshot when players join or rejoin, so clients (and the test bots) must treat snapshots idempotently, keyed on `state:qIndex`.
- **Primary plan: the MacBook hosts.** It runs the server and shares its own Wi-Fi network (macOS Internet Sharing, subnet usually 192.168.2.x on `bridge100`). If the host page is opened as `localhost`, `baseUrlFrom()` swaps in the LAN address (prefers `bridge*`, then `en*`), so the QR code works for phones.
- Hosting needs WebSockets and a server that stays running (Render, Railway or a VPS). **Static hosts like Netlify, Vercel and GitHub Pages won't work.** Run a single instance only, because state is in memory and isn't shared between instances. The fallback plan is to keep the code on GitHub and deploy with Render from the repo (`render.yaml`, auto-deploy on push) – don't push during the party, as a redeploy wipes the game.
- Don't use `alert()` on phones. The host page uses `confirm()` only for End game and for removing a player.
- Keep copyrighted characters, logos and music out of the theme. The look is *inspired by* the Millionaire format but the branding (BYIONAIRE) is our own.

## Ideas not built yet
Uploading a team logo, per-question images, exporting results to CSV, and keeping state in Redis so it survives restarts.
