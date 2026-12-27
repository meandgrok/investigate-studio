"""Click builder write API. Runs on a scratch copy of missing-meow in a temp folder.
python -m unittest discover -s prod/kd1_sys/tests -p "test_*.py"
"""

from __future__ import annotations

import base64
import hashlib
import http.client
import importlib.util
import json
import os
import shutil
import struct
import sys
import tempfile
import threading
import unittest
import zlib
from pathlib import Path

sys.dont_write_bytecode = True  # no __pycache__ inside the rom
HERE = Path(__file__).resolve().parent
SYS = HERE.parent
LIVE = SYS.parent / "decks" / "missing-meow"  # her real deck: only ever read, to prove we never write it
FIXTURE = HERE / "fixtures" / "missing-meow.json"


def write_fixture(dest: Path) -> None:
    doc = json.loads(FIXTURE.read_text("utf-8"))
    for rel, text in doc["files"].items():
        p = dest.joinpath(*rel.split("/"))
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(text.encode("utf-8"))


def tiny_png(w: int = 4, h: int = 4) -> bytes:
    """A transparent RGBA PNG, no Pillow needed."""
    raw = b"".join(b"\x00" + b"\xff\x80\x00\x00" * w for _ in range(h))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def tree_digest(root: Path) -> dict[str, str]:
    out = {}
    for p in sorted(root.rglob("*")):
        if p.is_file():
            out[p.relative_to(root).as_posix()] = hashlib.sha1(p.read_bytes()).hexdigest()
    return out


