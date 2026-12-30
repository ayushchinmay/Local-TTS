"""Reproduce the checked-in browser runtime. Only model data is fetched by visitors."""
import argparse
import base64
import hashlib
import io
from pathlib import Path
import tarfile
from urllib.request import urlopen

DOCS = Path(__file__).resolve().parents[1] / "docs"
OUT = DOCS / "engine" / "pocket"
LICENSES = DOCS / "licenses"
ORT = "1.29.0"


def download(url, filename, digest):
    if args.cache and (args.cache / filename).exists():
        data = (args.cache / filename).read_bytes()
    else:
        with urlopen(url, timeout=120) as response:
            data = response.read()
    if digest.startswith("sha512-"):
        actual = "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode()
    else:
        actual = hashlib.sha256(data).hexdigest()
    if actual != digest:
        raise SystemExit(f"Checksum mismatch for {filename}")
    return data


def package(name, version, integrity):
    filename = f"{name}-{version}.tgz"
    url = f"https://registry.npmjs.org/{name}/-/{filename}"
    return tarfile.open(fileobj=io.BytesIO(download(url, filename, "sha512-" + integrity)), mode="r:gz")


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--cache", type=Path, help="Look here for previously downloaded files first")
args = parser.parse_args()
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
        js = js.replace('from "#ort"', 'from "./ort.wasm.min.js"')
        js = js.replace('clonedVoices = new Map();', 'clonedVoices = new WeakMap();')
        header = "// Adapted from thewh1teagle/pocket-tts-onnx 0.1.0 (CC BY 4.0). See tools/get_pocket_runtime.py.\n"
        (OUT / name).write_bytes((header + js.rstrip() + "\n").encode())

with package("onnxruntime-web", ORT,
             "LuQlpX6MFLJZu756erwUeb1mNfoJGbs1kzDwJGNlf5RvfYMdqhcY3vNpDPK40CUV2HoWTkIj+uS0o36GFHjeYw==") as src:
    for name in ["ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]:
        # Windows' MIME database can serve .mjs as text/plain with python -m http.server.
        (OUT / name.replace(".mjs", ".js")).write_bytes(src.extractfile(f"package/dist/{name}").read())

for filename, digest in [
    ("LICENSE", "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c"),
    ("ThirdPartyNotices.txt", "53d3fa5821ac016ac24dd35775c996efec86e2ae0841e9a3a5e146c0ae916845"),
]:
    url = f"https://raw.githubusercontent.com/microsoft/onnxruntime/v{ORT}/{filename}"
    target = "ORT-LICENSE.txt" if filename == "LICENSE" else "ORT-ThirdPartyNotices.txt"
    (LICENSES / target).write_bytes(download(url, f"ORT-{filename}", digest))
