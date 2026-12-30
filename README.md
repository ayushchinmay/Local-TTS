# Local-TTS

[Open Local-TTS](https://ayushchinmay.github.io/Local-TTS/)

Local-TTS learns a voice from one spoken sentence and reads text aloud in it. Choose a **Speech model**
at the top of the page. Recording, voice cloning and speech generation all run on the visitor's device.
The site has no inference server. Neither the recording nor the text is sent to a model provider.

| Model | Speech | Cloning | First use |
| --- | --- | --- | --- |
| [NeuTTS Mini 1](https://huggingface.co/neuphonic/neutts-mini-1) (default) | English, French, German, Spanish, Italian, Portuguese, Korean. Word highlighting. | Recording and exact transcript | 128 MB of model files, plus the runtime |
| [Kyutai Pocket TTS](https://huggingface.co/kyutai/pocket-tts) | English in this demo. Passage highlighting and adjustable voice variation. | Recording alone | About 193 MB including the runtime, plus 39 MB the first time you clone |

## Listen without recording

Choose a model, select **Download the model**, then go to **Make it speak**. NeuTTS includes
Amelia and Oscar. Pocket includes Anna, Michael and Alba. Start with **Anna**, **Balanced**
and **1×** to hear Pocket's natural timing. You can switch models without losing the text.

Pocket's **Voice variation** changes the sampling temperature. **Low** (0.15) favors consistency,
**Balanced** (0.30) is the default and **High** (0.55) can add variety but may change pronunciation.
Try a question followed by its answer, or a short passage of dialogue. Readings can vary.

## Compare the same voice

1. Download a model and record a clean 5 to 8 seconds in English, the language both models support.
   Use the rhythm and energy you want to hear. Only clone yourself or someone who has given you permission.
2. Train the voice, enter a short question and reply, then choose **Read it aloud** and **Save audio**.
3. Switch models in the same tab. The recording and custom text stay available. Confirm permission and
   train the second model on that recording. For NeuTTS the transcript must match what you said.
   Each model stores a separate voice on your device. You can delete either one independently.

A blank line adds a longer pause. **Speaking speed** adjusts playback and the saved WAV together,
preserving pitch. Both engines infer emphasis from the text and reference.

## Read a document

1. Load a model and choose a voice. Under **Make it speak**, paste the whole document or choose
   **Open .txt file** for a UTF-8 plain text file. For Word and PDF documents, copy the text.
2. Check the word count and rough reading time. A 3,033-word document fits in one reading.
   Choose **Read it aloud** once. The app splits the text into short passages and plays them in order.
3. Follow the highlight as you listen. On desktop the wider reader shows upcoming passages
   and scrolls to keep your place. Use **Pause** and **Resume** to control playback. Speech
   generation continues while paused. The progress bar follows playback, and the message below
   the text tracks generation.
4. When all passages are ready, **Save audio** downloads one WAV. You can save before playback ends.
   Keep this tab open until the download finishes. **Stop** cancels any remaining generation, and
   switching models clears the current output.

The document stays in the tab. The app does not save your text or position when you close it.
Long readings use more memory. Each minute of the final 24 kHz mono WAV takes about 2.9 MB.

### Returning visitors

Pocket TTS replaces Hojo. The demo no longer supports Mandarin. If Hojo was selected, the page
opens with NeuTTS. Previously saved NeuTTS and compatible English Pocket voices still work.
A Hojo voice cannot be used by either model. To use that voice in Pocket, train it from the
original recording. The optional cleanup button at the bottom of the page removes only the
retired Hojo files and voice, after confirmation.

## How it works

- Serve `docs/` on HTTPS, including GitHub Pages. The service worker in `docs/sw.js` adds
  the isolation headers needed for browser threads. The first visit can reload once. Pocket
  can also run on one thread if isolation is unavailable, with slower generation.
- `docs/app.js` remembers the last model and runs one worker at a time. Switching stops speech
  and releases the previous worker. Both engines cache model data in the browser when storage permits.
- `docs/engine-worker.js` uses the NeuTTS C++ runtime compiled to WebAssembly with reporting
  disabled. The three models are split into 8 MB parts in `docs/models/`.
- `docs/pocket-worker.js` runs the standard English Pocket TTS model on the CPU with ONNX Runtime Web.
  It retrieves [a fixed ONNX export](https://huggingface.co/thewh1teagle/pocket-tts-onnx/tree/110f5251188e9407b4f724acdd8b0dfd0b20692a/en)
  from Hugging Face and verifies each file's length and SHA-256 before use. The preset voices are
  included in `assets.json`. Only training needs `encoder.onnx`. Requests for these files contain
  no recording, voice embedding or document text.
- Training encodes a reference once without fine-tuning. Cache Storage keeps a NeuTTS voice
  with its transcript, or a Pocket voice embedding. Treat these features like a
  recording. The original clip lasts only for the current page. Clearing site data removes
  saved voices and downloads.
- `docs/speech.js` groups short sentences for context and bounds long requests. `docs/worker-api.js`
  accounts for existing silence before adding pauses. A streaming overlap-add algorithm adjusts
  speed. `docs/player.js` stores the result as 16-bit PCM, queues about eight seconds of Web Audio
  at a time and builds the WAV from the same samples. Playback can start while the rest is generated.
  If a slow device runs out of audio, playback waits for two seconds of speech or the end of the
  reading before resuming. This wait adds no silence to the WAV.

Use a current browser with WebAssembly SIMD. The two-model flow has been tested in desktop Edge.
Pocket can be slow on phones. In-app browsers can
block service workers, so open the demo directly in your browser.

## Run it here

    python -m http.server 8123 --directory docs

Then open http://localhost:8123.

## Checks

Run the prompt, model integrity, variation, document splitting, tempo and playback tests with Node 24.

    node --test engine/speech.test.mjs engine/pocket.test.mjs engine/player.test.mjs

The optional browser test uses a fresh Chromium profile, serves the site on loopback, loads the real
models and checks 3,033-word input, pause and resume, all three Pocket voices, WAV export,
model switching and cache reuse. With a permitted English clip and transcript it also tests
cloning, persistence and deletion. Add `--channel msedge` to use installed Edge.

    python -m pip install playwright
    python -m playwright install chromium
    python tools/test_browser.py
    python tools/test_browser.py --clip sample.wav --transcript "The exact words in the recording."

## Rebuild

The checked-in site is ready to serve. To refresh the pinned ONNX Runtime Web and Pocket browser
modules and their notices, run these commands with Python 3.10 or later.

    python tools/get_ort_runtime.py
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
use [CC BY 4.0](docs/licenses/Pocket-CC-BY-4.0.txt). The browser build uses local imports and
allows unused cloned voice prompts to be garbage collected. [Kyutai's English presets](https://github.com/kyutai-labs/pocket-tts/blob/main/pocket_tts/utils/utils.py)
use recordings by Alba MacKenna (Alba) and from the VCTK corpus (Anna and Michael).
See the [voice credits](https://huggingface.co/kyutai/tts-voices) and [model usage terms](https://huggingface.co/kyutai/pocket-tts).

Microsoft ONNX Runtime Web 1.29.0 is included under its [MIT licence](docs/licenses/ORT-LICENSE.txt)
with [third-party notices](docs/licenses/ORT-ThirdPartyNotices.txt). Disclose synthetic speech when sharing it.
