"""Scenes & Cast manager write API: new scene / character packages, scene + character save,
portrait + mood portrait uploads into art/chars/, scene background uploads, safe delete, sha guards.
Runs on a scratch copy of missing-meow in a temp folder; the sample deck is only read.
"""

from __future__ import annotations

import base64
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

PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
PNG2 = PNG + b"\x00"
JPG = b"\xff\xd8\xff\xe0" + b"\x00" * 32 + b"\xff\xd9"


def write_fixture(dest: Path) -> None:
    doc = json.loads(FIXTURE.read_text("utf-8"))
    for rel, text in doc["files"].items():
        p = dest.joinpath(*rel.split("/"))
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(text.encode("utf-8"))


class ScenesCastApi(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = Path(tempfile.mkdtemp(prefix="kd1-sc-"))
        cls.deck = cls.tmp / "scratch-meow"
        write_fixture(cls.deck)
        store = cls.tmp / "store"
        store.mkdir()
        (store / "decks.yaml").write_text(
            "decks:\n- id: scratch\n  name: Scratch\n  path: " + json.dumps(str(cls.deck)) + "\n", encoding="utf-8")
        os.environ["KD1_STORE"] = str(store)
        spec = importlib.util.spec_from_file_location("kd1_server_sc_test", SYS / "server.py")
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
        conn.close()
        try:
            data = json.loads(raw.decode("utf-8") or "{}")
        except ValueError:
            data = {}
        return r.status, data

    def post(self, path: str, **doc):
        doc.setdefault("d", "scratch")
        return self.req("POST", path, doc)

    def page(self, kind_dir: str, slug: str) -> Path:
        return self.deck / kind_dir / (slug + ".rosedoc") / "file.md"

    def sha(self, p: Path) -> str:
        return hashlib.sha1(p.read_bytes()).hexdigest()

    def deck_images(self):
        code, data = self.req("GET", "/api/deck?id=scratch")
        self.assertEqual(code, 200)
        return data["images"]

    def test_1_new_scene_and_character(self):
        code, out = self.post("/api/build/new", kind="character", title="Madame Whiskers")
        self.assertEqual(code, 200, out)
        self.assertEqual(out["slug"], "madame-whiskers")
        text = self.page("cast", "madame-whiskers").read_text("utf-8")
        self.assertIn("kind: character", text)
        self.assertIn('name: "Madame Whiskers"', text)
        self.assertTrue((self.deck / "cast" / "madame-whiskers.rosedoc" / "rosedoc.yaml").is_file())
        code, out = self.post("/api/build/new", kind="scene", title="A Test Scene")
        self.assertEqual(code, 200, out)
        self.assertEqual(out["slug"], "a-test-scene")
        self.assertIn("kind: scene", self.page("scenes", "a-test-scene").read_text("utf-8"))
        # same title again gets a fresh slug
        code, out = self.post("/api/build/new", kind="scene", title="A Test Scene")
        self.assertEqual(out["slug"], "a-test-scene-2")

    def test_2_character_save_and_sha(self):
        self.post("/api/build/new", kind="character", title="Old Tom")
        p = self.page("cast", "old-tom")
        code, out = self.post("/api/build/character", slug="old-tom", name="Old Tom the Cat", body="Sleeps on the stoop.\n",
                              sha=self.sha(p))
        self.assertEqual(code, 200, out)
        text = p.read_text("utf-8")
        self.assertIn('name: "Old Tom the Cat"', text)
        self.assertIn('title: "Old Tom the Cat"', text)
        self.assertIn("kind: character", text)
        self.assertTrue(text.endswith("Sleeps on the stoop.\n"))
        self.assertEqual(out["sha"], self.sha(p))
        self.assertFalse(text.startswith("\ufeff"))
        code, out = self.post("/api/build/character", slug="old-tom", name="Stale", sha="0" * 40)
        self.assertEqual(code, 409)
        self.assertIn('name: "Old Tom the Cat"', p.read_text("utf-8"))
        code, out = self.post("/api/build/character", slug="old-tom", name="  ", sha=self.sha(p))
        self.assertEqual(code, 400)
        # not a character
        code, out = self.post("/api/build/character", slug="office", name="x")
        self.assertEqual(code, 400)

    def test_3_portrait_uploads(self):
        self.post("/api/build/new", kind="character", title="Portrait Pal")
        b64 = base64.b64encode(PNG).decode()
        code, out = self.post("/api/build/upload", kind="chars", slug="portrait-pal", name="face.png", data=b64)
        self.assertEqual(code, 200, out)
        self.assertEqual(out["path"], "art/chars/portrait-pal.png")
        code, out = self.post("/api/build/upload", kind="chars", slug="portrait-pal", mood="Happy", name="h.png", data=b64)
        self.assertEqual(code, 200, out)
        self.assertEqual(out["path"], "art/chars/portrait-pal.happy.png")
        imgs = self.deck_images()
        self.assertIn("art/chars/portrait-pal.png", imgs)
        self.assertIn("art/chars/portrait-pal.happy.png", imgs)
        # replacing with a JPG removes the PNG so the new one is what play finds
        code, out = self.post("/api/build/upload", kind="chars", slug="portrait-pal", name="f.jpg",
                              data=base64.b64encode(JPG).decode())
        self.assertEqual(out["path"], "art/chars/portrait-pal.jpg")
        self.assertFalse((self.deck / "art" / "chars" / "portrait-pal.png").exists())
        # guards
        code, out = self.post("/api/build/upload", kind="chars", slug="portrait-pal", mood="../x", name="h.png", data=b64)
        self.assertEqual(code, 400)
        code, out = self.post("/api/build/upload", kind="chars", slug="office", name="h.png", data=b64)
        self.assertEqual(code, 404)
        code, out = self.post("/api/build/upload", kind="chars", slug="portrait-pal", name="h.gif", data=base64.b64encode(b"GIF89a").decode())
        self.assertEqual(code, 415)
        # objects uploads unchanged
        code, out = self.post("/api/build/upload", name="thing.png", data=b64)
        self.assertEqual(out["path"], "art/objects/thing.png")

    def test_4_scene_save_keeps_cork_lines(self):
        self.post("/api/build/new", kind="scene", title="Cork Talk")
        p = self.page("scenes", "cork-talk")
        body = ('Detective K think\nHello there.\n\npin who-am-i "who am I" -> mine.\nstring who-am-i case-street-pin\n\n'
                'A quiet narration line.\n\nget complaint-slip\n\n> Back -> room:office\n> Ask -> testimony:stoop-story\n')
        code, out = self.post("/api/build/scene", slug="cork-talk", title="Cork talk", ending="win",
                              body=body, sha=self.sha(p))
        self.assertEqual(code, 200, out)
        text = p.read_text("utf-8")
        self.assertIn('title: "Cork talk"', text)
        self.assertIn("ending: win", text)
        self.assertIn('pin who-am-i "who am I" -> mine.', text)
        self.assertIn("string who-am-i case-street-pin", text)
        self.assertIn("> Ask -> testimony:stoop-story", text)
        self.assertEqual(out["sha"], self.sha(p))
        # stale sha refused
        code, out = self.post("/api/build/scene", slug="cork-talk", body="x\n", sha="1" * 40)
        self.assertEqual(code, 409)
        self.assertIn("Hello there.", p.read_text("utf-8"))
        # clear ending, keep body when body not sent
        code, out = self.post("/api/build/scene", slug="cork-talk", ending="", sha=self.sha(p))
        self.assertEqual(code, 200, out)
        text = p.read_text("utf-8")
        self.assertNotIn("ending:", text)
        self.assertIn("Hello there.", text)
        # wrong kind
        code, out = self.post("/api/build/scene", slug="detective-k", body="x")
        self.assertEqual(code, 400)

    def test_5_scene_background(self):
        b64 = base64.b64encode(PNG).decode()
        code, out = self.post("/api/build/upload", kind="scenes", name="rain.png", data=b64)
        self.assertEqual(code, 200, out)
        self.assertEqual(out["path"], "art/scenes/bg-rain.png")
        self.assertIn("art/scenes/bg-rain.png", self.deck_images())
        p = self.page("scenes", "look-window")
        code, out = self.post("/api/build/scene", slug="look-window", background="art/scenes/bg-rain.png", sha=self.sha(p))
        self.assertEqual(code, 200, out)
        self.assertIn("background: art/scenes/bg-rain.png", p.read_text("utf-8"))
        code, out = self.post("/api/build/scene", slug="look-window", background="art/scenes/nope.png", sha=self.sha(p))
        self.assertEqual(code, 400)
        code, out = self.post("/api/build/scene", slug="look-window", background="", sha=self.sha(p))
        self.assertEqual(code, 200)
        self.assertNotIn("background:", p.read_text("utf-8"))

    def test_6_safe_delete(self):
        # the-knock is linked from the office room: refused
        code, out = self.post("/api/build/scene-delete", slug="the-knock")
        self.assertEqual(code, 409, out)
        self.assertTrue(out["refs"])
        self.post("/api/build/new", kind="scene", title="Lonely Scene")
        code, out = self.post("/api/build/scene-delete", slug="lonely-scene")
        self.assertEqual(code, 200, out)
        self.assertFalse((self.deck / "scenes" / "lonely-scene.rosedoc").exists())
        # Mrs. Puddle speaks in scenes and testimony
        code, out = self.post("/api/build/character-delete", slug="mrs-puddle")
        self.assertEqual(code, 409, out)
        self.post("/api/build/new", kind="character", title="Nobody Yet")
        code, out = self.post("/api/build/character-delete", slug="nobody-yet")
        self.assertEqual(code, 200, out)
        code, out = self.post("/api/build/character-delete", slug="look-window")
        self.assertEqual(code, 400)

    def test_7_guards(self):
        code, _ = self.req("POST", "/api/build/scene", {"d": "scratch", "slug": "win"}, {"X-KD1-Build": ""})
        self.assertEqual(code, 403)
        code, _ = self.req("POST", "/api/build/character", {"d": "scratch", "slug": "mrs-puddle"}, {"Host": "evil.example"})
        self.assertEqual(code, 403)

    def test_8_scene_end_beat_and_choice(self):
        # an explicit end-scene beat, a choice to end and goto end save and load back as written
        self.post("/api/build/new", kind="scene", title="Short Chat")
        p = self.page("scenes", "short-chat")
        body = ("Detective K idle\nThat will be all.\n\n> Goodbye -> end\n> Ask more -> scene:the-knock\n\n"
                "goto end\n\nend\n")
        code, out = self.post("/api/build/scene", slug="short-chat", title="Short chat", body=body, sha=self.sha(p))
        self.assertEqual(code, 200, out)
        text = p.read_text("utf-8")
        self.assertIn("> Goodbye -> end", text)
        self.assertIn("> Ask more -> scene:the-knock", text)
        self.assertIn("goto end", text)
        self.assertIn("\nend\n", text)
        self.assertNotIn("ending:", text)
        # saving again with the same body keeps the end lines
        code, out = self.post("/api/build/scene", slug="short-chat", body=body, sha=self.sha(p))
        self.assertEqual(code, 200, out)
        self.assertIn("> Goodbye -> end", p.read_text("utf-8"))
        self.assertIn("\nend\n", p.read_text("utf-8"))


if __name__ == "__main__":
    unittest.main()
