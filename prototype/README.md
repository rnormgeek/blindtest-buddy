# Blindtest Buddy UX prototype

Throwaway study: **which live-play layout makes it easiest for a game master to control a room without spoiling the audience display?** There is no existing app to embed it in. This standalone prototype is for product review, not production or a framework decision.

## Run

From the repository root:

```sh
python3 -m http.server 8000 --directory prototype
```

Open <http://localhost:8000/?variant=A> in a modern browser. There are no dependencies to install; use another port if 8000 is in use. Open the public display using the dashboard link, or <http://localhost:8000/?view=public>, in another tab or window **in the same browser and origin**.

- **A — Control desk:** round controls dominate the left; scores and game flow sit alongside. The product owner prefers this simpler layout.
- **B — Running order:** game flow and scores lead in a left rail; a dark round-control area occupies the main column.

Use the floating switcher or left/right arrow keys to compare; the variant is reflected in the URL. Arrow shortcuts do not override editable controls. Use Tab and Enter/Space to operate controls. The public display has no switcher, playback, scoring, or navigation controls.

## Review walkthrough

1. Select **Invalid prepared list** to see all-or-nothing import feedback. Select the Classic-only list with Mixed mode and try creating a game; then select the Sample-only list with Classic mode. Both explain unavailable modes. Select a valid list, name and colour teams, and create a game. Open the public display before selecting a round: it shows a waiting message.
2. Choose the Sample-only list and Sample Detective mode. Selecting the first round attempts to open its actual WhoSampled song page in a separate tab or window. If blocked or closed, use **Open / reopen WhoSampled song page** on the GM dashboard. The GM handles playback and sample progression on the external site; the prototype neither controls nor tracks them. The public display shows the mode and leaderboard, not the URL, answer, upcoming mode or progression. Pause or refresh the GM page, then reopen the game: no external page opens automatically, and the GM-only link remains available.
3. Award points to multiple teams, including a signed custom adjustment. Reveal explicitly; the audience sees the artist and title without artwork until **Select next round**. Select an earlier round in Scores & corrections and adjust it; totals, public leaderboard, round points and adjustment history update. Sample Detective references remain in GM history.
4. In a Classic game, manually play and pause the fixed mock extract. Simulate a playback failure or interruption and retry manually. Choose **Discard song**, cancel, then confirm with a reason. The entry stays consumed and the reason appears in history; select another round explicitly. Discard is also available for Sample Detective without simulating external playback failures. In a Mixed game, watch one mode run out while the other continues; exhaustion does not end the game.
5. Create a Classic game with a 6-second extract. One mock video is 65 seconds long and too short for the 30-second margins, so it remains unused. After consuming the eligible song, change the future duration to 4 seconds; the short video becomes eligible. The current extract remains unchanged.
6. Pause and reopen; try **Abandon for later**, cancel and confirm. Reopening or refreshing restores the game paused, without playback or an external opening. Try ending and cancelling, then confirm ending. Both views show the final ranking; review history read-only, create a fresh game, and reopen a completed game from setup.

## Mock data and limitations

- Imports are canned valid/invalid outcomes, not CSV/Excel parsing or validation. Classic entries, durations and example.com references are fictional. Sample Detective uses real WhoSampled song-page links as representative fixtures; the external site may be unavailable, block access, require interaction, or change independently.
- Classic playback, failures, duration, volume, retry, and interruption are simulated; there is no audio, YouTube integration, backend, preparation helper, or media availability check. Mode and song selection are illustrative, not production game logic. The browser decides whether the external site opens in a tab or window and may block the initial opening; the app cannot force a default browser or detect external playback.
- Browser local storage demonstrates reopening, retained completed reviews, and updates to a same-origin public tab. It is not durable, authenticated, multi-device synchronization, or a privacy boundary. The public view renders a reduced snapshot without unrevealed answers, URLs or upcoming songs, but anyone with access to this origin's storage or GM tab can inspect the mock game. Multiple GM tabs are not coordinated.
- Clear this site's browser storage to reset. The revised prototype uses a new storage key; earlier prototype games are not migrated. Refreshing a live GM tab pauses it for safe review.

## Design decisions and open questions

The product owner approved Control desk (A). The single GM dashboard owns selection, scoring, reveal and history; Sample Detective playback and progression belong to the external site. The separate public view receives only a reduced snapshot. The prototype remains a mock, not the production app.
