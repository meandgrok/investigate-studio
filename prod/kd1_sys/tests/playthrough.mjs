import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { fixtureDeck } from "./fixture-deck.mjs";

const require = createRequire(import.meta.url);
const parser = require("../parser.js");
const engine = require("../engine.js");

const here = path.dirname(fileURLToPath(import.meta.url));
const deckRoot = fixtureDeck(); // frozen copy of missing-meow

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith(".") || name.startsWith("_")) continue;
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      if (name.toLowerCase().endsWith(".rosedoc")) {
        const page = path.join(full, "file.md");
        if (fs.existsSync(page)) out.push({ slug: name.replace(/\.rosedoc$/i, ""), file: page });
      } else {
        walk(full, out);
      }
    }
  }
  return out;
}

const found = walk(deckRoot);
assert.ok(found.length >= 16, "expected the sample deck packages, got " + found.length);
const packages = found.map((item) => {
  const text = fs.readFileSync(item.file, "utf8");
  assert.equal(text.charCodeAt(0) === 0xfeff, false, "BOM in " + item.file);
  return parser.parsePackage(text, { slug: item.slug });
});
const kinds = Object.fromEntries(
  ["case", "room", "scene", "character", "evidence", "testimony"].map((k) => [
    k,
    packages.filter((p) => p.kind === k).length,
  ])
);
assert.equal(kinds.case, 1);
assert.ok(kinds.room >= 1);
assert.ok(kinds.scene >= 5);
assert.equal(kinds.character, 2);
assert.equal(kinds.evidence, 3);
assert.equal(kinds.testimony, 1);

const game = engine.createGame(parser.indexDeck(packages));
let s = game.start();
assert.equal(s.location.type, "room");
assert.equal(s.location.slug, "office");
assert.equal(s.penaltiesLeft, 5);

s = game.useHotspot("Window");
assert.equal(s.location.slug, "look-window");
assert.match(s.line.text, /Blinds/);
while (game.snapshot().choices.length === 0) {
  const before = game.snapshot();
  game.advance();
  if (game.snapshot().line?.text === before.line?.text && !game.snapshot().choices.length) {
    throw new Error("stuck advancing look-window");
  }
}
assert.equal(game.snapshot().choices[0].target.slug, "office");
s = game.choose(0);
assert.equal(s.location.slug, "office");

s = game.useHotspot("Cork");
assert.equal(s.location.slug, "look-cork");
while (game.snapshot().choices.length === 0) game.advance();
s = game.snapshot();
assert.ok(s.collected.includes("case-street-pin"), "cork should add the pin");
s = game.choose(0);
assert.equal(s.location.slug, "office");

s = game.useHotspot("Door");
assert.equal(s.location.slug, "the-knock");
while (game.snapshot().choices.length === 0) game.advance();
s = game.snapshot();
assert.ok(s.collected.includes("complaint-slip"));
assert.ok(s.collected.includes("damp-card"));
const hear = s.choices.findIndex((c) => /hear your story/i.test(c.label));
assert.ok(hear >= 0);
s = game.choose(hear);
assert.equal(s.location.type, "testimony");
assert.equal(s.location.slug, "stoop-story");

s = game.press();
assert.equal(s.location.slug, "press-notes");
while (game.snapshot().choices.length === 0) game.advance();
s = game.choose(0);
assert.equal(s.location.type, "testimony");

s = game.selectStatement(2);
assert.match(s.line.text, /Nobody slipped/i);
const beforePenalty = s.penaltiesLeft;
s = game.present("complaint-slip");
assert.equal(s.penaltiesLeft, beforePenalty - 1, "wrong present should cost a penalty");
assert.equal(s.ended, null);
assert.equal(s.location.type, "testimony");

s = game.present("damp-card");
assert.equal(s.location.slug, "win");
assert.equal(s.ended, "win");
assert.match(s.line.text, /tuna and secrets/i);

console.log("playthrough ok");
console.log(JSON.stringify({
  collected: s.collected,
  penaltiesLeft: s.penaltiesLeft,
  ended: s.ended,
  packages: found.length,
}, null, 2));
