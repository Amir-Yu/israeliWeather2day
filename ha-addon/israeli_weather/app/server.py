#!/usr/bin/env python3
import http.server
import socketserver
import threading
import webbrowser
import os
import urllib.error
import urllib.request
import http.cookiejar
import json
import ssl
import urllib.parse
import re
import shutil
import time

PORT = int(os.environ.get("PORT", "8002"))
# Set by the Home Assistant add-on: no browser to open, serve the app at "/".
HEADLESS = os.environ.get("HEADLESS") == "1"
DIR = os.path.dirname(os.path.abspath(__file__))
FILE = "index.html"
# The page's old name. Saved links and dashboard embeds still use it: redirect them (query kept).
OLD_FILE = "rain-radar-combined-stable2.html"


def load_dotenv(path=".env"):
    """Local dev: KEY=value lines from a gitignored .env in the current folder (the repo root).
    Real environment variables win. Not used by the add-on (it has options)."""
    try:
        with open(path) as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip().strip("'\""))
    except OSError:
        pass


load_dotenv()

# Home Assistant add-on: the Configuration tab is written to this file.
OPTIONS_FILE = os.environ.get("OPTIONS_FILE", "/data/options.json")
HTTPS_PORT = int(os.environ.get("HTTPS_PORT", "8443"))
SSL_DIR = os.environ.get("SSL_DIR", "/ssl")


def load_options():
    try:
        with open(OPTIONS_FILE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def default_params(opts):
    """Add-on options → app URL parameters. Unset options are left out, so
    the page's own saved settings still apply to them."""
    p = {}
    for key in ("theme", "map", "lat", "lng", "zoom", "city"):
        v = opts.get(key)
        if v not in (None, ""):
            p[key] = str(v)
    for key, param in (
        ("rainviewer", "rv"),
        ("ims", "ims"),
        ("composite", "comp"),
        ("play", "play"),
    ):
        if isinstance(opts.get(key), bool):
            p[param] = "1" if opts[key] else "0"
    # Anything else, raw: e.g. "tools=0&timeline=0&embed=1"
    for k, v in urllib.parse.parse_qsl(
        opts.get("extra_params") or "", keep_blank_values=True
    ):
        p[k] = v
    return p


OPTIONS = load_options()  # read once, at start-up
DEFAULTS = default_params(OPTIONS)

# Blank lat/lng options: centre the map on Home Assistant's Home location instead of all of Israel.
# Asked from the Supervisor (needs homeassistant_api) on the first page load, kept once found.
# HA core may still be starting with the add-on, so a failed ask is retried a minute later.
SUPERVISOR_TOKEN = os.environ.get("SUPERVISOR_TOKEN", "")
HOME_ZOOM = "10"
_home = {"centre": None, "tried": 0.0}


def fetch_ha_home():
    """(lat, lng) of HA's Home location, or None."""
    req = urllib.request.Request(
        "http://supervisor/core/api/config",
        headers={"Authorization": "Bearer " + SUPERVISOR_TOKEN},
    )
    try:
        with urllib.request.urlopen(req, timeout=3) as r:
            cfg = json.load(r)
        lat, lng = float(cfg["latitude"]), float(cfg["longitude"])
    except (OSError, ValueError, KeyError, TypeError) as e:
        print("HA Home location unavailable:", e)
        return None
    return (lat, lng) if (lat, lng) != (0.0, 0.0) else None


def ha_home(fetch=fetch_ha_home, clock=time.monotonic):
    if _home["centre"] is None and SUPERVISOR_TOKEN and clock() - _home["tried"] >= 60:
        _home["tried"] = clock()
        _home["centre"] = fetch()
    return _home["centre"]


def page_defaults(given_keys):
    """DEFAULTS, plus HA's Home as the map centre when neither the options nor the URL set one."""
    p = dict(DEFAULTS)
    if not {"lat", "lng"} & (p.keys() | given_keys):
        home = ha_home()
        if home:
            p["lat"], p["lng"] = f"{home[0]:.5f}", f"{home[1]:.5f}"
            p.setdefault("zoom", HOME_ZOOM)
    return p


# Radar archive: every IMSRadar frame is saved so the nowcast can be scored and tuned later
# (tools/nowcast-eval.js). ~0.5 KB per dry frame, ~40 KB per rainy one (≈ 11 MB per rainy day).
# Dev default is ./radar-archive in the current folder (the repo root), never inside the add-on folder.
ARCHIVE_DIR = os.environ.get("ARCHIVE_DIR") or os.path.abspath("radar-archive")
# 0 = archiving off. Add-on option "archive_days" wins over the env var (the add-on image sets 0).
ARCHIVE_DAYS = int(OPTIONS.get("archive_days", os.environ.get("ARCHIVE_DAYS", "30")))
IMS = "https://ims.gov.il"

PROXY_ROUTES = {
    "/proxy-ims/": "https://ims.gov.il",
}

# OpenWeatherMap tiles: the server adds the key, so it never reaches the browser.
# Key from the add-on option "owm_api_key" or the OWM_API_KEY env var; blank = layers hidden.
OWM_API_KEY = (
    OPTIONS.get("owm_api_key") or os.environ.get("OWM_API_KEY") or ""
).strip()
OWM_TILE = re.compile(
    r"^/proxy-owm/(precipitation_new|clouds_new)/\d{1,2}/\d{1,7}/\d{1,7}\.png$"
)
# Every tile is one OWM API call (free plan: 60/min per key, then the key gets blocked).
# Cap per instance; keep the sum of all instances sharing a key under 60.
OWM_RATE_LIMIT = int(
    OPTIONS.get("owm_rate_limit") or os.environ.get("OWM_RATE_LIMIT") or 25
)
OWM_TILE_TTL = 600  # OWM's layers change about every 10 minutes
# 1x1 transparent PNG, served instead of a tile when over the cap (Leaflet stretches it).
EMPTY_PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082"
)


