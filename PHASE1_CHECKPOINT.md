# Phase 1 verification

Phase 1 implementation and local verification completed on 2026-12-03 on
`fix/player-phase1`, after resuming checkpoint `3070877` at the user's request.
The installed app and projector setup have not been changed or validated.

## Baseline

- Based on the newer December archive, `48e5a75`, which includes `main` and
  `api-first-ai`.
- Merged `origin/agents/code-review-rules` to retain the repository review rules.
- Existing main and archive branches are preserved. No push or installation.

## Implemented

- Disable automatic AppKit tabbing; use unique mpv window titles and repair
  child-window attachment, frame and HUD stacking after video reconfiguration.
- Keep the attached video frame aligned with Kinoir in simple fullscreen.
  mpv's Swift window clamps even explicit moves below the menu bar, so its frame
  constraint is bypassed for the embedded child only; PiP retains the original
  constraint. Child move/resize observers repair subsequent geometry changes.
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
- Preserve volume/mute state while clearing stale file properties on replacement.
- Document source setup, fallback behavior, shortcuts and native smoke testing.

## Verification completed

- `npm run check`: 52 JavaScript files passed.
- `npm test`: 71/71 passed with localhost access, including lifecycle, PiP
  cancellation, renderer handover and out-of-order file approval regressions.
  Initial sandbox failures were EPERM on localhost binding and passed on the
  authorized rerun.
- `npm run build:mpv-embed`: passed for the current native source.
- `npm run test:mpv-embed`: passed with the current source, using generated
  clips and disposable app data: eight successive loads with different sizes
  and durations, exact fullscreen frame alignment, pause/resume, PiP, EOF/hide,
  stop/reopen, rapid cancellation and replacement while opening in PiP.
- Native HUD diagnostics reported both panels hidden after idle; controls-only
  bitmap captures were inspected before and after revealing them again.
  These captures omit decoded video and cannot establish video visibility.
- `git diff --check`: passed.

## Evidence limits

- The computer-use tool timed out, so manual mouse hit testing, cursor behavior
  and cancelled slider dragging remain unverified. Gemini's independent review
  of the controls-only captures returned no usable assessment.
- The installed app, Drive buffering, projector/multiple displays and macOS
  Always-tabs preference were not tested. No push or installation was performed.
- Native runtime verification used the host's Electron 43.1.1 and Homebrew
  libmpv; Intel builds and older macOS releases were not exercised.

Rotation, flip, remembered display settings and the settings popover remain
outside Phase 1.
