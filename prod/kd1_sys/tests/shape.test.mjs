import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const shape = require("../shape.js");
const parser = require("../parser.js");

// a book lying on a desk: wide at the front, narrow at the back (convex trapezoid)
const BOOK = [[420, 300], [560, 290], [600, 380], [400, 395]];
// a concave dart (BR pulled in past the middle)
const DART = [[100, 100], [300, 100], [180, 160], [100, 300]];
// a self-crossing bow-tie (TR and BR swapped)
const BOWTIE = [[0, 0], [100, 100], [100, 0], [0, 100]];

test("point in polygon: convex skewed quad, inside and out", () => {
  assert.equal(shape.pointInPolygon([500, 340], BOOK), true);
  assert.equal(shape.pointInPolygon([430, 310], BOOK), true);
  assert.equal(shape.pointInPolygon([590, 300], BOOK), false, "inside the bounding box, outside the quad (top-right wedge)");
  assert.equal(shape.pointInPolygon([405, 300], BOOK), false, "top-left wedge");
  assert.equal(shape.pointInPolygon([700, 340], BOOK), false);
  assert.equal(shape.pointInPolygon({ x: 500, y: 340 }, BOOK), true, "takes {x,y} too");
});

test("point in polygon: concave quad", () => {
  assert.equal(shape.pointInPolygon([120, 120], DART), true);
  assert.equal(shape.pointInPolygon([250, 110], DART), true, "inside the long top arm");
  assert.equal(shape.pointInPolygon([250, 250], DART), false, "in the notch, inside the bbox");
  assert.equal(shape.pointInPolygon([200, 200], DART), false, "in the notch");
  assert.equal(shape.pointInPolygon([110, 250], DART), true, "inside the lower arm");
  assert.equal(shape.pointInPolygon([135, 250], DART), false, "just right of the lower arm");
});

test("point in polygon: self-crossing bow-tie uses even-odd", () => {
  // the two lobes are left and right of the crossing; top and bottom wedges are outside
  assert.equal(shape.pointInPolygon([20, 50], BOWTIE), true);
  assert.equal(shape.pointInPolygon([80, 50], BOWTIE), true);
  assert.equal(shape.pointInPolygon([50, 20], BOWTIE), false);
  assert.equal(shape.pointInPolygon([50, 80], BOWTIE), false);
});

test("point in polygon: edges and corners count as inside, just past them does not", () => {
  assert.equal(shape.pointInPolygon([420, 300], BOOK), true, "corner");
  assert.equal(shape.pointInPolygon([490, 295], BOOK), true, "on the back edge");
  assert.equal(shape.pointInPolygon([490, 294], BOOK), false, "1px behind the back edge");
  assert.equal(shape.pointInPolygon([580, 335], BOOK), true, "on the right edge");
  assert.equal(shape.pointInPolygon([NaN, 1], BOOK), false);
  assert.equal(shape.pointInPolygon([1, 1], [[0, 0], [2, 2]]), false, "not a polygon");
});

test("legacy x,y wxh boxes hit exactly like the old box test", () => {
  const spot = { x: 349, y: 355, w: 275, h: 112 };
  const old = (x, y) => x >= spot.x && x <= spot.x + spot.w && y >= spot.y && y <= spot.y + spot.h;
  for (let x = 340; x <= 630; x += 3) {
    for (let y = 350; y <= 470; y += 3) assert.equal(shape.hitSpot(spot, x, y), old(x, y), x + "," + y);
  }
  assert.equal(shape.hitSpot({ name: "boxless" }, 1, 1), false);
  assert.deepEqual(shape.spotPoly(spot), [[349, 355], [624, 355], [624, 467], [349, 467]]);
});

test("a quad wins over its bounding box when both are there", () => {
  const spot = { x: 400, y: 290, w: 200, h: 105, quad: BOOK };
  assert.equal(shape.hitSpot(spot, 500, 340), true);
  assert.equal(shape.hitSpot(spot, 590, 300), false, "bbox corner, outside the quad");
});

test("applyQuad keeps the box on the quad's bounds and drops a plain rectangle", () => {
  const sp = { x: 0, y: 0, w: 1, h: 1 };
  shape.applyQuad(sp, BOOK);
  assert.deepEqual([sp.x, sp.y, sp.w, sp.h], [400, 290, 200, 105]);
  assert.deepEqual(sp.quad, BOOK);
  shape.applyQuad(sp, [[10, 20], [110, 20], [110, 80], [10, 80]]);
  assert.equal(sp.quad, undefined, "a rectangle is stored as a plain box");
  assert.deepEqual([sp.x, sp.y, sp.w, sp.h], [10, 20, 100, 60]);
  assert.equal(shape.isRect([[10, 20], [110, 20], [110, 80], [10, 80]]), true);
  assert.equal(shape.isRect(BOOK), false);
});

test("translate keeps the shape and stops at the stage edges; corners clamp", () => {
  const moved = shape.translateQuad(BOOK, -1000, 1000);
  const b = shape.bbox(moved);
  assert.equal(b.x, 0);
  assert.equal(b.y + b.h, 540);
  assert.deepEqual(moved.map((p, i) => [p[0] - BOOK[i][0], p[1] - BOOK[i][1]]), BOOK.map(() => [-400, 145]));
  assert.deepEqual(shape.cleanQuad([[-5, -5], [970.4, 2], [961, 600], [3.6, 541]]), [[0, 0], [960, 2], [960, 540], [4, 540]]);
  assert.deepEqual(shape.fitQuad(BOOK, { x: 400, y: 290, w: 200, h: 105 }, { x: 400, y: 290, w: 100, h: 105 })[2], [500, 380]);
});

