import csv
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from openpyxl import Workbook, load_workbook


PACKAGE_SRC = Path(__file__).resolve().parents[1] / "src"
FIELDS = ["entry_id", "artist", "title", "mode", "source_url", "youtube_url"]
VIDEO = "https://www.youtube.com/watch?v=abcdefghijk"
SHORT = "https://youtu.be/abcdefghijk?t=12"
SONG = "https://www.whosampled.com/Daft-Punk/Harder-Better-Faster-Stronger/"


class PreparationCliTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)

    def run_cli(self, source, output):
        env = os.environ.copy()
        env["PYTHONPATH"] = str(PACKAGE_SRC) + os.pathsep + env.get("PYTHONPATH", "")
        return subprocess.run(
            [sys.executable, "-m", "blindtest_preparation", str(source), str(output)],
            capture_output=True, text=True, env=env, check=False,
        )

    def source(self, name, rows):
        path = self.directory / name
        if path.suffix == ".csv":
            with path.open("w", encoding="utf-8", newline="") as stream:
                csv.writer(stream).writerows(rows)
        else:
            workbook = Workbook()
            for row in rows:
                workbook.active.append(row)
            workbook.save(path)
            workbook.close()
        return path

    def prepared(self, path):
        if path.suffix == ".csv":
            with path.open(encoding="utf-8", newline="") as stream:
                rows = list(csv.reader(stream))
        else:
            workbook = load_workbook(path, read_only=True, data_only=False)
            self.assertEqual(workbook.sheetnames, ["prepared"])
            rows = [["" if value is None else value for value in row]
                    for row in workbook.active.iter_rows(values_only=True)]
            workbook.close()
        self.assertEqual(rows[0], FIELDS)
        return [dict(zip(rows[0], row)) for row in rows[1:]]

    def test_all_format_combinations_preserve_independent_duplicate_entries(self):
        for input_format in ("csv", "xlsx"):
            for output_format in ("csv", "xlsx"):
                with self.subTest(input=input_format, output=output_format):
                    source = self.source(f"source.{input_format}", [
                        ["Title", "url", "artist", "notes"],
                        ["Song", SHORT, "Artist", "first"],
                        ["Song", VIDEO, "Artist", "second"],
                        ["Song", SONG, "Artist", "third"],
                        ["Song", SONG, "Artist", "fourth"],
                    ])
                    output = self.directory / f"result.{output_format}"
                    result = self.run_cli(source, output)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    rows = self.prepared(output)
                    self.assertEqual(len(rows), 4)
                    ids = [row["entry_id"] for row in rows]
                    self.assertTrue(all(ids))
                    self.assertEqual(len(set(ids)), 4)
                    for row in rows:
                        self.assertEqual((row["artist"], row["title"]), ("Artist", "Song"))
                    self.assertEqual([row["mode"] for row in rows],
                                     ["classic", "classic", "sample_detective", "sample_detective"])
                    self.assertEqual([row["youtube_url"] for row in rows], [VIDEO, VIDEO, "", ""])
                    self.assertEqual([row["source_url"] for row in rows], [SHORT, VIDEO, SONG, SONG])

    def test_rejected_rows_report_source_locations_and_preserve_partial_output(self):
        for input_format in ("csv", "xlsx"):
            for output_format in ("csv", "xlsx"):
                with self.subTest(input=input_format, output=output_format):
                    source = self.source(f"bad-rows.{input_format}", [
                        ["artist", "title", "url"],
                        ["Good", "First", VIDEO],
                        ["", "Missing artist", VIDEO],
                        ["Unsupported", "Song", "https://www.whosampled.com/sample/123/"],
                        ["Invalid", "Song", "https://youtube.com.evil.test/watch?v=abcdefghijk"],
                        ["Good", "Second", "https://youtube.com/shorts/ABCDEFGHIJ_"],
                    ])
                    output = self.directory / f"partial.{output_format}"
                    result = self.run_cli(source, output)
                    self.assertEqual(result.returncode, 2, result.stderr)
                    self.assertIn("row 3:", result.stderr)
                    self.assertIn("artist", result.stderr)
                    self.assertIn("row 4:", result.stderr)
                    self.assertIn("WhoSampled", result.stderr)
                    self.assertIn("row 5:", result.stderr)
                    self.assertIn("URL", result.stderr)
                    rows = self.prepared(output)
                    self.assertEqual([row["title"] for row in rows], ["First", "Second"])
                    self.assertEqual(rows[1]["youtube_url"], "https://www.youtube.com/watch?v=ABCDEFGHIJ_")

    def test_whosampled_song_url_shapes_are_checked_offline(self):
        valid = [
            SONG,
            "http://whosampled.com/Performer/Song",
            "https://www.whosampled.com/Performer/Song/?ref=search#details",
            "https://whosampled.com/Beyonc%C3%A9/D%C3%A9j%C3%A0-Vu/",
            "  https://whosampled.com/Beyoncé/Déjà-Vu/  ",
        ]
        invalid = [
            "https://whosampled.com/",
            "https://whosampled.com/Artist/",
            "https://whosampled.com/Artist/Song/Extra/",
            "https://whosampled.com/artist/Someone/",
            "https://whosampled.com/sample/123/",
            "https://whosampled.com/Artist//Song/",
            "https://whosampled.com/Artist/Song%2FExtra/",
            "https://whosampled.com/Artist/Bad%ZZ/",
            "https://whosampled.com.evil.test/Artist/Song/",
            "https://whosampled.com@evil.test/Artist/Song/",
            "https://user@whosampled.com/Artist/Song/",
            "https://whosampled.com:444/Artist/Song/",
            "ftp://whosampled.com/Artist/Song/",
            "https://whosampled.com/Artist/Bad\nSong/",
        ]
        for input_format in ("csv", "xlsx"):
            for output_format in ("csv", "xlsx"):
                with self.subTest(input=input_format, output=output_format):
                    source = self.source(f"urls.{input_format}", [["artist", "title", "url"]]
                                         + [["Artist", "Song", url] for url in valid + invalid])
                    output = self.directory / f"urls-output.{output_format}"
                    result = self.run_cli(source, output)
                    self.assertEqual(result.returncode, 2, result.stderr)
                    for row_number in range(2 + len(valid), 2 + len(valid) + len(invalid)):
                        self.assertIn(f"row {row_number}:", result.stderr)
                    self.assertIn("WhoSampled song URL", result.stderr)
                    rows = self.prepared(output)
                    self.assertEqual([row["source_url"] for row in rows], valid)
                    self.assertTrue(all(row["mode"] == "sample_detective" and row["youtube_url"] == ""
                                        for row in rows))

    def test_invalid_video_url_forms_and_excel_incompatible_text_are_rejected(self):
        source = self.source("invalid-values.csv", [
            ["artist", "title", "url"],
            ["A", "T", "https://youtube.com/watch?v=abcdefghijk&v=ABCDEFGHIJ_"],
            ["A", "T", "https://youtube.com/watch?v=too-short"],
            ["A", "T", "https://youtube.com@evil.test/watch?v=abcdefghijk"],
            ["A", "T", "ftp://youtu.be/abcdefghijk"],
            ["A\x00", "T", VIDEO],
            ["A" * 32768, "T", VIDEO],
            ["A", "T", VIDEO],
        ])
        output = self.directory / "invalid-values.xlsx"
        result = self.run_cli(source, output)
        self.assertEqual(result.returncode, 2, result.stderr)
        for row in range(2, 8):
            self.assertIn(f"row {row}:", result.stderr)
        self.assertIn("character not supported by Excel", result.stderr)
        self.assertIn("32767-character", result.stderr)
        self.assertEqual(len(self.prepared(output)), 1)

    def test_excel_missing_header_extra_cells_and_non_text_values(self):
        for name, rows in (
            ("missing", [["artist", "title"], ["A", "T"]]),
            ("extra", [["artist", "title", "url"], ["A", "T", VIDEO, "unexpected"]]),
        ):
            with self.subTest(case=name):
                source = self.source(f"{name}.xlsx", rows)
                output = self.directory / f"{name}.csv"
                result = self.run_cli(source, output)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn("error:", result.stderr)
                self.assertFalse(output.exists())
        source = self.source("numeric.xlsx", [["artist", "title", "url"], [123, "T", VIDEO], ["A", "T", VIDEO]])
        output = self.directory / "numeric.csv"
        result = self.run_cli(source, output)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("row 2: missing or non-text artist", result.stderr)
        self.assertEqual([row["artist"] for row in self.prepared(output)], ["A"])

    def test_no_valid_rows_still_writes_empty_prepared_table(self):
        source = self.source("none.csv", [["artist", "title", "url"], ["A", "T", "not a URL"]])
        output = self.directory / "none.xlsx"
        result = self.run_cli(source, output)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("row 2:", result.stderr)
        self.assertEqual(self.prepared(output), [])

    def test_structurally_invalid_csv_never_replaces_output(self):
        examples = {
            "empty": "",
            "missing header": "artist,title\nA,T\n",
            "duplicate header": "artist,title,url,artist\nA,T,x,A\n",
            "extra cell": "artist,title,url\nA,T,https://youtu.be/abcdefghijk,extra\n",
            "malformed quoting": 'artist,title,url\n"unclosed,T,url\n',
            "invalid encoding": b"artist,title,url\n\xff,T,url\n",
        }
        for name, content in examples.items():
            with self.subTest(case=name):
                source = self.directory / "invalid.csv"
                source.write_bytes(content if isinstance(content, bytes) else content.encode())
                output = self.directory / "preserved.csv"
                output.write_text("keep this file", encoding="utf-8")
                result = self.run_cli(source, output)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn("error:", result.stderr)
                self.assertEqual(output.read_text(encoding="utf-8"), "keep this file")

    def test_unreadable_and_invalid_excel_fail_without_output(self):
        missing = self.directory / "missing.csv"
        invalid = self.directory / "invalid.xlsx"
        invalid.write_bytes(b"not an Excel workbook")
        multiple = self.source("multiple.xlsx", [["artist", "title", "url"], ["A", "T", VIDEO]])
        workbook = load_workbook(multiple)
        workbook.create_sheet("other")
        workbook.save(multiple)
        workbook.close()
        for source in (missing, invalid, multiple):
            with self.subTest(source=source):
                output = self.directory / "must-not-exist.csv"
                result = self.run_cli(source, output)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn("error:", result.stderr)
                self.assertFalse(output.exists())

    def test_excel_formula_row_is_rejected_and_other_rows_survive(self):
        source = self.source("formula.xlsx", [
            ["artist", "title", "url"], ["=1+1", "Title", VIDEO], ["Artist", "Title", VIDEO],
        ])
        output = self.directory / "formula.csv"
        result = self.run_cli(source, output)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("row 2: formulas", result.stderr)
        self.assertEqual([row["artist"] for row in self.prepared(output)], ["Artist"])

    def test_excel_output_keeps_csv_text_literal_and_source_url_verbatim(self):
        original_url = "  " + SHORT + "  "
        source = self.source("literal.csv", [["artist", "title", "url"], ["=1+1", "Title", original_url]])
        output = self.directory / "literal.xlsx"
        result = self.run_cli(source, output)
        self.assertEqual(result.returncode, 0, result.stderr)
        workbook = load_workbook(output, data_only=False)
        self.assertEqual(workbook.active["B2"].value, "=1+1")
        self.assertEqual(workbook.active["B2"].data_type, "s")
        self.assertEqual(workbook.active["E2"].value, original_url)
        workbook.close()

    def test_csv_row_numbers_account_for_multiline_fields(self):
        source = self.source("multiline.csv", [
            ["artist", "title", "url"], ["Artist\nName", "Title", VIDEO], ["", "Missing", VIDEO],
        ])
        output = self.directory / "multiline.csv.out.csv"
        result = self.run_cli(source, output)
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("row 4:", result.stderr)
        self.assertEqual(self.prepared(output)[0]["artist"], "Artist\nName")

    def test_input_cannot_be_overwritten(self):
        source = self.source("same.csv", [["artist", "title", "url"], ["A", "T", VIDEO]])
        before = source.read_bytes()
        result = self.run_cli(source, source)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("different files", result.stderr)
        self.assertEqual(source.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
