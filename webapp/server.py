"""Local, single-game HTTP server for the Classic game-master dashboard."""

from __future__ import annotations

import argparse
import csv
import io
import json
import os
import re
import secrets
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from importer import parse_prepared

STATIC = Path(__file__).resolve().parent / "static"
FIELDS = ("entry_id", "artist", "title", "mode", "source_url", "youtube_url")
MAX_REQUEST = 16 * 1024 * 1024


class GameStore:
    def __init__(self, path: Path):
        self.path = path
        self.lock = threading.RLock()
        self.game = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None

    def save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, name = tempfile.mkstemp(prefix=".game-", dir=self.path.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as output:
                json.dump(self.game, output, ensure_ascii=False)
                output.flush()
                os.fsync(output.fileno())
            os.replace(name, self.path)
        finally:
            if os.path.exists(name):
                os.unlink(name)

    def create(self, data):
        entries = data.get("entries")
        teams = data.get("teams")
        duration = data.get("duration")
        if not isinstance(entries, list) or not all(isinstance(row, dict) for row in entries):
            raise ValueError("Import a valid prepared list first.")
        table = io.StringIO(newline="")
        writer = csv.DictWriter(table, fieldnames=FIELDS, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(entries)
        entries, errors = parse_prepared("prepared.csv", table.getvalue().encode("utf-8"))
        if errors:
            raise ValueError("The prepared list is invalid: " + "; ".join(errors))
        if not any(entry["mode"] == "classic" for entry in entries):
            raise ValueError("No Classic entries are available. Import another list or choose a different mode when supported.")
        if (not isinstance(teams, list) or len(teams) < 2 or
                any(not isinstance(team, dict) or not isinstance(team.get("name"), str)
                    or not team["name"].strip() or not isinstance(team.get("color"), str)
                    or not re.fullmatch(r"#[0-9a-fA-F]{6}", team["color"]) for team in teams)):
            raise ValueError("Create at least two named teams with a colour for each team.")
        if type(duration) is not int or duration not in (2, 4, 6):
            raise ValueError("Choose a Classic extract duration of 2, 4, or 6 seconds.")
        self.game = {"entries": entries, "teams": [{"name": team["name"].strip(), "color": team["color"], "score": 0} for team in teams],
                     "duration": duration, "used": [], "lengths": {}, "rounds": [],
                     "current": None, "candidate": None, "message": "", "status": "live"}
        self.save()

    def action(self, data):
        game = self.game
        if game is None:
            raise ValueError("Create a game first.")
        action = data.get("type")
        current = next((r for r in game["rounds"] if r["id"] == game["current"]), None)
        if action == "select":
            if game["candidate"] is not None:
                raise ValueError("The selected video is still being checked.")
            if current and not (current["revealed"] or current["discarded"]):
                raise ValueError("Reveal or discard the current round before selecting another.")
            choices = [e for e in game["entries"] if e["mode"] == "classic" and e["entry_id"] not in game["used"]
                       and (e["entry_id"] not in game["lengths"] or game["lengths"][e["entry_id"]] >= 60 + game["duration"])]
            if choices:
                game["candidate"] = secrets.choice(choices)
                game["message"] = "Checking the selected video; playback will not start automatically."
            else:
                game["message"] = "No eligible unused Classic songs remain. Change the extract duration or prepare another game."
        elif action == "duration":
            value = data.get("value")
            if type(value) is not int or value not in (2, 4, 6):
                raise ValueError("Choose a duration of 2, 4, or 6 seconds.")
            game["duration"] = value
            game["message"] = "The new duration applies to future rounds only."
        elif action == "resolve":
            candidate = game["candidate"]
            retry = candidate is None and current is not None and current["start"] is None and not current["discarded"]
            if retry:
                candidate = current["entry"]
            seconds = data.get("seconds")
            if candidate is None:
                raise ValueError("No video is awaiting a duration check.")
            if type(seconds) not in (int, float) or not 0 < seconds < 864000:
                raise ValueError("The video duration is unavailable. Retry or discard this song.")
            duration = current["duration"] if retry else game["duration"]
            game["lengths"][candidate["entry_id"]] = seconds
            game["candidate"] = None
            if seconds < 60 + duration:
                if retry:
                    game["rounds"].remove(current)
                    game["used"].remove(candidate["entry_id"])
                    game["current"] = game["rounds"][-1]["id"] if game["rounds"] else None
                game["message"] = "This video is too short for the current duration; it remains unused. Select another song or shorten the duration."
            else:
                last_start = int(seconds - 30 - duration)
                start = 30 + secrets.randbelow(last_start - 29)
                if retry:
                    current["start"] = start
                    current["error"] = ""
                else:
                    self._new_round(candidate, start, "")
                game["message"] = "Video ready. Play only when you choose."
        elif action == "media-error":
            message = data.get("message")
            if not isinstance(message, str) or not message.strip():
                raise ValueError("Provide a media failure explanation.")
            if game["candidate"] is not None:
                candidate = game["candidate"]
                game["candidate"] = None
                self._new_round(candidate, None, message.strip())
            elif current is not None and not current["discarded"]:
                current["error"] = message.strip()
            else:
                raise ValueError("No selected video is available to retry or discard.")
            game["message"] = "Video unavailable or interrupted. Retry manually, or discard it with a reason."
        elif action == "media-ready":
            if current is None or current["discarded"] or current["start"] is None:
                raise ValueError("No fixed extract is available to retry.")
            current["error"] = ""
            game["message"] = "Video ready. Play only when you choose."
        elif action == "discard":
            reason = data.get("reason")
            if current is None or current["discarded"]:
                raise ValueError("No current round can be discarded.")
            if not isinstance(reason, str) or not reason.strip():
                raise ValueError("Give a reason for discarding the song.")
            current["discarded"] = True
            current["reason"] = reason.strip()
            game["message"] = "Song discarded. Select another round when ready."
        elif action == "reveal":
            if current is None or current["discarded"]:
                raise ValueError("No current round can be revealed.")
            current["revealed"] = True
            game["message"] = "Answer revealed. Select the next round when ready."
        else:
            raise ValueError("Unknown action.")
        self.save()

    def _new_round(self, entry, start, error):
        game = self.game
        game["used"].append(entry["entry_id"])
        round_ = {"id": len(game["rounds"]) + 1, "entry": entry, "start": start,
                  "duration": game["duration"], "revealed": False, "discarded": False,
                  "reason": "", "error": error}
        game["rounds"].append(round_)
        game["current"] = round_["id"]


def make_handler(store):
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(STATIC), **kwargs)

        def json_response(self, result, status=200):
            body = json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if urlsplit(self.path).path == "/api/state":
                with store.lock:
                    self.json_response({"game": store.game})
            elif urlsplit(self.path).path.startswith("/api/"):
                self.json_response({"error": "Not found."}, 404)
            else:
                super().do_GET()

        def do_POST(self):
            url = urlsplit(self.path)
            if url.path not in ("/api/import", "/api/game", "/api/action"):
                self.json_response({"error": "Not found."}, 404)
                return
            origin = self.headers.get("Origin")
            if origin and origin not in (f"http://{self.headers.get('Host')}", f"https://{self.headers.get('Host')}"):
                self.json_response({"error": "Cross-origin requests are not allowed."}, 403)
                return
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if size <= 0 or size > MAX_REQUEST:
                    raise ValueError("Request is empty or too large (maximum 16 MB).")
                body = self.rfile.read(size)
                if url.path == "/api/import":
                    filename = parse_qs(url.query).get("filename", [""])[0]
                    entries, errors = parse_prepared(filename, body)
                    self.json_response({"entries": entries, "errors": errors})
                    return
                data = json.loads(body)
                if not isinstance(data, dict):
                    raise ValueError("Expected a JSON object.")
                with store.lock:
                    if url.path == "/api/game":
                        store.create(data)
                    else:
                        store.action(data)
                    self.json_response({"game": store.game})
            except (ValueError, UnicodeDecodeError, json.JSONDecodeError) as exc:
                with store.lock:
                    self.json_response({"game": store.game, "error": str(exc)}, 400)
    return Handler


def main():
    parser = argparse.ArgumentParser(description="Run the Blindtest Buddy Classic dashboard locally")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--data", type=Path, default=Path.home() / ".blindtest-buddy" / "game.json")
    args = parser.parse_args()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(GameStore(args.data)))
    print(f"Game-master dashboard: http://127.0.0.1:{server.server_port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
