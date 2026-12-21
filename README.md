# Kinoir

Kinoir is a local-first macOS media library and player built with Electron and
plain JavaScript. It organises local video files and Google Drive links, keeps
watch history separate from the shareable library, and can optionally use local
AI tools for recommendations and subtitles.

> Project status: public beta.

## Website

The static product site lives in [`docs/`](docs/) and deploys to GitHub Pages
through [`.github/workflows/pages.yml`](.github/workflows/pages.yml). Installer
buttons read the latest Apple Silicon and Intel DMG assets from GitHub Releases;
release binaries are not stored in the Pages site.

## Highlights

- Movies and episodic shows with poster art, metadata, search, and themes.
- Nocturne Home puts the last watched title above categories, saved rows and progress.
- Title pages include episode summaries, season navigation and links to audience reviews.
- Lamp shows chapter boundaries, buffer progress and the source resolution reported by mpv.
- Embedded mpv playback when built, with external IINA and in-app HLS fallbacks.
- Persistent hover previews that survive removal of the source media file.
- Download and unavailable-file badges based on current filesystem checks.
- Offline semantic search through a bundled MiniLM model.
- Concierge filters playable suggestions by time remaining, with a local fallback.
- On-device subtitle auto-sync for embedded text tracks and downloaded files.
- Optional Whisper subtitle generation.
- Paired, read-only Kinoir Air streaming on the local network.

The core app does not require an account or paid API. Edit a title to add
wide artwork, credits or a synopsis. Outside-library search can use a Brave
Search key.

### Title matching and HD artwork

**Scan media folders** recognises release names, season folders, specials and
numbered files. Existing links can identify a show's other episodes. Check the
proposed season for folders with only numbered videos. A two-episode file is
linked at its first episode so playback won't repeat it. For remakes, include
the release year in parentheses or use the Dates field. A TVmaze show ID or
exact Wikipedia page overrides the title search. Tied matches need review.
Library health flags franchise summaries, ambiguous articles and short-film
descriptions that conflict with a feature-length file. Review a flagged title
and use Auto-fill to retry a search with its saved runtime before saving.

The Mac looks up clean titles, years and public IDs through TVmaze, Wikipedia,
Wikidata and Cinemeta. A known runtime can help distinguish editions. The
artwork service never sends video files or local paths to image providers.
TVmaze and MetaHub provide posters, wide backdrops and episode stills. Alternate
episode images from TMDB are used only when both catalogues agree on the
series, episode title and number. The Mac
saves full-size images separately from the library and generates smaller WebP
copies for scrolling and Air. Image quality depends on the available source.
Missing stills fall back to the show's backdrop. Custom covers take priority.

New and existing matched titles are checked after a library save, including at
startup. Use **Settings → Library health → Refresh artwork** to recheck sooner.
A refresh reuses saved images and leaves watch history and media links alone.
Uploaded JPEG, PNG and WebP covers up to 16 MiB and 36 megapixels have a
full-resolution local copy. An exported JSON library includes the portable
cover, so copy the artwork folder as well to transfer the originals.

## Run from source

Requirements:

- macOS 12 or newer
- Node.js 22 or newer

```sh
npm install
npm start
```

The Electron process starts its own private local server. The old Python and
double-click browser launchers have been removed so there is only one supported
runtime path.

## Optional components

Kinoir detects installed copies and keeps them outside the core package:

- **Ollama** — local AI Concierge. Kinoir starts an installed service when
  needed; model downloads begin only after explicit confirmation in Settings.
- **IINA** — native playback for MKV and other formats.
- **libmpv** — embedded playback with Kinoir's native controls. Source builds
  need the native module compiled as described below; installing IINA alone
  does not enable the embedded player.
- **Whisper.cpp** — local subtitle transcription. A compatible model may be
  downloaded on first use.

Settings shows the status of playback, voice and local AI components. The
embedded player needs a matching native module and libmpv.

### Concierge and reviews

Choose local Ollama or supply an OpenAI or Anthropic key in Settings. Cloud
providers receive the conversation and relevant title metadata. Rotten Tomatoes
score lookup uses provider web search with source and range checks. Treat
scores as estimates and use the dated link to verify them. Review text opens
in the browser, with an explicit Epoch option on Mac. A missing season score
stays blank.

