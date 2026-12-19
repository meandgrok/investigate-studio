import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const parser = require("../parser.js");
const engine = require("../engine.js");
const art = require("../art.js");
const here = path.dirname(fileURLToPath(import.meta.url));
const sys = path.resolve(here, "..");
const FIXTURE = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "missing-meow.json"), "utf8")).files;

/** The frozen missing-meow deck, with some pages swapped for test versions. */
function deck(swap) {
  const packages = Object.entries(FIXTURE)
    .filter(([rel]) => /\.rosedoc\/file\.md$/.test(rel))
    .map(([rel, text]) => {
      const slug = rel.split("/").slice(-2)[0].replace(/\.rosedoc$/, "");
      return parser.parsePackage((swap && swap[slug]) || text, { slug, rel });
    });
  return parser.indexDeck(packages);
}

const CORK_SCENE = `---
title: "Open loops"
kind: scene
---

Detective K idle
OPEN LOOPS: who am I, 78 Case Street, and a pin that only says ???.
The address of this office. Also a street that loops if you walk it wrong.

get case-street-pin
pin who-am-i "who am I" -> The handwriting is mine. I don't remember writing it.
pin loop-3 "???"
string who-am-i case-street-pin
string case-street-pin loop-3

> Back to the desk -> room:office
`;

/* —— markup —— */

test("cork spot: target optional, shows/board kept, round-trips", () => {
  const body = "Prose stays.\nhotspot not a spot without an arrow\n\ncork Open loops (473,51 236x179) -> scene:look-cork\n  shows: loops\n  board: clear\ncork Pins only (10,10 100x80)\n";
  const spots = parser.parseRoom(body).hotspots;
  assert.equal(spots.length, 2);
  assert.equal(spots[0].kind, "cork");
  assert.deepEqual(spots[0].target, { type: "scene", slug: "look-cork" });
  assert.equal(spots[0].shows, "loops");
  assert.equal(spots[0].board, "clear");
  assert.equal(spots[1].target, null);
  const out = parser.serializeRoom(body, spots);
  assert.match(out, /^Prose stays\.\nhotspot not a spot without an arrow\n/);
  assert.match(out, /cork Open loops \(473,51 236x179\) -> scene:look-cork\n  shows: loops\n  board: clear\n/);
  assert.match(out, /\ncork Pins only \(10,10 100x80\)\n$/);
  assert.deepEqual(parser.parseRoom(out).hotspots.map((h) => [h.kind, h.name, h.shows]), spots.map((h) => [h.kind, h.name, h.shows]));
});

test("make it a cork board keeps name, action, look and id; boxless office prop gets its box", () => {
  const [cork] = parser.parseRoom("hotspot Cork -> scene:look-cork\n  look: Pins.\n  id: board\n").hotspots;
  const c = parser.toCork(cork, { x: 1, y: 2, w: 30, h: 40 });
  assert.equal(parser.formatSpot(c), "cork Cork (1,2 30x40) -> scene:look-cork\n  look: Pins.\n  id: board");
});

test("scene pin lines: pin/unpin/string/unstring, lowercase only, prose stays prose", () => {
  const beats = parser.parseScene(`Detective K idle
Hello.
pin who-am-i "who am I" -> Mine.
pin: loop-3
unpin old
string who-am-i case-street-pin
unstring a b
Pin the tail on the donkey.
String theory is not my beat.
`).beats;
  assert.deepEqual(beats.slice(1, 6), [
    { type: "pin", id: "who-am-i", label: "who am I", look: "Mine." },
    { type: "pin", id: "loop-3", label: "loop 3", look: "" },
    { type: "unpin", id: "old" },
    { type: "string", a: "who-am-i", b: "case-street-pin" },
    { type: "unstring", a: "a", b: "b" },
  ]);
  assert.equal(beats[6].type, "line");
  assert.equal(beats[7].type, "line");
  assert.equal(beats[7].speaker, "Detective K");
});

/* —— play —— */

