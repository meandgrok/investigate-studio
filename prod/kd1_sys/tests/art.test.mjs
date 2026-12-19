import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { test, after } from "node:test";
import { fileURLToPath } from "node:url";
import { fixtureDeck } from "./fixture-deck.mjs";

const require = createRequire(import.meta.url);
const art = require("../art.js");
const parser = require("../parser.js");
const here = path.dirname(fileURLToPath(import.meta.url));
const sys = path.resolve(here, "..");
const sampleDeck = fixtureDeck(); // frozen copy; her real deck keeps changing as she builds
const { buildArtList, loadDeck } = await import(pathToUrl(path.join(sys, "art-list.mjs")));

function pathToUrl(p) {
  return new URL("file://" + (p.startsWith("/") ? "" : "/") + p.replace(/\\/g, "/")).href;
}

const pack = (kind, slug, header = {}, body = "", rel = "") =>
  Object.assign(parser.parsePackage(
    "---\n" + Object.entries(Object.assign({ kind }, header)).map(([k, v]) => k + ": " + JSON.stringify(v)).join("\n") + "\n---\n\n" + body,
    { slug, rel: rel || kind + "/" + slug + ".rosedoc" }
  ));

/* —— resolution —— */

test("slot sizes are fixed and fit the 960x720 window", () => {
  assert.deepEqual([art.SLOTS.room.w, art.SLOTS.room.h], [960, 540]);
  assert.deepEqual([art.SLOTS.scene.w, art.SLOTS.scene.h], [960, 540]);
  assert.deepEqual([art.SLOTS.portrait.w, art.SLOTS.portrait.h], [300, 400]);
  assert.deepEqual([art.SLOTS.evidence.w, art.SLOTS.evidence.h], [160, 160]);
  assert.deepEqual([art.SLOTS.profile.w, art.SLOTS.profile.h], [160, 160]);
  assert.deepEqual([art.SLOTS.cover.w, art.SLOTS.cover.h], [480, 270]);
});

test("convention lookup finds rooms, evidence, cover; png beats webp beats jpg; case-insensitive", () => {
  const images = {
    "art/rooms/office.webp": 1,
    "art/rooms/office.png": 2,
    "art/rooms/alley.JPG": 3,
    "art/Evidence/damp-card.jpeg": 4,
    "art/cover.webp": 5,
  };
  const office = art.resolve(images, "room", pack("room", "office", { background: "office" }), { deckId: "d" });
  assert.equal(office.found, "art/rooms/office.png");
  assert.equal(office.from, "convention");
  assert.match(office.url, /^\/api\/file\?d=d&p=art%2Frooms%2Foffice\.png&v=2$/);
  assert.equal(art.resolve(images, "room", pack("room", "alley")).found, "art/rooms/alley.JPG");
  assert.equal(art.resolve(images, "evidence", pack("evidence", "damp-card")).found, "art/Evidence/damp-card.jpeg");
  assert.equal(art.resolve(images, "cover", pack("case", "the-missing-meow")).found, "art/cover.webp");
  const none = art.resolve(images, "evidence", pack("evidence", "complaint-slip"));
  assert.equal(none.found, "");
  assert.equal(none.url, "");
  assert.equal(none.expected, "art/evidence/complaint-slip.png");
});

test("mood portraits fall back to the default portrait, then to a placeholder", () => {
  const ch = pack("character", "detective-k", { name: "Detective K" }, "", "cast/detective-k.rosedoc");
  const images = { "art/chars/detective-k.png": 1, "art/chars/detective-k.think.webp": 2 };
  assert.equal(art.resolve(images, "portrait", ch, { mood: "think" }).found, "art/chars/detective-k.think.webp");
  assert.equal(art.resolve(images, "portrait", ch, { mood: "Surprise" }).found, "art/chars/detective-k.png");
  assert.equal(art.resolve({}, "portrait", ch, { mood: "think" }).found, "");
  // older decks: mood files inside the character package still work
  const legacy = { "cast/detective-k.rosedoc/idle.png": 1, "cast/detective-k.rosedoc/portraits/think.jpg": 1 };
  assert.equal(art.resolve(legacy, "portrait", ch, { mood: "idle" }).found, "cast/detective-k.rosedoc/idle.png");
  assert.equal(art.resolve(legacy, "portrait", ch, { mood: "think" }).found, "cast/detective-k.rosedoc/portraits/think.jpg");
});

