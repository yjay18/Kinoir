# Third-party notices

Kinoir's MIT license covers original project code only. Distributed builds
also contain or interact with separately licensed software and models.

## Included in the core build

| Component | License |
| --- | --- |
| Electron | MIT |
| hls.js | Apache-2.0 |
| [Phosphor Icons](https://phosphoricons.com) | [MIT](css/icons/LICENSE) |
| qrcode | MIT |
| sharp | Apache-2.0 |
| @img/sharp-libvips | LGPL-3.0-or-later |
| ONNX Runtime (onnxruntime-node) | MIT |
| [Silero VAD v6.2](https://github.com/snakers4/silero-vad/tree/v6.2) | [MIT, Silero Team](electron/assets/silero-LICENSE) |
| Transformers.js | Apache-2.0 |
| ffmpeg-static / its FFmpeg executable | GPL-3.0-or-later |
| sentence-transformers/all-MiniLM-L6-v2 model files | Apache-2.0 |

`electron/assets/silero-v6.2.onnx` is the unmodified
[upstream model](https://github.com/snakers4/silero-vad/blob/v6.2/src/silero_vad/data/silero_vad.onnx)
with SHA-256 `1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3`.

The complete license texts supplied by npm packages remain in their respective
package distributions. Release maintainers should re-audit transitive licenses
whenever dependencies or bundled binaries change.

## Optional, separately installed software

Kinoir can discover and launch Ollama, IINA, and Whisper.cpp. They are not part
of the core Kinoir package and remain governed by their own licenses and
distribution terms.

No optional application's binary should be committed to this repository or
included in a release without a separate license and redistribution review.

## Metadata and images

Kinoir looks up public catalogue entries and artwork at runtime using
[TVmaze](https://www.tvmaze.com/api), [Wikipedia](https://en.wikipedia.org),
[Wikidata](https://www.wikidata.org), [Cinemeta](https://v3-cinemeta.strem.io/)
[MetaHub](https://images.metahub.space/) and [TMDB](https://www.themoviedb.org/).
Downloaded posters, backdrops
and stills stay in the user's library and are excluded from application builds.
