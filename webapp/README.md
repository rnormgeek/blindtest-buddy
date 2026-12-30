# Game-master dashboard

This local webapp supports Classic and Sample Detective games. Python 3.10+ is required; Classic playback needs an internet connection for YouTube.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r webapp/requirements.txt
python webapp/server.py
```

Open <http://127.0.0.1:8000/>. Import a prepared CSV or XLSX from the preparation helper, name at least two teams, choose a mode, and create the game. For Classic, choose an extract duration; selecting a round cues a video for its duration check but does not start playback. Use the manual playback controls.

For Sample Detective, selecting a round opens the song's WhoSampled page in a separate tab or window. Handle playback and progression on that site. If the browser blocks the opening or you need the page again, use the game-master-only Open WhoSampled link. The site and playback may not be available.

Reveal and selecting the next round are separate actions. Mixed games require entries for both modes and show the next mode to the game master. If a mode runs out, play continues with the other. When no eligible unused songs remain, selection stops but the game, scores and history remain available. Shortening the Classic duration can make unused videos eligible again; the current extract does not change. A discarded song remains consumed and its reason appears in history. Score each team with +1, −1, or a signed whole-number adjustment; select a past round to correct its score. The leaderboard and round history update after every adjustment. Open the optional public display from the dashboard to show the leaderboard and revealed answer without exposing hidden songs or references.

Pause a game or confirm abandonment from the dashboard; both preserve the game for reopening. While interrupted, the dashboard and public display retain their state, and no game changes can be made until reopening. Classic playback stops and the next manual play starts the fixed extract from the beginning. For Sample Detective, reopen the WhoSampled page yourself using the GM-only link; external playback is not restored or controlled by the app.

The public display refreshes from the local server and reconnects automatically if the connection is interrupted. After an answer is revealed, it looks up matching album art in the iTunes catalog using the artist and title. Artwork requires internet access and may be unavailable or differ from the recording played. The public view excludes hidden answers and game controls, but is not a security boundary: anyone who can reach the server can open the game-master dashboard and its API.

The server binds only to this computer. It saves the current game in `~/.blindtest-buddy/game.json` after each change. Reloading restores the game without starting playback. To start a separate game while retaining the current one, run `python webapp/server.py --data /path/to/another-game.json --port 8001`. An existing game cannot be replaced through the dashboard or API. Do not expose this local server to untrusted networks.

Completed-game controls are not implemented. YouTube may block embedded playback or be unavailable; use the dashboard's manual retry or discard controls.
