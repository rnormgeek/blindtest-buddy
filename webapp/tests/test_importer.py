import csv
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen

from openpyxl import Workbook


ROOT = Path(__file__).resolve().parents[2]
HEADER = ["entry_id", "artist", "title", "mode", "source_url", "youtube_url"]
VIDEO = "https://www.youtube.com/watch?v=abcdefghijk"
SHORT = "https://youtu.be/abcdefghijk?t=12"
SONG = "https://www.whosampled.com/Daft-Punk/Harder-Better-Faster-Stronger/"


def table(rows, kind):
    if kind == "csv":
        stream = io.StringIO(newline="")
        csv.writer(stream).writerows(rows)
        return stream.getvalue().encode("utf-8-sig")
    workbook = Workbook()
    for row in rows:
        workbook.active.append(row)
    stream = io.BytesIO()
    workbook.save(stream)
    workbook.close()
    return stream.getvalue()


class PreparedImportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.server = subprocess.Popen(
            [sys.executable, str(ROOT / "webapp/server.py"), "--port", "0",
             "--data", str(Path(cls.temp.name) / "game.json")],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
        )
        line = cls.server.stdout.readline()
        if not line.startswith("Game-master dashboard: "):
            cls.server.terminate()
            cls.server.wait()
            cls.temp.cleanup()
            raise RuntimeError("Webapp server failed to start: " + line)
        cls.base = line.strip().split()[-1]

    @classmethod
    def tearDownClass(cls):
        cls.server.terminate()
        cls.server.wait(timeout=5)
        cls.server.stdout.close()
        cls.temp.cleanup()

    def import_file(self, filename, content):
        request = Request(self.base + "/api/import?filename=" + quote(filename), data=content, method="POST")
        with urlopen(request, timeout=5) as response:
            return json.load(response)

    def test_csv_and_excel_preserve_independent_rows_and_references(self):
        rows = [HEADER, ["1", "Artist", "Song", "classic", SHORT, VIDEO],
                ["2", "Artist", "Song", "classic", SHORT, VIDEO],
                ["3", "Artist", "Song", "sample_detective", SONG, ""]]
        expected = [dict(zip(HEADER, row)) for row in rows[1:]]
        for kind in ("csv", "xlsx"):
            with self.subTest(kind=kind):
                result = self.import_file("prepared." + kind, table(rows, kind))
                self.assertEqual(result, {"entries": expected, "errors": []})

    def test_all_errors_are_located_and_no_entries_are_accepted(self):
        rows = [HEADER, ["1", "Good", "Song", "classic", SHORT, VIDEO],
                ["1", "", "Song", "classic", SONG, VIDEO],
                ["3", "Artist", "", "sample_detective", SONG, VIDEO],
                ["4", "Artist", "Song", "unknown", SHORT, VIDEO],
                ["5", "Artist", "Song", "classic", SHORT, "https://youtu.be/ABCDEFGHIJ_"]]
        for kind in ("csv", "xlsx"):
            with self.subTest(kind=kind):
                result = self.import_file("prepared." + kind, table(rows, kind))
                self.assertEqual(result["entries"], [])
                errors = "\n".join(result["errors"]).lower()
                for location in ("row 3, entry_id", "row 3, artist", "row 3, source_url",
                                 "row 4, title", "row 4, youtube_url", "row 5, mode", "row 6, youtube_url"):
                    self.assertIn(location, errors)

    def test_modes_and_url_rules_are_not_inferred_from_reference(self):
        rows = [HEADER,
                ["1", "A", "T", "classic", VIDEO, ""],
                ["2", "A", "T", "sample_detective", "https://www.whosampled.com/artist/Daft-Punk/", ""],
                ["3", "A", "T", "classic", "https://youtube.com/watch?v=abcdefghijk&v=ABCDEFGHIJ_", VIDEO],
                ["4", "A", "T", "classic", VIDEO, "https://evil.example/watch?v=abcdefghijk"],
                ["5", "A", "T", "", SONG, ""]]
        result = self.import_file("prepared.csv", table(rows, "csv"))
        self.assertEqual(result["entries"], [])
        errors = "\n".join(result["errors"]).lower()
        for location in ("row 2, youtube_url", "row 3, source_url", "row 4, source_url", "row 5, youtube_url", "row 6, mode"):
            self.assertIn(location, errors)

    def test_unreadable_and_structurally_invalid_tables_are_rejected(self):
        examples = [("list.txt", b"irrelevant"), ("list.csv", b'"unclosed'),
                    ("list.csv", b"\xff"), ("list.xlsx", b"not a workbook"),
                    ("list.csv", table([["artist", "title", "url"]], "csv")),
                    ("list.csv", table([HEADER, ["1", "A", "T", "classic", VIDEO, VIDEO, "extra"]], "csv"))]
        for filename, content in examples:
            with self.subTest(filename=filename, content=content):
                result = self.import_file(filename, content)
                self.assertEqual(result["entries"], [])
                self.assertTrue(result["errors"])

    def test_excel_formulas_non_text_values_and_extra_worksheets_are_rejected(self):
        rows = [HEADER, ["1", "=1+1", "Song", "classic", VIDEO, VIDEO],
                ["2", 42, "Song", "classic", VIDEO, VIDEO]]
        result = self.import_file("prepared.xlsx", table(rows, "xlsx"))
        self.assertEqual(result["entries"], [])
        errors = "\n".join(result["errors"]).lower()
        self.assertIn("row 2, artist", errors)
        self.assertIn("row 3, artist", errors)
        workbook = Workbook()
        workbook.active.append(HEADER)
        workbook.create_sheet()
        stream = io.BytesIO()
        workbook.save(stream)
        workbook.close()
        result = self.import_file("prepared.xlsx", stream.getvalue())
        self.assertEqual(result["entries"], [])
        self.assertTrue(result["errors"])

    def test_multiline_csv_errors_use_physical_row_locations(self):
        rows = [HEADER, ["1", "First\nSecond", "Song", "classic", VIDEO, VIDEO],
                ["2", "", "Song", "classic", VIDEO, VIDEO]]
        result = self.import_file("prepared.csv", table(rows, "csv"))
        self.assertEqual(result["entries"], [])
        self.assertIn("row 4, artist", "\n".join(result["errors"]).lower())


if __name__ == "__main__":
    unittest.main()
