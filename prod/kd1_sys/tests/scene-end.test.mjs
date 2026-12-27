// Scene ending: a scene that runs out of beats, an `end` beat, and choices / gotos to `end`
// all go back to the room (or testimony) the scene was opened from.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fixtureDeck } from "./fixture-deck.mjs";

const require = createRequire(import.meta.url);
const parser = require("../parser.js");
const engine = require("../engine.js");

const deckRoot = fixtureDeck();

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) {
      if (name.toLowerCase().endsWith(".rosedoc")) out.push({ slug: name.replace(/\.rosedoc$/i, ""), file: path.join(full, "file.md") });
      else walk(full, out);
    }
  }
  return out;
}

function scene(slug, body, header = "") {
  return parser.parsePackage(`---\ntitle: "${slug}"\nkind: scene\n${header}---\n\n${body}`, { slug });
}

function freshGame(extra = []) {
  const packages = walk(deckRoot).map((p) => parser.parsePackage(fs.readFileSync(p.file, "utf8"), { slug: p.slug }));
  return engine.createGame(parser.indexDeck(packages.concat(extra)));
}

const EXTRA = [
  scene("plain-talk", "Detective K idle\nJust a few words.\nNothing after this.\n"),
  scene("end-beat", "Detective K idle\nThat is all.\n\nend\n\nThis line is never shown.\n"),
  scene("return-beat", "Narration only.\n\nreturn\n"),
  scene("choice-end", "Mrs. Puddle idle\nAnything else?\n\n> Goodbye -> end\n> Stay -> scene:plain-talk\n"),
  scene("goto-end", "Detective K think\nDone here.\n\ngoto end\n"),
  scene("bridge", "Detective K idle\nOn to the next scene.\n\ngoto scene:plain-talk\n"),
  scene("trailing-get", "Detective K idle\nTake this.\n\nget damp-card\n"),
  scene("cold-end", "Detective K think\nCold.\n\nend\n", "ending: lose\n"),
];

test("parser reads end / return as an end beat and as a target", () => {
  const beats = parser.parseScene("Hi.\n\nend\n\n> Bye -> return\n\ngoto end\n");
  assert.deepEqual(beats.beats.map((b) => b.type), ["line", "end", "choices", "goto"]);
  assert.deepEqual(beats.beats[2].items[0].target, { type: "end" });
  assert.deepEqual(beats.beats[3].target, { type: "end" });
  assert.deepEqual(parser.parseTarget("end"), { type: "end" });
  // existing targets unchanged
  assert.deepEqual(parser.parseTarget("room:office"), { type: "room", slug: "office" });
  assert.deepEqual(parser.parseTarget("ending"), { type: "unknown", raw: "ending" });
});

test("a scene with no choice or goto at the end returns to the room on the next click", () => {
  const g = freshGame(EXTRA);
  g.start();
  g.jump({ type: "scene", slug: "plain-talk" });
  let s = g.snapshot();
  assert.equal(s.location.type, "scene");
  assert.match(s.line.text, /Just a few words/);
  s = g.advance();
  assert.equal(s.location.type, "scene");
  assert.match(s.line.text, /Nothing after this/);
  s = g.advance();
  assert.equal(s.location.type, "room");
  assert.equal(s.location.slug, "office");
  assert.ok(s.hotspots.length > 0, "room hotspots are back");
});

test("an explicit end (or return) beat leaves the scene after the line before it", () => {
  for (const slug of ["end-beat", "return-beat"]) {
    const g = freshGame(EXTRA);
    g.start();
    g.jump({ type: "scene", slug });
    assert.equal(g.snapshot().location.slug, slug);
    const s = g.advance();
    assert.equal(s.location.type, "room", slug);
    assert.equal(s.location.slug, "office", slug);
  }
});

test("a choice to end, and goto end, leave the scene", () => {
  const g = freshGame(EXTRA);
  g.start();
  g.jump({ type: "scene", slug: "choice-end" });
  let s = g.advance();
  assert.equal(s.choices.length, 2);
  assert.equal(s.choices[0].target.type, "end");
  s = g.choose(0);
  assert.equal(s.location.type, "room");
  assert.equal(s.location.slug, "office");

  g.jump({ type: "scene", slug: "goto-end" });
  assert.equal(g.snapshot().location.slug, "goto-end");
  s = g.advance();
  assert.equal(s.location.type, "room");
});

test("scene to scene keeps the room the first scene was opened from", () => {
  const g = freshGame(EXTRA);
  g.start();
  g.jump({ type: "scene", slug: "bridge" });
  let s = g.advance();
  assert.equal(s.location.slug, "plain-talk");
  s = g.advance();
  s = g.advance();
  assert.equal(s.location.type, "room");
  assert.equal(s.location.slug, "office");
});

test("trailing get still runs, then the scene ends back in the room", () => {
  const g = freshGame(EXTRA);
  g.start();
  g.jump({ type: "scene", slug: "trailing-get" });
  const s = g.advance();
  assert.ok(s.collected.includes("damp-card"));
  assert.equal(s.location.type, "room");
});

test("a press scene opened from testimony goes back to that testimony when it ends", () => {
  const g = freshGame([scene("press-plain", "Mrs. Puddle nervous\nNothing more to say.\n")]);
  g.start();
  g.jump({ type: "scene", slug: "the-knock" });
  while (!g.snapshot().choices.length) g.advance();
  g.choose(0); // I'll hear your story -> testimony
  assert.equal(g.snapshot().location.type, "testimony");
  g.jump({ type: "scene", slug: "press-plain" });
  const s = g.advance();
  assert.equal(s.location.type, "testimony");
  assert.equal(s.location.slug, "stoop-story");
});

test("a lose ending stays put; existing scenes with choices are unchanged", () => {
  const g = freshGame(EXTRA);
  g.start();
  g.jump({ type: "scene", slug: "cold-end" });
  let s = g.snapshot();
  assert.equal(s.ended, "lose");
  s = g.advance();
  assert.equal(s.location.slug, "cold-end");

  const h = freshGame();
  h.start();
  s = h.useHotspot("Window");
  while (!h.snapshot().choices.length) h.advance();
  s = h.snapshot();
  assert.equal(s.location.slug, "look-window");
  assert.equal(s.choices[0].target.slug, "office");
});
