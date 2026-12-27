/* SMH story-deck play engine. Browser + Node. Play state is in memory only. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./parser.js"));
  } else {
    root.SMHEngine = factory(root.SMHParser);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (parser) {
  "use strict";

  function targetKey(t) {
    if (!t) return "";
    if (t.type === "say") return "say";
    if (t.slug) return t.type + ":" + t.slug;
    return t.type || "";
  }

  function parseStart(raw) {
    return parser.parseTarget(raw || "") || null;
  }

  function cloneTarget(t) {
    return t ? Object.assign({}, t) : null;
  }

  function createGame(deck) {
    const indexed = deck.bySlug ? deck : parser.indexDeck(deck.packages || deck);
    const caseCard = indexed.caseCard;
    if (!caseCard) throw new Error("deck has no case card");

    const state = {
      deckId: caseCard.slug,
      title: caseCard.title,
      location: null,
      sceneSlug: "",
      roomSlug: "",
      testimonySlug: "",
      statementIndex: 0,
      beats: [],
      beatIndex: 0,
      line: null,
      choices: [],
      say: null,
      collected: [],
      taken: [],
      // lock & item puzzles: spots opened with their item (room/spot keys) and spots marked solved
      unlocked: [],
      solved: [],
      // cork board: loops are facts a scene (or spot) pinned; strings link two pin ids
      pins: [],
      strings: [],
      penaltiesMax: caseCard.penalties || 5,
      penaltiesLeft: caseCard.penalties || 5,
      ended: null,
      notice: "",
      presenting: false,
      // where the running scene goes back to when it ends: the room (or testimony) it was opened from
      cameFrom: null,
    };

    function pack(slug) {
      return indexed.bySlug[slug] || null;
    }

    function characterFor(name) {
      if (!name) return null;
      const want = name.trim().toLowerCase();
      return indexed.byKind.character.find((c) => {
        const n = String(c.name || c.title || "").toLowerCase();
        return n === want || String(c.slug).toLowerCase() === want;
      }) || null;
    }

    function evidenceFor(slug) {
      return indexed.byKind.evidence.find((e) => e.slug === slug) || null;
    }

    function currentBeat() {
      return state.beats[state.beatIndex] || null;
    }

    const EFFECTS = { get: 1, pin: 1, unpin: 1, string: 1, unstring: 1 };
    function applyEffect(fx) {
      if (!fx) return;
      if (fx.type === "get") { collect(fx.slug); return; }
      if (fx.type === "pin") {
        const old = state.pins.find((p) => p.id === fx.id);
        if (old) { old.label = fx.label; if (fx.look) old.look = fx.look; return; }
        state.pins.push({ id: fx.id, label: fx.label, look: fx.look || "" });
        return;
      }
      if (fx.type === "unpin") {
        state.pins = state.pins.filter((p) => p.id !== fx.id);
        state.strings = state.strings.filter(([a, b]) => a !== fx.id && b !== fx.id);
        return;
      }
      const same = ([a, b]) => (a === fx.a && b === fx.b) || (a === fx.b && b === fx.a);
      if (fx.type === "string") { if (fx.a !== fx.b && !state.strings.some(same)) state.strings.push([fx.a, fx.b]); return; }
      if (fx.type === "unstring") state.strings = state.strings.filter((x) => !same(x));
    }
    function applyGetsFrom(i) {
      let n = i;
      while (n < state.beats.length && EFFECTS[state.beats[n].type]) {
        applyEffect(state.beats[n]);
        n += 1;
      }
      return n;
    }
    /** pin/string lines written under a spot run when it is used (not while it is locked). */
    function spotEffects(spot) {
      (spot.extra || []).forEach(([k, v]) => {
        const key = String(k).toLowerCase();
        if (parser.EFFECT_KEYS.indexOf(key) >= 0) applyEffect(parser.parseEffect(key + " " + v));
      });
    }
    function evidenceIds() {
      return state.collected.slice();
    }
    /** What a cork board shows right now: [{ id, kind: "loop"|"evidence", label, look }] */
    function boardPins(shows) {
      const want = String(shows || "all").toLowerCase();
      const out = [];
      if (want !== "evidence") state.pins.forEach((p) => out.push({ id: p.id, kind: "loop", label: p.label, look: p.look }));
      if (want !== "loops") evidenceIds().forEach((slug) => {
        const ev = evidenceFor(slug);
        out.push({ id: slug, kind: "evidence", label: ev ? ev.title : slug, look: "" });
      });
      return out;
    }
    /** Click a loop pin: its look line (or its label) shows in the text box. */
    function readPin(id) {
      const p = state.pins.find((x) => x.id === id);
      if (!p) return snapshot();
      state.notice = "";
      state.say = p.look || p.label;
      return snapshot();
    }

    /** Leave the scene: back to the room (or testimony) it was opened from, else the current / start room. */
    function leaveScene() {
      const back = state.cameFrom;
      state.cameFrom = null;
      if (back && back.type === "testimony" && pack(back.slug) && pack(back.slug).kind === "testimony") {
        enterTestimony(back.slug);
        return;
      }
      const rooms = [back && back.type === "room" ? back.slug : "", state.roomSlug];
      for (const slug of rooms) {
        if (slug && pack(slug) && pack(slug).kind === "room") { enterRoom(slug); return; }
      }
      const dest = parseStart(caseCard.start);
      if (dest && dest.type === "room" && pack(dest.slug)) { enterRoom(dest.slug); return; }
      const room = indexed.byKind.room[0];
      if (room) enterRoom(room.slug);
    }

    function inScene() {
      return !!(state.location && state.location.type === "scene");
    }

    function showBeatAt(i) {
      const n = applyGetsFrom(i);
      state.beatIndex = n;
      state.choices = [];
      const beat = state.beats[n];
      if (!beat) {
        // ran past the last beat with no goto / choice: the scene is over, back to the room
        if (inScene() && state.ended !== "lose") { leaveScene(); return; }
        state.line = null;
        return;
      }
      if (beat.type === "end") {
        if (state.ended !== "lose") { leaveScene(); return; }
        state.beatIndex = n + 1;
        showBeatAt(state.beatIndex);
        return;
      }
      if (beat.type === "line") {
        state.line = { speaker: beat.speaker, mood: beat.mood, text: beat.text };
        return;
      }
      if (beat.type === "choices") {
        state.line = state.line || null;
        state.choices = beat.items.slice();
        return;
      }
      if (beat.type === "goto") {
        jump(beat.target);
        return;
      }
      state.beatIndex = n + 1;
      showBeatAt(state.beatIndex);
    }

    function enterScene(slug) {
      const scene = pack(slug);
      if (!scene || scene.kind !== "scene") throw new Error("no scene:" + slug);
      const from = state.location;
      if (from && (from.type === "room" || from.type === "testimony")) state.cameFrom = { type: from.type, slug: from.slug };
      else if (!from || from.type !== "scene") state.cameFrom = null;
      state.location = { type: "scene", slug };
      state.sceneSlug = slug;
      state.say = null;
      state.notice = "";
      state.presenting = false;
      state.beats = scene.beats || [];
      state.beatIndex = 0;
      state.line = null;
      state.choices = [];
      if ((scene.ending || "") === "win" || slug === "win") state.ended = "win";
      if ((scene.ending || "") === "lose" || slug === "game-over") state.ended = state.ended || "lose";
      showBeatAt(0);
    }

    function enterRoom(slug) {
      const room = pack(slug);
      if (!room || room.kind !== "room") throw new Error("no room:" + slug);
      state.location = { type: "room", slug };
      state.roomSlug = slug;
      state.sceneSlug = "";
      state.testimonySlug = "";
      state.beats = [];
      state.beatIndex = 0;
      state.line = null;
      state.choices = [];
      state.say = null;
      state.notice = "";
      state.presenting = false;
    }

    function enterTestimony(slug) {
      const tes = pack(slug);
      if (!tes || tes.kind !== "testimony") throw new Error("no testimony:" + slug);
      state.location = { type: "testimony", slug };
      state.testimonySlug = slug;
      state.sceneSlug = "";
      state.statementIndex = Math.min(state.statementIndex, Math.max(0, (tes.statements || []).length - 1));
      state.beats = [];
      state.beatIndex = 0;
      state.choices = [];
      state.say = null;
      state.notice = "";
      state.presenting = false;
      const stmt = (tes.statements || [])[state.statementIndex];
      state.line = {
        speaker: tes.speaker,
        mood: tes.mood || "idle",
        text: stmt ? stmt.text : tes.title,
      };
    }

    function jump(target) {
      if (!target) return false;
      if (state.ended === "lose" && (target.type === "room" || target.type === "scene" || target.type === "testimony")) {
        state.ended = null;
        state.penaltiesLeft = state.penaltiesMax;
        state.statementIndex = 0;
        state.notice = "";
      }
      if (target.type === "scene") { enterScene(target.slug); return true; }
      if (target.type === "room") { enterRoom(target.slug); return true; }
      if (target.type === "testimony") { enterTestimony(target.slug); return true; }
      if (target.type === "say") {
        state.say = target.text;
        return true;
      }
      if (target.type === "get" || target.type === "take") {
        collect(target.slug);
        return true;
      }
      if (target.type === "end") {
        if (inScene()) leaveScene();
        return true;
      }
      return false;
    }

    function collect(slug) {
      if (!slug) return false;
      if (state.collected.includes(slug)) {
        state.notice = "Already in your Evidence.";
        return false;
      }
      state.collected.push(slug);
      const ev = evidenceFor(slug);
      state.notice = "Added to your Evidence: " + (ev ? ev.title : slug);
      return true;
    }

    function start() {
      state.collected = [];
      state.taken = [];
      state.unlocked = [];
      state.solved = [];
      state.pins = [];
      state.strings = [];
      state.penaltiesLeft = state.penaltiesMax;
      state.ended = null;
      state.statementIndex = 0;
      state.notice = "";
      state.location = null;
      state.cameFrom = null;
      state.roomSlug = "";
      const dest = parseStart(caseCard.start);
      if (!dest || !jump(dest)) {
        const room = indexed.byKind.room[0];
        if (room) enterRoom(room.slug);
        else throw new Error("case has no start");
      }
      return snapshot();
    }

    function advance() {
      if (state.ended === "lose") return snapshot();
      if (state.say) {
        state.say = null;
        return snapshot();
      }
      if (state.location && state.location.type === "room") return snapshot();
      if (state.location && state.location.type === "testimony") return snapshot();
      if (state.choices.length) return snapshot();
      const beat = currentBeat();
      if (!beat) {
        if (inScene() && state.ended !== "lose") leaveScene();
        return snapshot();
      }
      if (beat.type === "line") {
        const next = applyGetsFrom(state.beatIndex + 1);
        state.beatIndex = next;
        const upcoming = state.beats[next];
        if (!upcoming) {
          // last line, nothing after it: the next click leaves the scene, back to the room
          state.choices = [];
          if (state.ended !== "lose") leaveScene();
          return snapshot();
        }
        if (upcoming.type === "choices") {
          state.choices = upcoming.items.slice();
          return snapshot();
        }
        if (upcoming.type === "goto") {
          jump(upcoming.target);
          return snapshot();
        }
        showBeatAt(next);
        return snapshot();
      }
      showBeatAt(state.beatIndex + 1);
      return snapshot();
    }

    function choose(index) {
      const item = state.choices[index];
      if (!item) return snapshot();
      state.choices = [];
      jump(item.target);
      return snapshot();
    }

    function takenKey(roomSlug, spot) {
      return roomSlug + "/" + (spot.id || String(spot.name || "").toLowerCase());
    }

    function isTaken(roomSlug, spot) {
      return state.taken.indexOf(takenKey(roomSlug, spot)) >= 0;
    }

    function roomSpots(slug) {
      const room = pack(slug);
      if (!room) return [];
      return (room.hotspots || []).filter((h) => !isTaken(slug, h));
    }

    function hotspotNamed(name) {
      if (!state.location || state.location.type !== "room") return null;
      const want = String(name || "").trim().toLowerCase();
      return roomSpots(state.location.slug).find((h) => h.name.toLowerCase() === want || h.id === want) || null;
    }

    function useHotspot(name) {
      const spot = hotspotNamed(name);
      if (!spot) return snapshot();
      const roomSlug = state.location.slug;
      const look = String(spot.look || "").trim();
      const key = takenKey(roomSlug, spot);
      state.notice = "";
      // lock & item puzzle: shut until you hold the item; once opened it stays open
      let opened = "";
      if (spot.needs && state.unlocked.indexOf(key) < 0) {
        if (state.collected.indexOf(spot.needs) < 0) {
          const need = evidenceFor(spot.needs);
          state.say = String(spot.locked || "").trim() ||
            ("It won't budge. Maybe with " + (need ? need.title : spot.needs) + ".");
          return snapshot();
        }
        state.unlocked.push(key);
        opened = String(spot.unlocked || "").trim() || "Unlocked.";
        if (parser.isYes(spot.consume)) {
          state.collected = state.collected.filter((s) => s !== spot.needs);
          const used = evidenceFor(spot.needs);
          opened += " (Used up: " + (used ? used.title : spot.needs) + ".)";
        }
      }
      const solvedNow = parser.isYes(spot.solved) && state.solved.indexOf(key) < 0;
      if (solvedNow) state.solved.push(key);
      const finish = () => {
        if (opened) {
          const t2 = spot.target || {};
          if (t2.type === "say") {
            const note = String(t2.text || "").trim();
            state.say = opened + (note && note !== "…" ? " " + note : "");
          } else if (t2.type === "scene" || t2.type === "testimony") {
            state.notice = opened + (state.notice ? " · " + state.notice : "");
          } else {
            state.say = opened;
          }
        }
        if (solvedNow) state.notice = (state.notice ? state.notice + " · " : "") + "Puzzle solved ✓";
        return snapshot();
      };
      spotEffects(spot);
      const t = spot.target;
      if (spot.kind === "cork" && !t) {
        const on = boardPins(spot.shows);
        state.say = look || (on.length ? "On the board: " + on.map((p) => p.label).join(" · ") + "." : "Nothing pinned yet.");
        return finish();
      }
      if (t && t.type === "take") {
        const got = collect(t.slug);
        if (state.taken.indexOf(key) < 0) state.taken.push(key);
        const ev = evidenceFor(t.slug);
        const picked = "Picked up: " + (ev ? ev.title : t.slug) + ".";
        if (opened) { opened += got ? " " + picked : ""; return finish(); }
        state.say = (look ? look + " " : "") + (got ? picked : "");
        if (!state.say.trim()) state.say = null;
        return finish();
      }
      if (t && t.type === "get" && (look || opened)) {
        jump(t);
        state.say = look;
        return finish();
      }
      jump(t);
      return finish();
    }

    function currentTestimony() {
      return state.testimonySlug ? pack(state.testimonySlug) : null;
    }

    function currentStatement() {
      const tes = currentTestimony();
      if (!tes) return null;
      return (tes.statements || [])[state.statementIndex] || null;
    }

    function selectStatement(index) {
      const tes = currentTestimony();
      if (!tes) return snapshot();
      const stmts = tes.statements || [];
      if (index < 0 || index >= stmts.length) return snapshot();
      state.statementIndex = index;
      state.notice = "";
      state.line = { speaker: tes.speaker, mood: tes.mood || "idle", text: stmts[index].text };
      return snapshot();
    }

    function press() {
      const stmt = currentStatement();
      if (!stmt || !stmt.press) {
        state.notice = "Nothing to press here.";
        return snapshot();
      }
      jump(stmt.press);
      return snapshot();
    }

    function hitPenalty() {
      state.penaltiesLeft = Math.max(0, state.penaltiesLeft - 1);
      if (state.penaltiesLeft <= 0) {
        state.ended = "lose";
        const over = parseStart(caseCard.gameover || "scene:game-over");
        if (over && pack(over.slug)) jump(over);
        else state.notice = "The case goes cold.";
        return;
      }
      state.notice = "That doesn't contradict this statement.";
    }

    function present(slug) {
      if (state.location && state.location.type !== "testimony") {
        state.notice = "Present during testimony.";
        return snapshot();
      }
      const stmt = currentStatement();
      if (!stmt) return snapshot();
      const dest = stmt.present[slug];
      if (dest) {
        state.notice = "";
        jump(dest);
        return snapshot();
      }
      hitPenalty();
      return snapshot();
    }

    function retry() {
      return start();
    }

    function snapshot() {
      return {
        deckId: state.deckId,
        title: state.title,
        location: state.location ? Object.assign({}, state.location) : null,
        sceneSlug: state.sceneSlug,
        roomSlug: state.roomSlug,
        testimonySlug: state.testimonySlug,
        statementIndex: state.statementIndex,
        line: state.line ? Object.assign({}, state.line) : null,
        choices: state.choices.map((c) => ({ label: c.label, target: cloneTarget(c.target) })),
        say: state.say,
        collected: state.collected.slice(),
        penaltiesMax: state.penaltiesMax,
        penaltiesLeft: state.penaltiesLeft,
        ended: state.ended,
        notice: state.notice,
        presenting: state.presenting,
        statements: (currentTestimony() && currentTestimony().statements) || [],
        hotspots: (state.location && state.location.type === "room" && pack(state.location.slug)
          ? roomSpots(state.location.slug)
          : []),
        taken: state.taken.slice(),
        unlocked: state.unlocked.slice(),
        solved: state.solved.slice(),
        pins: state.pins.map((p) => Object.assign({}, p)),
        strings: state.strings.map((x) => x.slice()),
      };
    }

    return {
      indexed,
      state,
      start,
      advance,
      choose,
      useHotspot,
      roomSpots,
      isTaken,
      selectStatement,
      press,
      present,
      collect,
      applyEffect,
      boardPins,
      readPin,
      retry,
      jump,
      snapshot,
      pack,
      characterFor,
      evidenceFor,
    };
  }

  return { createGame, targetKey };
});