class BuildApi(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = Path(tempfile.mkdtemp(prefix="kd1-scratch-"))
        cls.deck = cls.tmp / "scratch-meow"
        write_fixture(cls.deck)
        (cls.deck / "art" / "rooms").mkdir(parents=True, exist_ok=True)
        (cls.deck / "art" / "rooms" / "alley.png").write_bytes(tiny_png(16, 9))
        store = cls.tmp / "store"
        store.mkdir()
        (store / "decks.yaml").write_text(
            "schema: smh.kd1.decks.v1\ndecks:\n- id: scratch\n  name: Scratch\n  path: " + json.dumps(str(cls.deck)) + "\n",
            encoding="utf-8")
        os.environ["KD1_STORE"] = str(store)
        spec = importlib.util.spec_from_file_location("kd1_server_under_test", SYS / "server.py")
        cls.srv = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.srv)
        cls.srv.Handler.log_message = lambda *a, **k: None
        cls.httpd = cls.srv.ThreadingHTTPServer(("127.0.0.1", 0), cls.srv.Handler)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
        cls.sample_before = tree_digest(LIVE) if LIVE.is_dir() else {}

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

    def deck_doc(self):
        return self.req("GET", "/api/deck?id=scratch")[1]

    def room(self, slug):
        return next(p for p in self.deck_doc()["packages"] if p["slug"] == slug)

    def test_1_save_room_roundtrip_atomic_no_bom(self):
        office = self.room("office")
        body = office["body"] + (
            "\nhotspot Single flower (412,300 60x80) -> say: A single flower in a jar.\n"
            "object Brass key (520,380 64x48) -> take brass-key\n  image: art/objects/brass-key.png\n  z: 2\n  look: Cold. Heavy.\n")
        st, out = self.req("POST", "/api/build/room", {"d": "scratch", "slug": "office", "body": body, "sha": office["sha"]})
        self.assertEqual(st, 200, out)
        page = (self.deck / "rooms" / "office.rosedoc" / "file.md").read_bytes()
        self.assertFalse(page.startswith(b"\xef\xbb\xbf"))
        self.assertEqual(hashlib.sha1(page).hexdigest(), out["sha"])
        text = page.decode("utf-8")
        self.assertTrue(text.startswith('---\ntitle: "The Office"\nkind: room\nbackground: office\n---\n\n'))
        self.assertIn("object Brass key (520,380 64x48) -> take brass-key\n  image: art/objects/brass-key.png", text)
        leftovers = [p.name for p in (self.deck / "rooms" / "office.rosedoc").iterdir() if ".tmp-" in p.name or p.suffix == ".bak"]
        self.assertEqual(leftovers, [])
        again = self.room("office")
        self.assertEqual(again["sha"], out["sha"])
        self.assertIn("Single flower", again["body"])

    def test_2_stale_sha_is_refused(self):
        st, out = self.req("POST", "/api/build/room", {"d": "scratch", "slug": "office", "body": "hotspot X -> say: x\n", "sha": "0" * 40})
        self.assertEqual(st, 409)
        self.assertNotIn("hotspot X ->", (self.deck / "rooms" / "office.rosedoc" / "file.md").read_text("utf-8"))

    def test_3_only_room_pages(self):
        win = next(p for p in self.deck_doc()["packages"] if p["slug"] == "win")
        st, _ = self.req("POST", "/api/build/room", {"d": "scratch", "slug": "win", "body": "x", "sha": win["sha"]})
        self.assertEqual(st, 400)
        st, _ = self.req("POST", "/api/build/room", {"d": "scratch", "slug": "../case", "body": "x"})
        self.assertEqual(st, 400)

    def test_4_new_room_and_evidence_packages(self):
        st, out = self.req("POST", "/api/build/new", {"d": "scratch", "kind": "room", "title": "Back Hallway",
                                                    "body": "hotspot Back (10,200 80x200) -> room:office\n"})
        self.assertEqual(st, 200, out)
        self.assertEqual(out["slug"], "back-hallway")
        folder = self.deck / "rooms" / "back-hallway.rosedoc"
        for name in ("file.md", "rosedoc.yaml", "meta.yaml", "cu-tags.yaml", "cabinet.notes"):
            self.assertTrue((folder / name).is_file(), name)
        self.assertTrue((folder / "file.md").read_text("utf-8").startswith('---\ntitle: "Back Hallway"\nkind: room\n---\n'))
        st, out2 = self.req("POST", "/api/build/new", {"d": "scratch", "kind": "room", "title": "Back Hallway"})
        self.assertEqual(out2["slug"], "back-hallway-2")
        st, ev = self.req("POST", "/api/build/new", {"d": "scratch", "kind": "evidence", "title": "Brass key",
                                                   "header": {"image": "art/objects/brass-key.png", "bad key!": "x"},
                                                   "body": "Cold. Heavy."})
        self.assertEqual(st, 200, ev)
        text = (self.deck / "evidence" / "brass-key.rosedoc" / "file.md").read_text("utf-8")
        self.assertIn("image: art/objects/brass-key.png", text)
        self.assertNotIn("bad key", text)
        st, bad = self.req("POST", "/api/build/new", {"d": "scratch", "kind": "widget", "title": "x"})
        self.assertEqual(st, 400)
        st, esc = self.req("POST", "/api/build/new", {"d": "scratch", "kind": "evidence", "title": "Esc",
                                                    "header": {"image": "../../outside.png"}})
        self.assertNotIn("outside", (self.deck / "evidence" / (esc["slug"] + ".rosedoc") / "file.md").read_text("utf-8"))

    def test_5_upload_png_only(self):
        png = tiny_png()
        st, out = self.req("POST", "/api/build/upload", {"d": "scratch", "name": "Brass Key.png", "data": base64.b64encode(png).decode()})
        self.assertEqual(st, 200, out)
        self.assertEqual(out["path"], "art/objects/brass-key.png")
        self.assertEqual((self.deck / out["path"]).read_bytes(), png)
        st, same = self.req("POST", "/api/build/upload", {"d": "scratch", "name": "brass-key.png", "data": base64.b64encode(png).decode()})
        self.assertEqual(same["path"], "art/objects/brass-key.png")
        st, other = self.req("POST", "/api/build/upload", {"d": "scratch", "name": "brass-key.png", "data": base64.b64encode(tiny_png(6, 6)).decode()})
        self.assertEqual(other["path"], "art/objects/brass-key-2.png")
        st, _ = self.req("POST", "/api/build/upload", {"d": "scratch", "name": "x.png", "data": base64.b64encode(b"<svg/>").decode()})
        self.assertEqual(st, 415)
        self.assertIn("art/objects/brass-key.png", self.deck_doc()["images"])

    def test_6_guards(self):
        st, _ = self.req("POST", "/api/build/room", {"d": "scratch", "slug": "office", "body": "x"}, headers={"X-KD1-Build": "0"})
        self.assertEqual(st, 403)
        st, _ = self.req("POST", "/api/build/room", {"d": "scratch", "slug": "office", "body": "x"}, headers={"Host": "evil.example:80"})
        self.assertEqual(st, 403)
        st, _ = self.req("POST", "/api/build/room", {"d": "scratch", "slug": "office", "body": "x"}, headers={"Origin": "http://evil.example"})
        self.assertEqual(st, 403)
        st, _ = self.req("POST", "/api/build/room", {"d": "nope", "slug": "office", "body": "x"})
        self.assertEqual(st, 404)

    def test_9_room_background_keys(self):
        page = self.deck / "rooms" / "office.rosedoc" / "file.md"
        sha = hashlib.sha1(page.read_bytes()).hexdigest()
        body_before = page.read_text("utf-8").split("\n---\n", 1)[1]
        st, out = self.req("POST", "/api/build/room-header", {"d": "scratch", "slug": "office", "sha": sha,
                                                            "set": {"image": "art/rooms/alley.png", "fit": "cover"}})
        self.assertEqual(st, 200, out)
        text = page.read_text("utf-8")
        self.assertTrue(text.startswith('---\ntitle: "The Office"\nkind: room\nbackground: office\nimage: art/rooms/alley.png\nfit: cover\n---\n'))
        self.assertEqual(text.split("\n---\n", 1)[1], body_before, "body untouched")
        office = self.room("office")
        self.assertEqual(office["header"]["image"], "art/rooms/alley.png")
        # bad values are refused
        for bad in ({"image": "art/rooms/nope.png"}, {"image": "../x.png"}, {"fit": "stretch"}, {"title": "x"}):
            st, _ = self.req("POST", "/api/build/room-header", {"d": "scratch", "slug": "office", "set": bad})
            self.assertEqual(st, 400, bad)
        st, _ = self.req("POST", "/api/build/room-header", {"d": "scratch", "slug": "office", "unset": ["background"]})
        self.assertEqual(st, 400, "background: office stays")
        st, _ = self.req("POST", "/api/build/room-header", {"d": "scratch", "slug": "office", "unset": ["image"], "sha": "0" * 40})
        self.assertEqual(st, 409)
        st, out = self.req("POST", "/api/build/room-header", {"d": "scratch", "slug": "office", "unset": ["image", "fit"]})
        self.assertEqual(st, 200, out)
        self.assertEqual(hashlib.sha1(page.read_bytes()).hexdigest(), sha, "clear puts the page back byte for byte")
        # CRLF pages keep CRLF
        page.write_bytes(page.read_bytes().replace(b"\n", b"\r\n"))
        st, out = self.req("POST", "/api/build/room-header", {"d": "scratch", "slug": "office", "set": {"image": "art/rooms/alley.png"}})
        raw = page.read_bytes()
        self.assertIn(b"image: art/rooms/alley.png\r\n", raw)
        self.assertNotIn(b"\r\r", raw)
        self.assertEqual(raw.count(b"\n"), raw.count(b"\r\n"))
        self.assertFalse(raw.startswith(b"\xef\xbb\xbf"))

    def test_9b_room_background_upload(self):
        st, out = self.req("POST", "/api/build/upload", {"d": "scratch", "kind": "rooms", "name": "Office.png",
                                                       "data": base64.b64encode(tiny_png(32, 18)).decode()})
        self.assertEqual(st, 200, out)
        self.assertEqual(out["path"], "art/rooms/bg-office.png", "bg- prefix: never becomes a room's name-based art")

    def test_9c_scene_pin_lines(self):
        page = self.deck / "scenes" / "look-cork.rosedoc" / "file.md"
        before = page.read_bytes()
        sha = hashlib.sha1(before).hexdigest()
        lines = ['pin who-am-i "who am I"', 'pin loop-3 "???"', "string who-am-i case-street-pin"]
        for bad in (["Detective K idle"], ["get brass-key"], ['pin x "a\nb"'], ["> Leave -> room:office"], []):
            st, _ = self.req("POST", "/api/build/scene-lines", {"d": "scratch", "slug": "look-cork", "add": bad})
            self.assertEqual(st, 400, bad)
        st, _ = self.req("POST", "/api/build/scene-lines", {"d": "scratch", "slug": "office", "add": lines})
        self.assertEqual(st, 400, "rooms are not scenes")
        st, _ = self.req("POST", "/api/build/scene-lines", {"d": "scratch", "slug": "look-cork", "add": lines, "sha": "0" * 40})
        self.assertEqual(st, 409)
        st, out = self.req("POST", "/api/build/scene-lines", {"d": "scratch", "slug": "look-cork", "add": lines, "sha": sha})
        self.assertEqual(st, 200, out)
        self.assertEqual(out["added"], lines)
        text = page.read_text("utf-8")
        self.assertIn("get case-street-pin\n\n" + "\n".join(lines) + "\n\n> Back to the desk -> room:office", text)
        self.assertFalse(page.read_bytes().startswith(b"\xef\xbb\xbf"))
        # again: nothing doubles
        st, out2 = self.req("POST", "/api/build/scene-lines", {"d": "scratch", "slug": "look-cork", "add": lines})
        self.assertEqual(out2["added"], [])
        self.assertEqual(page.read_text("utf-8"), text)
        # undo needs the sha we left; then it is byte for byte
        st, _ = self.req("POST", "/api/build/scene-lines", {"d": "scratch", "slug": "look-cork", "restore": out["prev"], "sha": "1" * 40})
        self.assertEqual(st, 409)
        st, _ = self.req("POST", "/api/build/scene-lines", {"d": "scratch", "slug": "look-cork", "restore": "not a page", "sha": out["sha"]})
        self.assertEqual(st, 400)
        st, _ = self.req("POST", "/api/build/scene-lines", {"d": "scratch", "slug": "look-cork", "restore": out["prev"], "sha": out["sha"]})
        self.assertEqual(st, 200)
        self.assertEqual(page.read_bytes(), before)
        # CRLF pages keep CRLF
        page.write_bytes(before.replace(b"\n", b"\r\n"))
        st, out = self.req("POST", "/api/build/scene-lines", {"d": "scratch", "slug": "look-cork", "add": lines[:1]})
        raw = page.read_bytes()
        self.assertIn(b'pin who-am-i "who am I"\r\n', raw)
        self.assertEqual(raw.count(b"\n"), raw.count(b"\r\n"))
        st, _ = self.req("POST", "/api/build/scene-lines", {"d": "scratch", "slug": "look-cork", "restore": out["prev"], "sha": out["sha"]})
        self.assertEqual(page.read_bytes(), before.replace(b"\n", b"\r\n"))
        page.write_bytes(before)

    def test_7_reads_never_write(self):
        before = tree_digest(self.deck)
        for path in ("/api/deck?id=scratch", "/api/decks", "/api/health", "/", "/builder.js", "/art-list"):
            self.req("GET", path)
        self.assertEqual(tree_digest(self.deck), before)

    def test_8_sample_deck_untouched(self):
        if LIVE.is_dir():
            self.assertEqual(tree_digest(LIVE), self.sample_before)


if __name__ == "__main__":
    unittest.main()
