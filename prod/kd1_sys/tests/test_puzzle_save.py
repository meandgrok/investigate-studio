"""Lock & item puzzle (key -> locked box) through the real build API. Scratch copy of missing-meow in a temp folder.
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

QUAD = "462,48 728,40 724,236 470,240"
LOCKED = "It's locked. Looks like it needs a small brass key."
UNLOCKED = "You unlock the box and find the Secret Note!"


def tree_digest(root: Path) -> dict[str, str]:
    return {p.relative_to(root).as_posix(): hashlib.sha1(p.read_bytes()).hexdigest() for p in sorted(root.rglob("*")) if p.is_file()}


class PuzzleSave(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.live_before = tree_digest(LIVE) if LIVE.is_dir() else {}
        cls.tmp = Path(tempfile.mkdtemp(prefix="kd1-puzzle-"))
        cls.deck = cls.tmp / "meow"
        shutil.copytree(LIVE, cls.deck)
        store = cls.tmp / "store"
        store.mkdir()
        (store / "decks.yaml").write_text(
            "schema: smh.kd1.decks.v1\ndecks:\n- id: puz\n  name: Puzzle\n  path: " + json.dumps(str(cls.deck)) + "\n", encoding="utf-8")
        cls.before_files = {p.relative_to(cls.tmp).as_posix() for p in cls.tmp.rglob("*") if p.is_file()}
        cls._env = os.environ.get("KD1_STORE")
        os.environ["KD1_STORE"] = str(store)
        spec = importlib.util.spec_from_file_location("kd1_server_puzzle", SYS / "server.py")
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
        st, raw, _ = self.req("GET", "/api/deck?id=puz")
        self.assertEqual(st, 200)
        return next(p for p in json.loads(raw)["packages"] if p["slug"] == "office")

    def page(self) -> str:
        return (self.deck / "rooms" / "office.rosedoc" / "file.md").read_text("utf-8")

    def new_item(self, title):
        st, raw, _ = self.req("POST", "/api/build/new", {"d": "puz", "kind": "evidence", "title": title, "header": {}, "body": ""})
        self.assertEqual(st, 200, raw)
        return json.loads(raw)["slug"]

    def test_1_key_and_locked_box_round_trip(self):
        key = self.new_item("Brass Key")
        note = self.new_item("Secret Note")
        self.assertEqual((key, note), ("brass-key", "secret-note"))
        for slug in (key, note):
            pkg = next(self.deck.rglob(slug + ".rosedoc"))
            self.assertTrue((pkg / "file.md").is_file())
            self.assertEqual(sorted(p.name for p in pkg.iterdir() if p.suffix.lower() == ".json"), [])
        office = self.office()
        legacy = office["body"]
        puzzle = ("hotspot Brass Key (20,400 70x40) -> take brass-key\n  look: A small brass key on the floor.\n"
                  "hotspot Locked Box (462,40 266x200) -> get secret-note\n  quad: " + QUAD + "\n  needs: brass-key\n"
                  "  locked: " + LOCKED + "\n  unlocked: " + UNLOCKED + "\n  consume: yes\n")
        body = legacy.rstrip("\n") + "\n" + puzzle
        st, raw, _ = self.req("POST", "/api/build/room", {"d": "puz", "slug": "office", "body": body, "sha": office["sha"]})
        self.assertEqual(st, 200, raw)
        text = self.page()
        self.assertIn(puzzle, text, "puzzle lines land in file.md as written")
        self.assertTrue(text.startswith("---\n") and "kind: room" in text, "YAML front matter kept")
        self.assertIn("hotspot Lamp (774,63 88x300) -> say:", text, "the rest of the room untouched")
        # load it back through the API, then save it again unchanged: byte-identical
        again = self.office()
        self.assertIn("  needs: brass-key\n  locked: " + LOCKED + "\n  unlocked: " + UNLOCKED + "\n  consume: yes\n", again["body"])
        before = (self.deck / "rooms" / "office.rosedoc" / "file.md").read_bytes()
        st, raw, _ = self.req("POST", "/api/build/room", {"d": "puz", "slug": "office", "body": again["body"], "sha": again["sha"]})
        self.assertEqual(st, 200, raw)
        self.assertEqual((self.deck / "rooms" / "office.rosedoc" / "file.md").read_bytes(), before)
        # the deck lists the new items so the inspector's Required item / Reward item pickers can offer them
        st, raw, _ = self.req("GET", "/api/deck?id=puz")
        slugs = {p["slug"]: p.get("kind") for p in json.loads(raw)["packages"]}
        self.assertEqual(slugs.get("brass-key"), "evidence")
        self.assertEqual(slugs.get("secret-note"), "evidence")

    def test_2_stale_sha_refused(self):
        office = self.office()
        st, raw, _ = self.req("POST", "/api/build/room", {"d": "puz", "slug": "office", "body": office["body"] + "\n", "sha": "0" * 40})
        self.assertEqual(st, 409, raw)

    def test_3_no_json_files_written(self):
        after = {p.relative_to(self.tmp).as_posix() for p in self.tmp.rglob("*") if p.is_file()}
        new = sorted(after - self.before_files)
        self.assertTrue(new, "the items were written somewhere")
        self.assertEqual([n for n in new if n.lower().endswith(".json")], [])
        self.assertEqual([n for n in after if n.lower().endswith(".json")], [])

    def test_4_real_deck_never_written(self):
        if LIVE.is_dir():
            self.assertEqual(tree_digest(LIVE), self.live_before)


if __name__ == "__main__":
    unittest.main()
