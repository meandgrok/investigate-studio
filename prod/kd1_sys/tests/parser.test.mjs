import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const parser = require("../parser.js");
const engine = require("../engine.js");

const roomBody = `
hotspot Window (60,10 200x120) -> scene:look-window
hotspot Door -> scene:the-knock
hotspot Cat -> say: It is a cat. Probably.
hotspot Lamp (10, 20 40x30) -> get brass-key
`;

test("room parser reads coords, list fallback, say and get", () => {
  const room = parser.parseRoom(roomBody);
  assert.equal(room.hotspots.length, 4);
  assert.deepEqual(
    { name: room.hotspots[0].name, x: room.hotspots[0].x, y: room.hotspots[0].y, w: room.hotspots[0].w, h: room.hotspots[0].h },
    { name: "Window", x: 60, y: 10, w: 200, h: 120 }
  );
  assert.equal(room.hotspots[1].target.type, "scene");
  assert.equal(room.hotspots[1].target.slug, "the-knock");
  assert.equal(room.hotspots[1].x, undefined);
  assert.equal(room.hotspots[2].target.type, "say");
  assert.match(room.hotspots[2].target.text, /cat/i);
  assert.equal(room.hotspots[3].target.type, "get");
  assert.equal(room.hotspots[3].target.slug, "brass-key");
});

const sceneBody = `Detective K think
Blinds cut the neon into tiger stripes.
Rain does not file reports.

Mrs. Puddle nervous
Don't get up, detective.

get complaint-slip
get damp-card

> I'll hear your story -> testimony:stoop-story
> Let me look around first -> room:office
`;

test("scene parser reads speakers, lines, gets and choices", () => {
  const scene = parser.parseScene(sceneBody);
  const types = scene.beats.map((b) => b.type);
  assert.deepEqual(types, ["line", "line", "line", "get", "get", "choices"]);
  assert.equal(scene.beats[0].speaker, "Detective K");
  assert.equal(scene.beats[0].mood, "think");
  assert.match(scene.beats[0].text, /Blinds/);
  assert.equal(scene.beats[1].speaker, "Detective K");
  assert.equal(scene.beats[2].speaker, "Mrs. Puddle");
  assert.equal(scene.beats[2].mood, "nervous");
  assert.equal(scene.beats[3].slug, "complaint-slip");
  assert.equal(scene.beats[5].items.length, 2);
  assert.equal(scene.beats[5].items[0].target.type, "testimony");
  assert.equal(scene.beats[5].items[1].target.type, "room");
});

const testimonyBody = `1. I never leave notes. I came in person.
   press: scene:press-notes
   present: complaint-slip: scene:press-notes

2. The cat waited on that stoop every evening.
   press: scene:press-always

3. Nobody slipped anything under any door.
   press: scene:press-door
   present: damp-card: scene:win
`;

test("testimony parser reads numbered statements, press and present", () => {
  const tes = parser.parseTestimony(testimonyBody);
  assert.equal(tes.statements.length, 3);
  assert.equal(tes.statements[0].n, 1);
  assert.equal(tes.statements[0].press.type, "scene");
  assert.equal(tes.statements[0].press.slug, "press-notes");
  assert.equal(tes.statements[0].present["complaint-slip"].slug, "press-notes");
  assert.equal(tes.statements[2].present["damp-card"].type, "scene");
  assert.equal(tes.statements[2].present["damp-card"].slug, "win");
  assert.equal(Object.keys(tes.statements[1].present).length, 0);
});

test("frontmatter kind and case fields", () => {
  const pack = parser.parsePackage(`---
title: The Missing Meow
kind: case
start: room:office
penalties: 5
gameover: scene:game-over
---

A damp envelope.
`, { slug: "the-missing-meow" });
  assert.equal(pack.kind, "case");
  assert.equal(pack.start, "room:office");
  assert.equal(pack.penalties, 5);
  assert.equal(pack.slug, "the-missing-meow");
});

test("engine can walk a tiny inline deck: choose, collect, press, wrong present, win", () => {
  const files = {
    "the-case": `---
title: Tiny
kind: case
start: room:office
penalties: 3
---
`,
    office: `---
title: Office
kind: room
background: office
---
hotspot Door -> scene:talk
hotspot Cat -> say: Soft.
`,
    talk: `---
title: Talk
kind: scene
---
Detective K idle
Hello there.

get damp-card

> Hear them out -> testimony:stand
`,
    stand: `---
title: Stand
kind: testimony
speaker: Mrs. Puddle
---
1. I saw nothing.
   press: scene:press-one
   present: other-thing: scene:nowhere

2. Nobody slipped a card under any door.
   present: damp-card: scene:win
`,
    "press-one": `---
title: Press
kind: scene
---
Mrs. Puddle nervous
Well, almost nothing.

> Continue -> testimony:stand
`,
    win: `---
title: Win
kind: scene
ending: win
---
Detective K idle
That's the one.
`,
    "damp-card": `---
title: Damp card
kind: evidence
---
Blank and fishy.
`,
    "detective-k": `---
title: Detective K
kind: character
name: Detective K
---
`,
    "mrs-puddle": `---
title: Mrs. Puddle
kind: character
name: Mrs. Puddle
---
`,
  };
  const packages = Object.entries(files).map(([slug, text]) => parser.parsePackage(text, { slug }));
  const game = engine.createGame(parser.indexDeck(packages));
  game.start();
  assert.equal(game.snapshot().location.type, "room");
  game.useHotspot("Cat");
  assert.match(game.snapshot().say, /Soft/);
  game.advance();
  assert.equal(game.snapshot().say, null);
  game.useHotspot("Door");
  assert.equal(game.snapshot().location.slug, "talk");
  assert.match(game.snapshot().line.text, /Hello/);
  game.advance();
  const afterTalk = game.snapshot();
  assert.ok(afterTalk.collected.includes("damp-card"));
  assert.equal(afterTalk.choices.length, 1);
  game.choose(0);
  assert.equal(game.snapshot().location.type, "testimony");
  game.press();
  assert.equal(game.snapshot().location.slug, "press-one");
  game.advance();
  assert.equal(game.snapshot().choices[0].target.slug, "stand");
  game.choose(0);
  game.selectStatement(1);
  const before = game.snapshot().penaltiesLeft;
  game.present("nope");
  assert.equal(game.snapshot().penaltiesLeft, before - 1);
  assert.equal(game.snapshot().ended, null);
  game.present("damp-card");
  const won = game.snapshot();
  assert.equal(won.location.slug, "win");
  assert.equal(won.ended, "win");
});
