"""Build the two demo prompts using only the checked-in synthetic NeuTTS voices."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import wave
import numpy as np
import onnxruntime as ort
from playwright.sync_api import sync_playwright

DOCS = Path(__file__).resolve().parents[2] / 'docs'
TEXT = "We made it just in time. The rain had stopped, and the sun was coming out behind the hills."


class Local(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def make(page, url, work):
    page.goto(url)
    page.wait_for_selector('#model:enabled')
    assert page.input_value('#model') == 'neutts'
    page.click('#download')
    page.wait_for_selector('#say:enabled', timeout=120000)
    encoder = ort.InferenceSession(str(work / 'graphs/reference.onnx'), providers=['CPUExecutionProvider'])
    for name in ('amelia', 'oscar'):
        page.select_option('#voice', name)
        page.fill('#text', TEXT)
        page.click('#say')
        page.wait_for_selector('#save:visible', timeout=120000)
        with page.expect_download() as download:
            page.click('#save')
        path = work / f'{name}-synthetic.wav'
        download.value.save_as(path)
        if page.inner_text('#say') == 'Stop':
            page.click('#say')
        with wave.open(str(path), 'rb') as wav:
            assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (24000, 1, 2)
            x = np.frombuffer(wav.readframes(wav.getnframes()), '<i2').astype(np.float32) / 32768
        frames, speaker = encoder.run(None, {'samples': np.pad(x, (0, -len(x) % 1920))[None]})
        print(name, len(x) / 24000, 'seconds', frames.shape)
        assert 36 < len(frames) < 150 and abs(np.linalg.norm(speaker) - 1) < .01
        np.concatenate([speaker.ravel(), frames.ravel()]).astype('<f4').tofile(DOCS / f'voices/{name}.hojo')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('--channel')
    args = parser.parse_args()
    with ThreadingHTTPServer(('127.0.0.1', 0), partial(Local, directory=DOCS)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel=args.channel)
                make(browser.new_page(), f'http://127.0.0.1:{server.server_port}/', args.work)
                browser.close()
        finally:
            server.shutdown()
