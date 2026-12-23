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

- Films and shows with wide pictures, posters, descriptions and search.
- One look, Moonlight. A picture fills the window and strips run from edge to edge. In a
  strip, width means time, a white line marks where you are and gold bars mark ad breaks.
- Movies and Shows are lists of names. Point at one and its picture fills the page.
- Channels turns playable files and your own selections into a live TV guide.
- Title pages with episode descriptions, audience and critic scores, and links to reviews.
- A loading bar while a film arrives from Google Drive, and a head start on title pages.
- Lamp, the player, shows chapters, what is loaded and the resolution of the source.
- Embedded mpv playback when built, with external IINA and in-app HLS fallbacks.
- On-demand previews up to 1080p with an independent clip and still cache.
- Download and unavailable-file badges based on current filesystem checks.
- Offline semantic search through a bundled MiniLM model.
- Concierge answers questions about your library. Help me pick deals out titles to keep
  or skip, then helps you choose between the ones you kept.
- On-device subtitle auto-sync for embedded text tracks and downloaded files.
- Optional Whisper subtitle generation.
- Kinoir Air pairs phones for local streaming, remote control and in-film questions.

The core app does not require an account or paid API. Edit a title to add
wide artwork, credits or a synopsis. Outside-library search can use a Brave
Search key.

### Title matching and HD artwork

**Scan folders** recognises release names, season folders, specials and
numbered files. Existing links can identify a show's other episodes. Check the
proposed season for folders with only numbered videos. A two-episode file is
linked at its first episode so playback won't repeat it. For remakes, include
the release year in parentheses or use the Dates field. A TVmaze show ID or
exact Wikipedia page overrides the title search. Tied matches need review.
**Check library** lists duplicates, missing episodes and wrong matches: franchise
summaries, ambiguous articles and short-film descriptions that conflict with a
feature-length file. Open a flagged title and choose **Fill in from the web** to
search again with its saved runtime before saving.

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
startup. Use **Settings → Library → Refresh artwork** to recheck sooner.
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

- **Ollama**: a local AI for the Concierge. Kinoir starts an installed service when
  needed. A model is downloaded only when you ask for it in Settings.
- **IINA**: a second player for files the embedded one cannot open.
- **libmpv**: embedded playback with Kinoir's native controls. Source builds
  need the native module compiled as described below; installing IINA alone
  does not enable the embedded player.
- **Whisper.cpp**: local subtitle transcription. A compatible model may be
  downloaded on first use.

Settings says what it found: IINA under **Playback**, Whisper under **Subtitles**
and Ollama under **Concierge**. The embedded player needs a matching native module
and libmpv.

### Concierge and reviews

Choose local Ollama, or add a Gemini, Anthropic or OpenAI key under
**Settings → Concierge → Services**. Each service has a model for talking and one
for small jobs. Cloud providers receive the conversation and relevant title metadata. Rotten Tomatoes
score lookup uses provider web search with source and range checks. Treat
scores as estimates and use the dated link to verify them. Review text opens
in the browser, with an explicit Epoch option on Mac. A missing season score
stays blank.

Google Antigravity is an opt-in Concierge adapter. To try it with a Gemini key,
install the Python SDK in a separate environment using `uv`, then select
Antigravity under **Settings → Concierge**. This provider can incur charges.

```sh
pack="$HOME/Library/Application Support/Kinoir/packs/antigravity"
uv venv --python 3.12 "$pack"
uv pip install --python "$pack/bin/python3" google-antigravity==0.1.24
```

`KINOIR_ANTIGRAVITY_PYTHON` can point at an existing environment's interpreter.
The adapter starts a disposable process for each request with tools and
subagents disabled, one model call and a 45-second timeout. It has no ratings
search integration.

### Previews

Choose **Preview** beside Play on Home or on a title page. The ten-second
clip has its own playback controls and leaves Continue Watching untouched.
Hover and keyboard focus keep the artwork still. Press Escape to close.

Kinoir samples four excerpts, preserves audio when present and fits the
picture inside 1920 × 1080 without upscaling. The first request for a new
preview may read parts of an online-only Drive video. On startup, Kinoir
can prepare or upgrade up to three locally available titles in the background.
**Run lighter** under **Settings → Library** turns this off. Existing clips remain
playable when their original source has moved. On a title page, **More actions
(the three dots) → Make a new preview** replaces a clip from another copy of the film
or an episode.

**Settings → Playback → Preview clips** shows the active folder. By default
clips are in `library/previews` with `library/previews.jsonl` beside the folder.
The desktop preference `previewFolder` can point to an existing absolute
folder on a mounted Google Drive. In this case the MP4s, JPEG stills and
`previews.jsonl` all live together in that folder. The index contains title
IDs and clip metadata. Keep it separate from the Ads folder. Scans skip
both configured folders. If Drive is disconnected, reconnect it to access
the stored clips. The library, watch history and keys stay on the Mac.

### Ask the Film and Moments

Press **A** or click the speech bubble during embedded playback. Ask uses
Gemini Helium (`gemini-helium`) by default. Change it under **Settings → Concierge →
Who answers Ask the Film**. Each service uses its model for talking. **Same as the
Concierge** uses whichever service answers there.

