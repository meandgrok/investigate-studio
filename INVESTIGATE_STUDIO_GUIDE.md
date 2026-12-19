# Investigate Studio guide: how to make a game

This is the friendly guide. You don't need to know anything about the
old sample case or how it was built. Everything here comes from how
Investigate Studio (the point-and-click game engine) actually reads and writes its files.

(The full technical reference is `prod/MARKUP.md`. You never have to read
it, but it's there if you want every detail.)

---

## 1. The big idea in one minute

- **A game is called a "case".** One case = one deck.
- **A deck is just a folder.** Each case lives in its own folder under
  `prod/decks/` in the Investigate Studio folder, like
  `prod/decks/the-velvet-alibi/`.
- **Inside the folder are cards.** Each card is a rosedoc, the same
  `something.rosedoc` package DATBOX makes and can open. Every card is one
  piece of the game: the case itself, a room, a scene, a character, a
  piece of evidence, or a testimony.
- **The words that matter are in each card's `file.md`.** The top of that
  file says what kind of card it is (`kind: room`, `kind: scene`…). The
  rest is the room's clickable spots, or the scene's dialogue, written as
  plain lines of text.
- **Pictures live in an `art/` folder** inside the deck, in set sizes.
  Until you add a picture, the game shows a dashed box telling you the
  exact size and file name to draw.
- The list of cases the game can see is `store/decks.yaml`. The
  **Start a new case** button fills it in for you.

The card's name is its **slug**: the folder name without `.rosedoc`.
`rooms/back-hallway.rosedoc` has the slug `back-hallway`. Cards point at
each other by slug, like `room:back-hallway` or `scene:the-knock`.

---

## 2. Start a new case (the button)

1. Open Investigate Studio. You land on **CASE FILES**.
2. Press **＋ START A NEW CASE**.
3. Type a name for your case (for example *The Velvet Alibi*) and press
   **Create** (or Enter). **cancel** (or Esc) backs out.
4. The game makes the new deck and drops you straight into **Build** mode
   in your first room, ready to click things into place.

Your new case already has everything it needs to play:

| Card | Where | What it is |
| --- | --- | --- |
| The case card | `the-velvet-alibi.rosedoc` | The game's name, its synopsis, and where play starts (`start: room:first-room`). You get 5 penalties, and running out goes to the game-over scene. |
| First room | `rooms/first-room.rosedoc` | An empty room with one spot in the top-left corner, "Look around", so there's something to click. Delete it or change it whenever. |
| Case solved | `scenes/win.rosedoc` | The winning ending (`ending: win`). Send the player here when they crack it. |
| The case went cold | `scenes/game-over.rosedoc` | The losing ending. The game goes here by itself when penalties run out. |

It also makes the empty art folders: `art/rooms`, `art/objects`,
`art/scenes`, `art/chars`, `art/evidence`.

The button is always on the CASE FILES screen, even after you have cases.
To get back to that screen from a game: **← title**, then **← case files**.

---

## 3. The kinds of cards

### The case card (`kind: case`)
The cover of your game. Its text is the synopsis shown on the title
screen. It says:
- `start:` where play begins (`room:…`, `scene:…` or `testimony:…`)
- `penalties:` how many wrong guesses the player gets
- `gameover:` the scene to show when they run out

### Rooms (`kind: room`): the click-around places
A room is a 960×540 picture with clickable spots on it. **You build rooms
by clicking, in Build mode** (section 4). Each spot can:
- show a line of text (**Look only**)
- **Go to** another room
- **Start** a scene
- **Start** a testimony
- **Give** a piece of evidence (it goes into the Court Record)
- **Take** an item (it goes into your pocket and disappears from the room)

A spot can also be **locked** until the player has a certain item, with a
line shown while it's locked ("Locked. The keyhole is brass-colored.").

There are three kinds of spot:
- **Zone**: an invisible box over the room art. It glows when hovered.
- **Object**: a PNG picture placed on the room (cutouts with see-through
  backgrounds look best). Its box is the picture's size.
- **Cork board**: a board that fills itself with pins while you play:
  evidence you've found and "loops" (facts) that scenes pin up, with red
  string between them.

### Scenes (`kind: scene`): the talking parts
Dialogue, one box at a time. You write scenes as text (section 5). A scene
can show who's talking and their mood, hand over evidence, offer choices,
pin things on the cork board, and jump somewhere else.

### Characters (`kind: character`)
Who's who. Their write-up shows in the Court Record under Profiles, and
their portrait shows when they talk.

### Evidence (`kind: evidence`)
The things you collect. Each one shows in the Court Record with its
picture and description.

### Testimony (`kind: testimony`): the Phoenix Wright part
A witness gives numbered statements. The player picks a statement and
**Presses** (asks more) or **Presents** evidence. The right evidence on the
right statement jumps to a scene. The wrong one costs a penalty.

---

## 4. Build mode (the click builder)

This is the "what you see is what you get" part, and it's for **rooms**.

**Get in:** while playing in a room, press **✎ Build** (bottom right) or
**Ctrl+B**. A brand-new case opens in Build by itself.
**Get out:** press **▶ Play** (same spot) or **Ctrl+B** to play where you
are with your pocket kept, or **▶ Play from here** for a fresh test play
from this room. Test plays use their own save, so your real Continue is
never touched.

### The bottom bar
- **BUILD** tag and a **room picker**: switch to another room, or pick
  **＋ New room…** to make one. A new room automatically gets a **Back**
  spot to the room you came from.
- **+ Zone**: add an invisible clickable box. (Or just drag on the room.)
- **+ Object**: add a picture spot. (Or drop a PNG straight onto the room.)
- **+ Cork**: add a live cork board.
- **Background…**: pick the room's picture from your deck's art, or
  **Upload PNG…**. Choose **Fill (crop)** or **Fit (bars)**.
  **Clear background** takes it off.
- **↶ Undo** (Ctrl+Z)
- **▶ Play from here**

### Working on a spot
Click a spot and its card opens:
- its **name**
- **what it does**, from the list above (Look only, Go to room, Take item,
  Start scene, Give evidence, Start testimony)
- the **look** line (what you see when you click it)
- for Go to room: pick a room, or **＋ New room here…**, plus a
  **Build in … →** button to jump there
- for Take/Give: pick an item, or **＋ New item from this…** (makes a new
  evidence card that uses the object's picture as its icon)
- a **lock**: pick the item it needs and the "it's locked" line
- for objects: its **picture**
- its **box** (x, y, width, height), **Send back** / **Bring front** layering
- on a zone: **Make it a cork board** (and **Make it a plain zone** to go back)
- **Delete** and **Done**

On a cork board's card: what it **Shows** (evidence, loops, or all), the
**Board** look (a drawn cork board or pins only), and **Add starter pins**
to put pin lines into a scene for you.

**Keys in Build:** drag to draw, drag corners to resize, arrows nudge
(Shift = bigger steps), Delete removes, Esc closes the card, Ctrl+Z undo.

Build saves as you go, straight into the room's `file.md`. It only ever
writes rooms, new room and evidence cards, pictures you upload, and cork
pins you ask it to add.

**What Build doesn't do (yet):** it can't make scenes, characters or
testimonies. Those you write as text (next section). Once they exist, the
builder lists them so you can hook spots up to them.

---

## 5. Writing scenes, characters and testimony

Make a new folder ending in `.rosedoc` inside your deck (for example
`scenes/the-knock.rosedoc/`) with a `file.md` in it. You can also make the
card in DATBOX, since it's the same kind of package. Here's what goes in
`file.md`.

### A scene
```
---
title: The knock
kind: scene
---
Detective K think
Somebody's at the door. At 2 a.m.

Mrs. Puddle nervous
Don't get up, detective.
I only came to leave this.

get damp-card

> Hear her out -> testimony:stoop-story
> Look around first -> room:first-room
```
- **Who's talking:** a line with their name and a mood word (`think`,
  `nervous`, `surprise`, `idle`…), then their lines underneath. Each line
  is one text box. A blank line ends that speaker.
- **Plain lines** with no speaker are narration.
- `get damp-card` gives the player that evidence.
- `> label -> room:…` (or `scene:…`, `testimony:…`) makes a choice button.
- `goto scene:somewhere` jumps without asking.
- Cork board lines: `pin who-am-i "who am I"`, `unpin who-am-i`,
  `string who-am-i damp-card` (red string between two pins),
  `unstring …`.
- `ending: win` at the top makes the scene a win. The scene named
  `game-over` is a loss.

### A character
```
---
title: Mrs. Puddle
kind: character
name: Mrs. Puddle
---
Lives downstairs. Knows everything. Says nothing.
```
The name has to match the name you use in scenes so the right portrait
shows up.

### A piece of evidence
```
---
title: Damp business card
kind: evidence
---
Blank both sides. Smells like tuna and secrets.
```
(Build's **New item from this…** makes these for you too.)

### A testimony
```
---
title: What I Saw on the Stoop
kind: testimony
speaker: Mrs. Puddle
mood: nervous
---
1. I never leave notes.
   press: scene:press-notes

2. Nobody slipped anything under any door.
   press: scene:press-door
   present: damp-card: scene:win
```
Each numbered line is a statement. `press:` is where pressing goes.
`present: evidence-slug: scene:…` is the right answer for that statement.
Anything else presented costs a penalty.

---

## 6. Pictures (art)

Drop pictures into your deck's `art/` folder with these names and sizes.
Draw at the size shown, or exactly double for crisp art. PNG, WebP or JPG.

| What | Size | File |
| --- | --- | --- |
| Case cover (title screen) | 480×270 | `art/cover.png` |
| Room background | 960×540 | `art/rooms/<room-slug>.png` |
| Scene background (optional) | 960×540 | `art/scenes/<scene-slug>.png` |
| Character portrait | 300×400 | `art/chars/<character-slug>.png` |
| A mood portrait (optional) | 300×400 | `art/chars/<character-slug>.<mood>.png` |
| Evidence icon | 160×160 | `art/evidence/<evidence-slug>.png` |
| Profile icon (optional) | 160×160 | `art/profiles/<character-slug>.png` |

Objects you drop in Build land in `art/objects/`. Backgrounds you upload
land in `art/rooms/bg-….png`.

To see new art: press **← title** and open the case again. No restart
needed. The **art list** link on the title screen shows every picture
your case wants and which ones are still missing.

---

## 7. From blank to finished case: the whole path

1. **CASE FILES → ＋ START A NEW CASE**, name it, **Create**. You're in
   Build in *First room*.
2. **Give the room a picture:** **Background…** → **Upload PNG…** (or save
   a 960×540 picture as `art/rooms/first-room.png`).
3. **Make it clickable:** drag boxes over things, or drop PNG cutouts on
   it. Click each one and choose what it does (look, go, take, scene…).
4. **More rooms:** room picker → **＋ New room…**, or on a spot pick
   **Go to room → ＋ New room here…**. Each new room gets a Back spot.
5. **Items:** on an object, choose **Take item → ＋ New item from this…**.
   Lock a door with **needs** that item.
6. **Talking:** write a scene card (section 5), then point a spot at it
   with **Start scene**.
7. **The ending:** have a choice or testimony go to `scene:win`. Edit
   `scenes/win.rosedoc/file.md` to say what you want.
8. **Write the synopsis** in your case card's `file.md` (below its top
   section). It shows on the title screen.
9. **Test as you go** with **▶ Play from here**.
10. **Play it for real:** **← title** → **OPEN THE CASE**. **Continue**
    picks up a saved game.

---

## 8. Where everything is

- Investigate Studio: the `investigate-studio` folder you downloaded or cloned.
- This guide: `INVESTIGATE_STUDIO_GUIDE.md` in that folder.
- Your cases: `prod/decks/<case-name>/` inside that folder.
- The case list: `store/decks.yaml` inside that folder.
- If you ever need to run it by hand:
  `cd prod/kd1_sys && python server.py` (or `python3 server.py`),
  then open http://127.0.0.1:43142/