class OwmTiles:
    """Cache and rate limit for OWM tile calls. get(path) → (body, content_type, max_age).
    Cached tiles are reused for `ttl` seconds; at most `limit` upstream calls per
    60 s; after a 429 from OWM, no calls for `backoff` seconds. Over the cap or
    backing off: an empty tile the browser keeps for a minute."""

    def __init__(
        self,
        fetch_tile,
        limit,
        ttl=OWM_TILE_TTL,
        max_tiles=1000,
        backoff=600,
        clock=time.monotonic,
    ):
        self.fetch_tile, self.limit, self.ttl = fetch_tile, limit, ttl
        self.max_tiles, self.backoff, self.clock = max_tiles, backoff, clock
        self.cache = {}  # path → (fetched_at, body, content_type)
        self.calls = []  # times of upstream calls in the last 60 s
        self.blocked_until = 0.0
        self.lock = threading.Lock()

    def get(self, path):
        with self.lock:
            now = self.clock()
            hit = self.cache.get(path)
            if hit and now - hit[0] < self.ttl:
                return hit[1], hit[2], max(1, int(self.ttl - (now - hit[0])))
            self.calls = [t for t in self.calls if now - t < 60]
            if now < self.blocked_until or len(self.calls) >= self.limit:
                return EMPTY_PNG, "image/png", 60
            self.calls.append(now)
        try:
            body, ctype = self.fetch_tile(path)
        except urllib.error.HTTPError as e:
            if e.code == 429:
                with self.lock:
                    self.blocked_until = self.clock() + self.backoff
                print(
                    f"OWM: 429 too many requests, no tile calls for {self.backoff // 60} min"
                )
            raise
        with self.lock:
            now = self.clock()
            if len(self.cache) >= self.max_tiles:
                self.cache = {
                    p: v for p, v in self.cache.items() if now - v[0] < self.ttl
                }
                while (
                    len(self.cache) >= self.max_tiles
                ):  # all still fresh: drop the oldest
                    del self.cache[min(self.cache, key=lambda p: self.cache[p][0])]
            self.cache[path] = (now, body, ctype)
        return body, ctype, self.ttl


OWM = OwmTiles(
    lambda p: fetch("https://tile.openweathermap.org/map", p + "?appid=" + OWM_API_KEY),
    OWM_RATE_LIMIT,
)

# Only these files are served (not NOTES, backups, the archive…)
STATIC_FILES = {"/" + FILE, "/style.css"} | {
    "/js/" + f for f in os.listdir(os.path.join(DIR, "js")) if f.endswith(".js")
}

# One persistent opener per target domain — keeps load-balancer cookies alive
_openers = {}


def _get_opener(target):
    if target not in _openers:
        jar = http.cookiejar.CookieJar()
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
        _openers[target] = opener
    return _openers[target]


BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
    "Accept": "image/webp,image/png,image/*,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}


def fetch(target, path, timeout=10):
    req = urllib.request.Request(
        target + path, headers={**BROWSER_HEADERS, "Referer": target + "/"}
    )
    with _get_opener(target).open(req, timeout=timeout) as resp:
        return resp.read(), resp.headers.get("Content-Type", "application/octet-stream")