On each question Kinoir sends the question, title, cast, episode and selected
subtitle lines ending at or before the playhead. Gemini, Claude and GPT
can also see the paused picture as a JPEG. The player takes it, so this works
for films that are only on Google Drive too. Ollama and Antigravity get text only. The prompt asks the model to avoid
spoilers. Models can still be wrong or know the ending. Click a cited line to
replay it, or press **R** to hear the last line with subtitles.

On a show page, **Previously on** tells the story so far before you
carry on. Kinoir uses up to 60 earlier episodes marked watched with
descriptions, skipping gaps and the resume episode itself. Opening the tab
sends just those episode numbers and shortened synopses to the Ask the Film
provider. The answer stays in memory. Without an answer, the descriptions of the last
three episodes you watched are shown instead. Changing episodes no longer marks the previous episode finished.
Completing playback or marking it watched still counts.

**Suggest groups**, above the full list, uses the Concierge's service.
Each section (Home, Movies or Shows) has its own suggestions. This action sends
the first 300 matching titles with their type, year, genres and tags. Names
are limited to three words and 22 characters. Each group needs at least three
distinct titles. If no service answers, Kinoir looks for groups by
length or decade on this device. Rename or remove single groups, or choose
**Remove suggested groups** to keep just your own. **New group** makes one from a
sentence such as "Under 100 minutes and tense". None of this changes media filenames or
the library catalogue.

You can also configure a keyed provider with Kinoir closed. Pipe one API key
on standard input to `Kinoir --configure-ask gemini gemini-helium` using the
executable inside the app bundle. The command accepts `gemini`, `anthropic`
or `openai` followed by the chat model ID. It stores the key using Electron's
encrypted storage and exits without opening the library. Keep keys out of
command-line arguments.

Type in Search and turn on **Search moments** to find lines people say.
Results use SRT and VTT files beside a film and the text tracks opened since Kinoir
started, kept in memory. Click a result to play the line. The first twelve matches
show their picture when the film is on this Mac. There is no background transcription or full
scan of online-only Drive files.

### Channels and breaks

**Channels** builds a looping guide from films and episodes on this Mac or a
mounted Drive. Estimated slots use 100 minutes for movies and 24 minutes for
episodes until a runtime is known. Join at the clock position or start over.
Use **Edit channels** to save a selection of titles. **Old TV look** adds
scanlines. Tuning a channel leaves regular resume positions alone.

| Key | In the embedded player |
| --- | --- |
| 1–9, 0 | Tune a numbered channel or return to the last one while watching TV |
| Up / Down | Change channel |
| G, Return | Open the guide or restart the current title |
| B | Cut to ads or return to the film |
| Control+B | Queue or cancel a break about ten minutes ahead |
| S during a break | Skip a clip when allowed |
| M during a break | Mute or unmute both the clip and the film |
| I | Skip the indicated intro or credits |

Ads start disabled. In **Settings → Ads**, choose a folder of browser-playable
MP4, M4V, MOV or WebM clips, including folders synced by Drive for desktop. Then set
where ads show (channels, films, shows), how many there are in a break, how often a
break comes, when a clip can be skipped, and whether a “We’ll be right back” card comes
first. The ads button in the player can cut at once or wait for a gap in dialogue, and
play one break or go on until you come back. The film stays
loaded during breaks and resumes three seconds before the cut if it was playing.
Pause remains available as usual. A manual cut also suppresses automatic
markers within 90 seconds of that cut.

Shuffle plays the whole folder before repeating and carries unused clips
across breaks in the same session. Leaving during the card consumes no clip.
**Volume → As loud as the film** measures up to 30 seconds of local audio with FFmpeg
and turns loud clips down. When a measurement is unavailable, Kinoir uses
conservative estimates. Both are on unless you change them. The phone and Mac share mute
and volume during breaks. Up to 16 MiB of the next clip is read ahead, so breaks start
without a wait.

The **Ad breaks** tab on a title overrides the regular film or episode schedule.
Shows can break every 10 or 15 minutes or at halfway. Films can break every
30, 45 or 60 minutes. Automatic markers favour chapters and gaps in dialogue,
leaving the first and last 15 minutes of a film or four minutes of an episode clear.
**Find natural breaks** checks a downloaded film for fades near the proposed
times. Drag a gold bar along the strip to move it or off the strip to remove it, and
click the strip to add one. The player's own timeline shows the same bars, on the
colours of the film when it is on this Mac. These features require the embedded Mac
player.

### Episodes and Google Drive

A film that is only on Google Drive opens behind its picture and a loading bar. The solid
part of the bar has arrived, the faint part is on its way. Kinoir asks Drive for the few
pieces a player opens with in large requests, because Drive answers one request per file at
a time and takes seconds to start each. Title pages, and Home for the title you watched
last, fetch those pieces before you press Play. Kinoir also remembers how far into the
file you were, so resuming fetches the right piece at once. While a film plays, it reads
ahead.

