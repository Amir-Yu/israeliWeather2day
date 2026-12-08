"""OWM tile cache + rate limit (server.py). Run: python3 -m unittest discover -s tests -p '*_test.py'"""

import http.client
import io
import os
import socketserver
import sys
import threading
import unittest
import urllib.error

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "ha-addon", "israeli_weather", "app"))
import server  # noqa: E402


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


def make(limit=3, **kw):
    calls = []

    def fetch_tile(path):
        calls.append(path)
        return b"tile:" + path.encode(), "image/png"

    clock = Clock()
    return server.OwmTiles(fetch_tile, limit, clock=clock, **kw), calls, clock


class OwmTilesTest(unittest.TestCase):
    def test_cached_tile_is_not_fetched_again_until_ttl(self):
        owm, calls, clock = make(ttl=600)
        self.assertEqual(owm.get("/a.png"), (b"tile:/a.png", "image/png", 600))
        clock.t += 100
        self.assertEqual(owm.get("/a.png"), (b"tile:/a.png", "image/png", 500))
        self.assertEqual(calls, ["/a.png"])
        clock.t += 500
        owm.get("/a.png")
        self.assertEqual(calls, ["/a.png", "/a.png"])

    def test_over_the_limit_serves_empty_tile_without_calling(self):
        owm, calls, clock = make(limit=3)
        for i in range(3):
            owm.get(f"/{i}.png")
        self.assertEqual(owm.get("/3.png"), (server.EMPTY_PNG, "image/png", 60))
        self.assertEqual(len(calls), 3)
        clock.t += 60  # window slides: calls allowed again
        self.assertEqual(owm.get("/3.png")[0], b"tile:/3.png")
        self.assertEqual(len(calls), 4)

    def test_cache_hits_do_not_count_against_the_limit(self):
        owm, calls, _ = make(limit=1)
        owm.get("/a.png")
        for _ in range(10):
            self.assertEqual(owm.get("/a.png")[0], b"tile:/a.png")
        self.assertEqual(len(calls), 1)

    def test_429_pauses_upstream_calls(self):
        clock = Clock()
        calls = []

        def fetch_tile(path):
            calls.append(path)
            raise urllib.error.HTTPError("u", 429, "Too Many", {}, io.BytesIO())

        owm = server.OwmTiles(fetch_tile, 50, backoff=600, clock=clock)
        with self.assertRaises(urllib.error.HTTPError):
            owm.get("/a.png")
        clock.t += 599
        self.assertEqual(owm.get("/b.png")[0], server.EMPTY_PNG)
        self.assertEqual(len(calls), 1)
        clock.t += 1
        with self.assertRaises(urllib.error.HTTPError):
            owm.get("/b.png")
        self.assertEqual(len(calls), 2)

    def test_cache_size_is_bounded(self):
        owm, _, clock = make(limit=100, max_tiles=5)
        for i in range(8):
            clock.t += 1
            owm.get(f"/{i}.png")
        self.assertEqual(len(owm.cache), 5)
        self.assertEqual(sorted(owm.cache), [f"/{i}.png" for i in range(3, 8)])

    def test_empty_png_is_a_valid_png(self):
        import struct
        import zlib

        d, i, kinds = server.EMPTY_PNG, 8, []
        self.assertEqual(d[:8], b"\x89PNG\r\n\x1a\n")
        while i < len(d):
            (n,) = struct.unpack(">I", d[i : i + 4])
            kind, body = d[i + 4 : i + 8], d[i + 8 : i + 8 + n]
            (crc,) = struct.unpack(">I", d[i + 8 + n : i + 12 + n])
            self.assertEqual(zlib.crc32(kind + body), crc, kind)
            kinds.append(kind)
            i += 12 + n
        self.assertEqual(kinds, [b"IHDR", b"IDAT", b"IEND"])


class OwmProxyHttpTest(unittest.TestCase):
    """Through the real handler: tiles get max-age, app files keep no-cache."""

    @classmethod
    def setUpClass(cls):
        cls.saved = server.OWM_API_KEY, server.OWM
        server.OWM_API_KEY = "test-key"
        server.OWM = server.OwmTiles(lambda p: (b"png", "image/png"), 1)
        cls.httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        server.OWM_API_KEY, server.OWM = cls.saved

    def get(self, path):
        c = http.client.HTTPConnection("127.0.0.1", self.httpd.server_address[1])
        c.request("GET", path)
        r = c.getresponse()
        body = r.read()
        c.close()
        return r.status, r.getheader("Cache-Control"), body

    def test_headers(self):
        self.assertEqual(
            self.get("/proxy-owm/clouds_new/7/76/52.png"), (200, "max-age=600", b"png")
        )
        status, cc, body = self.get(
            "/proxy-owm/clouds_new/7/77/52.png"
        )  # over the limit of 1
        self.assertEqual((status, cc, body), (200, "max-age=60", server.EMPTY_PNG))
        self.assertEqual(self.get("/js/main.js")[:2], (200, "no-cache"))
        self.assertEqual(self.get("/js/../server.py")[0], 404)  # only allowlisted files
        self.assertEqual(self.get("/proxy-owm/other/1/1/1.png")[0], 404)


if __name__ == "__main__":
    unittest.main()
