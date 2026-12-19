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

// missing-meow's office page as shipped (frozen here: her real deck keeps changing as she builds)
const OFFICE_PAGE = fs.readFileSync(path.join(here, "fixtures", "office-original.md"), "utf8");

const hall = `A narrow hall. Somebody waxed it for a reason.
# builder notes stay put

hotspot Back (16,190 90x200) -> room:office
  look: Back to the office.
hotspot Cellar door (600,120 160x280) -> room:cellar
  look: A heavy door.
  needs: brass-key
  locked: Locked. The keyhole is brass-colored.
object Brass key (360,240 180x120) -> take brass-key
  image: art/objects/brass-key.png
  z: 3
  look: Still warm.
  mood: shiny
object Single flower (190,280 120x200) -> say: A single flower in a jam jar.
  image: art/objects/single-flower.png
  z: 2
`;

test("zones and objects parse with their extras", () => {
  const { hotspots } = parser.parseRoom(hall);
  assert.equal(hotspots.length, 4);
  const [back, door, key, flower] = hotspots;
  assert.equal(back.kind, "zone");
  assert.equal(back.look, "Back to the office.");
  assert.deepEqual(back.target, { type: "room", slug: "office" });
  assert.equal(door.needs, "brass-key");
  assert.match(door.locked, /brass-colored/);
  assert.equal(key.kind, "object");
  assert.deepEqual({ x: key.x, y: key.y, w: key.w, h: key.h, z: key.z }, { x: 360, y: 240, w: 180, h: 120, z: 3 });
  assert.equal(key.image, "art/objects/brass-key.png");
  assert.deepEqual(key.target, { type: "take", slug: "brass-key" });
  assert.deepEqual(key.extra, [["mood", "shiny"]]);
  assert.equal(flower.target.type, "say");
  assert.equal(flower.look, "");
});

test("save -> load round trip keeps prose, comments, unknown extras and every field", () => {
  const spots = parser.parseRoom(hall).hotspots;
  const out = parser.serializeRoom(hall, spots);
  assert.ok(out.startsWith("A narrow hall. Somebody waxed it for a reason.\n# builder notes stay put\n\nhotspot Back (16,190 90x200) -> room:office\n  look: Back to the office.\n"));
  assert.deepEqual(parser.parseRoom(out).hotspots, spots);
  assert.equal(parser.serializeRoom(out, parser.parseRoom(out).hotspots), out, "stable on a second save");
  assert.match(out, /  mood: shiny\n/);
});

test("edits serialize to the documented lines", () => {
  const spots = parser.parseRoom(hall).hotspots;
  spots[2].x = 400.4;
  spots[2].name = "Brass (old) key -> here";
  spots.push({ kind: "zone", name: "Lamp", target: { type: "scene", slug: "look-lamp" }, look: "", x: 1, y: 2, w: 3, h: 4 });
  const out = parser.serializeRoom(hall, spots);
  assert.match(out, /^object Brass old key here \(400,240 180x120\) -> take brass-key$/m);
  assert.match(out, /^hotspot Lamp \(1,2 3x4\) -> scene:look-lamp$/m);
});

test("the original missing-meow office reads the same as before and survives a builder save unchanged", () => {
  const { body } = parser.parseFrontmatter(OFFICE_PAGE);
  const spots = parser.parseRoom(body).hotspots;
  assert.equal(spots.length, 10);
  assert.ok(spots.every((s) => s.kind === "zone" && s.x == null));
  assert.equal(parser.serializeRoom(body, spots), body.replace(/^\n+/, ""));
});

test("scenes still see hotspot/object lines as commands, not speakers", () => {
  const sc = parser.parseScene("object Key (1,1 2x2) -> take key\nDetective K think\nHm.");
  assert.equal(sc.beats[0].type, "line");
  assert.equal(sc.beats[0].text, "object Key (1,1 2x2) -> take key");
});

function deck(roomBody) {
  const page = (kind, title, body = "", extra = "") => `---\ntitle: ${title}\nkind: ${kind}\n${extra}---\n\n${body}`;
  return parser.indexDeck([
    parser.parsePackage(page("case", "C", "", "start: room:hall\n"), { slug: "c" }),
    parser.parsePackage(page("room", "Hall", roomBody), { slug: "hall" }),
    parser.parsePackage(page("room", "Office", "hotspot Back -> room:hall\n"), { slug: "office" }),
    parser.parsePackage(page("room", "Cellar", ""), { slug: "cellar" }),
    parser.parsePackage(page("evidence", "Brass key", "Cold."), { slug: "brass-key" }),
  ]);
}

