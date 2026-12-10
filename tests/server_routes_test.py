"""Page routes of server.py: index.html, style.css, the old page name's redirect.
Run: python3 -m unittest discover -s tests -p '*_test.py'"""

import http.client
import os
import socketserver
import sys
import threading
import unittest
import urllib.parse

sys.path.insert(
    0,
    os.path.join(os.path.dirname(__file__), "..", "ha-addon", "israeli_weather", "app"),
)
import server  # noqa: E402


class PageRoutesTest(unittest.TestCase):
    """index.html, style.css and the redirect from the page's old name."""

    @classmethod
    def setUpClass(cls):
        cls.saved_defaults = server.DEFAULTS
        cls.httpd = socketserver.ThreadingTCPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        server.DEFAULTS = cls.saved_defaults

    def setUp(self):
        server.DEFAULTS = {}

    def get(self, path, method="GET"):
        c = http.client.HTTPConnection("127.0.0.1", self.httpd.server_address[1])
        c.request(method, path)
        r = c.getresponse()
        body = r.read()
        c.close()
        return r.status, r.getheader("Location"), r.getheader("Content-Type"), body

    def test_page_and_stylesheet(self):
        status, _, ctype, body = self.get("/index.html")
        self.assertEqual(status, 200)
        self.assertIn(b'<link rel="stylesheet" href="style.css">', body)
        self.assertNotIn(b"<style>", body)
        status, _, ctype, body = self.get("/style.css")
        self.assertEqual((status, ctype.split(";")[0]), (200, "text/css"))
        self.assertIn(b".leaflet", body)
        self.assertEqual(self.get("/")[0], 200)
        self.assertEqual(self.get("/?embed=1")[0], 200)

    def test_security_headers_and_no_open_cors(self):
        c = http.client.HTTPConnection("127.0.0.1", self.httpd.server_address[1])
        c.request("GET", "/index.html")
        r = c.getresponse()
        r.read()
        c.close()
        self.assertEqual(r.getheader("X-Content-Type-Options"), "nosniff")
        self.assertIn("default-src 'self'", r.getheader("Content-Security-Policy"))
        self.assertIsNone(r.getheader("Access-Control-Allow-Origin"))

    def test_idle_connection_is_dropped(self):
        import socket

        old, server.Handler.timeout = server.Handler.timeout, 0.5
        try:
            s = socket.create_connection(("127.0.0.1", self.httpd.server_address[1]))
            s.settimeout(5)
            s.sendall(b"GET / HTTP/1.1\r\nHost: x\r\n")  # never finishes the request
            self.assertEqual(s.recv(10), b"")  # server closed it instead of waiting forever
            s.close()
        finally:
            server.Handler.timeout = old

    def test_old_name_redirects_keeping_the_query(self):
        old = "/" + server.OLD_FILE
        self.assertEqual(self.get(old)[:2], (301, "index.html"))
        self.assertEqual(self.get(old + "?")[:2], (301, "index.html"))
        self.assertEqual(
            self.get(old + "?embed=1&theme=dark&lat=32.0")[:2],
            (301, "index.html?embed=1&theme=dark&lat=32.0"),
        )
        self.assertEqual(
            self.get(old + "?q=a%26b%20c&x")[:2],
            (301, "index.html?q=a%26b%20c&x"),
            "query passed through as-is",
        )

    def test_old_name_redirect_stays_inside_the_ingress_prefix(self):
        location = self.get("/" + server.OLD_FILE + "?embed=1")[1]
        base = "https://ha.example/api/hassio_ingress/TOKEN/" + server.OLD_FILE
        self.assertEqual(
            urllib.parse.urljoin(base, location),
            "https://ha.example/api/hassio_ingress/TOKEN/index.html?embed=1",
        )

    def test_near_misses_do_not_redirect(self):
        for p in (
            "/" + server.OLD_FILE + "x",
            "/x/" + server.OLD_FILE,
            "/" + server.OLD_FILE.upper(),
            "/rain-radar-combined-stable2",
        ):
            self.assertEqual(self.get(p)[0], 404, p)

    def test_addon_defaults_apply_to_root_but_not_to_the_old_name(self):
        server.DEFAULTS = {"theme": "dark"}
        status, location, *_ = self.get("/?embed=1")
        self.assertEqual((status, location), (302, "./?embed=1&theme=dark"))
        self.assertEqual(
            self.get("/" + server.OLD_FILE + "?embed=1")[:2],
            (301, "index.html?embed=1"),
        )

    def test_blank_centre_uses_ha_home(self):
        saved = (server.SUPERVISOR_TOKEN, dict(server._home))
        try:
            server.SUPERVISOR_TOKEN = "t"
            server._home.update(centre=(32.08531, 34.78177), tried=0.0)
            self.assertEqual(
                self.get("/?embed=1")[:2],
                (302, "./?embed=1&lat=32.08531&lng=34.78177&zoom=10"),
            )
            server.DEFAULTS = {"zoom": "7"}
            self.assertEqual(
                self.get("/")[:2],
                (302, "./?zoom=7&lat=32.08531&lng=34.78177"),
                "zoom option kept",
            )
            self.assertEqual(self.get("/?lat=31&lng=35")[:2], (302, "./?lat=31&lng=35&zoom=7"), "URL centre wins (e.g. the card)")
            server.DEFAULTS = {"lat": "31.0", "lng": "35.0"}
            self.assertEqual(
                self.get("/")[:2], (302, "./?lat=31.0&lng=35.0"), "option centre wins"
            )
        finally:
            server.SUPERVISOR_TOKEN = saved[0]
            server._home.clear()
            server._home.update(saved[1])

    def test_ha_home_lookup_retries_after_a_minute(self):
        saved = (server.SUPERVISOR_TOKEN, dict(server._home))
        try:
            server.SUPERVISOR_TOKEN = "t"
            server._home.update(centre=None, tried=0.0)
            calls, now = [], [1000.0]
            answers = [None, (32.0, 35.0)]
            fetch = lambda: calls.append(1) or answers[len(calls) - 1]
            clock = lambda: now[0]
            self.assertIsNone(server.ha_home(fetch, clock))
            self.assertIsNone(
                server.ha_home(fetch, clock), "no second ask within the minute"
            )
            now[0] += 60
            self.assertEqual(server.ha_home(fetch, clock), (32.0, 35.0))
            self.assertEqual(server.ha_home(fetch, clock), (32.0, 35.0))
            self.assertEqual(len(calls), 2, "cached once found")
            server.SUPERVISOR_TOKEN = ""
            server._home.update(centre=None, tried=0.0)
            self.assertIsNone(server.ha_home(fetch, clock), "outside HA: never asks")
            self.assertEqual(len(calls), 2)
        finally:
            server.SUPERVISOR_TOKEN = saved[0]
            server._home.clear()
            server._home.update(saved[1])

    def test_head_follows_the_same_rules_as_get(self):
        head = lambda p: self.get(p, "HEAD")
        for p in ("/", "/?embed=1", "/index.html", "/style.css", "/js/main.js"):
            status, _, _, body = head(p)
            self.assertEqual((status, body), (200, b""), p)
        self.assertEqual(
            head("/" + server.OLD_FILE + "?embed=1")[:2], (301, "index.html?embed=1")
        )
        for p in (
            "/server.py",
            "/runner/main.js",
            "/tools/nowcast-core.js",
            "/js/",
            "/js/../server.py",
            "/.env",
        ):
            self.assertEqual(head(p)[0], 404, p)


if __name__ == "__main__":
    unittest.main()
