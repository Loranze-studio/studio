# SPDX-License-Identifier: GPL-3.0-or-later
"""The studio's front door, inside Blender: its pages, the token, the live event stream and the API, on 127.0.0.1.

- The studio opens it once with ?t=<token>; that becomes a cookie (HttpOnly, SameSite=Strict). Every other ask needs
  the cookie or the x-loranze-token header.
- /api/events stays open (server-sent events). Every event goes through emit(); listeners (production, the stages
  that act on an AI turn's end) hear each first.
- /api/...: the routes (route); a few media paths (files): a line's voice, thumbnails, previews, the final video.
"""
import http.server
import json
import mimetypes
import os
import queue
import re
import threading
from urllib.parse import parse_qsl, urlencode, urlsplit

ROOT = os.environ.get("LORANZE_ROOT") or os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
STUDIO = os.environ.get("LORANZE_STUDIO_DIR") or os.path.join(ROOT, "apps", "studio", "dist")
ROUTES = []       # (method, compiled pattern, fn(groups, body) -> JSON value)
_subs = []        # (queue, (project, shot) or None)
_subs_lock = threading.Lock()
TYPES = {".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".html": "text/html; charset=utf-8",
         ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".jpg": "image/jpeg",
         ".mp3": "audio/mpeg", ".mp4": "video/mp4", ".json": "application/json"}
FILES = []        # (compiled pattern, fn(groups) -> (path, root) or None)
_EVENTS = re.compile(r"^/api/(?:events|projects/([a-z0-9-]+)/shots/([a-z0-9-]+)/events)$")


def route(method, pattern):
    """@route("GET", r"/api/projects/([a-z0-9-]+)/story") on fn(groups, body): answered here from now on."""
    def add(fn):
        ROUTES.insert(0, (method, re.compile("^" + pattern + "$"), fn))
        return fn
    return add


def files(pattern):
    """@files(pattern) on fn(groups) -> (file, the folder it must be inside), or None: not there."""
    def add(fn):
        FILES.append((re.compile("^" + pattern + "$"), fn))
        return fn
    return add


def subscribers():
    with _subs_lock:
        return len(_subs)


_listeners = []   # fn(event): parts of the core that write down what happens (production)


def listen(fn):
    """fn(event) hears every event , before the panels do."""
    _listeners.append(fn)


def emit(event):
    """Tell the core's listeners and the studio's panels something (a dict, with "project"/"shot" when it is about
    one). The one place events go through."""
    for fn in list(_listeners):
        try:
            fn(event)
        except Exception as e:   # writing things down never breaks the work
            print(f"Loranze: an event listener failed: {e}", flush=True)
    data = json.dumps(event).encode()
    with _subs_lock:
        for q, only in list(_subs):
            if only is None or (event.get("project"), event.get("shot")) == only:
                q.put(data)


class Front:
    def __init__(self, token):
        self.token = token
        self.port = None
        self.httpd = None

    def start(self):
        front = self

        class Handler(_Handler):
            pass
        Handler.front = front
        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.httpd.daemon_threads = True
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, name="loranze-front", daemon=True).start()
        return self

    def url(self):
        return f"http://127.0.0.1:{self.port}/?t={self.token}"

    def stop(self):
        if self.httpd:
            self.httpd.shutdown()


