"""Export a single-stream 24 kHz Hojo-TTS-Light V2 browser build from the pinned snapshot."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import onnx
from onnx import helper, numpy_helper
import sentencepiece as spm
import torch

SYSTEM = ("Transform the text into speech output, utilizing the distinct voice "
          "of the provided speech sample.\nvoice reference:\n")
DOCS = Path(__file__).resolve().parents[2] / 'docs'


def export(module, path, inputs, outputs, dynamic):
    print('Exporting', path.name, flush=True)
    torch.onnx.export(module.eval(), tuple(inputs.values()), str(path), opset_version=17,
                      input_names=list(inputs), output_names=outputs, dynamic_axes=dynamic,
                      dynamo=False)


def compact(model):
    """Store large weights as symmetric per-channel int8, retaining float activations."""
    graph = model.graph
    extra = []
    for t in list(graph.initializer):
        if t.data_type != onnx.TensorProto.FLOAT or len(t.dims) < 2 or np.prod(t.dims) < 16384:
            continue
        a = numpy_helper.to_array(t)
        axis = 1 if a.ndim == 2 and a.shape[0] != 16385 else 0
        dims = tuple(i for i in range(a.ndim) if i != axis)
        scale = np.maximum(np.max(np.abs(a), axis=dims, keepdims=True) / 127, np.float32(1e-12))
        quantized = np.rint(a / scale).astype(np.int8)
        name = t.name
        graph.initializer.remove(t)
        graph.initializer.extend([numpy_helper.from_array(quantized, name + '.q'),
                                  numpy_helper.from_array(scale, name + '.scale')])
        # ORT folds these two constants on load. DequantizeLinear was repeated
        # every 80 ms frame, and quantizing the activations hurt pronunciation.
        extra.append(helper.make_node('Cast', [name + '.q'], [name + '.float'], to=1))
        extra.append(helper.make_node('Mul', [name + '.float', name + '.scale'], [name]))
    for node in reversed(extra):
        graph.node.insert(0, node)
    onnx.checker.check_model(model)
    return model


def package(folder, graph):
    print('Packaging', graph.name, flush=True)
    data = compact(onnx.load(str(graph))).SerializeToString()
    result = []
    for offset in range(0, len(data), 8_000_000):
        part = data[offset:offset + 8_000_000]
        digest = hashlib.sha256(part).hexdigest()
        (folder / (digest[:20] + '.bin')).write_bytes(part)
        result.append([len(part), digest])
    print(graph.stem, len(data), flush=True)
    return result


def vocab(sp):
    # Hojo uses a SentencePiece BPE vocabulary with byte fallback.
    return [sp.id_to_piece(i) for i in range(sp.get_piece_size())]


@torch.no_grad()
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--reuse', action='store_true', help='Reuse intermediate float graphs')
    args = parser.parse_args()
    root = args.work.resolve()
    source = root / 'source'
    build = root / 'graphs'
    build.mkdir(exist_ok=True)
    sys.path[:0] = [str(root / 'upstream'), str(root / 'upstream/onnx/cpu/sessions')]
    from networks import Reference, Prompt, Step, weights, diffusion
    torch.manual_seed(0)
    torch.set_num_threads(4)
    sp = spm.SentencePieceProcessor(model_file=str(source / 'tokenizer/tokenizer.model'))
    prefix = sp.encode(SYSTEM) + [4]
    if not args.reuse or not (build / 'reference.onnx').exists():
        export(Reference(source), build / 'reference.onnx',
               {'samples': torch.randn(1, 1920 * 32)}, ['frames', 'speaker'],
               {'samples': {1: 'samples_len'}, 'frames': {0: 'frames_len'}})
    if not args.reuse or not all((build / (n + '.onnx')).exists() for n in ('prompt', 'step')):
        llm = weights(source, 'llm')
        head = diffusion(source)
        export(Prompt(source, llm, head, prefix), build / 'prompt.onnx', {
            'ids': torch.tensor([5, 5078, 310, 8791, 11492, 453, 16384], dtype=torch.int32),
            'frames': torch.randn(41, 64), 'speaker': torch.randn(1, 256)
        }, ['x', 'modulation'], {'ids': {0: 'tokens'}, 'frames': {0: 'frames_len'}, 'x': {0: 'seq'}})
        export(Step(source, llm, head), build / 'step.onnx', {
            'x': torch.randn(8, 1024), 'past': torch.randn(14, 4, 24, 128),
            'previous': torch.zeros(1, 64), 'noise': torch.randn(1, 64),
            'modulation': torch.randn(4, 1, 6144)
        }, ['embeddings', 'present', 'scaled', 'latent', 'stop'], {
            'x': {0: 'seq'}, 'past': {2: 'past_len'}, 'present': {2: 'present_len'}})
    folder = DOCS / 'models/hojo'
    folder.mkdir(exist_ok=True)
    decoder = source / 'onnx/audio_vae_decode_chunk.onnx'
    sessions = {name: package(folder, build / f'{name}.onnx') for name in ('reference', 'prompt', 'step')}
    sessions['decoder'] = package(folder, decoder)
    states = [[d.dim_value for d in v.type.tensor_type.shape.dim]
              for v in onnx.load(str(decoder)).graph.input[1:]]
    (folder / 'manifest.json').write_text(json.dumps({'sessions': sessions, 'states': states},
                                                     indent=2) + '\n', encoding='utf8', newline='\n')
    (folder / 'tokens.json').write_text(json.dumps(vocab(sp), ensure_ascii=False,
                                                   separators=(',', ':')), encoding='utf8')


if __name__ == '__main__':
    main()