Google Antigravity is an opt-in Concierge adapter. To try it with a Gemini key,
install the Python SDK in a separate environment using `uv`, then select Google
Antigravity SDK in Settings. This provider can incur charges.

```sh
pack="$HOME/Library/Application Support/Kinoir/packs/antigravity"
uv venv --python 3.12 "$pack"
uv pip install --python "$pack/bin/python3" google-antigravity==0.1.24
```

`KINOIR_ANTIGRAVITY_PYTHON` can point at an existing environment's interpreter.
The adapter starts a disposable process for each request with tools and
subagents disabled, one model call and a 45-second timeout. It has no ratings
search integration.

### Embedded player setup (macOS)

Install the Xcode command line tools, a Node installation with headers, and
Homebrew mpv, then compile the module for the architecture running Electron:

```sh
brew install mpv
npm run build:mpv-embed
npm start
```

The module loads libmpv from Homebrew or a managed `mpv/current/lib` pack.
Kinoir’s embedded player uses libmpv and native AppKit controls. Rebuild the
module after editing the player sources in `native/`. Each target architecture
needs a matching module and an available libmpv installation or managed pack.

Move the pointer to reveal the timeline and playback controls. Series playback
shows the series title above the season, episode number and episode title.
**Next** advances the playing series, including while browsing the library in PiP.
Open the list beside the title to choose a playable episode by season or return
to the previous available episode. The same menu lists chapters when the file
contains them. Page Up and Page Down jump to the previous or next chapter.
Chapter marks appear under the timeline. Hover over it to see the time and
chapter at the pointer while playback continues.
At the end of an episode, **Settings → Play the next episode** controls the
Up Next countdown. Choose 5, 8 (default), or 15 seconds, or choose **Only when
I choose Play now**. Cancel returns to the episode details. In PiP, the prompt
appears in the library and Play now keeps the next episode floating.

If a local file takes 12 seconds to open or playback spends 12 seconds buffering,
Kinoir offers **Retry**, **Open in another player**, and **Back** (Dismiss in PiP).
You can leave the prompt open while the file loads. Playback resumes automatically
when data arrives. Retry starts the same file at its last reported position.

Open the gear to adjust playback. Escape closes settings first.

- **Video** has clockwise rotation (0°, 90°, 180°, 270°), fit or fill,
  independent horizontal and vertical flips, and playback speed. Rotation,
  picture size and flips are saved for the display named in the panel. Moving
  the video or PiP window to another display restores that display’s settings.
  On upgrade, the first display used inherits the previous rotation. Other
  displays start at 0°, Fit, with both flips off. Choose 0° to use the file’s
  own orientation.
- **Audio** selects a track and an output device, including HDMI or Bluetooth
  outputs that mpv reports. **System default** follows the Mac’s output.
  Adjust **Audio delay** in 50 ms steps to line up sound with a projector.
  Positive values play the sound later. **Reset** returns the delay to zero.
- **Subtitles** selects a track or turns captions off, adjusts text size and
  delay, and opens online search. Positive delay shows subtitles later.

Playback uses simple fullscreen on the current display. `F` or double-click
toggles fullscreen, `P` toggles PiP, `N` advances to the next episode, and
`Shift+S` opens subtitle search. Display sleep is prevented during playback
and allowed again on pause, EOF or close.

While Kinoir is the active media app, the Mac’s media keys, AirPods and
**Control Center → Now Playing** can control play/pause and advance to the next
available episode. This works in the embedded player and its floating PiP window.
Now Playing shows the title, episode and playback position. Closing the player or
reaching the end of playback clears the session.

### Subtitle auto-sync

Select a text track, then open **Player settings → Subtitles → Auto-sync**.
The player samples speech from the selected audio track locally, with no
transcription or audio upload. **Cancel** stops analysis, **Undo** restores the
previous delay and rate, and **Reset** sets the delay to zero and rate to 1.
Adjustments are scoped to the current track and playback session. A change to
the selected audio or subtitle track cancels pending work.

