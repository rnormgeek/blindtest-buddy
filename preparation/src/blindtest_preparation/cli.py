"""Convert a source table into the shared prepared-table format."""

from __future__ import annotations

import argparse
import csv
import os
import re
import sys
import tempfile
import uuid
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile

from openpyxl import Workbook, load_workbook
from openpyxl.utils.exceptions import InvalidFileException


FIELDS = ("entry_id", "artist", "title", "mode", "source_url", "youtube_url")
REQUIRED_SOURCE_FIELDS = ("artist", "title", "url")
VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}\Z")
NON_SONG_ROUTES = frozenset({"artist", "sample"})


class TableError(Exception):
    """The input cannot be interpreted as a source table."""


def video_url(source: str) -> str | None:
    """Recognize supported YouTube video URLs without making network requests."""
    try:
        url = urlsplit(source.strip())
        if (url.scheme.lower() not in ("http", "https") or not url.hostname
                or url.username is not None or url.password is not None
                or url.port not in (None, 80, 443)):
            return None
        host = url.hostname.lower()
        parts = url.path.strip("/").split("/")
        if host in ("youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"):
            if parts == ["watch"]:
                values = parse_qs(url.query, keep_blank_values=True).get("v", [])
                video_id = values[0] if len(values) == 1 else ""
            elif len(parts) == 2 and parts[0] in ("embed", "shorts", "live"):
                video_id = parts[1]
            else:
                return None
        elif host in ("youtu.be", "www.youtu.be") and len(parts) == 1:
            video_id = parts[0]
        else:
            return None
        return f"https://www.youtube.com/watch?v={video_id}" if VIDEO_ID.fullmatch(video_id) else None
    except ValueError:
        return None


def is_whosampled_song_url(source: str) -> bool:
    """Recognize the song-page URL shape locally, without accessing the site."""
    try:
        source = source.strip()
        if any(char in source for char in "\r\n\t"):
            return False
        url = urlsplit(source)
        if (url.scheme.lower() not in ("http", "https")
                or url.hostname not in ("whosampled.com", "www.whosampled.com")
                or url.username is not None or url.password is not None
                or url.port not in (None, 80, 443)):
            return False
        path = url.path
        if not path.startswith("/"):
            return False
        parts = path[1:].removesuffix("/").split("/")
        return (len(parts) == 2 and parts[0].lower() not in NON_SONG_ROUTES
                and all(part and part not in (".", "..")
                        and not any(char.isspace() or ord(char) < 32 or char == "\\" for char in part)
                        and not re.search(r"%(?![0-9A-Fa-f]{2})|%2f|%5c", part, re.IGNORECASE)
                        for part in parts))
    except ValueError:
        return False


def header_indices(header: tuple | list) -> dict[str, int]:
    names = [value.strip().lower() if isinstance(value, str) else "" for value in header]
    if any(names.count(name) != 1 for name in REQUIRED_SOURCE_FIELDS):
        raise TableError("header must contain exactly one each of artist, title, and url")
    nonempty = [name for name in names if name]
    if len(nonempty) != len(set(nonempty)):
        raise TableError("header contains duplicate column names")
    return {name: names.index(name) for name in REQUIRED_SOURCE_FIELDS}


def prepare_rows(rows):
    """Validate the complete table before returning any output or diagnostics."""
    try:
        _, header, header_has_formula = next(rows)
    except StopIteration:
        raise TableError("source table is empty") from None
    if header_has_formula:
        raise TableError("header cannot contain formulas")
    while header and (header[-1] is None or header[-1] == ""):
        header = header[:-1]
    indices = header_indices(header)
    entries = []
    rejections = []
    for row_number, row, has_formula in rows:
        if all(value is None or (isinstance(value, str) and not value.strip()) for value in row):
            continue
        if len(row) > len(header) and any(value is not None and value != "" for value in row[len(header):]):
            raise TableError(f"row {row_number} has more cells than the header")
        values = {name: row[index] if index < len(row) else None for name, index in indices.items()}
        if has_formula:
            rejections.append((row_number, "formulas are not supported"))
            continue
        missing = [name for name, value in values.items() if not isinstance(value, str) or not value.strip()]
        if missing:
            rejections.append((row_number, "missing or non-text " + ", ".join(missing)))
            continue
        if any(not (ord(char) in (9, 10, 13) or 32 <= ord(char) <= 0xD7FF
                    or 0xE000 <= ord(char) <= 0xFFFD or 0x10000 <= ord(char) <= 0x10FFFF)
               for value in values.values() for char in value):
            rejections.append((row_number, "text contains a character not supported by Excel"))
            continue
        if any(len(value) > 32767 for value in values.values()):
            rejections.append((row_number, "text exceeds Excel's 32767-character cell limit"))
            continue
        playable = video_url(values["url"])
        if playable:
            mode = "classic"
        elif is_whosampled_song_url(values["url"]):
            mode = "sample_detective"
        else:
            rejections.append((row_number, "unsupported or invalid YouTube video or WhoSampled song URL"))
            continue
        entries.append({
            "entry_id": str(uuid.uuid4()),
            "artist": values["artist"].strip(),
            "title": values["title"].strip(),
            "mode": mode,
            "source_url": values["url"],
            "youtube_url": playable or "",
        })
    return entries, rejections


