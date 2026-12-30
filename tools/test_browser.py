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
POCKET = ("https://huggingface.co/thewh1teagle/pocket-tts-onnx/resolve/"
          "110f5251188e9407b4f724acdd8b0dfd0b20692a/en/")


class Static(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def check(page, args):
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    def record(request):
        # Check the original asset URL, without recording signed CDN redirects.
        root = request
        while root.redirected_from:
            root = root.redirected_from
        requests.append((request.method, root.url))

    page.context.on("request", record)
    page.set_default_timeout(120_000)

    def wait(condition):
        page.wait_for_function(f"""() => {{
          const el = id => document.getElementById(id);
          return !el('problem').hidden || ({condition});
        }}""")
        assert page.is_hidden("#problem"), page.inner_text("#problem")

    def downloads_only():
        origins = (args.url, "blob:" + args.url)
        files = {POCKET + name for name in ("assets.json", "model.onnx", "encoder.onnx")}
        unexpected = [(m, url.split("?")[0]) for m, url in requests
                      if m != "GET" or not (url.startswith(origins) or url in files)]
        assert not unexpected, unexpected

    def select(model):
        page.select_option("#model", model)
        assert page.is_hidden("#save") and page.is_hidden("#spoken")
        assert page.locator("#speech-language option").count() == (1 if model == "pocket" else 7)
        assert page.is_visible("#variation") == (model == "pocket")
        assert page.is_visible("#speech-language") == (model == "neutts")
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
        wait("el('elapsed').textContent !== '0:00' && el('spoken').querySelector('.now')")
        page.click("#pause")
        wait("el('passage').textContent.startsWith('Paused')")
        # Desktop reading shows the paragraphs ahead before they are generated.
        assert "We arrived home." in page.inner_text("#spoken")
        assert page.eval_on_selector("#spoken", """box => {
            const style = getComputedStyle(box);
            const current = box.querySelector('.now');
            return current && box.clientWidth > 700 && parseFloat(style.fontSize) >= 26 &&
                box.clientHeight >= 8 * parseFloat(style.lineHeight) - 1 &&
                current.getBoundingClientRect().top >= box.getBoundingClientRect().top - 1;
        }""")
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
    assert page.locator("#model option").all_text_contents() == ["NeuTTS Mini 1", "Kyutai Pocket TTS"]
    select("neutts")
    start_document()
    speak()
    if args.clip:
        page.set_input_files("#upload", args.clip)
        page.wait_for_selector("#take")
        page.fill("#transcript", args.transcript)
        clone()
    assert not any(url.startswith("https:") for _, url in requests)
    select("pocket")
    assert page.locator("#voice option").all_text_contents() == ["Anna", "Michael", "Alba"]
    assert page.input_value("#voice") == "anna" and page.is_hidden("#words")
    assert page.input_value("#variation") == "0.3"
    start_document()
    page.select_option("#voice", "michael")
    page.select_option("#variation", "0.15")
    page.select_option("#speed", "0.95")
    speak()
    page.select_option("#voice", "alba")
    page.select_option("#variation", "0.55")
    speak("Did you hear the news?\n\nWe made it just in time!")
    assert not any(url.endswith("encoder.onnx") for _, url in requests)
    if args.clip:
        page.select_option("#variation", "0.3")
        clone()  # same in-memory audio, separate model-specific embedding
        assert any(url.endswith("encoder.onnx") for _, url in requests)
    downloads_only()
    requests.clear()

    page.reload()
    wait("!el('say').disabled")
    assert page.input_value("#model") == "pocket"
    if args.clip:
        assert page.input_value("#voice") == "mine"
        speak()
        page.click("#forget")
        wait("el('voice').value === 'anna' && !el('say').disabled")
    page.click("#say")
    wait("el('spoken').querySelector('span')")
    select("neutts")  # stop playback and invalidate the old worker
    assert page.input_value("#voice") == ("mine" if args.clip else "amelia")
    speak()
    downloads_only()
    assert not any(url.endswith(".bin") or url.startswith(POCKET) for _, url in requests), "Expected a cached reload"
    # Simulate a returning visitor. Hojo voices stay on disk until explicit removal.
    page.evaluate("""async () => {
        localStorage.setItem("speech-model", "hojo");
        localStorage.setItem("downloaded-hojo-v2", "1");
        await (await caches.open("my-voice-hojo-v2")).put("voice", new Response("previous"));
        await caches.open("hojo-light-v2");
    }""")
    page.reload()
    wait("el('model').value === 'neutts' && !el('say').disabled")
    assert page.input_value("#voice") == ("mine" if args.clip else "amelia")
    page.once("dialog", lambda dialog: dialog.dismiss())
    page.click("#remove-previous")
    assert page.evaluate("caches.has('my-voice-hojo-v2')")
    page.once("dialog", lambda dialog: dialog.accept())
    page.click("#remove-previous")
    page.wait_for_selector("#remove-previous", state="hidden")
    assert not page.evaluate("caches.has('my-voice-hojo-v2')")
    assert not page.evaluate("caches.has('hojo-light-v2')")
    assert page.evaluate("caches.has('pocket-tts-en-v1')")
    assert not page.evaluate("localStorage.getItem('downloaded-hojo-v2')")
    if args.clip:
        assert page.evaluate("caches.has('my-voice')")
    downloads_only()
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
