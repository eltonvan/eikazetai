"""Fake Ollama and ComfyUI HTTP servers: same wire format as the real ones, enough to test orchestration + VRAM order."""
import io
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image

STREAM_TEXT = ("the corridor is a river that forgot its banks and mara counts the windows twice because the first count "
               "belongs to someone else. he was a ferryman once, or his father was; the kettle hums a tide table. ") * 5


class _Base:
    def __init__(self):
        self.events: list[tuple] = []        # ordered log of everything that happened (for VRAM-order assertions)
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def _send(self, obj, code=200, raw: bytes | None = None, ctype="application/json"):
                body = raw if raw is not None else json.dumps(obj).encode()
                self.send_response(code); self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            def body(self):
                n = int(self.headers.get("Content-Length", 0)); raw = self.rfile.read(n)
                try: return json.loads(raw)
                except ValueError: return {"_raw": raw}
            def do_GET(self): outer.handle(self, "GET", self.path.split("?")[0], {})
            def do_POST(self): outer.handle(self, "POST", self.path.split("?")[0], self.body())

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self): self.httpd.shutdown()


class FakeOllama(_Base):
    def __init__(self, models=("minicpm-v:latest", "qwen2.5:7b"), mind_json=True, short_first_stream=False):
        self.models, self.loaded, self.mind_json, self.short_first = list(models), set(), mind_json, short_first_stream
        self.calls: list[dict] = []
        self.stream_calls = 0
        super().__init__()

    def handle(self, h, method, path, d):
        if path == "/api/tags": return h._send({"models": [{"name": m} for m in self.models]})
        if path == "/api/ps": return h._send({"models": [{"name": m} for m in sorted(self.loaded)]})
        if path == "/api/generate":
            m = d["model"]
            if d.get("keep_alive") == 0 and "prompt" not in d:
                self.loaded.discard(m); self.events.append(("ollama.unload", m)); return h._send({"done": True})
            self.loaded.add(m); self.calls.append(d); self.events.append(("ollama.generate", m, "json" if d.get("format") else "text"))
            if d.get("images"): return h._send({"response": "A person in a green coat stands by a window. It is dusk. Quiet mood."})
            if d.get("format") == "json":
                if not self.mind_json: return h._send({"response": "not json at all"})
                return h._send({"response": json.dumps({"summary": "a ferryman counts windows", "mood": "tidal, tender",
                                                        "obsessions": ["rivers in corridors", "counting twice", "kettle hum", "tide tables"]})})
            if "Invent a vivid" in d["prompt"]: return h._send({"response": "A rainy square at dusk, two people share an umbrella."})
            self.stream_calls += 1
            if self.short_first and self.stream_calls == 1: return h._send({"response": "too short."})
            return h._send({"response": STREAM_TEXT})
        h._send({"error": "nope"}, 404)


class FakeComfy(_Base):
    def __init__(self, ollama: FakeOllama | None = None, fail_on_pass: int | None = None):
        self.ollama, self.passes, self.fail_on = ollama, [], fail_on_pass
        self.uploads = 0
        super().__init__()

    def handle(self, h, method, path, d):
        if path == "/object_info/CheckpointLoaderSimple":
            return h._send({"CheckpointLoaderSimple": {"input": {"required": {"ckpt_name": [["sdxl_big.safetensors", "v1-5-pruned-emaonly.safetensors"]]}}}})
        if path == "/upload/image":
            self.uploads += 1; return h._send({"name": f"up_{self.uploads}.png", "subfolder": "", "type": "input"})
        if path == "/prompt":
            g = d["prompt"]; by = {n["_meta"]["title"]: n["inputs"] for n in g.values()}
            self.passes.append({"ckpt": by["checkpoint"]["ckpt_name"], "text": by["positive"]["text"], "denoise": by["sampler"]["denoise"],
                                "steps": by["sampler"]["steps"], "cfg": by["sampler"]["cfg"], "seed": by["sampler"]["seed"],
                                "ollama_resident": sorted(self.ollama.loaded) if self.ollama else []})
            self.events.append(("comfy.pass", len(self.passes)))
            return h._send({"prompt_id": f"p{len(self.passes)}"})
        if path.startswith("/history/"):
            n = int(path.rsplit("p", 1)[-1])
            if self.fail_on == n:
                return h._send({path.rsplit("/", 1)[-1]: {"status": {"status_str": "error", "messages": ["OOM"]}, "outputs": {}}})
            return h._send({path.rsplit("/", 1)[-1]: {"status": {"status_str": "success"}, "outputs": {"8": {"images": [{"filename": f"o{n}.png", "subfolder": "", "type": "temp"}]}}}})
        if path == "/view":
            b = io.BytesIO(); Image.new("RGB", (640, 480), (40 * len(self.passes) % 255, 90, 160)).save(b, "PNG")
            return h._send(None, raw=b.getvalue(), ctype="image/png")
        if path == "/free":
            self.events.append(("comfy.free",)); return h._send({})
        h._send({"error": "nope"}, 404)
