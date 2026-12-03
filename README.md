# Who Wants To Be A BYIONAIRE 🎄

A live Christmas quiz for the work party. The host screen goes on the big screen, and everyone plays on their phones by scanning the QR code or typing the game PIN. There are 5 rounds of 6 questions. Faster correct answers score more points, and the last question is worth double.

## Try it on your computer

You need [Node.js](https://nodejs.org) 18 or newer.

```bash
npm install
npm start
```

- Host screen: http://localhost:3000/host (password `byionaire`)
- Players: http://localhost:3000. Phones on the same Wi-Fi can join at `http://<your-computer's-IP>:3000`.

Run `npm test` to play a full game with 12 bot players. Do this after any change to the questions.

## Run it from the MacBook with its own Wi-Fi

In this setup the MacBook runs the game and broadcasts the Wi-Fi network that everyone joins. The game works with no internet at all, because the fonts and everything else are inside the project.

### Do this at home first (it needs internet once)

1. Install [Node.js](https://nodejs.org) (the LTS version).
2. Open **Terminal** and go to the Quiz folder:
   ```bash
   cd ~/Desktop/Quiz
   npm install
   ```
3. Copy `settings.example.json` to a new file called `settings.json` and fill it in:
   ```json
   { "HOST_PASSWORD": "something-only-you-know", "WIFI_NAME": "BYIONAIRE", "WIFI_PASSWORD": "jinglebells", "PORT": 3000 }
   ```
   `WIFI_NAME` and `WIFI_PASSWORD` must match the network you set up in the next step. The lobby turns them into a QR code that phones can scan to join the Wi-Fi.

### Turn the MacBook into a Wi-Fi network

1. Open **System Settings → General → Sharing**, then click the **ⓘ** next to **Internet Sharing**.
2. **Share your connection from:** pick a connection that isn't Wi-Fi. Any of these works:
   - **Ethernet / USB LAN adapter**, if the venue has a network cable.
   - **iPhone USB**: plug your iPhone in with a cable and turn on Personal Hotspot. Players' phones also get real internet this way, which stops "No internet" warnings.
   - **Thunderbolt Bridge** with nothing plugged in. Some people use this to make an offline network, but it doesn't work on every macOS version, so test it at home.
3. **To devices using:** turn on **Wi-Fi**. Click **Wi-Fi Options…** and set the network name and password from `settings.json`, with security set to WPA2/WPA3 Personal.
4. Turn **Internet Sharing** on. The Wi-Fi icon changes to show it's sharing.

macOS hides Internet Sharing's settings until you pick a connection to share from. If there's nothing to choose, plug in the iPhone or a USB network adapter first.

### Start the game

```bash
cd ~/Desktop/Quiz
npm run party
```

`npm run party` starts the game and stops the Mac going to sleep until you press Ctrl+C. Terminal shows the address phones will use. It should start with `192.168.2.` when Internet Sharing is on.

- If macOS asks **"Do you want the application node to accept incoming network connections?"**, click **Allow**. If you clicked Deny by mistake, change it in System Settings → Network → Firewall → Options.
- Open **http://localhost:3000/host** on the Mac and put it on the big screen. The QR code automatically uses the Mac's network address.
- Keep the charger plugged in, and put the MacBook somewhere central so phones at the back of the room still get a good signal.

### Rehearse

Before the 16th, try it at home with 3–5 phones, including at least one Android and one iPhone. Scan both QR codes, play a few questions, and walk to the far end of the room to check the signal.

## Put it online instead (GitHub + Render)

GitHub Pages can't run the game, because it only serves static files and the game needs a server running all the time. Instead, keep the code on GitHub and let **Render** run it. Render updates the game automatically whenever you push to GitHub.

1. **Create a GitHub repo** (it can be private) and push this folder to it:
   ```bash
   git init
   git add .
   git commit -m "BYIONAIRE quiz"
   git branch -M main
   git remote add origin https://github.com/<you>/byionaire.git
   git push -u origin main
   ```
2. Sign in to [render.com](https://render.com) with your GitHub account.
3. Click **New → Blueprint** and pick the repo. Render reads `render.yaml`.
4. When it asks for **HOST_PASSWORD**, type a password only you know.
5. Click **Apply**. After a couple of minutes you'll get a link like `https://byionaire.onrender.com`. The host screen is at `/host` on that link.

**Free plan:** the server goes to sleep after about 15 minutes with no one using it, and takes up to a minute to wake up. On the night, open the host page 5–10 minutes before you start. If you'd rather avoid this, change `plan: free` to `plan: starter` in `render.yaml` (a few dollars a month, and you can cancel after the party).

**Keep it to one instance.** The game lives in the server's memory, so restarting or redeploying during the party ends the game in progress. Don't push changes while people are playing.

## On the night

1. Put the host page on the big screen and press **Full screen**.
2. Enter the host password. The lobby then shows the QR code and the PIN.
3. When everyone has joined, press **Start the game**. You can also press Space, Enter or → for **Next** at any point.
4. Each round opens with a title screen. Questions appear first, and the answers follow 4 seconds later. The clock stops early once everyone has answered, or you can press **Stop the clock**.
5. **Auto** is on by default: after each reveal the game shows the answer for 7 seconds, then the leaderboard for 8 seconds, then carries on by itself (the Next button counts down). Press **Auto** or the A key to switch it off and click through yourself; Next always skips ahead. Tension music plays on the big screen while the clock runs (**Sound on/off** or M to mute).
6. Each player has two lifelines to use once per game, from buttons on their phone: **50:50** removes two wrong answers, and **👥 Ask** (Ask the Audience) shows how everyone else has voted on that question so far. After each reveal, the big screen shows a bar chart of how the room voted.
7. With Auto off, after each answer is revealed, press Next to show the leaderboard, then Next again for the next question.
8. **End game** jumps straight to the final results.

If a phone or the host laptop refreshes or loses connection, it rejoins the game by itself.

## Changing the questions

Edit `questions.json`. Each question looks like this:

```json
{ "round": "Christmas Warm-Up", "category": "Christmas Films", "question": "…?", "answers": ["A","B","C","D"], "correct": 1 }
```

- `correct` counts from 0, so A is 0, B is 1, C is 2 and D is 3.
- Questions in the same round must sit next to each other.
- Optional fields: `"time": 25` (seconds to answer) and `"double": true` (only allowed on the last question).
- The server won't start if a question has a mistake, and it tells you which question is wrong.

## Settings (environment variables)

| Name | Default | What it does |
|---|---|---|
| `HOST_PASSWORD` | `byionaire` | Password for the host screen. **Change it online.** |
| `ANSWER_SECONDS` | 20 | Default time to answer |
| `READ_SECONDS` | 4 | How long the question shows before the answers appear |
| `ROUND_SECONDS` | 5 | How long the "Round X" title screen shows |
| `SHUFFLE_QUESTIONS` | on | Shuffle the questions within each round (rounds stay in order, the double question stays last). Set to `false` to turn off |
| `AUTO_ADVANCE` | on | Start each game in Auto mode (the host can switch it on/off during the game) |
| `REVEAL_SECONDS` | 7 | Auto mode: how long the answer shows before the leaderboard |
| `BOARD_SECONDS` | 8 | Auto mode: how long the leaderboard shows before the next question |
| `SHUFFLE_ANSWERS` | on | Shuffle the A–D positions of each question's answers every game. Set to `false` to turn off |
| `PUBLIC_URL` | automatic | Set this if the QR code points at the wrong address |
| `MAX_PLAYERS` | 300 | Maximum number of players |
| `WIFI_NAME` | – | Wi-Fi network shown in the lobby as a QR code (laptop Wi-Fi setup) |
| `WIFI_PASSWORD` | – | Password for that Wi-Fi network |

Any of these can also go in `settings.json` (see `settings.example.json`). Real environment variables take priority. `settings.json` is listed in `.gitignore`, so your passwords stay off GitHub.
