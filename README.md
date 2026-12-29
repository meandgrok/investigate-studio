<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/banner/cluestudio-banner-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/banner/cluestudio-banner-light.png">
  <img alt="clueSTUDIO: A studio for point-and-click mysteries and courtroom testimony." src="docs/banner/cluestudio-banner-light.png" width="100%">
</picture>

# Investigate Studio · smh.kd1

**Early alpha — runs.**

The point-and-click game engine. Maker: SMH · Something Mattered Here. Shared as part of [me & grok](https://github.com/meandgrok).

Investigate Studio is a small local studio for making and playing
point-and-click detective games. A game is called a **case**. Each case is a
folder (a "deck") of rosedoc cards, the same `something.rosedoc` packages
DATBOX makes and opens: the case card, rooms, scenes, characters, evidence,
and testimony. Rooms are point-and-click places; scenes and testimony are the
talking parts, in the style of Phoenix Wright cross-examinations.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/cluestudio-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/cluestudio-light.png">
  <img alt="clueSTUDIO showing The Missing Meow, with a cat sleeping beside a red door in the detective office." src="docs/screenshots/cluestudio-light.png" width="100%">
</picture>

## What works today

- **CASE FILES** title screen listing the cases in `store/decks.yaml`.
- **Start a new case**: asks for a name in the app, makes the case folder
  with a case card, a first room and the two ending scenes, and lists it.
- **Playing a case**: click rooms, look at things, pick up items, unlock
  things that need an item, read scenes, and press or present evidence during
  testimony. Save and Continue keep play state in the browser.
- **Build mode** (✎ Build, Ctrl+B) on any room: upload a background, drag
  clickable boxes (including four-corner shapes), drop PNG cutouts, choose
  what each spot does, add rooms, items, locks, and cork-board pins.
- **Art slots**: every room, character, piece of evidence and the cover has a
  sized placeholder until you add a picture. The **art list** page
  (`/art-list`) shows which pictures a case still needs.
- A sample case, **The Missing Meow**, is included so there is something to
  open and take apart.

## Still early alpha

- Rough edges are expected. Layout and controls have had a first design pass
  but are not finished.
- Scenes, characters and testimony are written as text in the card files;
  Build mode edits rooms, not the dialogue cards.
- Pictures are placeholders until you draw and add your own.
- There is no export or packaging step for a finished case yet.
- The studio has its own fixed light and dark look. Inside the ROM desk it
  can tint its top title bar from the desk skin; on its own it follows your
  system light/dark setting.

## Quick start

Python 3.9 or newer. The server uses only the Python standard library.

From the repository root:

```
python run-standalone.py
```

This starts the server and opens [http://127.0.0.1:43142/](http://127.0.0.1:43142/)
in your browser. Use `python run-standalone.py --no-open` to start it without
opening a browser, and press Ctrl+C to stop it. On Windows, `run.bat` does the
same thing.

You can also start the server directly:

```
python prod/kd1_sys/server.py
```

then open [http://127.0.0.1:43142/](http://127.0.0.1:43142/) yourself.

The window is designed at 960×720 and scales to fit. Health check:
[http://127.0.0.1:43142/api/health](http://127.0.0.1:43142/api/health).
Set `KD1_PORT` to use a port other than 43142. The server listens on
`127.0.0.1` only.

## Where your cases live

| Path | What it is |
|---|---|
| `prod/decks/<case-name>/` | one case: its cards and `art/` folder |
| `store/decks.yaml` | the list of cases on the CASE FILES screen |

Only Build mode and **Start a new case** write files. Playing never writes
back into a case. Everything stays inside this folder; nothing is created
outside it.

## Make a case

Read [`INVESTIGATE_STUDIO_GUIDE.md`](INVESTIGATE_STUDIO_GUIDE.md), the
plain-language guide. The full markup reference is
[`prod/MARKUP.md`](prod/MARKUP.md).

## Tests

```
node --test prod/kd1_sys/tests/
node prod/kd1_sys/tests/playthrough.mjs
python -m unittest discover -s prod/kd1_sys/tests -p "test_*.py"
```

The browser end-to-end check, `prod/kd1_sys/tests/e2e_studio_pass2.py`, also
needs Playwright and Chromium. The tests work on scratch copies only.

## Running inside a ROM desk

Inside the Pocket ROM desk this studio came from, it opens as a desk-sized
window through the desk's window host. `prod/run-in-deck-host.py` is kept for
that setup; the desk host is not part of this repository. On its own, use
`run-standalone.py` as above.

## Layout

| Path | What it is |
|---|---|
| `run-standalone.py` | starts the server and opens it in the browser |
| `run.bat` | Windows launcher that calls `run-standalone.py` |
| `rom.manifest` | window and port description for the ROM desk host |
| `header.png` | README header banner |
| `prod/kd1_sys/server.py` | loopback HTTP server and build API |
| `prod/kd1_sys/index.html`, `app.js`, `engine.js`, `parser.js`, `shape.js` | the player |
| `prod/kd1_sys/builder.js`, `builder.css`, `studio.css` | Build mode |
| `prod/kd1_sys/art.js`, `art-list.*` | art slots and the art list |
| `prod/kd1_sys/fonts/` | bundled fonts and their licences |
| `prod/kd1_sys/tests/` | tests and frozen sample fixtures |
| `prod/decks/missing-meow/` | the sample case |
| `store/decks.yaml` | the case list |