test("engine: look-cork with starter lines pins three things and two strings, once", () => {
  const g = engine.createGame(deck({ "look-cork": CORK_SCENE }));
  g.start();
  g.jump({ type: "scene", slug: "look-cork" });
  let s = g.snapshot();
  while (!s.choices.length) s = g.advance();
  assert.deepEqual(s.pins.map((p) => p.id), ["who-am-i", "loop-3"]);
  assert.deepEqual(s.strings, [["who-am-i", "case-street-pin"], ["case-street-pin", "loop-3"]]);
  assert.deepEqual(g.boardPins().map((p) => [p.kind, p.label]), [["loop", "who am I"], ["loop", "???"], ["evidence", "78 Case Street"]]);
  assert.deepEqual(g.boardPins("evidence").map((p) => p.id), ["case-street-pin"]);
  assert.deepEqual(g.boardPins("loops").map((p) => p.id), ["who-am-i", "loop-3"]);
  // again: nothing doubles
  g.jump({ type: "scene", slug: "look-cork" });
  s = g.snapshot();
  while (!s.choices.length) s = g.advance();
  assert.equal(s.pins.length, 2);
  assert.equal(s.strings.length, 2);
  g.choose(0);
  g.readPin("who-am-i");
  assert.equal(g.snapshot().say, "The handwriting is mine. I don't remember writing it.");
  g.applyEffect({ type: "unpin", id: "loop-3" });
  assert.deepEqual(g.snapshot().strings, [["who-am-i", "case-street-pin"]]);
});

test("engine: the original look-cork (no pin lines) still plays the same, pins stay empty", () => {
  const g = engine.createGame(deck());
  g.start();
  g.jump({ type: "scene", slug: "look-cork" });
  let s = g.snapshot();
  while (!s.choices.length) s = g.advance();
  assert.deepEqual(s.pins, []);
  assert.deepEqual(s.collected.includes("case-street-pin"), true);
});

test("engine: spot pin lines run when used, not while locked; a target-less cork lists its pins", () => {
  const office = `---
title: "The Office"
kind: room
background: office
---

hotspot Drawer (10,10 50x50) -> say: A drawer.
  needs: brass-key
  pin: drawer "the drawer"
hotspot Phone (100,10 50x50) -> say: Dial tone.
  pin: phone "nobody calls" -> Nobody.
  string: phone who-am-i
cork Board (200,10 200x150)
`;
  const g = engine.createGame(deck({ office }));
  g.start();
  g.jump({ type: "room", slug: "office" });
  g.useHotspot("Drawer");
  assert.equal(g.snapshot().pins.length, 0, "locked: nothing pinned");
  g.useHotspot("Phone");
  assert.deepEqual(g.snapshot().pins, [{ id: "phone", label: "nobody calls", look: "Nobody." }]);
  assert.deepEqual(g.snapshot().strings, [["phone", "who-am-i"]]);
  g.useHotspot("Board");
  assert.equal(g.snapshot().say, "On the board: nobody calls.");
});

/* —— layout —— */

test("cork layout: same ids -> same places; no overlaps; inside the box; too many -> +N more", () => {
  for (const n of [1, 2, 3, 5, 8, 13, 30]) {
    const ids = Array.from({ length: n }, (_, i) => "pin-" + i);
    const a = art.corkLayout(236, 179, ids);
    assert.deepEqual(a, art.corkLayout(236, 179, ids), "deterministic");
    for (let i = 0; i < a.length; i += 1) {
      const p = a[i];
      assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= 236 && p.y + p.h <= 179, "inside: " + JSON.stringify(p));
      assert.ok(Math.abs(p.rot) <= 4);
      for (let j = i + 1; j < a.length; j += 1) {
        const q = a[j];
        assert.ok(!(p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h), "overlap " + i + "/" + j);
      }
    }
    if (n >= 30) assert.ok(a[a.length - 1].more > 0, "+N more");
    else assert.equal(a.length, n);
  }
  assert.deepEqual(art.corkLayout(236, 179, []), []);
});

/* —— wiring —— */

test("pins live in the play save, and a cork replaces the drawn office cork", () => {
  const app = fs.readFileSync(path.join(sys, "app.js"), "utf8");
  assert.match(app, /pins: s\.pins,\s*\n\s*strings: s\.strings,/);
  assert.match(app, /game\.state\.pins = Array\.isArray\(save\.pins\)/);
  assert.match(app, /h\.kind === "cork"\) return;/);
  const office = parser.parseRoom("hotspot Cork -> scene:look-cork\n").hotspots;
  assert.equal(office[0].kind, "zone", "plain Cork keeps the drawn office cork and its painted pins");
  const html = fs.readFileSync(path.join(sys, "index.html"), "utf8");
  assert.match(html, /<span class="pin pin-a">who am I<\/span>/);
});
