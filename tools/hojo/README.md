# Hojo-TTS-Light V2 browser export

The site serves a prebuilt model. Only rebuild it to change the model or inspect the conversion.
This export uses the [one-step checkpoint](https://huggingface.co/HojoAI/Hojo-TTS-Light-V2/tree/b9470c5174e45d20ad04f5689a8ad9e471332058)
and [Hojo's inference modules](https://github.com/HojoAI/Hojo-TTS-Light-V2/tree/80f43bdbff93ee6af336a03cbc8832d2b770b10e).
The original checkpoint includes a speaker encoder and an audio encoder used through PyTorch.
The exporter converts both and the generation pipeline for use on a browser CPU.

## Build

Use a fresh Python 3.12 virtual environment. Run from the repository root, with a build directory
outside the checkout. Allow roughly 4 GB of scratch space including dependencies. No GPU is needed.

    python -m pip install torch==2.7.1 torchaudio==2.7.1 --index-url https://download.pytorch.org/whl/cpu
    python -m pip install onnx==1.19.1 numpy==2.5.5 safetensors==0.7.0 sentencepiece==0.2.1
    python tools/hojo/download.py ../hojo-build
    python tools/hojo/export.py ../hojo-build

The download script verifies weights against SHA-256 digests and export-only source files
against their pinned Git blob IDs. Use a dedicated directory you control. The exporter imports
these modules from the build directory. To iterate on packaging with unchanged float graphs,
add `--reuse` to the export command.

The script writes content-addressed parts, a manifest and the BPE vocabulary in
`docs/models/hojo/`. The Node tests flag any obsolete parts left after a rebuild. Review the
manifest and remove only unreferenced generated files before committing. Binary versions and
CPU kernels may affect the exact exported bytes.

## Demo voices

The checked-in Hojo prompts are derived from speech synthesized by the bundled NeuTTS Amelia
and Oscar presets. To regenerate them after exporting, use the following commands with Edge installed.

    python -m pip install playwright onnxruntime==1.23.2
    python tools/hojo/presets.py ../hojo-build --channel msedge
    node --test engine/hojo.test.mjs engine/speech.test.mjs
    python tools/test_browser.py --channel msedge

The script starts an ephemeral loopback server, uses a fresh browser profile and leaves the
intermediate synthetic WAV files in the build directory. It only writes the two encoded prompts
to `docs/voices/`. Never include personal recordings or someone else's voice in the build.

## Runtime

1. The browser resamples a permitted recording to 24 kHz mono. The reference graph emits 64
   acoustic features per 80 ms frame and a 256-value speaker embedding. The speaker branch
   uses a maximum of eight seconds at 16 kHz. The original STFT is expressed as two real
   convolutions in a single pass. Only cloning needs this graph.
2. The prompt graph combines the fixed instruction, speaker, reference frames and text, and
   computes the speaker conditions for the diffusion head. The JavaScript tokenizer uses
   NFKC normalization, SentencePiece BPE ranks and UTF-8 fallback for ordinary text.
3. The step graph handles the complete prompt once, then one frame per call with cached
   keys and values. It applies the checkpoint's distilled guidance of 2.0, one Euler step
   and stop threshold of 0.3. The streaming audio decoder carries 18 states across frames.
4. Weights are stored as signed 8-bit values with channel scales. ONNX Runtime expands
   constants on load. Activations stay in floating point. The browser needs more working
   memory than the 192 MB initial transfer and 70 MB optional download suggest.

These components are specific to the pinned V2 checkpoint. Changing weights, dimensions
or tokenizer can require a new saved-voice format, worker and test vectors.
