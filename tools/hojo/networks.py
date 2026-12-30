"""The pinned Hojo Guidance-Step checkpoint as explicit, single-stream modules.

Inputs to Reference and the output of the official decoder are 24 kHz mono.
The same causal transformer graph handles the prompt and each audio step.
"""
import math

import torch
from torch import nn
from torch.nn import functional as F
from torchaudio.transforms import Resample
from safetensors.torch import load_file

from model.audio_codec.model.audio_vae import CausalEncoder
from model.audio_codec.model.speaker_encoder import FbankECAPAEncoder
from model.modeling.diffusion_head import AudioDiTHead
from wrappers import DitFrame, precompute_dit_conditions, replace_rms_norm_for_onnx


def weights(root, part, prefix=''):
    state = load_file(str(root / 'cuda' / part / 'model.safetensors'))
    return {k[len(prefix):]: v.float() for k, v in state.items() if k.startswith(prefix)}


class Mel(nn.Module):
    """Express the speaker network's centered STFT as a portable real convolution."""
    def __init__(self, frontend):
        super().__init__()
        window = F.pad(frontend.window, (56, 56))
        dft = torch.fft.rfft(torch.eye(512)).T
        basis = torch.cat([dft.real, dft.imag]) * window
        self.register_buffer('basis', basis[:, None, :])
        self.register_buffer('mel', frontend.mel_filter)

    def forward(self, wav):
        padded = F.pad(wav[:, None, :], (256, 256), mode='reflect')
        real, imag = F.conv1d(padded, self.basis, stride=160).chunk(2, dim=1)
        return (self.mel @ (real.square() + imag.square())).clamp_min(1e-6).log()


class Reference(nn.Module):
    def __init__(self, root):
        super().__init__()
        self.encoder = CausalEncoder(92, 64, [3, 5, 8, 16], depthwise=True)
        self.encoder.load_state_dict(weights(root, 'audio_vae', 'encoder.'))
        for layer in self.encoder.modules():
            if hasattr(layer, 'weight_g'):
                nn.utils.remove_weight_norm(layer)
        self.speaker = FbankECAPAEncoder(channels=1152, global_context_att=True)
        self.speaker.load_state_dict(weights(root, 'speaker_encoder'))
        self.speaker.feature_extract = Mel(self.speaker.feature_extract)
        self.resample = Resample(24000, 16000)

    def forward(self, wav):
        # The caller right-pads to complete 80 ms frames.
        mu = self.encoder(wav[:, None, :], include_logvar=False)['mu']
        speaker = self.speaker(self.resample(wav[:, :192000]))['embedding']
        return mu[0].transpose(0, 1), speaker


class Projection(nn.Module):
    def __init__(self, root):
        super().__init__()
        w = load_file(str(root / 'cuda/llm/online_adapters.safetensors'))
        self.project = nn.Linear(64, 1024, bias=False)
        self.norm = nn.LayerNorm(1024)
        self.project.weight.data.copy_(w['vae_to_lm.weight'])
        self.norm.weight.data.copy_(w['vae_input_norm.weight'])
        self.norm.bias.data.copy_(w['vae_input_norm.bias'])

    def forward(self, latent):
        return self.norm(self.project(latent))


class Prompt(nn.Module):
    def __init__(self, root, llm, head, prefix):
        super().__init__()
        self.register_buffer('prefix', torch.tensor(prefix, dtype=torch.int32))
        self.register_buffer('vocab', llm['qwen_backbone.embed_tokens.weight'])
        self.register_buffer('speaker', llm['lm_speaker_linear.weight'])
        self.modulate = nn.ModuleList([layer.speaker_adaln for layer in head.decoder.layers])
        self.projection = Projection(root)

    def forward(self, ids, frames, speaker):
        # System instruction, speaker slot, reference frames, then target text.
        prompt = torch.cat([self.vocab[self.prefix], F.linear(speaker, self.speaker),
                            self.vocab[[5, 4]], self.projection(frames), self.vocab[ids]])
        return prompt, torch.stack([layer(speaker) for layer in self.modulate])


