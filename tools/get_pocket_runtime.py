"""Rebuild Kyutai Pocket TTS browser modules from the pinned ONNX package."""
import base64
import hashlib
import io
from pathlib import Path
import tarfile
from urllib.request import urlopen

DOCS = Path(__file__).resolve().parents[1] / "docs"
OUT = DOCS / "engine" / "pocket"
LICENSES = DOCS / "licenses"


def package(name, version, integrity):
    url = f"https://registry.npmjs.org/{name}/-/{name}-{version}.tgz"
    with urlopen(url, timeout=120) as response:
        data = response.read()
    if base64.b64encode(hashlib.sha512(data).digest()).decode() != integrity:
        raise SystemExit(f"Checksum mismatch for {name}-{version}")
    return tarfile.open(fileobj=io.BytesIO(data), mode="r:gz")


OUT.mkdir(exist_ok=True, parents=True)
LICENSES.mkdir(exist_ok=True, parents=True)
with package("pocket-tts-onnx", "0.1.0",
             "54bVi/F5oprVyIP86Jw32PobUVdsrOlywZUf5QNNj2UPWDctMTGq7v6QptGPW/Gn3XmKC0SjBhup/lxlGKNSNQ==") as src:
    (LICENSES / "Pocket-CC-BY-4.0.txt").write_bytes(src.extractfile("package/LICENSE").read().rstrip() + b"\n")
    for name in ["tts.js", "text.js", "sentencepiece.js"]:
        js = src.extractfile(f"package/dist/{name}").read().decode().split("//# sourceMappingURL")[0]
        # Resolve the package's two internal imports without a bundler. Don't retain
        # old voice prompts after the user deletes or replaces a cloned voice.
        js = js.replace('import { executionProviders } from "#platform";', 'const executionProviders = ["wasm"];')
        js = js.replace('from "#ort"', 'from "../ort/ort.wasm.min.js"')
        js = js.replace('clonedVoices = new Map();', 'clonedVoices = new WeakMap();')
        header = "// Adapted from thewh1teagle/pocket-tts-onnx 0.1.0 (CC BY 4.0). See tools/get_pocket_runtime.py.\n"
        (OUT / name).write_bytes((header + js.rstrip() + "\n").encode())
