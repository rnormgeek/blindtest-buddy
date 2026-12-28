# Preparation helper

Prepare a source table separately from the webapp. Python 3.10 or newer is required.

```sh
cd preparation
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -e .
blindtest-prepare songs.csv prepared.xlsx
# Alternatively, after installation:
python -m blindtest_preparation songs.xlsx prepared.csv
```

Both positional arguments are required; their `.csv` or `.xlsx` extensions independently select the input and output formats. The paths must be different. Output is replaced only after the entire input has been read and the new output written successfully. CSV is UTF-8 (a UTF-8 BOM in input is accepted); XLSX is an Excel workbook. An Excel source must have exactly one worksheet. The first row is a header containing `artist`, `title`, and `url`, case-insensitively; their order does not matter and extra columns are allowed. Duplicate header names are invalid. Values in these three columns must be nonempty text; characters that cannot be represented in Excel and values exceeding 32767 characters are rejected in either input format. Empty rows are ignored; spreadsheet formulas are not evaluated and rows containing them are rejected.

Each supported YouTube video URL produces an independent Classic entry. Supported URL forms are `youtube.com/watch?v=VIDEO_ID`, `youtube.com/embed/VIDEO_ID`, `youtube.com/shorts/VIDEO_ID`, `youtube.com/live/VIDEO_ID` (including `www`, `m`, and `music` hosts), and `youtu.be/VIDEO_ID`; an HTTP or HTTPS scheme and an 11-character YouTube video ID are required. The playable URL is normalized to a `https://www.youtube.com/watch?v=...` URL.

WhoSampled song-page URLs produce Sample Detective entries, for example `https://www.whosampled.com/Daft-Punk/Harder-Better-Faster-Stronger/`. Recognition strips surrounding whitespace only for validation and requires HTTP or HTTPS, the `whosampled.com` or `www.whosampled.com` host, no credentials, and no port other than 80 or 443. The path must have exactly two nonempty artist/song segments, with at most one trailing slash; the first segment cannot be `artist` or `sample` (case-insensitive), which are site routes. Segments cannot be `.` or `..`, contain whitespace, controls or backslashes, contain malformed percent escapes, or encode a slash or backslash. Query strings and fragments are allowed. The original URL is retained verbatim. These rules recognize the shape of a song URL; they cannot establish that a page exists. Preparation does not contact YouTube or WhoSampled, verify page or video availability, or collect samples or timestamps. Other or invalid URLs are rejected with their source row.

The command reports rejections on stderr by physical source row (the header is row 1) and writes all valid entries, even if none are valid. Exit status is **0** if no rows were rejected, **2** if one or more rows were rejected and the valid partial output was written, and **1** if the input cannot be read as the required table or the output cannot be written. An invalid command line exits with argparse's status **2** and writes no output. Malformed CSV, missing or duplicate required headers, extra nonempty cells beyond the header, an empty source, or an Excel workbook with multiple worksheets are structural failures; no partial output is written for them. An existing output is not removed on failure.

## Prepared table format

CSV and XLSX use the same table, one row per entry, with this exact header and order (XLSX uses one sheet named `prepared`):

```text
entry_id,artist,title,mode,source_url,youtube_url
```

- Each source row receives a unique opaque `entry_id`, including repeated artist/title pairs or URLs. This helper generates UUIDs on each run; IDs need not be stable across runs.
- `source_url` preserves the original input reference. `classic` entries have a playable YouTube URL in `youtube_url`; `sample_detective` entries retain their WhoSampled song URL and have an empty `youtube_url`.
- Empty fields are empty CSV cells or blank Excel cells. There are no clue rows or sample metadata.

Run the isolated CLI tests after installing the package with:

```sh
python -m unittest discover -s tests -p 'test_cli.py'
```
