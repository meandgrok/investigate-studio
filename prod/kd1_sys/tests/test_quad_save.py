"""4-corner zones through the real save path. Runs on a scratch copy of missing-meow in a temp folder.
python -m unittest discover -s prod/kd1_sys/tests -p "test_*.py"
"""

from __future__ import annotations

import hashlib
import http.client
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.dont_write_bytecode = True  # no __pycache__ inside the rom
HERE = Path(__file__).resolve().parent
SYS = HERE.parent
LIVE = SYS.parent / "decks" / "missing-meow"  # only ever read, to prove we never write it

QUAD = "420,300 560,290 600,380 400,395"


def tree_digest(root: Path) -> dict[str, str]:
    return {p.relative_to(root).as_posix(): hashlib.sha1(p.read_bytes()).hexdigest() for p in sorted(root.rglob("*")) if p.is_file()}


class QuadSave(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.live_before = tree_digest(LIVE) if LIVE.is_dir() else {}
        cls.tmp = Path(tempfile.mkdtemp(prefix="kd1-quad-"))
        cls.deck = cls.tmp / "meow"
        shutil.copytree(LIVE, cls.deck)
        store = cls.tmp / "store"
        store.mkdir()
        (store / "decks.yaml").write_text(
            "schema: smh.kd1.decks.v1\ndecks:\n- id: quad\n  name: Quad\n  path: " + json.dumps(str(cls.deck)) + "\n", encoding="utf-8")
        cls.before_files = {p.relative_to(cls.tmp).as_posix() for p in cls.tmp.rglob("*") if p.is_file()}
        cls._env = os.environ.get("KD1_STORE")
        os.environ["KD1_STORE"] = str(store)
        spec = importlib.util.spec_from_file_location("kd1_server_quad", SYS / "server.py")
        cls.srv = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.srv)
        cls.srv.Handler.log_message = lambda *a, **k: None
        cls.httpd = cls.srv.ThreadingHTTPServer(("127.0.0.1", 0), cls.srv.Handler)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()
        shutil.rmtree(cls.tmp, ignore_errors=True)
        if cls._env is None:
            os.environ.pop("KD1_STORE", None)
        else:
            os.environ["KD1_STORE"] = cls._env

    def req(self, method, path, doc=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"Host": f"127.0.0.1:{self.port}"}
        body = None
        if doc is not None:
            body = json.dumps(doc).encode("utf-8")
            h.update({"Content-Type": "application/json", "X-KD1-Build": "1"})
        conn.request(method, path, body=body, headers=h)
        r = conn.getresponse()
        raw = r.read()
        ctype = r.getheader("Content-Type") or ""
        conn.close()
        return r.status, raw, ctype

    def office(self):
        st, raw, _ = self.req("GET", "/api/deck?id=quad")
        self.assertEqual(st, 200)
        return next(p for p in json.loads(raw)["packages"] if p["slug"] == "office")

    def page(self) -> str:
        return (self.deck / "rooms" / "office.rosedoc" / "file.md").read_text("utf-8")

    def test_1_legacy_boxes_save_unchanged_then_quad_round_trips(self):
        office = self.office()
        legacy = office["body"]
        self.assertNotIn("quad:", legacy)
        # a legacy room saved as-is stays byte-identical (no migration)
        st, raw, _ = self.req("POST", "/api/build/room", {"d": "quad", "slug": "office", "body": legacy, "sha": office["sha"]})
        self.assertEqual(st, 200, raw)
        self.assertIn("hotspot Lamp (774,63 88x300) -> say:", self.page())
        office = self.office()
        body = office["body"].rstrip("\n") + "\nhotspot Book (400,290 200x105) -> say: Somebody's diary.\n  quad: " + QUAD + "\n  look: Dog-eared.\n"
        st, raw, _ = self.req("POST", "/api/build/room", {"d": "quad", "slug": "office", "body": body, "sha": office["sha"]})
        self.assertEqual(st, 200, raw)
        text = self.page()
        self.assertIn("hotspot Book (400,290 200x105) -> say: Somebody's diary.\n  quad: " + QUAD + "\n  look: Dog-eared.\n", text)
        self.assertTrue(text.startswith("---\n"), "front matter (YAML) header kept")
        self.assertIn("kind: room", text)
        # reload through the API: same text comes back
        again = self.office()
        self.assertIn("  quad: " + QUAD, again["body"])
        self.assertEqual(again["sha"], hashlib.sha1(text.encode("utf-8")).hexdigest())
        # rosedoc package YAML untouched and still plain YAML
        meta = (self.deck / "rooms" / "office.rosedoc" / "rosedoc.yaml").read_text("utf-8")
        self.assertFalse(meta.lstrip().startswith(("{", "[")))

    def test_2_no_json_files_written(self):
        after = {p.relative_to(self.tmp).as_posix() for p in self.tmp.rglob("*") if p.is_file()}
        new = sorted(after - self.before_files)
        self.assertEqual([n for n in new if n.lower().endswith(".json")], [])
        self.assertEqual([n for n in after if n.lower().endswith(".json")], [])

    def test_3_new_files_are_served(self):
        for path, kind in (("/shape.js", "javascript"), ("/theme.js", "javascript"), ("/themes.css", "css")):
            st, raw, ctype = self.req("GET", path)
            self.assertEqual(st, 200, path)
            self.assertIn(kind, ctype)
            self.assertGreater(len(raw), 500)
        st, raw, _ = self.req("GET", "/")
        html = raw.decode("utf-8")
        self.assertLess(html.index("/shape.js"), html.index("/parser.js"))
        self.assertLess(html.index("/shape.js"), html.index("/app.js"))
        self.assertIn('id="kdMode"', html)  # pass 2: Light / Dark toggle replaced the theme dropdown
        self.assertNotIn('id="kdTheme"', html)

    def test_4_real_deck_never_written(self):
        if LIVE.is_dir():
            self.assertEqual(tree_digest(LIVE), self.live_before)


if __name__ == "__main__":
    unittest.main()
