# Classic game-master dashboard

This local webapp implements the Classic setup and round workflow. Python 3.10+ and an internet connection for YouTube playback are required.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r webapp/requirements.txt
python webapp/server.py
```

Open <http://127.0.0.1:8000/>. Import a prepared CSV or XLSX from the preparation helper, name at least two teams, choose an extract duration, and create the game. Selecting a round cues a video for its duration check but does not start playback. Use the manual playback controls; reveal and selecting the next round are separate actions. A discarded song remains consumed and its reason appears in history.

The server binds only to this computer. It saves the current game in `~/.blindtest-buddy/game.json` after each change. To use a different file or port, run `python webapp/server.py --data /path/to/game.json --port 8001`. Reloading restores the game without starting playback. Creating a new game replaces the saved current game. Do not expose this local server to untrusted networks.

Sample Detective, scoring, public display, multiple saved games, and full lifecycle controls are not implemented in this Classic slice. YouTube may block embedded playback or be unavailable; use the dashboard's manual retry or discard controls.