class _Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    front = None

    def log_message(self, *a):
        pass

    # ---- answering ----
    def _send(self, code, body=b"", ctype="application/json", extra=()):
        self.send_response(code)
        self.send_header("content-type", ctype)
        self.send_header("cache-control", "no-store")
        self.send_header("content-length", str(len(body)))
        for k, v in extra:
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, code, value):
        self._send(code, json.dumps(value).encode())

    def _authed(self):
        if self.headers.get("x-loranze-token") == self.front.token:
            return True
        m = re.search(r"(?:^|;\s*)loranze_token=([a-f0-9]+)", self.headers.get("cookie") or "")
        return bool(m and m.group(1) == self.front.token)

    def do_GET(self):
        self._handle()

    def do_POST(self):
        self._handle()

    def do_HEAD(self):
        self._handle()

    def _handle(self):
        u = urlsplit(self.path)
        q = parse_qsl(u.query, keep_blank_values=True)
        if any(k == "t" and v == self.front.token for k, v in q):   # the one-time link sets the cookie
            rest = urlencode([(k, v) for k, v in q if k != "t"])
            self.send_response(302)
            self.send_header("set-cookie", f"loranze_token={self.front.token}; HttpOnly; SameSite=Strict; Path=/")
            self.send_header("location", u.path + ("?" + rest if rest else ""))
            self.send_header("content-length", "0")
            self.end_headers()
            return
        if not self._authed():
            return self._json(403, {"error": "Open Loranze from the app (or the link it printed)."})
        try:
            ev = _EVENTS.match(u.path)
            if ev and self.command == "GET":
                return self._events(ev.group(1), ev.group(2))
            if u.path.startswith("/api/"):
                for method, pat, fn in ROUTES:
                    m = pat.match(u.path)
                    if m and self.command == method:
                        body = self._body() if method == "POST" else dict(q)
                        return self._json(200, fn(m.groups(), body))
                return self._json(404, {"error": "no such API"})
            for pat, fn in FILES:
                m = pat.match(u.path)
                if m:
                    found = fn(m.groups())
                    return self._file(*found) if found else self._json(404, {"error": "not built"})
            name = "index.html" if u.path == "/" or not os.path.splitext(u.path)[1] else u.path.lstrip("/")
            return self._file(os.path.join(STUDIO, name), STUDIO)
        except BrokenPipeError:
            pass
        except Exception as e:
            try:
                self._json(500, {"error": str(e)})
            except Exception:
                pass

    def _body(self):
        n = int(self.headers.get("content-length") or 0)
        if n > 1 << 20:
            raise ValueError("too large")
        raw = self.rfile.read(n) if n else b""
        return json.loads(raw) if raw else {}

    def _file(self, path, root):
        real = os.path.realpath(path)
        if not real.startswith(os.path.realpath(root) + os.sep) or not os.path.isfile(real):
            return self._json(404, {"error": "not found"})
        ext = os.path.splitext(real)[1]
        ctype = TYPES.get(ext) or mimetypes.guess_type(real)[0] or "application/octet-stream"
        size = os.path.getsize(real)
        # byte ranges: video players (the Mac's web views above all) ask for parts of the file
        m = re.match(r"^bytes=(\d*)-(\d*)$", self.headers.get("range") or "")
        if m and size and (m.group(1) or m.group(2)):
            start = max(0, size - int(m.group(2))) if m.group(1) == "" else int(m.group(1))
            end = min(int(m.group(2)), size - 1) if m.group(1) and m.group(2) else size - 1
            if start > end or start >= size:
                return self._send(416, b"", ctype, [("content-range", f"bytes */{size}")])
            return self._stream(real, 206, start, end - start + 1, ctype, [("content-range", f"bytes {start}-{end}/{size}")])
        self._stream(real, 200, 0, size, ctype)

    def _stream(self, real, code, start, n, ctype, extra=()):
        """A file, or part of it, sent a piece at a time (a final video can be large)."""
        self.send_response(code)
        self.send_header("content-type", ctype)
        self.send_header("cache-control", "no-store")
        self.send_header("accept-ranges", "bytes")
        self.send_header("content-length", str(n))
        for k, v in extra:
            self.send_header(k, v)
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(real, "rb") as f:
            f.seek(start)
            while n > 0:
                chunk = f.read(min(n, 1 << 20))
                if not chunk:
                    break
                self.wfile.write(chunk)
                n -= len(chunk)

    # ---- the live stream ----
    def _events(self, project, shot):
        only = (project, shot) if project else None
        q = queue.Queue()
        with _subs_lock:
            _subs.append((q, only))
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.close_connection = True
        try:
            self.wfile.write(b": hello\n\n")
            self.wfile.flush()
            while True:
                try:
                    data = q.get(timeout=20)
                    self.wfile.write(b"data: " + data + b"\n\n")
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            with _subs_lock:
                _subs[:] = [s for s in _subs if s[0] is not q]
