"""Smoke-test the real models in a fresh Chromium profile. See README for downloads."""
import argparse
import io
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import wave

from playwright.sync_api import sync_playwright

DOCS = Path(__file__).resolve().parents[1] / "docs"


class Static(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def check(page, args):
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.context.on("request", lambda r: requests.append((r.method, r.url.split("?")[0])))
    page.set_default_timeout(120_000)

    def wait(condition):
        page.wait_for_function(f"""() => {{
          const el = id => document.getElementById(id);
          return !el('problem').hidden || ({condition});
        }}""")
        assert page.is_hidden("#problem"), page.inner_text("#problem")

    def select(model):
        page.select_option("#model", model)
        assert page.is_hidden("#save") and page.is_hidden("#spoken")
        assert page.locator("#speech-language option").count() == (1 if model == "pocket" else 7)
        if page.is_visible("#download"):
            page.click("#download")
        wait("!el('say').disabled")

    def speak():
        page.fill("#text", "Ready? Let's try it.\n\nOne more time.")
        page.click("#say")
        wait("!el('save').hidden")
        assert page.locator("#spoken span").count() >= 2
        print(page.inner_text("#status"))
        with page.expect_download() as download:
            page.click("#save")
        with wave.open(io.BytesIO(download.value.path().read_bytes())) as wav:
            assert (wav.getnchannels(), wav.getframerate(), wav.getsampwidth()) == (1, 24000, 2)
            assert wav.getnframes() > 24000 and any(wav.readframes(wav.getnframes()))
        if page.inner_text("#say") == "Stop":
            page.click("#say")

    def clone():
        assert page.is_visible("#take") and page.is_disabled("#train")
        page.check("#consent")
        page.click("#train")
        wait("!el('trained').hidden")
        assert page.input_value("#voice") == "mine"
        speak()

    page.goto(args.url)
    page.wait_for_function("crossOriginIsolated && !document.querySelector('#model').disabled")
    assert page.input_value("#model") == "neutts"
    select("neutts")
    speak()
    if args.clip:
        page.set_input_files("#upload", args.clip)
        page.wait_for_selector("#take")
        page.fill("#transcript", args.transcript)
        clone()
    assert not any(url.startswith("https:") for _, url in requests)

    select("pocket")
    assert page.input_value("#voice") == "alba" and page.is_hidden("#words")
    page.select_option("#speed", "0.95")
    page.select_option("#variation", "0.55")
    speak()
    if args.clip:
        clone()  # same in-memory audio, separate model-specific embedding
    assert all(method == "GET" for method, _ in requests)
    requests.clear()

    page.reload()
    wait("!el('say').disabled")
    assert page.input_value("#model") == "pocket"
    if args.clip:
        assert page.input_value("#voice") == "mine"
        speak()
        page.click("#forget")
        wait("el('voice').value === 'alba' && !el('say').disabled")
    page.click("#say")
    wait("el('spoken').children.length")
    select("neutts")  # stop playback and invalidate the old worker
    assert page.input_value("#voice") == ("mine" if args.clip else "amelia")
    speak()
    assert not any(url.startswith("https:") for _, url in requests), "Expected a cached reload"
    assert not errors, errors


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--channel", help="For example msedge or chrome")
    parser.add_argument("--clip", type=Path, help="A short English clip you have permission to clone")
    parser.add_argument("--transcript", help="Exact words in the clip")
    args = parser.parse_args()
    if bool(args.clip) != bool(args.transcript):
        parser.error("Pass --clip and --transcript together")
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Static, directory=DOCS)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        args.url = f"http://127.0.0.1:{server.server_port}/"
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel=args.channel)
                check(browser.new_page(reduced_motion="reduce"), args)
                browser.close()
        finally:
            server.shutdown()