If Drive sends nothing for 20 seconds, Kinoir says so and offers **Try again**, **Download
it first** and, for other files, **Open in another player**. You can leave the message
open: the film starts as soon as the file arrives. If playback has to wait that long for
more data, you get the same choices.

**Settings → Playback** has the next episode countdown, intro and credit
skipping, and how much of the next episode is loaded early. Named chapters can offer a skip
button on the Mac and phone. For downloaded shows, Kinoir also compares the
opening and closing audio against a neighbouring episode in the same season.
This runs locally. Different music, dialogue over the theme or short intros
can prevent a match. Skips stop at the next chapter or the end of the matched
audio, so separately marked post-credit scenes remain playable. The default
is to show the button. Automatic mode skips a section once, so you can rewind.
Channels keep manual skips to avoid jumping forward in the schedule.

During the last two minutes, Kinoir reads up to 16 MB of the next episode
from Drive for desktop. Choose 8, 16, 32 or 64 MB or turn this off, which also stops the
head start on title pages. The budget covers Kinoir’s read requests. Drive controls its
own downloads and cache. No second movie file is created. Switching titles cancels
pending work. This applies to the embedded Mac player using mounted Drive files.

### Embedded player setup (macOS)

Install the Xcode command line tools, a Node installation with headers, and
Homebrew mpv, then compile the module for the architecture running Electron:

```sh
brew install mpv
npm run build:mpv-embed
npm start
```

Homebrew has a ready-made mpv for Apple silicon Macs with macOS 15 or newer. On other Macs
you can try `brew install --build-from-source mpv`. Without mpv, Kinoir opens films in IINA or its own
window, and ad breaks, Ask the Film, skipping and the phone remote are not available.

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
At the end of an episode, **Settings → Playback → Next episode** controls the
countdown: 5, 8 (default) or 15 seconds, or **Wait for me**. Cancel returns to the
episode details. In PiP, the prompt appears in the library and Play now keeps the next
episode floating.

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
- **Subtitles** selects a track or turns them off, adjusts text size and
  delay, and opens online search. Positive delay shows subtitles later.

Playback uses simple fullscreen on the current display. `F` or double-click
toggles fullscreen. In the window, the video leaves a narrow strip at the top for the
window's own buttons. `P` toggles PiP, `N` advances to the next episode, and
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

- **Find subtitles online** has **Match them to the speech**, on by default. Search and download use OpenSubtitles. A
  different download is saved alongside any existing translation.
- To match local tracks whenever a film opens, turn on **Settings → Subtitles →
  Match subtitles to the speech**.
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

Air starts disabled. In **Settings → Phone**, enable access on a trusted
private network. Scan the QR code or enter the shown address and six-digit
code in a phone browser. The code and link expire after five minutes and
rotate after each pairing. Five wrong codes trigger a 30-second cooldown.
The Mac stores a fingerprint of a browser cookie. **Stay connected** lasts a day, a month
(default) or until you forget the phone, subject to browser cookie limits. Forget a
device to revoke it. Phones paired with older versions need to pair again.

A paired phone opens as a remote for whatever plays on the Mac: the timeline, pause, ten
seconds back or forward, volume, an ad break now or in ten minutes, the last line again
with subtitles, and the latest subtitles to read along. On a channel it becomes a TV remote
with number keys. **Watch on this phone** opens the library instead.

**A phone can** decides what it may do. **Control** covers the remote. **Watch** gives
read-only library browsing and streaming. **Ask** lets a phone send questions to the
selected service. With Watch and Ask on, the browser can also use the Concierge. Changes
take effect immediately. Paired browsers cannot edit titles or scan folders.

Kinoir selects a private IPv4 address, preferring Mac Wi-Fi or Ethernet and
skipping VPN tunnels. With NordVPN, allow local network access on both
devices and check local network invisibility on the Mac. Use the same
trusted Wi-Fi. Guest isolation or a firewall can still block the connection.
Kinoir does not change VPN settings. The connection uses local HTTP.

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
npm run test:moonlight # hidden walk through every page, the player, an ad break, Ask and a paired phone
npm run test:air       # hidden phone player, generated 1080p film, seek and quality changes
npm run test:player-flow # hidden: slow open, damaged file, Try again, manual and timed next episode
npm run test:player-flow -- --check-ui  # on screen: native episode picker and Now Playing commands in PiP
npm run dist           # local Apple silicon .app directory
npm run dist:release   # both disk images, each built from the last commit in a clean copy
```

The hidden tests run Kinoir with a temporary library and generated clips, without a
window, sound or internet access. Set `KINOIR_SMOKE_LIBRARY` to a library folder to
walk through its titles and artwork instead. It is only read.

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

Builds carry an ad hoc signature, so macOS asks before it opens Kinoir for the first
time. Opening without that step needs the maintainer's Developer ID certificate
(`build.mac.identity`) and Apple notarisation. Those credentials must never be committed.

The repository intentionally excludes downloaded models, optional application
packs, generated previews, personal library data, `node_modules`, and `dist`.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. Please use
GitHub's private security-advisory flow for vulnerabilities rather than filing a
public issue. Dependency and optional-tool licensing notes are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

Kinoir source code is available under the MIT License. See [LICENSE](LICENSE).