def diffusion(root):
    head = AudioDiTHead(num_layers=4, speaker_adaln_zero_enabled=True,
                        cfg_strength_embedding_enabled=True, step_size_embedding_enabled=True)
    head.load_state_dict(weights(root, 'dit', 'head.'))
    replace_rms_norm_for_onnx(head)
    return head.eval()


def norm(x, weight):
    return x * torch.rsqrt(x.square().mean(-1, keepdim=True) + 1e-6) * weight


def rotate(x, cos, sin):
    a, b = x.chunk(2, dim=-1)
    return x * cos + torch.cat([-b, a], dim=-1) * sin


class Step(nn.Module):
    """Qwen3 with a dynamic KV cache, two-class stop head and one Euler step."""
    def __init__(self, root, llm, head):
        super().__init__()
        self.weights = nn.ParameterDict({
            k.removeprefix('qwen_backbone.').replace('.', '_'): nn.Parameter(v, requires_grad=False)
            for k, v in llm.items() if 'embed_tokens' not in k and 'lm_speaker' not in k
        })
        self.register_buffer('freq', 1.0 / (1e6 ** (torch.arange(0, 128, 2) / 128)))
        self.dit = DitFrame(head, 1)
        conditions = precompute_dit_conditions(head, 1, 2.0, torch.zeros(1, 256))
        for name, tensor in zip(('time', 'delta', 'strength', 'step'), conditions):
            self.register_buffer(name, tensor.detach())
        self.projection = Projection(root)

    def forward(self, x, past, previous, noise, modulation):
        seq, offset = x.shape[0], past.shape[2]
        pos = torch.arange(seq) + offset
        angles = pos.float()[:, None] * self.freq
        angles = torch.cat([angles, angles], dim=-1)
        cos, sin = angles.cos(), angles.sin()
        mask = (torch.arange(seq + offset)[None, :] > pos[:, None]).float() * -1e30
        cache = []
        for i in range(7):
            def w(name):
                return self.weights[f'layers_{i}_{name}_weight']

            y = norm(x, w('input_layernorm'))
            q = F.linear(y, w('self_attn_q_proj')).reshape(seq, 16, 128).transpose(0, 1)
            k = F.linear(y, w('self_attn_k_proj')).reshape(seq, 4, 128).transpose(0, 1)
            v = F.linear(y, w('self_attn_v_proj')).reshape(seq, 4, 128).transpose(0, 1)
            q = rotate(norm(q, w('self_attn_q_norm')), cos, sin)
            k = rotate(norm(k, w('self_attn_k_norm')), cos, sin)
            k = torch.cat([past[2*i], k], dim=1)
            v = torch.cat([past[2*i+1], v], dim=1)
            cache.extend([k, v])
            # Group queries by KV head instead of repeating the entire cache.
            q = q.reshape(4, 4, seq, 128)
            logits = (q @ k[:, None].transpose(-1, -2)) / math.sqrt(128)
            context = (logits + mask).softmax(-1) @ v[:, None]
            attn = context.reshape(16, seq, 128).transpose(0, 1).reshape(seq, 2048)
            x = x + F.linear(attn, w('self_attn_o_proj'))
            y = norm(x, w('post_attention_layernorm'))
            mlp = F.silu(F.linear(y, w('mlp_gate_proj'))) * F.linear(y, w('mlp_up_proj'))
            x = x + F.linear(mlp, w('mlp_down_proj'))
        p = self.weights
        hidden = norm(x[-1:], p['norm_weight'])
        stop = F.linear(hidden, p['stop_predictor_weight'], p['stop_predictor_bias']).softmax(-1)
        scaled = self.dit(noise, hidden, previous, self.time, self.delta,
                          self.strength, self.step, modulation)
        frame = scaled / p['speech_scaling_factor'] - p['speech_bias_factor']
        return self.projection(frame), torch.stack(cache), scaled, frame[:, None], stop