def csv_rows(path: Path):
    with path.open("r", encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        while True:
            row_number = reader.line_num + 1
            try:
                row = next(reader)
            except StopIteration:
                break
            yield row_number, row, False


def excel_rows(path: Path):
    workbook = load_workbook(path, read_only=True, data_only=False)
    try:
        if len(workbook.worksheets) != 1:
            raise TableError("Excel source must contain exactly one worksheet")
        for row_number, cells in enumerate(workbook.worksheets[0].iter_rows(), 1):
            yield row_number, [cell.value for cell in cells], any(cell.data_type == "f" for cell in cells)
    finally:
        workbook.close()


def read_source(path: Path):
    extension = path.suffix.lower()
    if extension not in (".csv", ".xlsx"):
        raise TableError("input must have a .csv or .xlsx extension")
    try:
        return prepare_rows(csv_rows(path) if extension == ".csv" else excel_rows(path))
    except (OSError, UnicodeError, csv.Error, InvalidFileException, BadZipFile, ParseError,
            EOFError, KeyError, ValueError, TypeError, IndexError, RuntimeError, NotImplementedError) as exc:
        raise TableError(f"cannot read source table: {exc}") from exc


def write_output(path: Path, entries: list[dict]):
    extension = path.suffix.lower()
    if extension not in (".csv", ".xlsx"):
        raise TableError("output must have a .csv or .xlsx extension")
    temp_name = None
    try:
        fd, temp_name = tempfile.mkstemp(prefix=".blindtest-", dir=path.parent)
        os.close(fd)
        if extension == ".csv":
            with open(temp_name, "w", encoding="utf-8", newline="") as stream:
                writer = csv.DictWriter(stream, fieldnames=FIELDS)
                writer.writeheader()
                writer.writerows(entries)
        else:
            workbook = Workbook()
            sheet = workbook.active
            sheet.title = "prepared"
            sheet.append(FIELDS)
            for entry in entries:
                sheet.append([entry.get(field, "") for field in FIELDS])
                # Values from a source table are text, never spreadsheet formulas.
                for cell in sheet[sheet.max_row]:
                    if isinstance(cell.value, str):
                        cell.data_type = "s"
            workbook.save(temp_name)
            workbook.close()
        os.replace(temp_name, path)
        temp_name = None
    except OSError as exc:
        raise TableError(f"cannot write prepared table: {exc}") from exc
    finally:
        if temp_name is not None:
            os.unlink(temp_name)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Prepare Classic and Sample Detective entries from one CSV or XLSX source table.")
    parser.add_argument("input", type=Path, help="source table (.csv or .xlsx)")
    parser.add_argument("output", type=Path, help="prepared table (.csv or .xlsx)")
    args = parser.parse_args(argv)
    try:
        if args.input.resolve() == args.output.resolve() or (
                args.input.exists() and args.output.exists() and os.path.samefile(args.input, args.output)):
            raise TableError("input and output must be different files")
        entries, rejections = read_source(args.input)
        write_output(args.output, entries)
    except (TableError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    for row_number, reason in rejections:
        print(f"row {row_number}: {reason}", file=sys.stderr)
    print(f"Prepared {len(entries)} entries; rejected {len(rejections)} rows.", file=sys.stderr)
    return 2 if rejections else 0
