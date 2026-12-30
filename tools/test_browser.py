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

    def local_only():
        origins = (args.url, "blob:" + args.url)
        assert all(method == "GET" and url.startswith(origins) for method, url in requests), requests

    def select(model):
        page.select_option("#model", model)
        assert page.is_hidden("#save") and page.is_hidden("#spoken")
        assert page.locator("#speech-language option").count() == (2 if model == "hojo" else 7)
        if page.is_visible("#download"):
            page.click("#download")
        wait("!el('say').disabled")

    def speak(text="Ready? Let's try it.\n\nOne more time."):
        page.fill("#text", text)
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

    def start_document():
        sentence = "We walked down the hill and finally reached the sea."
        text = "\n\n".join([" ".join([sentence] * 3)] * 101 + ["We arrived home."])
        assert len(text.split()) == 3033
        page.fill("#text", text)
        assert page.input_value("#text") == text and "3,033 words" in page.inner_text("#count")
        page.fill("#text", "")
        page.set_input_files("#document", {"name": "reading.txt", "mimeType": "text/plain", "buffer": text.encode()})
        wait("el('count').textContent.includes('3,033 words')")
        assert page.input_value("#text") == text
        page.click("#say")
        wait("el('elapsed').textContent === '0:01'")
        page.click("#pause")
        wait("el('passage').textContent.startsWith('Paused')")
        assert page.is_disabled("#open-text") and page.inner_text("#pause") == "Resume"
        position = page.inner_text("#elapsed")
        page.wait_for_timeout(1200)
        assert page.inner_text("#elapsed") == position
        page.click("#pause")
        wait(f"el('elapsed').textContent !== '{position}'")
        page.click("#say")
        assert page.is_hidden("#reading") and page.is_hidden("#pause")
        assert page.input_value("#text") == text and page.is_editable("#text")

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
    assert page.locator("#model option").all_text_contents() == ["NeuTTS Mini 1", "Hojo-TTS-Light V2"]
    select("neutts")
    start_document()
    speak()
    if args.clip:
        page.set_input_files("#upload", args.clip)
        page.wait_for_selector("#take")
        page.fill("#transcript", args.transcript)
        clone()
    assert not any("/models/hojo/" in url for _, url in requests)
    select("hojo")
    assert page.input_value("#voice") == "amelia" and page.is_hidden("#words")
    start_document()
    page.select_option("#voice", "oscar")
    page.select_option("#speed", "0.95")
    speak()
    page.select_option("#speech-language", "zh")
    speak("你好，今天天气很好。\n\n我们一起去散步吧。")
    page.select_option("#speech-language", "en")
    if args.clip:
        clone()  # same in-memory audio, separate model-specific embedding
    local_only()
    requests.clear()

    page.reload()
    wait("!el('say').disabled")
    assert page.input_value("#model") == "hojo"
    if args.clip:
        assert page.input_value("#voice") == "mine"
        speak()
        page.click("#forget")
        wait("el('voice').value === 'amelia' && !el('say').disabled")
    page.click("#say")
    wait("el('spoken').children.length")
    select("neutts")  # stop playback and invalidate the old worker
    assert page.input_value("#voice") == ("mine" if args.clip else "amelia")
    speak()
    local_only()
    assert not any(url.endswith(".bin") for _, url in requests), "Expected a cached reload"
    # Simulate a returning visitor. Old embeddings must never become Hojo input.
    page.evaluate("""async () => {
        localStorage.setItem("speech-model", "pocket");
        await (await caches.open("my-voice-pocket-en-v1")).put("voice", new Response("previous"));
    }""")
    page.reload()
    wait("el('model').value === 'hojo' && !el('say').disabled")
    assert page.input_value("#voice") == "amelia"
    page.once("dialog", lambda dialog: dialog.accept())
    page.click("#remove-previous")
    page.wait_for_selector("#remove-previous", state="hidden")
    assert not page.evaluate("caches.has('my-voice-pocket-en-v1')")
    if args.clip:
        assert page.evaluate("caches.has('my-voice')")
    local_only()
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