test("image: frontmatter overrides the convention (package folder first, then deck folder)", () => {
  const images = {
    "art/evidence/damp-card.png": 1,
    "evidence/damp-card.rosedoc/card-front.png": 2,
    "art/shared/rain.webp": 3,
  };
  const ev = pack("evidence", "damp-card", { image: "card-front.png" }, "", "evidence/damp-card.rosedoc");
  const r = art.resolve(images, "evidence", ev);
  assert.equal(r.found, "evidence/damp-card.rosedoc/card-front.png");
  assert.equal(r.from, "image:");
  const sc = pack("scene", "look-window", { image: "art\\shared\\rain.webp" });
  assert.equal(art.resolve(images, "scene", sc).found, "art/shared/rain.webp");
  // legacy room background file in the package
  const room = pack("room", "alley", { background: "alley.png" }, "", "rooms/alley.rosedoc");
  assert.equal(art.resolve({ "rooms/alley.rosedoc/alley.png": 1 }, "room", room).found, "rooms/alley.rosedoc/alley.png");
});

test("override paths cannot leave the deck or pick non-images", () => {
  for (const bad of ["../secret.png", "..\\secret.png", "/etc/x.png", "C:/x.png", "a/../../x.png", ".hidden/x.png", "art/x.svg", "art/x.md"]) {
    const ev = pack("evidence", "x", { image: bad });
    const images = { "secret.png": 1, "x.png": 1, "art/x.svg": 1, "art/x.md": 1, ".hidden/x.png": 1 };
    const r = art.resolve(images, "evidence", ev);
    assert.notEqual(r.from, "image:", "override should be refused: " + bad);
  }
  assert.equal(art.cleanRel("../x.png"), "");
  assert.equal(art.cleanRel("art\\rooms\\office.png"), "art/rooms/office.png");
});

/* —— placeholders —— */

function fakeDoc() {
  const make = (tag) => ({
    tag, className: "", textContent: "", style: {}, children: [], attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(c) { this.children.push(c); return c; },
  });
  return { createElement: make };
}
const textOf = (n) => (n.textContent || "") + n.children.map(textOf).join("|");

test("placeholders name the slot, the exact size and the file to draw", () => {
  const room = pack("room", "office", { title: "The Office", background: "office" });
  const res = art.resolve({}, "room", room);
  assert.deepEqual(art.placeholderText(res, "The Office"), {
    name: "Room background · The Office",
    size: "960×540",
    path: "art/rooms/office.png",
  });
  const node = art.placeholderNode(fakeDoc(), art.resolve({}, "evidence", pack("evidence", "damp-card")), "Damp card");
  assert.equal(node.className, "art-ph");
  assert.equal(node.style.width, "160px");
  assert.equal(node.style.height, "160px");
  assert.equal(node.attrs["data-slot"], "evidence");
  const text = textOf(node);
  assert.match(text, /Evidence icon · Damp card/);
  assert.match(text, /160×160/);
  assert.match(text, /art\/evidence\/damp-card\.png/);
  const cover = art.placeholderText(art.resolve({}, "cover", pack("case", "c")), "");
  assert.equal(cover.path, "art/cover.png");
  assert.equal(cover.size, "480×270");
});

