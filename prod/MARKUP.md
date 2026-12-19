# Story-deck markup

Each card is a rosedoc package (`name.rosedoc/`) with `file.md`,
`rosedoc.yaml`, `meta.yaml`, `cu-tags.yaml` and `cabinet.notes`, same
layout DATBOX mints. The reader looks at `file.md`.

Put `kind:` in the frontmatter: `case`, `room`, `scene`, `character`,
`evidence`, or `testimony`. The slug used in links is the folder name
without `.rosedoc`.

## Case

```
---
title: The Missing Meow
kind: case
start: room:office
penalties: 5
gameover: scene:game-over
---

A short synopsis. Shown on the title card.
```

`start` can be `room:slug`, `scene:slug` or `testimony:slug`.
`penalties` is how many wrong presents you can survive.
When they run out, the reader jumps to `gameover`.

## Room

```
---
title: The Office
kind: room
background: office
---
hotspot Window (60,10 200x120) -> scene:look-window
hotspot Door -> scene:the-knock
hotspot Cat -> say: It is a cat. Probably.
hotspot Lamp -> get brass-key
```

Room art goes in `art/rooms/<slug>.png` (see Art below). Until it is
there, `background: office` shows the built-in Case Street office and
any other room shows a labeled placeholder. An older
`background: alley.png` (an image inside the room package) still works.

### Room background picture

```
---
title: The Office
kind: room
background: office
image: art/rooms/bg-my-collage.png
fit: cover
---
```

`image:` picks any picture for this room (a path in the deck, or a file
in the room package). It wins over everything else. `fit: cover` fills
the 960×540 stage and crops what sticks out; `fit: contain` (or no
`fit:`) fits the whole picture inside with dark bars. Spots always keep
their 960×540 places either way, so a 16:9 picture lines up best.

The room's picture is found in this order:

1. `image:`
2. an older `background: alley.png`
3. `art/rooms/<slug>.png` (or .webp / .jpg) by file name
4. nothing: `background: office` shows the built-in office, other rooms a placeholder

In an office room with a picture, the drawn office hides. Its props
(Window, Door, Cat…) stay clickable as invisible zones in the same
places, and picture objects stay on top.

In Build, **Background…** in the bottom bar does all this: pick a picture
(art/rooms, art/scenes, art/objects), **Upload PNG…** (saved as
`art/rooms/bg-<name>.png`, so it never turns into another room's
art by file name), Fill (crop) / Fit (bars), and **Clear background**
(removes `image:` and `fit:`). Ctrl+Z undoes any of these. Clear can't
remove step 3: rename that file instead.

A hotspot line is `hotspot Name -> target`. Optional box:
`(x,y wxh)` such as `(60,10 200x120)`, in pixels on the 960×540 room
stage, the same pixels as the room art.

Targets:

- `scene:slug` open that scene
- `room:slug` go to another room
- `testimony:slug` start that testimony
- `say: text` show a line and stay in the room
- `get slug` add that evidence card to the Court Record

Hotspots without a box still appear in the examine list, so the room
stays keyboard-accessible.

Named office props the built-in stage understands: Window, Door, Cat,
Cork, Lamp, Phone, Mug, Clock, Nameplate, In tray. In a
`background: office` room those names get a box automatically (where
the built-in office draws them), so they stay clickable on your own
office art too. Write your own `(x,y wxh)` to move them.

### Zones and objects (click builder)

The **✎ Build** button (or Ctrl+B) on a room writes these lines for you, so
you never have to type them. They are plain text, so you still can.

```
---
title: Back Hallway
kind: room
---
A narrow hall. Prose and # comments up here are kept as they are.

hotspot Back (16,190 90x200) -> room:office
  look: Back to the office.
hotspot Cellar door (600,120 160x280) -> room:cellar
  look: A heavy door.
  needs: brass-key
  locked: Locked. The keyhole is brass-colored.
object Brass key (360,240 180x120) -> take brass-key
  image: art/objects/brass-key.png
  z: 3
  look: Still warm from somebody's pocket.
object Single flower (190,280 120x200) -> say: A single flower in a jam jar.
  image: art/objects/single-flower.png
  z: 2
```

- `hotspot` is a **zone**: an invisible box over the room art. In play it
  glows softly on hover and pulses now and then, like any boxed hotspot.