- **Find subtitles online** includes an **Auto-sync to speech on this Mac**
  checkbox, enabled by default. Search and download use OpenSubtitles. A
  different download is saved alongside any existing translation.
- For automatic matching of local tracks on playback, turn on **Auto-sync
  local subtitles to speech when a track opens** in Settings.
- The player samples up to six 44-second sections, looking for a common shift
  within 12 seconds and evidence of steady drift, including 24/25 fps changes.
  At least three usable sections must agree. Silence, sparse dialogue, dubbing,
  different edits and image-only subtitles can prevent a match. Keep manual
  delay available for those cases.
- Download cloud-only Drive media first. Sync runs in the embedded Mac player.
  Air, IINA and the Google Drive web player manage their own timing.

## Library data

New packaged installs store writable data in `~/Movies/Kinoir`:

```text
Kinoir/
├── Media/
└── library/
    ├── library.json
    ├── watch.json             # optional, personal
    ├── artwork/               # original images, card images and index.json
    ├── previews.jsonl         # generated mapping
    └── previews/              # generated clips
```

Existing installations continue using `~/Movies/Linkflix` automatically when
that legacy folder is present and no Kinoir folder exists. Kinoir does not move,
rewrite, or delete the old library.

Local paths are never included in Kinoir Air library responses. Removing a
video does not remove its metadata, cover, watch history, or preview. The app
shows the title as unavailable and offers a relink workflow.

Do not commit personal `library.json`, `watch.json`, generated artwork or preview files.

## Kinoir Air

Air is disabled by default. Enable it in Settings to generate a rotating pairing
link and QR code. A paired device can browse, stream, and use the Concierge, but
cannot edit the library, scan folders, generate previews/subtitles, or write data
to the Mac.

Air publishes the first playable HLS segment while the rest of the film is
being prepared. The resolution menu offers only sizes below the source, up to
1080p and 720p. Seeking beyond the prepared range starts a new stream at that
position. Lowering the resolution reduces traffic from Mac to viewer. A
mounted Drive file still supplies its original bytes to the Mac. For link-only
titles, Google controls quality in its player.

Disable Air when it is not in use. Pairing is intended for trusted private Wi-Fi,
not direct exposure to the internet.

## Development

```sh
npm run check
npm test
npm run build:mpv-embed
npm run test:mpv-embed # macOS GUI smoke test; requires ffmpeg on PATH (or FFMPEG_PATH)
npm run test:mpv-embed -- --check-ui  # AppKit controls and rendered pixels, macOS 14.4+
npm run test:sub-sync  # local Samantha voice, speech timing, drift, undo and track replacement
npm run test:air       # hidden Electron player, generated 1080p film, seek and quality changes
npm run test:player-flow # slow open, damaged file, Retry, manual and timed Up Next
npm run test:player-flow -- --check-ui  # native episode picker and Now Playing commands in PiP
npm run dist           # unsigned local arm64 .app directory
npm run dist:release   # arm64 + x64 DMG/ZIP release artifacts
```

The native smoke test opens a disposable Electron window and generates its own
clips and temporary app data. It checks episode replacement, fullscreen, PiP,
pause/resume, EOF and teardown without loading your library. The optional UI
check uses a chaptered four-corner chart to verify rotations, flips, seek previews,
chapter jumps and audio output and delay. It checks episode switches with AppKit’s
Prefer Tabs set to Always in the test process and samples the video after each switch. With
two displays connected, it also moves the video and PiP window between them
and checks the restored picture settings. Keep
the test window on the active Space for the compositor checks. To run against a
local build, set `KINOIR_SMOKE_APP` to its .app path. Set `KINOIR_SMOKE_CAPTURES`
to a directory to save test-window images.

Release builds automatically use an available Apple signing identity. Public
distribution still requires the maintainer's Developer ID certificate and Apple
notarisation credentials; those credentials must never be committed.

The repository intentionally excludes downloaded models, optional application
packs, generated previews, personal library data, `node_modules`, and `dist`.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Please use
GitHub's private security-advisory flow for vulnerabilities rather than filing a
public issue. Dependency and optional-tool licensing notes are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

Kinoir source code is available under the MIT License. See [LICENSE](LICENSE).
