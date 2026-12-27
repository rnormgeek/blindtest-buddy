# Music Blind-Test Webapp — Product Specification

**Status:** Product decisions agreed; reference for a future build.  
**Purpose:** Describe product behavior and user experience, not technical architecture.

## 1. Product vision

A lightweight webapp lets a game master run a live music blind test for multiple teams. Players participate together in the room and do not need accounts or devices. The game master controls playback, clues, answer reveals, and scoring.

The product prioritizes simple operation during an event, one central dashboard, predictable playback and quick transitions, a clear scoreboard, an optional public display, and the ability to leave and reopen a game without losing its state.

### Out of scope

- Player accounts, individual profiles, player-operated buzzers, and microphones.
- Automatic recognition or validation of spoken answers or automatic scoring.
- WhoSampled scraping inside the webapp. A separate preparation helper is in scope.
- A full song-library management experience or an in-app song-subset selector.

## 2. Users and operating model

The game master prepares and imports song references, sets up the game and teams, controls each round, awards and corrects points, and manages the game lifecycle.

Players answer verbally or otherwise outside the app. An optional, synchronized public display presents audience-facing information without revealing upcoming songs or unrevealed answers. It has no game-master controls.

## 3. Game modes

At setup the game master chooses **Classic only**, **Sample Detective only**, or **Mix of both**.

### 3.1 Classic

The app randomly selects an eligible song. Players identify its artist and title from an extract.

- The game master chooses a duration of 2, 4, or 6 seconds. A change applies to future rounds; the current extract remains unchanged.
- The extract starts at least 30 seconds after the video's beginning and ends at least 30 seconds before its end. A video exactly long enough to satisfy both margins and the chosen duration is eligible.
- The app randomly chooses a valid extract position and keeps it fixed for the round. The game master starts playback manually, may pause it, and may replay that same extract without limit.
- A video too short for the chosen duration is ineligible for that duration. The game master is told why and the app selects another eligible song. If the duration changes later, unused songs can become eligible again.
- The game master manually reveals the answer and explicitly starts the next round. Revealing an answer does not advance automatically.
- A volume slider is available on the dashboard.

### 3.2 Sample Detective

Players identify a mystery song by listening to samples it contains. Each prepared clue has a YouTube URL, a start time, an end time, and a place in the sequence. A song may have one or more clues, with no fixed maximum.

- Clues follow the order in which the samples appear on the WhoSampled song page.
- A later clue becomes available only after every earlier clue has been played or explicitly skipped. A clue counts as played when its playback actually starts, not merely when the play control is pressed.
- A skipped clue remains available to play later in the same round.
- The game master controls playback and answer reveal; the public display shows the current clue number.
- The original mystery song's YouTube URL is retained and can optionally be played after the answer is revealed. The WhoSampled URL is retained as a game-master reference.

### 3.3 Mixed mode

Both modes are selected in a roughly balanced, unpredictable sequence rather than strict alternation. Only a mode with an eligible unused song can be selected. The game master sees the next mode, but the public display does not see upcoming songs.

If one mode runs out of eligible unused songs, the game continues with the remaining mode and informs the game master. Once both have run out, no further song can be selected.

## 4. Game setup

The game master:

1. Prepares a song list with the separate helper and imports its output.
2. Chooses a game mode and, if Classic is included, an extract duration.
3. Creates multiple teams and gives each a name and color.

Teams start at zero points. There is no fixed round or time limit; the game master decides when to end the game. All eligible imported entries participate in random selection; the source list can be edited before preparation if a different selection is wanted.

A game cannot start if the chosen mode has no eligible songs. Mixed mode requires at least one eligible song for each mode at setup. Explain the problem and allow the game master to choose another mode or import another prepared list. Where video duration cannot be established during setup, eligibility is checked when the video is available; an unplayable or too-short selection is handled as described in sections 3 and 10.

## 5. Song selection and repeat behavior

Each source row represents an independent playable entry. Duplicate artist/title rows are permitted, including rows for the same song in different modes, and can result in the same song being played more than once in a game. The helper preserves this distinction when producing its output.

The app randomly selects from eligible unused entries; the game master does not normally choose the next song. Once an entry has been selected for a round, it is not selected again in that game, even if the round is discarded because of a media failure. A song that is merely too short for the current duration is not consumed and may become eligible after a duration change.

## 6. Scoring and history

Scoring is manual and independent of playback. Any team can receive points, and multiple teams can receive points in the same round. The dashboard provides per-team +1 and −1 controls and custom signed point adjustments. Adjustments are attributed to the selected round.

The history records each team's points for each round. The game master can select and correct an earlier round's points; team totals and the leaderboard update immediately. Scores and corrections are retained with the game. The app never judges answers or awards points automatically.

History also identifies each selected song and mode and provides its relevant references and sample timestamps. Discarded rounds and their reasons remain distinguishable in history. History is for the game master and is not shown on the public display.

## 7. Game-master dashboard

Live play is centered on one dashboard, without requiring page navigation between rounds. It provides:

- Team names, colors, scores, and score-entry controls.
- Current round number and mode; current answer, hidden until reveal.
- Playback controls and volume, and Sample Detective clue progression when applicable.
- Manual answer reveal and an explicit action to start the next round.
- The upcoming mode in mixed play.
- Song and score history, including access to historical references and sample timestamps.
- Controls to pause or resume, end, or abandon the game.

The exact layout is not prescribed; controls and information must remain easy to use during a live event.

## 8. Public display

