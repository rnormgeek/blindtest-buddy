"""Local, single-game HTTP server for the game-master dashboard."""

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
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import Request, urlopen

from importer import parse_prepared

STATIC = Path(__file__).resolve().parent / "static"
FIELDS = ("entry_id", "artist", "title", "mode", "source_url", "youtube_url")
MAX_REQUEST = 16 * 1024 * 1024
MAX_SAFE_INTEGER = 2**53 - 1


def find_artwork(artist, title):
    """Find artwork for an exact artist and track match in the iTunes catalog."""
    query = urlencode({"term": f"{artist} {title}", "entity": "song", "limit": 50})
    request = Request(f"https://itunes.apple.com/search?{query}", headers={"User-Agent": "BlindtestBuddy/1.0"})
    try:
        with urlopen(request, timeout=4) as response:
            results = json.load(response).get("results", [])
        for result in results:
            if (result.get("artistName", "").strip().casefold() == artist.strip().casefold()
                    and result.get("trackName", "").strip().casefold() == title.strip().casefold()):
                artwork = result.get("artworkUrl100", "")
                url = urlsplit(artwork)
                if url.scheme == "https" and url.hostname and url.hostname.endswith(".mzstatic.com"):
                    return re.sub(r"/100x100(?=bb\.|\.)", "/600x600", artwork)
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    return None


