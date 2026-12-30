# Local-TTS

[Open Local-TTS](https://ayushchinmay.github.io/Local-TTS/)

Local-TTS learns a voice from one spoken sentence and reads text aloud in it. Choose a **Speech model**
at the top of the page. Recording, voice cloning and speech generation all run on the visitor's device.
The site has no inference server. Neither the recording nor the text is sent to a model provider.

| Model | Speech | Cloning | First use |
| --- | --- | --- | --- |
| [NeuTTS Mini 1](https://huggingface.co/neuphonic/neutts-mini-1) (default) | English, French, German, Spanish, Italian, Portuguese, Korean. Word highlighting. | Recording and exact transcript | 128 MB of model files, plus the runtime |
| [Kyutai Pocket TTS](https://huggingface.co/kyutai/pocket-tts) | English in this demo. Adjustable voice variation and passage highlighting. | Recording alone | About 193 MB including the runtime, plus 39 MB the first time you clone |

## Compare the same voice

1. Download a model and record a clean 5 to 8 seconds. Use the rhythm and energy you want to hear.
   Only use your own voice or one you have explicit permission to clone.
2. Train the voice, enter a short question and reply, then choose **Read it aloud** and **Save audio**.
3. Switch models in the same tab. The recording and typed text stay available. Confirm permission and
   train the second model on that recording. Each model stores its own voice locally and can delete it independently.
   An older saved NeuTTS voice still works with NeuTTS. After reloading, you need the recording again to use it with Pocket.

Start at **1×** to hear the model's timing. A blank line creates a longer pause. **Speaking speed** changes
the playback and saved WAV together while preserving pitch. Pocket's **Voice variation** adjusts the sampling
temperature (0.15, 0.30, 0.55). Try High for a livelier reading and Balanced or Low if words drift.
Each new Pocket reading can vary. These settings cannot guarantee a particular emphasis or exact timing.

## How it works

- **Deployment.** Serve `docs/` on HTTPS, including GitHub Pages. The service worker in `docs/sw.js` adds
  the isolation headers needed for threads. The first visit can reload once. Pocket can run on one thread
  if isolation is unavailable.
- **Models.** `docs/app.js` remembers the last model and runs one worker at a time. Switching stops speech
  and releases the previous worker. `docs/engine-worker.js` uses the NeuTTS C++ runtime compiled to WebAssembly
  with reporting disabled. Its three models are split into 8 MB parts in `docs/models/`.
  `docs/pocket-worker.js` uses ONNX Runtime Web on CPU and fetches a pinned
  [English ONNX export](https://huggingface.co/thewh1teagle/pocket-tts-onnx/tree/110f5251188e9407b4f724acdd8b0dfd0b20692a/en)
  from Hugging Face. It checks SHA-256 before using each file. Model files are cached when browser storage permits.
- **Voice storage.** Training encodes a reference once without fine-tuning. Cache Storage keeps a NeuTTS
  voice with transcript, or a Pocket conditioning vector, in separate caches. The raw recording lasts only
  for the current page. Clearing site data also removes saved voices and model downloads.
- **Delivery.** `docs/speech.js` groups short sentences for context, bounds long requests and limits extended
  near-silence in Pocket audio. `docs/worker-api.js` accounts for existing quiet before adding pauses. A streaming
  overlap-add algorithm adjusts speed. The same 24 kHz samples go to Web Audio and the WAV writer.

Use a current browser with WebAssembly SIMD. The two-model flow has been tested in desktop Edge.
Pocket needs more memory than NeuTTS. On phones, open the link in the phone's own browser.
In-app browsers may block service workers.

## Run it here

    python -m http.server 8123 --directory docs

Then open http://localhost:8123.

## Checks

Run the phrase, silence and tempo tests with Node 24.

    node --test engine/speech.test.mjs

The optional browser test uses a fresh Chromium profile, serves the site on loopback, downloads the real
Pocket weights and checks playback, WAV export, model switching and cache reuse. With a permitted English
clip and transcript it also tests cloning, persistence and deletion. Add `--channel msedge` to use installed Edge.

    python -m pip install playwright
    python -m playwright install chromium
    python tools/test_browser.py
    python tools/test_browser.py --clip sample.wav --transcript "The exact words in the recording."

## Rebuild

The checked-in site is ready to serve. To refresh the pinned browser runtime and notices for Pocket,
run the following command with Python 3.10 or later. It verifies the npm archives and needs no bundler.

    python tools/get_pocket_runtime.py

For NeuTTS, accept the terms on [its page](https://huggingface.co/neuphonic/neutts-mini-1), run `hf auth login`, then

    python tools/get_models.py

To rebuild the NeuTTS engine, use [emsdk](https://github.com/emscripten-core/emsdk) 7.0.5, CMake, Ninja and a clone of
[neuphonic/neutts](https://github.com/neuphonic/neutts) (`--recurse-submodules`, commit `4041ce5`).

    EMSDK=/path/to/emsdk NEUTTS_SRC=/path/to/neutts engine/build.sh

`OPT=-O1` links in seconds instead of minutes, for development. `engine/test.mjs` clones a voice and speaks with it in
Node 24.

## Licences

NeuTTS Mini 1, its runtime and the Amelia and Oscar voices are Neuphonic's. See the
[NeuTTS Open License 1.1](docs/licenses/NeuTTS-LICENSE.txt), which allows redistribution, and commercial use for
organisations with under $1 million in annual revenue, and [the other notices](docs/licenses/NOTICES.txt). This project
isn't made or endorsed by Neuphonic.

[Pocket TTS](https://github.com/kyutai-labs/pocket-tts) is by Kyutai. The weights, the
[ONNX conversion](https://huggingface.co/thewh1teagle/pocket-tts-onnx) and the adapted
[pocket-tts-onnx 0.1.0 browser code](https://github.com/thewh1teagle/pocket-tts-onnx) by thewh1teagle
use [CC BY 4.0](docs/licenses/Pocket-CC-BY-4.0.txt). The runtime script resolves imports locally and
lets old voice prompts be garbage collected. See [Kyutai's voice credits](https://huggingface.co/kyutai/tts-voices),
including Alba MacKenna (CC BY 4.0), and [the model usage terms](https://huggingface.co/kyutai/pocket-tts).
Microsoft ONNX Runtime Web 1.29.0 is included under its [MIT licence](docs/licenses/ORT-LICENSE.txt)
with [third-party notices](docs/licenses/ORT-ThirdPartyNotices.txt). Disclose synthetic speech when sharing it.