The optional separate display uses a dark, modern music-player aesthetic, with large, readable content. It is synchronized with the game-master session and contains no game-master controls, song history, upcoming songs, or unrevealed answers.

- **Before the first round:** show a waiting message only.
- **During a round:** show the leaderboard, reflect score changes immediately, and show the current clue number for Sample Detective.
- **Answer reveal:** prominently show the artist and title, without album artwork. Keep the revealed answer and leaderboard visible until the game master starts the next round.
- **End of game:** show the final ranking on both the public display and the game-master view.

## 9. Source list, preparation, and import

### 9.1 Source list

The game master supplies a single table in CSV or Excel `.xlsx` format. Each row requires **artist**, **song title**, and one **URL**:

- A YouTube video URL identifies a Classic entry.
- A WhoSampled song-page URL identifies a Sample Detective entry.

The user does not enter clue rows, timestamps, IDs, or a mode column. To include a song in both modes, provide separate rows with the respective URLs; these are independent entries. Duplicate rows are allowed.

### 9.2 Separate preparation helper

A separate helper script reads the source table and produces the prepared list the webapp imports. It identifies the mode from the URL type and preserves the artist, title, source reference, and independent identity of every accepted source row. The webapp does not fetch or scrape WhoSampled data during import or play.

For each WhoSampled entry, the helper obtains the original song's YouTube URL and the samples shown on the song page. Each sample constitutes a clue, in page order. A prepared clue requires a playable YouTube reference and trustworthy start and end timestamps; its end must be later than its start. A mystery song with one sample has one clue.

The helper must not invent missing references or timestamps. If it cannot obtain the original YouTube URL, cannot find samples, or cannot obtain a complete clue for even one of the samples, it warns with the affected source row and reason and excludes that entire song from its output. It reports access restrictions, blocked requests, and other retrieval failures rather than bypassing them. The game master can amend the source list and run the helper again; manual clue preparation is not required.

The helper may produce a usable prepared list from other successful rows while reporting excluded rows. A source file that cannot be read as the required table cannot be prepared. Source availability is a limitation: a WhoSampled page may not expose everything needed for a complete playable clue, in which case its song cannot be included under these rules.

### 9.3 Prepared list and webapp validation

The webapp accepts the helper's prepared output in CSV and Excel `.xlsx` formats. Its data must preserve each independent source entry and, for Sample Detective, its ordered clues and references. It includes at least:

- For every entry: an identity, artist, title, explicit mode, and source URL.
- For Classic: its YouTube video URL.
- For Sample Detective: the WhoSampled URL, the original song's YouTube URL, and at least one ordered clue with its YouTube URL and valid start and end times.

The app uses the explicit prepared mode rather than inferring it from populated reference fields. Invalid identities or associations, missing required fields, unsupported modes or URL types, invalid timestamps, duplicate clue orders within a song, and incomplete mode-specific data are blocking errors. Duplicate artist/title entries are not errors.

Webapp import is **all or nothing**: if any prepared entry or clue is invalid, no songs from that import are accepted. The import report identifies all detected errors and their locations so the game master can correct the source or preparation problem and try again. Non-blocking notices, such as duplicate artist/title entries or preparation exclusions already reported by the helper, must not be presented as accepted invalid entries.

## 10. Playback and media failures

YouTube is the audio source for both modes. Playback never starts automatically. Classic uses the round's fixed extract; Sample Detective uses the selected clue's prepared boundaries.

If a video is unavailable, blocked, removed, or fails to play, explain the failure and let the game master retry. For a failed clue, the game master can skip it and proceed to later clues; the skipped clue remains available for another attempt. For a failed song, the game master can discard the current round and explicitly select another song. The failed round remains in history and its entry is not selected again. Media references cannot be replaced in the live game; amend the source list and prepare a new game instead.

If playback is interrupted, it does not restart automatically. The game master can retry or use the relevant skip or discard action. Normal play/pause within an open session remains under game-master control.

## 11. Saving, pausing, and resuming

The game can be paused and resumed, including after the browser is closed. Retain the imported references, teams and scores, selected entries, current round and mode, fixed Classic extract or Sample Detective clue state, played and skipped clues, reveal state, upcoming mode/selection state, and round history and score corrections.

Reopening restores the current round paused. The next manual play of the current extract or clue starts it from its beginning, not the previous playback position. Reopening does not automatically reveal an answer, advance a round, or play audio.

## 12. Game lifecycle

- The game master may pause or abandon an in-progress game and reopen it later. Abandoning requires confirmation and saves the game for resumption; cancelling leaves the game unchanged.
- Ending requires confirmation. Cancelling leaves the game unchanged; confirming ends the game and displays its final ranking on both views.
- Completed games and their history remain available to reopen in read-only mode. They cannot be resumed or changed, including score corrections. A new game is required for further play.
- The end-of-game view offers an action to create a fresh game; the completed game remains available for review.
- If all eligible entries have been used, freeze further song selection and inform the game master that a new game is needed to continue selecting songs. The scoreboard, history, and game information remain accessible, and the game master can still end the game. If unused Classic entries are only ineligible at the current duration, the game master may instead change the duration to make them eligible.
- The game does not end automatically because of time, round count, or song exhaustion.

## 13. Product principles

- Keep live operation quick and centered on the dashboard.
- Keep playback, reveal, scoring, and round transitions under explicit game-master control.
- Never expose unrevealed answers or upcoming songs to the audience.
- Preserve game state and history for resumption or review.
- Keep setup and navigation lightweight without hiding preparation or playback failures.
