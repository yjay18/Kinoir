# Phase 1 checkpoint

Stopped at the user's request on 2026-12-03. Work is saved on
`fix/player-phase1`; Phase 1 still needs its final review and documentation pass.

## Baseline

- Based on the newer December archive, `48e5a75`, which includes `main` and
  `api-first-ai`.
- Merged `origin/agents/code-review-rules` to retain the repository review rules.
- Existing main and archive branches are preserved. No push or installation.

## Implemented

- Disable automatic AppKit tabbing; use unique mpv window titles and repair
  child-window attachment, frame and HUD stacking after video reconfiguration.
- Use simple fullscreen for playback and the View menu, with a guarded exit
  from any existing native fullscreen transition.
- Tag native file observations and renderer events with load/request IDs.
  Observe file state after FILE_LOADED, apply pause=no to the incoming file,
  and protect pending playback from background renders and late responses.
- Await asynchronous native teardown before restarting. Cancel a loading engine
  when superseded, invalidate pending file approval on stop, and clean up on
  renderer loss, navigation and quit.
- Hide faded HUD views, recover cancelled seek dragging, hide the idle cursor,
  and hold display sleep prevention only during active embedded playback.
- Add lifecycle and renderer regressions and an isolated native smoke script.
  Compiled native output and installed dependencies are ignored by Git.

## Verification completed

- `npm run check`: passed for 51 JavaScript files before the new smoke script
  and final small edits; final aggregate syntax check remains.
- `npm test`: 63/63 passed with localhost access before adding the four renderer
  tests and final small edits. Five initial sandbox failures were EPERM on
  localhost binding and passed on the authorized rerun.
- `node --test test/player-navigation.test.js`: 4/4 passed separately.
- `npm run build:mpv-embed`: passed for the current native source.
- `npm run test:mpv-embed`: passed with the current source, using generated
  clips and disposable app data: eight successive loads with different sizes
  and durations, pause/resume, PiP, EOF/hide, stop/reopen and rapid cancellation.
- `git diff --check`: passed at checkpoint.

## Remaining before calling Phase 1 complete

- Review the full diff and rerun the final combined syntax/test suite.
- Update README playback/setup and native-smoke instructions.
- Add coverage for cancelling/restarting a load already in PiP; the native
  state reset was fixed but that exact case has not been exercised.
- Visually verify HUD fading/hit testing, cursor and cancelled slider dragging.
- Verify the actual installed app, Drive buffering, projector/multiple displays
  and the macOS Always-tabs preference. These were not tested by the isolated
  generated-clip smoke test.

Rotation, flip, remembered display settings and the settings popover remain
outside this Phase 1 checkpoint.
