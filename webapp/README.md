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

Reveal and selecting the next round are separate actions. A discarded song remains consumed and its reason appears in history. Score each team with +1, −1, or a signed whole-number adjustment; select a past round to correct its score. The leaderboard and round history update after every adjustment. Open the optional public display from the dashboard to show the leaderboard and revealed answer without exposing hidden songs or references.

The server binds only to this computer. It saves the current game in `~/.blindtest-buddy/game.json` after each change. To use a different file or port, run `python webapp/server.py --data /path/to/game.json --port 8001`. Reloading restores the game without starting playback. Creating a new game replaces the saved current game. Do not expose this local server to untrusted networks.

Mixed-mode games, multiple saved games, and full lifecycle controls are not implemented. YouTube may block embedded playback or be unavailable; use the dashboard's manual retry or discard controls.