test("play: locked door, take the key, it leaves the room, door opens", () => {
  const g = engine.createGame(deck(hall));
  let s = g.start();
  assert.equal(s.hotspots.length, 4);
  s = g.useHotspot("Cellar door");
  assert.equal(s.location.slug, "hall");
  assert.match(s.say, /brass-colored/);
  s = g.useHotspot("Brass key");
  assert.deepEqual(s.collected, ["brass-key"]);
  assert.match(s.say, /^Still warm\. Picked up: Brass key\.$/);
  assert.deepEqual(s.taken, ["hall/brass-key"]);
  assert.equal(s.hotspots.length, 3);
  assert.ok(!s.hotspots.some((h) => h.name === "Brass key"));
  assert.equal(g.useHotspot("Brass key").collected.length, 1, "a taken object cannot be clicked again");
  s = g.useHotspot("Cellar door");
  assert.equal(s.location.slug, "cellar");
  s = g.start();
  assert.deepEqual(s.taken, []);
  assert.equal(s.hotspots.length, 4, "a fresh play puts the key back");
});

test("play-state isolation: playing never changes the parsed deck", () => {
  const d = deck(hall);
  const before = JSON.stringify(d.bySlug);
  const g = engine.createGame(d);
  g.start();
  g.useHotspot("Brass key");
  g.useHotspot("Single flower");
  g.useHotspot("Cellar door");
  g.jump({ type: "room", slug: "hall" });
  g.useHotspot("Back");
  assert.equal(JSON.stringify(d.bySlug), before);
  assert.equal(d.bySlug.hall.hotspots.length, 4);
});

test("art: objects get their own boxes and art-list rows", () => {
  const d = deck(hall);
  const boxes = art.hotspotBoxes(d.bySlug.hall);
  assert.equal(boxes[2].kind, "object");
  const images = { "art/objects/brass-key.png": 1 };
  const found = art.objectArt(images, d.bySlug.hall, "art/objects/brass-key.png", "x");
  assert.equal(found.found, "art/objects/brass-key.png");
  assert.match(found.url, /api\/file\?d=x&p=art%2Fobjects%2Fbrass-key\.png/);
  assert.equal(art.objectArt(images, d.bySlug.hall, "../evil.png", "x").url, "");
  const rows = art.artList(d, images, { deckId: "x" }).rows.filter((r) => r.slot === "object");
  assert.deepEqual(rows.map((r) => [r.path, r.exists]), [["art/objects/brass-key.png", true], ["art/objects/single-flower.png", false]]);
});

test("convert: a boxless office prop gets a picture in place, and back", () => {
  const { body } = parser.parseFrontmatter(OFFICE_PAGE);
  const spots = parser.parseRoom(body).hotspots;
  const i = spots.findIndex((s) => s.name === "Cat");
  const cat = Object.assign({}, spots[i], art.officeRect("Cat"), { auto: true, needs: "damp-card", locked: "Hiss." });
  const obj = parser.toObject(cat, "art/objects/cat.png", 101);
  assert.equal(obj.kind, "object");
  assert.equal(obj.auto, undefined);
  assert.deepEqual([obj.x, obj.y, obj.w, obj.h, obj.z], [115, 493, 64, 36, 101]);
  assert.equal(cat.kind, "zone", "the original spot is not mutated");
  spots[i] = obj;
  const out = parser.serializeRoom(body, spots);
  assert.match(out, /^object Cat \(115,493 64x36\) -> say: It is a cat\. Probably\. It does not answer to Detective\.\n  image: art\/objects\/cat\.png\n  z: 101\n  needs: damp-card\n  locked: Hiss\.$/m);
  assert.equal(out.split("\n").filter((l) => /^(hotspot|object) Cat\b/.test(l)).length, 1, "one line for the cat, not two");
  const back = parser.parseRoom(out).hotspots[i];
  assert.equal(back.kind, "object");
  assert.equal(back.target.type, "say");
  assert.equal(back.id, "cat");
  const zone = parser.toZone(back);
  assert.equal(zone.kind, "zone");
  assert.match(parser.formatSpot(zone), /^hotspot Cat \(115,493 64x36\) -> say: It is a cat/);
  assert.ok(!/image:|z:/.test(parser.formatSpot(zone)));
});

test("convert keeps a zone's action, look, lock and id; a box is given when it had none", () => {
  const [door] = parser.parseRoom("hotspot Cellar door -> room:cellar\n  look: Heavy.\n  needs: key\n  locked: No.\n  id: cellar\n").hotspots;
  const obj = parser.toObject(door, "art/objects/door.png", 5, { x: 1, y: 2, w: 30, h: 40 });
  assert.equal(parser.formatSpot(obj), "object Cellar door (1,2 30x40) -> room:cellar\n  image: art/objects/door.png\n  z: 5\n  look: Heavy.\n  needs: key\n  locked: No.\n  id: cellar");
});

test("play: the built-in office cat is not bound once the Cat is an object", () => {
  const js = fs.readFileSync(path.resolve(here, "../app.js"), "utf8");
  const bind = js.slice(js.indexOf("function bindOffice"), js.indexOf("function drawRoomBase"));
  assert.match(bind, /if \(h\.kind === "object"( \|\| h\.kind === "cork")?\) return;/);
});
