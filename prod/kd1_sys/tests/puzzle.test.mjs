/* Lock & item puzzle: "Locked until holding [item]" -> unlock action. Parser + engine, no browser. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const parser = require("../parser.js");
const engine = require("../engine.js");

const ROOM = `The study. A box sits on the shelf.

hotspot Brass Key (100,300 60x40) -> take brass-key
  look: A small brass key under the rug.
hotspot Locked Box (400,200 120x90) -> get secret-note
  quad: 404,210 520,200 516,290 400,286
  needs: brass-key
  locked: It's locked. Looks like it needs a small brass key.
  unlocked: You unlock the box and find the Secret Note!
hotspot Cellar Hatch (600,400 140x80) -> room:cellar
  needs: secret-note
  locked: Bolted. A note might say where the bolt is.
  unlocked: The hatch swings open.
  consume: yes
hotspot Safe (800,100 100x100) -> say: A ledger with one name circled.
  needs: brass-key
  unlocked: The safe clicks open.
  solved: yes
hotspot Old door (10,10 50x200) -> say: Shut.
  needs: brass-key
  locked: Old style lock line.
`;

function page(kind, title, extra, body) {
  return "---\ntitle: " + title + "\nkind: " + kind + "\n" + (extra || "") + "---\n" + (body || "") + "\n";
}

function deck() {
  const pk = (slug, text) => parser.parsePackage(text, { slug });
  return parser.indexDeck([
    pk("puzzle-case", page("case", "Puzzle Case", "start: room:study\npenalties: 3\n", "A test case.")),
    pk("study", page("room", "Study", "", ROOM)),
    pk("cellar", page("room", "Cellar", "", "hotspot Back (16,190 90x200) -> room:study\n")),
    pk("brass-key", page("evidence", "Brass Key", "", "A small brass key.")),
    pk("secret-note", page("evidence", "Secret Note", "", "It says: the cat is in the cellar.")),
  ]);
}

test("parser: lock & puzzle fields read from file.md", () => {
  const spots = parser.parseRoom(ROOM).hotspots;
  const box = spots.find((s) => s.name === "Locked Box");
  assert.equal(box.needs, "brass-key");
  assert.equal(box.locked, "It's locked. Looks like it needs a small brass key.");
  assert.equal(box.unlocked, "You unlock the box and find the Secret Note!");
  assert.equal(parser.isYes(box.consume), false);
  assert.deepEqual(box.target, { type: "get", slug: "secret-note" });
  assert.deepEqual(box.quad, [[404, 210], [520, 200], [516, 290], [400, 286]]);
  const hatch = spots.find((s) => s.name === "Cellar Hatch");
  assert.equal(parser.isYes(hatch.consume), true);
  assert.equal(parser.isYes(spots.find((s) => s.name === "Safe").solved), true);
  assert.deepEqual(box.extra, [], "puzzle keys are known fields, not loose extras");
});

test("parser: puzzle fields round-trip byte for byte, and a second save is stable", () => {
  const spots = parser.parseRoom(ROOM).hotspots;
  const out = parser.serializeRoom(ROOM, spots);
  assert.equal(out, ROOM);
  assert.equal(parser.serializeRoom(out, parser.parseRoom(out).hotspots), out);
});

test("parser: serializer writes the puzzle in a fixed, readable order and drops lock lines with no item", () => {
  const sp = { kind: "zone", name: "Box", x: 1, y: 2, w: 30, h: 40, target: { type: "get", slug: "note" },
    needs: "key", locked: "Locked.", unlocked: "Open!", consume: true, solved: "yes", extra: [] };
  assert.equal(parser.formatSpot(sp), "hotspot Box (1,2 30x40) -> get note\n  needs: key\n  locked: Locked.\n  unlocked: Open!\n  consume: yes\n  solved: yes");
  const off = Object.assign({}, sp, { needs: "" });
  assert.equal(parser.formatSpot(off), "hotspot Box (1,2 30x40) -> get note\n  solved: yes", "no item: no locked/unlocked/consume lines");
  assert.equal(parser.formatSpot(Object.assign({}, sp, { consume: "no", solved: "" })),
    "hotspot Box (1,2 30x40) -> get note\n  needs: key\n  locked: Locked.\n  unlocked: Open!");
  assert.equal(parser.isYes("Yes"), true);
  assert.equal(parser.isYes("true"), true);
  assert.equal(parser.isYes(""), false);
  assert.equal(parser.isYes("no"), false);
});

test("parser: multi-line puzzle text is flattened to one Markdown line", () => {
  const sp = { kind: "zone", name: "Box", x: 0, y: 0, w: 10, h: 10, target: { type: "say", text: "x" },
    needs: "key", locked: "Line one\nline two", unlocked: "Open\r\nnow", extra: [] };
  assert.equal(parser.formatSpot(sp), "hotspot Box (0,0 10x10) -> say: x\n  needs: key\n  locked: Line one line two\n  unlocked: Open now");
});

test("engine: key -> locked box gives the Secret Note only while holding the key", () => {
  const g = engine.createGame(deck());
  let s = g.start();
  assert.equal(s.location.slug, "study");
  s = g.useHotspot("Locked Box");
  assert.equal(s.say, "It's locked. Looks like it needs a small brass key.");
  assert.equal(s.collected.includes("secret-note"), false, "no note before the key");
  assert.deepEqual(s.unlocked, []);
  s = g.useHotspot("Brass Key");
  assert.ok(s.collected.includes("brass-key"), "key collected");
  assert.match(s.say, /Picked up: Brass Key/);
  assert.equal(s.hotspots.some((h) => h.name === "Brass Key"), false, "taken key leaves the room");
  s = g.useHotspot("Locked Box");
  assert.equal(s.say, "You unlock the box and find the Secret Note!");
  assert.ok(s.collected.includes("secret-note"), "note granted");
  assert.ok(s.collected.includes("brass-key"), "key kept (consume off)");
  assert.deepEqual(s.unlocked, ["study/locked-box"]);
  s = g.useHotspot("Locked Box");
  assert.notEqual(s.say, "It's locked. Looks like it needs a small brass key.", "stays unlocked");
  assert.equal(s.collected.filter((x) => x === "secret-note").length, 1, "no duplicate note");
});

test("engine: stays unlocked even after the key is gone; consume uses the item up; open-a-room action", () => {
  const g = engine.createGame(deck());
  g.start();
  let s = g.useHotspot("Cellar Hatch");
  assert.match(s.say, /^Bolted/);
  assert.equal(s.location.slug, "study");
  g.collect("secret-note");
  s = g.useHotspot("Cellar Hatch");
  assert.equal(s.location.slug, "cellar", "unlock action: go to the room");
  assert.equal(s.say, "The hatch swings open. (Used up: Secret Note.)");
  assert.equal(s.collected.includes("secret-note"), false, "consumed");
  g.jump({ type: "room", slug: "study" });
  s = g.useHotspot("Cellar Hatch");
  assert.equal(s.location.slug, "cellar", "stays unlocked without the item");
});

test("engine: discovery note + mark solved; default locked line; old-style lock still works", () => {
  const g = engine.createGame(deck());
  g.start();
  let s = g.useHotspot("Safe");
  assert.equal(s.say, "It won't budge. Maybe with Brass Key.");
  assert.deepEqual(s.solved, []);
  g.collect("brass-key");
  s = g.useHotspot("Safe");
  assert.equal(s.say, "The safe clicks open. A ledger with one name circled.");
  assert.match(s.notice, /Puzzle solved ✓/);
  assert.deepEqual(s.solved, ["study/safe"]);
  s = g.useHotspot("Safe");
  assert.equal(s.say, "A ledger with one name circled.", "later clicks just show the note");
  assert.deepEqual(s.solved, ["study/safe"], "solved once");
  s = g.useHotspot("Old door");
  assert.equal(s.say, "Unlocked. Shut.", "no unlock line written: a plain 'Unlocked.'");
});

test("engine: a new game forgets unlocks and solves", () => {
  const g = engine.createGame(deck());
  g.start();
  g.collect("brass-key");
  g.useHotspot("Locked Box");
  assert.equal(g.snapshot().unlocked.length, 1);
  const s = g.retry();
  assert.deepEqual([s.unlocked, s.solved, s.collected], [[], [], []]);
});