class GameStore:
    def __init__(self, path: Path):
        self.path = path
        self.lock = threading.RLock()
        self.game = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
        if self.game is not None:
            self.game.setdefault("status", "live")
            self.game.setdefault("interruption", 0)
            self.game.setdefault("mode", "classic")
            for entry in self.game["entries"]:
                entry.setdefault("mode", "classic")
            if self.game["candidate"] is not None:
                self.game["candidate"].setdefault("mode", "classic")
            for team in self.game["teams"]:
                team.setdefault("score", 0)
            for round_ in self.game["rounds"]:
                round_["entry"].setdefault("mode", "classic")
                round_.setdefault("points", [0] * len(self.game["teams"]))
            if "available_modes" not in self.game or "upcoming_mode" not in self.game:
                self._refresh_selection()
                self.save()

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

    def public_state(self):
        game = self.game
        if game is None:
            return None
        current = next((r for r in game["rounds"] if r["id"] == game["current"]), None)
        round_ = None
        if current is not None:
            revealed = current["revealed"]
            round_ = {"mode": current["entry"]["mode"], "revealed": revealed}
            if revealed:
                round_.update(artist=current["entry"]["artist"], title=current["entry"]["title"])
        public = {"round": round_, "teams": [
            {"name": team["name"], "color": team["color"], "score": team["score"]}
            for team in game["teams"]
        ]}
        if game.get("status", "live") != "live":
            public["status"] = game["status"]
        if game.get("interruption", 0):
            public["interruption"] = game["interruption"]
        return public

    def create(self, data):
        if self.game is not None:
            raise ValueError("A game already exists and cannot be replaced.")
        entries = data.get("entries")
        teams = data.get("teams")
        duration = data.get("duration")
        mode = data.get("mode", "classic")
        if mode not in ("classic", "sample_detective", "mixed"):
            raise ValueError("Choose Classic, Sample Detective, or mixed mode.")
        if not isinstance(entries, list) or not all(isinstance(row, dict) for row in entries):
            raise ValueError("Import a valid prepared list first.")
        table = io.StringIO(newline="")
        writer = csv.DictWriter(table, fieldnames=FIELDS, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(entries)
        entries, errors = parse_prepared("prepared.csv", table.getvalue().encode("utf-8"))
        if errors:
            raise ValueError("The prepared list is invalid: " + "; ".join(errors))
        required = ("classic", "sample_detective") if mode == "mixed" else (mode,)
        labels = {"classic": "Classic", "sample_detective": "Sample Detective"}
        missing = [labels[name] for name in required if not any(entry["mode"] == name for entry in entries)]
        if missing:
            raise ValueError(f"No eligible {' or '.join(missing)} entries are available. Import another list or choose a different mode.")
        if (not isinstance(teams, list) or len(teams) < 2 or
                any(not isinstance(team, dict) or not isinstance(team.get("name"), str)
                    or not team["name"].strip() or not isinstance(team.get("color"), str)
                    or not re.fullmatch(r"#[0-9a-fA-F]{6}", team["color"]) for team in teams)):
            raise ValueError("Create at least two named teams with a colour for each team.")
        if mode == "sample_detective" and duration is None:
            duration = 2
        if type(duration) is not int or duration not in (2, 4, 6):
            raise ValueError("Choose a Classic extract duration of 2, 4, or 6 seconds.")
        self.game = {"entries": entries, "teams": [{"name": team["name"].strip(), "color": team["color"], "score": 0} for team in teams],
                     "mode": mode, "duration": duration, "used": [], "lengths": {}, "rounds": [],
                     "current": None, "candidate": None, "message": "", "status": "live", "interruption": 0}
        self._refresh_selection()
        self.save()

    def _eligible(self, entry, used):
        game = self.game
        entry_id = entry["entry_id"]
        return (entry_id not in used and
                (entry["mode"] != "classic" or entry_id not in game["lengths"]
                 or game["lengths"][entry_id] >= 60 + game["duration"]))

    def _choices(self, mode):
        used = set(self.game["used"])
        return [entry for entry in self.game["entries"]
                if entry["mode"] == mode and self._eligible(entry, used)]

    def _refresh_selection(self, advance=False):
        game = self.game
        modes = ("classic", "sample_detective") if game["mode"] == "mixed" else (game["mode"],)
        used = set(game["used"])
        found = set()
        for entry in game["entries"]:
            mode = entry["mode"]
            if mode in modes and mode not in found and self._eligible(entry, used):
                found.add(mode)
                if len(found) == len(modes):
                    break
        available = [mode for mode in modes if mode in found]
        game["available_modes"] = available
        if game["candidate"] is not None or not available:
            game["upcoming_mode"] = None
        elif not advance and game.get("upcoming_mode") in available:
            pass
        elif len(available) == 1:
            game["upcoming_mode"] = available[0]
        else:
            counts = {mode: 0 for mode in available}
            for round_ in game["rounds"]:
                counts[round_["entry"]["mode"]] += 1
            if counts[available[0]] == counts[available[1]]:
                game["upcoming_mode"] = secrets.choice(available)
            else:
                less, more = sorted(available, key=counts.get)
                game["upcoming_mode"] = secrets.choice((less, less, more))

    def action(self, data):
        game = self.game
        if game is None:
            raise ValueError("Create a game first.")
        action = data.get("type")
        status = game.get("status", "live")
        if action in ("pause-game", "abandon-game"):
            if status != "live":
                raise ValueError("Only a live game can be paused or abandoned.")
            game["status"] = "paused" if action == "pause-game" else "abandoned"
            game["interruption"] += 1
            self.save()
            return
        if action == "resume-game":
            if status not in ("paused", "abandoned"):
                raise ValueError("Only a paused or abandoned game can be reopened.")
            game["status"] = "live"
            self.save()
            return
        if action == "new-game":
            if status != "abandoned":
                raise ValueError("Abandon the game before starting a new one.")
            self.game = None
            self.path.unlink(missing_ok=True)
            return
        if status != "live":
            raise ValueError("Reopen the game before making changes.")
        if action in ("resolve", "media-error", "media-ready") and data.get("interruption") != game["interruption"]:
            raise ValueError("This playback event belongs to an interrupted game.")
        current = next((r for r in game["rounds"] if r["id"] == game["current"]), None)
        if action == "select":
            mode = game["upcoming_mode"]
            if data.get("expected_mode") != mode or data.get("expected_current") != game["current"]:
                raise ValueError("The game changed in another dashboard. Review the current round and upcoming mode before selecting.")
            if game["candidate"] is not None:
                raise ValueError("The selected video is still being checked.")
            if current and not (current["revealed"] or current["discarded"]):
                raise ValueError("Reveal or discard the current round before selecting another.")
            if mode is None:
                if game["mode"] == "sample_detective":
                    raise ValueError("No eligible unused Sample Detective songs remain. Prepare another game.")
                raise ValueError("No eligible unused songs remain. Change the Classic duration or prepare another game.")
            entry = secrets.choice(self._choices(mode))
            if mode == "classic":
                game["candidate"] = entry
                game["message"] = "Checking the selected video; playback will not start automatically."
                self._refresh_selection()
            else:
                self._new_round(entry, None, "")
                game["message"] = "Sample Detective round selected. Open the source page to play manually."
                self._refresh_selection(advance=True)
        elif action == "duration":
            if game["mode"] not in ("classic", "mixed"):
                raise ValueError("Extract duration is only available when Classic is included.")
            value = data.get("value")
            if type(value) is not int or value not in (2, 4, 6):
                raise ValueError("Choose a duration of 2, 4, or 6 seconds.")
            game["duration"] = value
            game["message"] = "The new duration applies to future rounds only."
            self._refresh_selection()
        elif action == "resolve":
            candidate = game["candidate"]
            retry = candidate is None and current is not None and current["start"] is None and not current["discarded"]
            if retry:
                candidate = current["entry"]
            seconds = data.get("seconds")
            if candidate is None or candidate["mode"] != "classic":
                raise ValueError("No Classic video is awaiting a duration check.")
            if type(seconds) not in (int, float) or not 0 < seconds < 864000:
                raise ValueError("The video duration is unavailable. Retry or discard this song.")
            duration = current["duration"] if retry else game["duration"]
            game["lengths"][candidate["entry_id"]] = seconds
            game["candidate"] = None
            if seconds < 60 + duration:
                if retry and current.get("scored", False):
                    current["discarded"] = True
                    current["reason"] = "Video too short for the extract duration."
                    game["message"] = "This scored round was discarded because the video is too short; its entry remains consumed."
                else:
                    if retry:
                        game["used"].remove(candidate["entry_id"])
                        game["rounds"].remove(current)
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
            self._refresh_selection()
        elif action == "media-error":
            message = data.get("message")
            if not isinstance(message, str) or not message.strip():
                raise ValueError("Provide a media failure explanation.")
            if game["candidate"] is not None and game["candidate"]["mode"] == "classic":
                candidate = game["candidate"]
                game["candidate"] = None
                self._new_round(candidate, None, message.strip())
            elif current is not None and current["entry"]["mode"] == "classic" and not current["discarded"]:
                current["error"] = message.strip()
            else:
                raise ValueError("No selected video is available to retry or discard.")
            game["message"] = "Video unavailable or interrupted. Retry manually, or discard it with a reason."
            self._refresh_selection()
        elif action == "media-ready":
            if current is None or current["entry"]["mode"] != "classic" or current["discarded"] or current["start"] is None:
                raise ValueError("No fixed Classic extract is available to retry.")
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
        elif action == "score":
            round_id = data.get("round_id")
            team_index = data.get("team_index")
            delta = data.get("delta")
            if type(round_id) is not int:
                raise ValueError("Choose a valid round.")
            round_ = next((r for r in game["rounds"] if r["id"] == round_id), None)
            if round_ is None:
                raise ValueError("Choose a valid round.")
            if type(team_index) is not int or not 0 <= team_index < len(game["teams"]):
                raise ValueError("Choose a valid team.")
            if type(delta) is not int or abs(delta) > MAX_SAFE_INTEGER:
                raise ValueError("Score adjustment must be a safe signed integer.")
            points = round_["points"][team_index] + delta
            total = game["teams"][team_index]["score"] + delta
            if abs(points) > MAX_SAFE_INTEGER or abs(total) > MAX_SAFE_INTEGER:
                raise ValueError("The resulting score is outside the safe integer range.")
            round_["points"][team_index] = points
            round_["scored"] = True
            game["teams"][team_index]["score"] = total
        else:
            raise ValueError("Unknown action.")
        self.save()

    def _new_round(self, entry, start, error):
        game = self.game
        game["used"].append(entry["entry_id"])
        round_ = {"id": max((r["id"] for r in game["rounds"]), default=0) + 1, "entry": entry, "start": start,
                  "duration": game["duration"], "revealed": False, "discarded": False,
                  "reason": "", "error": error, "points": [0] * len(game["teams"])}
        game["rounds"].append(round_)
        game["current"] = round_["id"]


def make_handler(store):
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(STATIC), **kwargs)

        def end_headers(self):
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def json_response(self, result, status=200):
            body = json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if urlsplit(self.path).path == "/api/state":
                with store.lock:
                    self.json_response({"game": store.game})
            elif urlsplit(self.path).path == "/api/public":
                with store.lock:
                    self.json_response({"game": store.public_state()})
            elif urlsplit(self.path).path == "/api/artwork":
                with store.lock:
                    game = store.public_state()
                    round_ = game["round"] if game else None
                    if not round_ or not round_["revealed"]:
                        self.json_response({"artwork_url": None})
                        return
                    artist, title = round_["artist"], round_["title"]
                self.json_response({"artist": artist, "title": title, "artwork_url": find_artwork(artist, title)})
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
    parser = argparse.ArgumentParser(description="Run the Blindtest Buddy dashboard locally")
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