- `object` is a **PNG sprite** drawn on the room at its box, so the box is
  also the picture's size. Transparent PNGs (collage cutouts) work best.
  WebP and JPG work too. Objects stay visible in play.
- Boxes are `(x,y wxh)` on the 960×540 stage, the same pixels as room art.

Indented lines right under a zone or object add to it:

| Line | Meaning |
| --- | --- |
| `image: path` | The object's picture, inside the deck (uploads go to `art/objects/`). Looked up in the room package first, then from the deck folder. |
| `z: n` | Layer. Higher is in front. Objects default to 1, zones to 100. |
| `look: text` | What you see when you click it. For a look-only spot the look is the `say:` target itself. |
| `needs: evidence-slug` | Locked until that item is in your pocket (the Court Record). |
| `locked: text` | Shown while it is locked. |
| `id: name` | Optional stable id. Otherwise the id comes from the name. |

Any other indented `key: value` line is kept as written when the builder
saves.

One more target, mostly for objects:

- `take slug` puts that evidence card in your pocket (the Court Record) and
  takes the thing out of the room for the rest of that play. The room
  page is never changed. Clicking says the `look:` line plus "Picked up: …".

The builder also makes the cards it needs. **New room here** makes
`rooms/<slug>.rosedoc` with a Back zone to the room you came from. Its art slot
is `art/rooms/<slug>.png` (960×540), shown as a dashed placeholder until you
draw it. **New item from this** makes `evidence/<slug>.rosedoc`, using the
object's PNG as its `image:` so the Court Record icon is the same cutout.

Readers from before 2026-11-12 skip `object` lines and the indented extras, so
older copies still open these decks without the objects.

## Scene

```
---
title: Case Street rain
kind: scene
---
Detective K think
Blinds cut the neon into tiger stripes.
Rain does not file reports.

Mrs. Puddle nervous
Don't get up, detective.

get complaint-slip

> I'll hear your story -> testimony:stoop-story
> Let me look around first -> room:office

goto scene:somewhere
```

A speaker line is `Name mood`, then one or more dialogue lines (one
textbox each). Mood is a single lowercase token such as `idle`,
`think`, `nervous`, `surprise`.

Commands, each on their own line:

- `> label -> scene:slug` or `-> room:slug` or `-> testimony:slug`
- `get evidence-slug`
- `goto scene:slug` (also `room:` / `testimony:`)
- `pin id "label" -> look line` pin a loop (a fact) on the cork board
- `unpin id`, `string a b`, `unstring a b` (see Cork board below)

A scene with `ending: win` in the frontmatter (or the slug `win`)
marks the case solved. The slug `game-over` marks a loss.

### Cork board (live pins)

A `cork` line in a room is a board that fills itself while you play:

```
cork Open loops (473,51 236x179) -> scene:look-cork
  shows: all
  board: clear
```

- Pins are paper note cards with a red pushpin, slightly tilted, laid out
  on their own (same pins, same places; they never overlap). Too many for
  the box: the last card says "+N more".
- It pins **evidence** you have found (the Court Record / pocket) and
  **loops**, facts that scenes pin. Click a loop to read its look line;
  click an item to open its Court Record card.
- `shows: evidence` / `shows: loops` / `shows: all` (default) filters it.
- `board: cork` draws a cork board, `board: clear` shows pins only (over
  your own drawn cork). Default: see-through when the room has a picture,
  a drawn board on the built-in office.
- `-> target` is optional. With one, clicking the board (not a pin) does
  it, e.g. plays `look-cork`. Without one, it reads the pins out.
- Pins live in the play save (and the separate "Play from here" save),
  never in the deck files.
- A plain `hotspot Cork` on the built-in office keeps the old painted
  pins (who am I / 78 Case St / ???). A `cork` line replaces them.

Scene lines (own line each, lowercase keyword):

```
pin who-am-i "who am I" -> The handwriting is mine. I don't remember writing it.
pin loop-3 "???"
unpin loop-3
string who-am-i case-street-pin
unstring who-am-i case-street-pin
```

- `pin id "label"`: the id is letters, numbers and dashes; the label is
  what the card says (no label: the id with spaces). `-> text` is what
  clicking the card says (else the label). Pinning the same id again
  just updates it.
- `string a b` ties red string between two pins. Ids can be loops or
  evidence slugs. A string only shows while both ends are on the board.
- `unpin` also cuts its strings.

The same lines work indented under a hotspot, and run when it is clicked
(not while it is locked):

