"""Read and validate the helper's prepared CSV and Excel tables."""

from __future__ import annotations

import csv
import importlib.util
import io
from pathlib import Path
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile

from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException


# Use the preparation helper's recognizers so both sides accept the same URLs.
_helper_path = Path(__file__).resolve().parent.parent / "preparation/src/blindtest_preparation/cli.py"
_spec = importlib.util.spec_from_file_location("blindtest_preparation_cli", _helper_path)
_helper = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_helper)

FIELDS = ("entry_id", "artist", "title", "mode", "source_url", "youtube_url")


def _csv_rows(content):
    with io.StringIO(content.decode("utf-8-sig"), newline="") as stream:
        reader = csv.reader(stream, strict=True)
        while True:
            number = reader.line_num + 1
            try:
                row = next(reader)
            except StopIteration:
                return
            yield number, row, set()


def _excel_rows(content):
    workbook = load_workbook(io.BytesIO(content), read_only=True, data_only=False)
    try:
        if len(workbook.worksheets) != 1:
            raise ValueError("Excel file must contain exactly one worksheet")
        for number, cells in enumerate(workbook.worksheets[0].iter_rows(), 1):
            yield number, [cell.value for cell in cells], {
                index for index, cell in enumerate(cells) if cell.data_type == "f"
            }
    finally:
        workbook.close()


def parse_prepared(filename: str, content: bytes) -> tuple[list[dict], list[str]]:
    """Return every prepared entry or located errors, never a partial import."""
    suffix = Path(filename).suffix.lower()
    if suffix not in (".csv", ".xlsx"):
        return [], ["File must have a .csv or .xlsx extension."]
    entries, errors, seen = [], [], set()
    rows = _csv_rows(content) if suffix == ".csv" else _excel_rows(content)
    number = 1
    try:
        try:
            number, header, formulas = next(rows)
        except StopIteration:
            return [], ["Row 1: prepared table is empty; expected the prepared header."]
        # Excel worksheets may have empty cells beyond the last header cell.
        while len(header) > len(FIELDS) and header[-1] is None:
            header.pop()
        if formulas or tuple(header) != FIELDS:
            return [], ["Row 1: expected header " + ", ".join(FIELDS) + "."]

        for number, row, formulas in rows:
            if not formulas and all(value is None or (isinstance(value, str) and not value.strip()) for value in row):
                continue
            if len(row) > len(FIELDS) and any(value is not None and value != "" for value in row[len(FIELDS):]):
                errors.append(f"Row {number}: unexpected extra cells.")
            values = dict(zip(FIELDS, (row + [None] * len(FIELDS))[:len(FIELDS)]))
            for index, field in enumerate(FIELDS):
                value = values[field]
                if index in formulas:
                    errors.append(f"Row {number}, {field}: formulas are not supported.")
                elif field == "youtube_url" and (value is None or value == ""):
                    values[field] = ""
                elif not isinstance(value, str) or not value.strip():
                    errors.append(f"Row {number}, {field}: a nonempty text value is required.")

            entry_id = values["entry_id"]
            if isinstance(entry_id, str) and entry_id.strip() and 0 not in formulas:
                if entry_id in seen:
                    errors.append(f"Row {number}, entry_id: duplicate ID {entry_id!r}.")
                seen.add(entry_id)

            mode = values["mode"]
            source = values["source_url"]
            youtube = values["youtube_url"]
            if isinstance(mode, str) and mode.strip() and 3 not in formulas:
                if mode == "classic":
                    source_video = _helper.video_url(source) if isinstance(source, str) and 4 not in formulas else None
                    youtube_video = _helper.video_url(youtube) if isinstance(youtube, str) and 5 not in formulas else None
                    if isinstance(source, str) and source.strip() and 4 not in formulas and not source_video:
                        errors.append(f"Row {number}, source_url: Classic requires a valid YouTube video URL.")
                    if isinstance(youtube, str) and youtube.strip() and 5 not in formulas and not youtube_video:
                        errors.append(f"Row {number}, youtube_url: Classic requires a valid YouTube video URL.")
                    if youtube == "":
                        errors.append(f"Row {number}, youtube_url: Classic requires a YouTube video URL.")
                    if source_video and youtube_video and source_video != youtube_video:
                        errors.append(f"Row {number}, youtube_url: video must match source_url.")
                elif mode == "sample_detective":
                    if isinstance(source, str) and source.strip() and 4 not in formulas and not _helper.is_whosampled_song_url(source):
                        errors.append(f"Row {number}, source_url: Sample Detective requires a WhoSampled song-page URL.")
                    if isinstance(youtube, str) and youtube.strip() and 5 not in formulas:
                        errors.append(f"Row {number}, youtube_url: Sample Detective must not have a YouTube URL.")
                else:
                    errors.append(f"Row {number}, mode: unsupported mode {mode!r}.")
            entries.append(values)
    except (OSError, UnicodeError, csv.Error, InvalidFileException, BadZipFile, ParseError,
            EOFError, KeyError, ValueError, TypeError, IndexError, RuntimeError, NotImplementedError) as exc:
        errors.append(f"Row {number}: cannot read prepared table: {exc}.")
    finally:
        rows.close()
    return ([], errors) if errors else (entries, [])