def archive_radar_once():
    """Save any IMSRadar frames not yet on disk; drop day folders older than ARCHIVE_DAYS."""
    body, _ = fetch(IMS, "/en/radar_satellite/1")
    items = json.loads(body)["data"]["types"].get("IMSRadar", [])
    saved = 0
    for it in items:
        # a path on the IMS host only: IMS + "@other.host/x" would change the host
        if not isinstance(it.get("file_name"), str) or not it["file_name"].startswith(
            "/"
        ):
            continue
        name = os.path.basename(
            it["file_name"]
        )  # IMSRadar4GIS_202612061640_0.png (Israel time)
        m = re.search(r"_(\d{4})(\d{2})(\d{2})\d{4}_", name)
        if not m:
            continue
        day_dir = os.path.join(ARCHIVE_DIR, f"{m[1]}-{m[2]}-{m[3]}")
        path = os.path.join(day_dir, name)
        if os.path.exists(path):
            continue
        data, ctype = fetch(IMS, it["file_name"])
        if not ctype.startswith("image/png"):
            continue
        os.makedirs(day_dir, exist_ok=True)
        with open(path + ".tmp", "wb") as f:
            f.write(data)
        os.replace(path + ".tmp", path)
        saved += 1
    cutoff = time.strftime(
        "%Y-%m-%d", time.localtime(time.time() - ARCHIVE_DAYS * 86400)
    )
    for d in os.listdir(ARCHIVE_DIR) if os.path.isdir(ARCHIVE_DIR) else []:
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", d) and d < cutoff:
            shutil.rmtree(os.path.join(ARCHIVE_DIR, d), ignore_errors=True)
    return saved


def start_radar_archive():
    if ARCHIVE_DAYS <= 0:
        return

    def loop():
        while True:
            try:
                archive_radar_once()
            except Exception as e:  # network hiccup, IMS down…: try again next round
                print("Radar archive:", e)
            time.sleep(300)  # IMS publishes a frame every 5 min and lists the last ~2 h

    threading.Thread(target=loop, daemon=True).start()
    print(f"Archiving IMS radar frames to {ARCHIVE_DIR} (kept {ARCHIVE_DAYS} days)")


# The page loads only its own files plus Leaflet (unpkg, SRI-pinned); tiles/images come from any https host
# (RainViewer's tile host is given by its API). No framing restriction: HA ingress and dashboards embed it.
CSP = (
    "default-src 'self'; script-src 'self' https://unpkg.com; "
    "style-src 'self' 'unsafe-inline' https://unpkg.com; img-src 'self' data: blob: https:; "
    "connect-src 'self' https://api.rainviewer.com https://api.open-meteo.com; "
    "object-src 'none'; base-uri 'none'; form-action 'none'"
)


class BoundedThreadingServer(socketserver.ThreadingTCPServer):
    """One thread per connection, but at most MAX_CONNECTIONS at once (accepting waits when full)."""

    MAX_CONNECTIONS = 64
    daemon_threads = True

    def __init__(self, *args, **kwargs):
        self._slots = threading.BoundedSemaphore(self.MAX_CONNECTIONS)
        super().__init__(*args, **kwargs)

    def process_request(self, request, client_address):
        self._slots.acquire()
        try:
            super().process_request(request, client_address)
        except BaseException:
            self._slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._slots.release()