test("room hotspots get stage boxes: their own, or the built-in office spot", () => {
  const room = pack("room", "office", { background: "office" },
    "hotspot Window -> scene:a\nhotspot Safe (10,20 30x40) -> say: locked\nhotspot Ghost -> say: boo\nhotspot In tray -> say: x\n");
  const boxes = art.hotspotBoxes(room);
  assert.deepEqual(boxes[0], Object.assign({ name: "Window", own: false }, art.officeRect("window")));
  assert.deepEqual(boxes[1], { name: "Safe", x: 10, y: 20, w: 30, h: 40, own: true });
  assert.equal(boxes[2].x, null, "unknown prop stays examine-list only");
  assert.ok(boxes[3].x != null, "In tray maps to the office tray");
  for (const [k, r] of Object.entries(art.OFFICE_RECTS)) {
    assert.ok(r[0] >= 0 && r[1] >= 0 && r[0] + r[2] <= 960 && r[1] + r[3] <= 540, k + " outside the 960x540 stage");
  }
  const plain = pack("room", "alley", {}, "hotspot Window -> scene:a\n");
  assert.equal(art.hotspotBoxes(plain)[0].x, null, "office boxes only apply to background: office");
});

test("the player draws placeholders, hotspot cues and the first-room hint", () => {
  const js = fs.readFileSync(path.join(sys, "app.js"), "utf8");
  const html = fs.readFileSync(path.join(sys, "index.html"), "utf8");
  const css = fs.readFileSync(path.join(sys, "app.css"), "utf8");
  assert.match(js, /SMHArt\.placeholderNode\(/);
  assert.match(js, /artFor\("room"/);
  assert.match(js, /artFor\("portrait"/);
  assert.match(js, /artFor\("evidence"/);
  assert.match(js, /artFor\("profile"/);
  assert.match(js, /artFor\("cover"/);
  assert.match(js, /artFor\("scene"/);
  assert.match(html, /id="playHint" hidden>Click things in the room · Court Record to present evidence</);
  assert.match(html, /src="\/art\.js\?v=\d+"/);
  assert.match(css, /\.mode-art \.room-spot::after\s*\{[^}]*animation:\s*spot-pulse/s);
  assert.match(css, /\.mode-placeholder \.room-spot\s*\{[^}]*dashed/s);
  assert.match(css, /\.art-img\s*\{[^}]*object-fit:\s*contain/s);
  for (const f of ["app.js", "art.js", "app.css", "index.html", "art-list.html", "art-list.mjs", "server.py"]) {
    const raw = fs.readFileSync(path.join(sys, f));
    assert.notDeepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], "BOM in " + f);
  }
});

/* —— art list —— */

test("art list covers every slot in the sample deck", () => {
  const { list, markdown } = buildArtList(sampleDeck, "The Missing Meow");
  const by = (slot) => list.rows.filter((r) => r.slot === slot);
  assert.equal(by("cover").length, 1);
  assert.equal(by("room").length, 1);
  assert.equal(by("portrait").length, 2);
  assert.equal(by("evidence").length, 3);
  assert.equal(by("profile").length, 2);
  assert.equal(by("scene").length, 9, "8 scenes + 1 testimony");
  assert.equal(list.counts.required, 7);
  const moods = by("portrait-mood").map((r) => r.id).sort();
  assert.deepEqual(moods, [
    "detective-k.idle", "detective-k.surprise", "detective-k.think",
    "mrs-puddle.idle", "mrs-puddle.nervous", "mrs-puddle.surprise",
  ]);
  assert.match(markdown, /`art\/rooms\/office\.png`/);
  assert.match(markdown, /`art\/chars\/mrs-puddle\.nervous\.png`/);
  assert.match(markdown, /Window \(67,18 403x140\)/);
  const saved = path.join(sampleDeck, "ART_LIST.md");
  if (fs.existsSync(saved)) {
    const text = fs.readFileSync(saved, "utf8");
    assert.equal(text.charCodeAt(0) === 0xfeff, false, "BOM in ART_LIST.md");
    // done/not-done changes as art arrives; the slots and paths must still match
    for (const r of list.rows) {
      assert.ok(text.includes("`" + r.path + "`") || (r.found && text.includes(r.found)),
        "ART_LIST.md is missing " + r.path + ": run node prod/kd1_sys/art-list.mjs missing-meow --write");
    }
  }
});

/* —— server: safe serving + deck images (uses a scratch deck in the temp folder) —— */

const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
  "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kd1-art-"));
after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

function scratchDeck() {
  const deck = path.join(tmp, "deck");
  const mk = (rel, data) => {
    const p = path.join(deck, ...rel.split("/"));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
  };
  mk("case/c.rosedoc/file.md", "---\ntitle: \"Scratch\"\nkind: case\nstart: room:den\n---\n\nscratch\n");
  mk("rooms/den.rosedoc/file.md", "---\ntitle: \"Den\"\nkind: room\n---\n\nhotspot Box (10,10 50x50) -> say: hi\n");
  mk("evidence/key.rosedoc/file.md", "---\ntitle: \"Key\"\nkind: evidence\n---\n\nA key.\n");
  mk("art/rooms/den.png", PNG);
  mk("art/evidence/key.webp", PNG);
  mk("art/notes.md", "not an image");
  mk(".hidden/x.png", PNG);
  fs.writeFileSync(path.join(tmp, "secret.png"), PNG);
  fs.mkdirSync(path.join(tmp, "store"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "store", "decks.yaml"),
    "schema: smh.kd1.decks.v1\ndecks:\n- id: scratch\n  name: Scratch\n  path: " + JSON.stringify(deck) + "\n");
  return deck;
}

async function startServer() {
  const port = 43800 + Math.floor(Math.random() * 150);
  const py = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
  const child = spawn(py, [path.join(sys, "server.py")], {
    env: Object.assign({}, process.env, { KD1_PORT: String(port), KD1_STORE: path.join(tmp, "store"), KD1_HOST: "0.0.0.0" }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let banner = "";
  child.stdout.on("data", (d) => { banner += d; });
  const base = "http://127.0.0.1:" + port;
  for (let i = 0; i < 60; i += 1) {
    try { const r = await fetch(base + "/api/health"); if (r.ok) return { child, base, banner: () => banner }; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill();
  throw new Error("server did not start");
}

test("server lists deck art, serves it, and refuses traversal and non-images", async () => {
  const deck = scratchDeck();
  const srv = await startServer();
  try {
    assert.match(srv.banner(), /http:\/\/127\.0\.0\.1:/, "KD1_HOST=0.0.0.0 must still bind loopback only");
    const doc = await (await fetch(srv.base + "/api/deck?id=scratch")).json();
    assert.ok(doc.ok);
    assert.deepEqual(Object.keys(doc.images).sort(), ["art/evidence/key.webp", "art/rooms/den.png"]);
    const ok = await fetch(srv.base + "/api/file?d=scratch&p=art%2Frooms%2Fden.png");
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/png");
    assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
    const webp = await fetch(srv.base + "/api/file?d=scratch&p=art/evidence/key.webp");
    assert.equal(webp.headers.get("content-type"), "image/webp");
    const bad = [
      "../secret.png", "..%2Fsecret.png", "art/../../secret.png", "..\\secret.png",
      "%2e%2e/secret.png", "/etc/passwd", "C:/Windows/win.ini", ".hidden/x.png",
      "art/notes.md", "art/rooms", "rooms/den.rosedoc/file.md", path.join(tmp, "secret.png"),
    ];
    for (const p of bad) {
      const r = await fetch(srv.base + "/api/file?d=scratch&p=" + encodeURIComponent(p));
      assert.ok(r.status === 404 || r.status === 403, p + " -> " + r.status);
      await r.arrayBuffer();
    }
    const raw = await fetch(srv.base + "/api/file?d=scratch&p=../secret.png".replace("../", "%2E%2E%2F"));
    assert.ok(raw.status === 404 || raw.status === 403);
    const page = await fetch(srv.base + "/art-list");
    assert.equal(page.status, 200);
    assert.match(await page.text(), /SMHArt\.artList/);
    const js = await fetch(srv.base + "/art.js");
    assert.equal(js.status, 200);
    // read the body: an unread response left open past the test breaks Node on Windows
    assert.match(await js.text(), /corkLayout/);
    // the same list the page builds, from the scratch deck on disk
    const { indexed, images } = loadDeck(deck);
    const list = art.artList(indexed, images);
    assert.equal(list.counts.required, 3);
    assert.equal(list.counts.requiredHave, 2, "den room + key evidence exist, cover missing");
  } finally {
    srv.child.kill();
  }
});
