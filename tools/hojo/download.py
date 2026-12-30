"""Fetch the pinned public weights and minimal export-only source in a build directory."""
import hashlib
from pathlib import Path
import sys
from urllib.request import urlopen

REV = 'b9470c5174e45d20ad04f5689a8ad9e471332058'
CODE = '80f43bdbff93ee6af336a03cbc8832d2b770b10e'
FILES = {
    "onnx/audio_vae_decode_chunk.onnx": "f1556971e5780526f70c8872eddf5e7507e97ccd0001ae8048d57069cac86dfb",
    "cuda/llm/model.safetensors": "093d71390c9b2f05864acf0c424fa319c937e3e8eef29412761ee64c41977412",
    "cuda/llm/online_adapters.safetensors": "091e6b6b13cd28be844d24e3f7922db8d2dcde03bcc24f4a4463dec5ec379a01",
    "cuda/dit/model.safetensors": "a1ab410b14c300ea58cde134b92b087f47a5c534ead83e7d193d6ebe44838907",
    "cuda/audio_vae/model.safetensors": "8bccc2c2cdcae3797686fff154e3fbacc6e47ad2186da8b15880da17b981cfe9",
    "cuda/speaker_encoder/model.safetensors": "d6e108014acef5063f47ad572395bac4d9b90c9c0fffc4a5b871d8b4b6ce51a7",
    "tokenizer/tokenizer.model": "d1c3e51b2698bf9489311f934e892daa5ee62d96c7aa6cf7462843c4aaf4a644",
}
BLOBS = {
    "LICENSE": "261eeb9e9f8b2b4b0d119366dda99c6fd7d35c64",
    "utils/dit_sampler.py": "6508fd4ae9e99247f45b5fedb7bb1ab08734eac3",
    "model/audio_codec/model/vae.py": "736fda2f03cfc1971c450803292b1635935b5065",
    "model/audio_codec/model/audio_vae.py": "e3377c986a393a9527452c1a48c09ffca8dfe5b1",
    "model/audio_codec/model/speaker_encoder.py": "e721de84b36c1a97e978ded47407249452616568",
    "model/modeling/sampling.py": "bba9bd5c2fe45a9fa29c1239f485f03dc03b2ebd",
    "model/modeling/diffusion_head.py": "8fbb042b074419be5802c918d56b543c3495273c",
    "onnx/cpu/sessions/wrappers.py": "17c281eead6ae5374f3ebedad02b0b205c2fd35f",
}


def download(folder, url, expected, git=False):
    for name, checksum in expected.items():
        path = folder / name
        if not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            print('Fetching', name, flush=True)
            with urlopen(url + name, timeout=120) as response:
                data = response.read()
        else:
            data = path.read_bytes()
        digest = hashlib.sha1(f'blob {len(data)}\0'.encode() + data) if git else hashlib.sha256(data)
        if digest.hexdigest() != checksum:
            raise ValueError(f'Checksum mismatch for {path}')
        if not path.exists():
            path.write_bytes(data)


if __name__ == '__main__':
    work = Path(sys.argv[1])
    download(work / 'source', f'https://huggingface.co/HojoAI/Hojo-TTS-Light-V2/resolve/{REV}/', FILES)
    download(work / 'upstream', f'https://raw.githubusercontent.com/HojoAI/Hojo-TTS-Light-V2/{CODE}/', BLOBS, git=True)