class Handler(http.server.SimpleHTTPRequestHandler):
    # Idle or half-open connections are dropped after this many seconds (no slowloris).
    timeout = 10

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIR, **kwargs)

    def end_headers(self):
        # Dev server: make the browser revalidate local files every load, so
        # edits to js/*.js / the HTML show up without a hard refresh.
        # OWM tiles are the exception: each refetch is an API call, so the browser keeps them.
        max_age = getattr(self, "_max_age", None)
        self.send_header(
            "Cache-Control", f"max-age={max_age}" if max_age else "no-cache"
        )
        self._max_age = None  # keep-alive: the same handler serves the next request
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer-when-downgrade")
        self.send_header("Content-Security-Policy", CSP)
        super().end_headers()

    def log_message(self, fmt, *args):
        pass

    def log_error(self, fmt, *args):
        # Suppress benign client-disconnect noise (ConnectionResetError, etc.)
        if args and "Connection reset" in str(args):
            return
        super().log_error(fmt, *args)

    def do_GET(self):
        # "/" (also what HA ingress opens) serves the app. The URLs inside it
        # are relative, so they resolve under /api/hassio_ingress/<token>/ too.
        if self.path == "/" or self.path.startswith("/?"):
            # Precedence: URL params > add-on options > settings saved in the page.
            # Missing defaults are added by a *relative* redirect ("./?…"), which
            # stays inside the ingress prefix.
            given = urllib.parse.parse_qsl(self.path[2:], keep_blank_values=True)
            have = {k for k, _ in given}
            missing = [(k, v) for k, v in page_defaults(have).items() if k not in have]
            if missing:
                self.send_response(302)
                self.send_header(
                    "Location", "./?" + urllib.parse.urlencode(given + missing)
                )
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            self.path = "/" + FILE + self.path[1:]
        if self.path.split("?", 1)[0] == "/" + OLD_FILE:
            self._redirect_old_name()
            return
        for prefix, target in PROXY_ROUTES.items():
            if self.path.startswith(prefix):
                self._proxy(prefix, target)
                return
        path = self.path.split("?", 1)[0]
        if path == "/config.json":
            body = json.dumps({"owm": bool(OWM_API_KEY)}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path.startswith("/proxy-owm/"):
            if not (OWM_API_KEY and OWM_TILE.match(path)):
                self.send_error(404)
                return
            try:
                body, ctype, max_age = OWM.get(path[len("/proxy-owm") :])
            except Exception as e:
                self.send_error(
                    502, type(e).__name__
                )  # no upstream URL (holds the key) in errors
                return
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self._max_age = max_age
            self.end_headers()
            self.wfile.write(body)
            return
        if path not in STATIC_FILES:
            self.send_error(404)
            return
        super().do_GET()

    def do_HEAD(self):
        # Same rules as GET, headers only: the old name redirects, "/" is the page, and
        # nothing outside STATIC_FILES is revealed (the stock handler answered for any file).
        path = self.path.split("?", 1)[0]
        if path == "/" + OLD_FILE:
            self._redirect_old_name()
            return
        if path == "/":
            self.path = "/" + FILE
        elif path not in STATIC_FILES:
            self.send_error(404)
            return
        super().do_HEAD()

    def _redirect_old_name(self):
        # Relative Location: resolves next to the old file, so it stays inside HA's ingress prefix.
        query = self.path.split("?", 1)[1] if "?" in self.path else ""
        self.send_response(301)
        self.send_header("Location", FILE + ("?" + query if query else ""))
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _proxy(self, prefix, target):
        target_path = self.path[len(prefix) - 1 :]  # keep leading /
        try:
            body, content_type = fetch(target, target_path)
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except Exception as e:
            self.send_error(
                502, type(e).__name__
            )  # no upstream URL (may hold a key) in errors


def start_https():
    """Optional HTTPS listener (HA add-on): lets dashboard Webpage cards embed
    the app with their own URL params, using HA's certificate from /ssl."""
    opts = OPTIONS
    cert = os.path.join(SSL_DIR, opts.get("certfile") or "fullchain.pem")
    key = os.path.join(SSL_DIR, opts.get("keyfile") or "privkey.pem")
    if not opts.get("https", False):
        return
    if not (os.path.exists(cert) and os.path.exists(key)):
        print(f"HTTPS off: {cert} / {key} not found")
        return
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert, key)
    httpsd = BoundedThreadingServer(("", HTTPS_PORT), Handler)
    # Handshake lazily, in each request's own thread, so a slow client can't
    # block the accept loop.
    httpsd.socket = ctx.wrap_socket(
        httpsd.socket, server_side=True, do_handshake_on_connect=False
    )
    threading.Thread(target=httpsd.serve_forever, daemon=True).start()

    def reload_daily():  # pick up DuckDNS / Let's Encrypt renewals without a restart
        while True:
            threading.Event().wait(24 * 3600)
            try:
                ctx.load_cert_chain(cert, key)
            except (OSError, ssl.SSLError) as e:
                print("HTTPS cert reload failed:", e)

    threading.Thread(target=reload_daily, daemon=True).start()
    print(f"HTTPS on port {HTTPS_PORT} ({os.path.basename(cert)})")


if __name__ == "__main__":
    BoundedThreadingServer.allow_reuse_address = True
    if DEFAULTS:
        print("Default params from add-on options:", urllib.parse.urlencode(DEFAULTS))
    start_https()
    start_radar_archive()
    with BoundedThreadingServer(("", PORT), Handler) as httpd:
        url = f"http://localhost:{PORT}/{FILE}"
        print(f"Serving at {url}  (Ctrl+C to stop)")
        if not HEADLESS:
            threading.Timer(0.5, lambda: webbrowser.open(url)).start()
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nStopped.")