test("svg points and clip-path are the same polygon, local to the box", () => {
  const box = { x: 400, y: 290 };
  assert.equal(shape.svgPoints(BOOK, box), "20,10 160,0 200,90 0,105");
  assert.equal(shape.clipPath(BOOK, box), "polygon(20px 10px, 160px 0px, 200px 90px, 0px 105px)");
});

const ROOM = "---\ntitle: Back Office\nkind: room\nimage: art/rooms/office.png\n---\nA desk at an angle.\n# builder notes stay\n\n" +
  "hotspot Window (880,70 80x190) -> say: Blinds.\n" +
  "hotspot Book (400,290 200x105) -> say: Somebody's diary.\n  quad: 420,300 560,290 600,380 400,395\n  look: Dog-eared.\n" +
  "object Door (106,3 345x421) -> scene:the-knock\n  image: art/objects/door.png\n  z: 151\n";

test("markup: legacy boxes and 4-corner quads parse side by side", () => {
  const { header, body } = parser.parseFrontmatter(ROOM);
  assert.equal(header.kind, "room");
  const [win, book, door] = parser.parseRoom(body).hotspots;
  assert.equal(win.quad, undefined);
  assert.deepEqual([win.x, win.y, win.w, win.h], [880, 70, 80, 190]);
  assert.deepEqual(book.quad, BOOK);
  assert.equal(book.look, "Dog-eared.");
  assert.deepEqual(book.extra, []);
  assert.equal(door.kind, "object");
  assert.equal(door.quad, undefined);
});

test("markup: save -> load round-trip keeps quads, boxes and prose byte-stable", () => {
  const { body } = parser.parseFrontmatter(ROOM);
  const spots = parser.parseRoom(body).hotspots;
  const out = parser.serializeRoom(body, spots);
  assert.equal(out, body, "an untouched room saves exactly as it was");
  // skew the window, square the book back up
  shape.applyQuad(spots[0], [[880, 80], [960, 70], [958, 262], [882, 250]]);
  delete spots[1].quad;
  const out2 = parser.serializeRoom(body, spots);
  assert.match(out2, /^hotspot Window \(880,70 80x192\) -> say: Blinds\.\n  quad: 880,80 960,70 958,262 882,250$/m);
  assert.match(out2, /^hotspot Book \(400,290 200x105\) -> say: Somebody's diary\.\n  look: Dog-eared\.$/m);
  assert.doesNotMatch(out2, /quad: 420,300/);
  assert.match(out2, /^# builder notes stay$/m);
  const again = parser.parseRoom(out2).hotspots;
  assert.deepEqual(again[0].quad, [[880, 80], [960, 70], [958, 262], [882, 250]]);
  assert.equal(again[1].quad, undefined);
  assert.equal(parser.serializeRoom(out2, again), out2, "stable on a second save");
});

test("markup: the head box always follows the quad, and decimals round to whole pixels", () => {
  const line = parser.formatSpot({ kind: "zone", name: "Book", target: { type: "say", text: "Hi" }, x: 1, y: 1, w: 1, h: 1, quad: [[420.4, 300.6], [560, 290], [600, 380], [400, 395]], extra: [] });
  assert.equal(line, "hotspot Book (400,290 200x105) -> say: Hi\n  quad: 420,301 560,290 600,380 400,395");
});

test("markup: a broken quad line or a quad on an object is kept as written, not lost", () => {
  const body = "hotspot A (1,1 10x10) -> say: a\n  quad: 1,1 2,2 3\nobject B (5,5 10x10) -> say: b\n  image: art/objects/b.png\n  quad: 5,5 15,5 15,15 5,15\n";
  const [a, b] = parser.parseRoom(body).hotspots;
  assert.equal(a.quad, undefined);
  assert.deepEqual(a.extra, [["quad", "1,1 2,2 3"]]);
  assert.equal(b.quad, undefined);
  assert.deepEqual(b.extra, [["quad", "5,5 15,5 15,15 5,15"]]);
  assert.equal(parser.serializeRoom(body, [a, b]), body);
});

test("turning a quad zone into an object or cork squares it back to its box", () => {
  const z = parser.parseRoom("hotspot Book (400,290 200x105) -> say: x\n  quad: 420,300 560,290 600,380 400,395\n").hotspots[0];
  assert.equal(parser.toObject(z, "art/objects/book.png").quad, undefined);
  assert.equal(parser.toCork(z).quad, undefined);
  assert.equal(parser.toZone(z).quad.length, 4);
  assert.deepEqual(parser.parseQuad("1,2 3,4 5,6 7,8"), [[1, 2], [3, 4], [5, 6], [7, 8]]);
  assert.equal(parser.formatQuad([[1, 2], [3, 4], [5, 6], [7, 8]]), "1,2 3,4 5,6 7,8");
  assert.equal(parser.parseQuad("1,2 3,4 5,6"), null);
});