```
hotspot Phone (259,401 56x48) -> say: Dial tone.
  pin: phone "nobody calls"
  string: phone who-am-i
```

In Build: **+ Cork** draws a new board, or click a zone and **Make it a
cork board** (same box, name and action; **Make it a plain zone** goes
back). The card has Shows and Board, and a box of pin lines for a scene
(the board's own scene first). For a scene with an `OPEN LOOPS: …` line
it suggests starter lines. **Add starter pins to …** writes them into that
scene, above its choices, only when you click; Ctrl+Z takes them out again.

For missing-meow's `look-cork` scene, the starter lines are:

```
pin who-am-i "who am I"
pin loop-3 "???"
string who-am-i case-street-pin
string case-street-pin loop-3
```

("78 Case Street" is already the `case-street-pin` evidence the scene
gives you, so it is pinned as that card, not as a loop.)

## Testimony

```
---
title: What I Saw on the Stoop
kind: testimony
speaker: Mrs. Puddle
mood: nervous
---
1. I never leave notes.
   press: scene:press-notes
   present: complaint-slip: scene:press-notes

2. Nobody slipped anything under any door.
   press: scene:press-door
   present: damp-card: scene:win
```

Click a statement to highlight it, then Press or Present. A listed
`present: evidence-slug: scene:slug` jumps to that scene. Any other
evidence costs one penalty and stays on the testimony.

## Character

```
---
title: Detective K
kind: character
name: Detective K
---

A short profile. Shown in the Court Record.
```

Portraits go in `art/chars/<slug>.png`, with optional per-mood files
`art/chars/<slug>.<mood>.png` (see Art below). A mood without its own
file uses the default portrait. Older decks can keep mood files inside
the character package (`idle.png`, `portraits/think.png`).

## Evidence

```
---
title: Damp business card
kind: evidence
---

Blank both sides. Smells like tuna and secrets.
```

Its icon goes in `art/evidence/<slug>.png` (see Art below). An
`image.png` inside the package still works too.

## Art

Every place art belongs has a fixed box. Draw at that size (or exactly
2× for crisp art). The image is fit inside the box without stretching,
so a different shape just gets dark bars. Room art should be exactly
16:9 so hotspot boxes line up.

| Slot | Size | File in the deck folder |
| --- | --- | --- |
| Case cover (title screen) | 480×270 | `art/cover.png` |
| Room background | 960×540 | `art/rooms/<room-slug>.png` |
| Scene background (optional) | 960×540 | `art/scenes/<scene-slug>.png` |
| Character portrait | 300×400 | `art/chars/<character-slug>.png` |
| Mood portrait (optional) | 300×400 | `art/chars/<character-slug>.<mood>.png` |
| Evidence icon | 160×160 | `art/evidence/<evidence-slug>.png` |
| Profile icon (optional) | 160×160 | `art/profiles/<character-slug>.png` |

The slug is the package folder name without `.rosedoc`. PNG, WebP and
JPG all work; the reader tries `.png`, then `.webp`, `.jpg`, `.jpeg`.
File names are not case-sensitive. Scene backgrounds also work for a
testimony (`art/scenes/<testimony-slug>.png`). A missing profile icon
shows the character's portrait.

The play window is 960×720: a 26 px top bar, the 960×540 stage, a
band under the stage for the hint, the Examine buttons and the text
box, then the bottom bar. Portraits stand at the bottom middle of the
stage.

To use a different file, add `image:` to the frontmatter:

```
---
title: Damp business card
kind: evidence
image: card-front.png
---
```

`image:` is looked up inside the package folder first, then from the
deck folder (`image: art/shared/rain.webp`). It must stay inside the
deck: `..`, drive letters and hidden folders are refused. For a
portrait, a mood file still wins over `image:`.

While a file is missing, its box shows a dashed placeholder with the
slot name, the exact size and the file path to draw. In a room, the
hotspot boxes are outlined with their names. Once room art is in,
hotspots pulse softly now and then and light up on hover.

To see new art, put the file in place, press **← title**, and open the
case again (or Continue). No restart needed.

### Art list

Every image a deck can use, with size, path, and whether it exists yet:

- In the rom: the **art list** button on the title screen, or
  http://127.0.0.1:43142/art-list
- From a terminal: `node prod\kd1_sys\art-list.mjs missing-meow`
  (add `--write` to save `ART_LIST.md` in the deck folder)
