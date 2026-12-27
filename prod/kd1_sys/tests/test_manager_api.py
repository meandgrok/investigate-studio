"""Objects & Rooms manager write API: evidence save, safe delete, room rename, starter-text fix, guards.
Runs on a scratch copy of missing-meow in a temp folder; the sample deck is only read.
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

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
SYS = HERE.parent
FIXTURE = HERE / "fixtures" / "missing-meow.json"
STARTER = "Nothing here yet. Press Build to make this room."


def write_fixture(dest: Path) -> None:
    doc = json.loads(FIXTURE.read_text("utf-8"))
    for rel, text in doc["files"].items():
        p = dest.joinpath(*rel.split("/"))
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(text.encode("utf-8"))


def mint(folder: Path, page: str) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "file.md").write_bytes(page.encode("utf-8"))
    (folder / "rosedoc.yaml").write_text("rosedoc: 1\ntitle: x\n", encoding="utf-8")


class ManagerApi(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = Path(tempfile.mkdtemp(prefix="kd1-mgr-"))
        cls.deck = cls.tmp / "scratch-meow"
        write_fixture(cls.deck)
        store = cls.tmp / "store"
        store.mkdir()
        (store / "decks.yaml").write_text(
            "decks:\n- id: scratch\n  name: Scratch\n  path: " + json.dumps(str(cls.deck)) + "\n", encoding="utf-8")
        os.environ["KD1_STORE"] = str(store)
        spec = importlib.util.spec_from_file_location("kd1_server_mgr_test", SYS / "server.py")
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
        os.environ.pop("KD1_STORE", None)

    def req(self, method: str, path: str, doc=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"Host": f"127.0.0.1:{self.port}"}
        body = None
        if doc is not None:
            body = json.dumps(doc).encode("utf-8")
            h.update({"Content-Type": "application/json", "X-KD1-Build": "1"})
        h.update(headers or {})
        conn.request(method, path, body=body, headers=h)
        r = conn.getresponse()
        raw = r.read()
        try:
            data = json.loads(raw.decode("utf-8") or "{}")
        except ValueError:
            data = {}
        conn.close()
        return r.status, data

    def page(self, rel: str) -> Path:
        return self.deck.joinpath(*rel.split("/"))

    def sha(self, p: Path) -> str:
        return hashlib.sha1(p.read_bytes()).hexdigest()

    def new_item(self, title: str, body: str = "") -> str:
        st, out = self.req("POST", "/api/build/new", {"d": "scratch", "kind": "evidence", "title": title, "body": body})
        self.assertEqual(st, 200, out)
        return out["slug"]

    def test_1_evidence_save_keeps_other_lines(self):
        png = self.deck / "art" / "objects" / "photo-loose.png"
        png.parent.mkdir(parents=True, exist_ok=True)
        png.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 16)
        folder = self.deck / "evidence" / "photo.rosedoc"
        mint(folder, '---\ntitle: "Photo"\nkind: evidence\nnote: keep me\ncustom_key: 7\n---\n\n' + STARTER + "\n")
        page = folder / "file.md"
        st, out = self.req("POST", "/api/build/evidence", {"d": "scratch", "slug": "photo", "sha": self.sha(page),
                                                         "title": "Loose photo", "image": "art/objects/photo-loose.png",
                                                         "body": "A photo from the corkboard.\nFolded once."})
        self.assertEqual(st, 200, out)
        text = page.read_text("utf-8")
        self.assertEqual(text, '---\ntitle: "Loose photo"\nkind: evidence\nnote: keep me\ncustom_key: 7\n'
                               'image: art/objects/photo-loose.png\n---\n\nA photo from the corkboard.\nFolded once.\n')
        self.assertFalse(page.read_bytes().startswith(b"\xef\xbb\xbf"))
        self.assertEqual(self.sha(page), out["sha"])
        self.assertEqual((folder / "rosedoc.yaml").read_text("utf-8").splitlines()[1], 'title: "Loose photo"')
        leftovers = [p.name for p in folder.iterdir() if ".tmp-" in p.name]
        self.assertEqual(leftovers, [])
        # clearing the picture drops only image:
        st, out = self.req("POST", "/api/build/evidence", {"d": "scratch", "slug": "photo", "image": ""})
        self.assertEqual(st, 200, out)
        self.assertNotIn("image:", page.read_text("utf-8"))
        self.assertIn("custom_key: 7", page.read_text("utf-8"))
        # only the description: header untouched
        head_before = page.read_text("utf-8").split("\n---\n", 1)[0]
        st, out = self.req("POST", "/api/build/evidence", {"d": "scratch", "slug": "photo", "body": "New words."})
        self.assertEqual(st, 200, out)
        self.assertEqual(page.read_text("utf-8").split("\n---\n", 1)[0], head_before)
        self.assertTrue(page.read_text("utf-8").endswith("---\n\nNew words.\n"))
        # refusals
        for bad in ({"image": "art/objects/nope.png"}, {"image": "../x.png"}, {"title": "  "}):
            st, _ = self.req("POST", "/api/build/evidence", dict({"d": "scratch", "slug": "photo"}, **bad))
            self.assertEqual(st, 400, bad)
        st, _ = self.req("POST", "/api/build/evidence", {"d": "scratch", "slug": "photo", "title": "x", "sha": "0" * 40})
        self.assertEqual(st, 409)
        st, _ = self.req("POST", "/api/build/evidence", {"d": "scratch", "slug": "office", "title": "x"})
        self.assertEqual(st, 400, "rooms are not evidence")
        st, _ = self.req("POST", "/api/build/evidence", {"d": "scratch", "slug": "nope", "title": "x"})
        self.assertEqual(st, 404)
        # CRLF stays CRLF
        page.write_bytes(page.read_bytes().replace(b"\n", b"\r\n"))
        st, _ = self.req("POST", "/api/build/evidence", {"d": "scratch", "slug": "photo", "title": "Photo two"})
        raw = page.read_bytes()
        self.assertIn(b'title: "Photo two"\r\n', raw)
        self.assertEqual(raw.count(b"\n"), raw.count(b"\r\n"))

    def test_2_safe_delete(self):
        # referenced by a scene get line (complaint-slip) -> refused
        st, out = self.req("POST", "/api/build/evidence-delete", {"d": "scratch", "slug": "complaint-slip"})
        self.assertEqual(st, 409, out)
        self.assertTrue((self.deck / "evidence" / "complaint-slip.rosedoc").is_dir())
        # referenced by testimony present and a cork string -> refused
        st, out = self.req("POST", "/api/build/evidence-delete", {"d": "scratch", "slug": "case-street-pin"})
        self.assertEqual(st, 409, out)
        # placed as an object / given by a zone / needed by a lock -> refused
        office = self.deck / "rooms" / "office.rosedoc" / "file.md"
        placed = self.new_item("Placed thing")
        given = self.new_item("Given thing")
        needed = self.new_item("Needed thing")
        office.write_bytes(office.read_bytes().rstrip(b"\n") + (
            f"\nobject Placed (10,10 50x50) -> take {placed}\n  image: art/objects/door.png\n"
            f"hotspot Shelf (70,10 50x50) -> get {given}\n"
            f"hotspot Drawer (130,10 50x50) -> say: Stuck.\n  needs: {needed}\n").encode("utf-8"))
        for slug, how in ((placed, "placed"), (given, "given"), (needed, "needed")):
            st, out = self.req("POST", "/api/build/evidence-delete", {"d": "scratch", "slug": slug})
            self.assertEqual(st, 409, (slug, out))
            self.assertIn(how, [r["how"] for r in out["refs"]])
            self.assertTrue((self.deck / "evidence" / (slug + ".rosedoc")).is_dir())
        # unused -> deleted, folder gone
        unused = self.new_item("Lonely item", "Nobody uses me.")
        st, out = self.req("POST", "/api/build/evidence-delete", {"d": "scratch", "slug": unused})
        self.assertEqual(st, 200, out)
        self.assertFalse((self.deck / "evidence" / (unused + ".rosedoc")).exists())
        st, _ = self.req("POST", "/api/build/evidence-delete", {"d": "scratch", "slug": unused})
        self.assertEqual(st, 404)
        st, _ = self.req("POST", "/api/build/evidence-delete", {"d": "scratch", "slug": "office"})
        self.assertEqual(st, 400, "rooms are never deleted here")
        st, _ = self.req("POST", "/api/build/evidence-delete", {"d": "scratch", "slug": "../office"})
        self.assertEqual(st, 400)

    def test_3_starter_text_not_copied_into_new_item(self):
        slug = self.new_item("Corkboard photo", STARTER)
        text = (self.deck / "evidence" / (slug + ".rosedoc") / "file.md").read_text("utf-8")
        self.assertNotIn("Nothing here yet", text)
        self.assertEqual(text, '---\ntitle: "Corkboard photo"\nkind: evidence\n---\n\n')
        keep = self.new_item("Real item", "A real description.")
        self.assertIn("A real description.", (self.deck / "evidence" / (keep + ".rosedoc") / "file.md").read_text("utf-8"))
        st, room = self.req("POST", "/api/build/new", {"d": "scratch", "kind": "room", "title": "Starter kept"})
        # rooms keep whatever body they are given
        self.assertEqual(st, 200)

    def test_4_room_title(self):
        page = self.deck / "rooms" / "office.rosedoc" / "file.md"
        before = page.read_text("utf-8")
        st, out = self.req("POST", "/api/build/room-title", {"d": "scratch", "slug": "office", "title": "Front Office",
                                                           "sha": self.sha(page)})
        self.assertEqual(st, 200, out)
        after = page.read_text("utf-8")
        self.assertEqual(after, before.replace('title: "The Office"', 'title: "Front Office"', 1))
        st, _ = self.req("POST", "/api/build/room-title", {"d": "scratch", "slug": "office", "title": "", })
        self.assertEqual(st, 400)
        st, _ = self.req("POST", "/api/build/room-title", {"d": "scratch", "slug": "office", "title": "x", "sha": "0" * 40})
        self.assertEqual(st, 409)
        st, _ = self.req("POST", "/api/build/room-title", {"d": "scratch", "slug": "damp-card", "title": "x"})
        self.assertEqual(st, 400, "evidence cards are not rooms")

    def test_5_loopback_only(self):
        for path, doc in (("/api/build/evidence", {"slug": "damp-card", "title": "x"}),
                          ("/api/build/evidence-delete", {"slug": "damp-card"}),
                          ("/api/build/room-title", {"slug": "office", "title": "x"})):
            doc = dict(doc, d="scratch")
            st, _ = self.req("POST", path, doc, headers={"X-KD1-Build": "0"})
            self.assertEqual(st, 403, path)
            st, _ = self.req("POST", path, doc, headers={"Host": "evil.example:80"})
            self.assertEqual(st, 403, path)
            st, _ = self.req("POST", path, doc, headers={"Origin": "http://evil.example"})
            self.assertEqual(st, 403, path)
        self.assertTrue((self.deck / "evidence" / "damp-card.rosedoc").is_dir())


if __name__ == "__main__":
    unittest.main()
