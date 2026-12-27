/* SMH story-deck markup parser. Browser + Node. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SMHParser = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const KIND_RE = /^(case|room|scene|character|evidence|testimony)$/i;
  const TARGET_RE = /^(scene|room|testimony|say|get):(.+)$/i;
  // click builder: `hotspot` (a zone over the art), `object` (a PNG sprite) or `cork` (a live
  // pin board), same box + target. Only a cork may leave the `-> target` off.
  const SPOT_RE = /^(hotspot|object|cork)\s+(\S.*?)\s*(?:\((-?\d+)\s*,\s*(-?\d+)\s+(\d+)x(\d+)\))?\s*(?:->\s*(.+))?$/i;
  // indented `key: value` lines right under a hotspot/object line
  const SPOT_SUB_RE = /^[ \t]+([a-z][a-z0-9_-]*)\s*:[ \t]?(.*)$/i;
  const SPOT_KEYS = ["image", "z", "look", "needs", "locked", "unlocked", "consume", "solved", "id", "shows", "board"];
  // lock & item puzzle: needs (item slug), locked (line without it), unlocked (line the first time it
  // opens), consume (yes: the key is used up), solved (yes: using it marks the puzzle solved)
  const YES_RE = /^(yes|y|true|on|1)$/i;
  // a zone skewed to 4 corners: "quad: x,y x,y x,y x,y" (TL TR BR BL, stage pixels). The head
  // line keeps the quad's bounding box, so readers without quads still get a box.
  const QUAD_RE = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/;
  // cork board pins (scene lines, or indented under a spot). Lowercase keywords only, so prose
  // that happens to start with "Pin" or "String" stays prose.
  const PIN_RE = /^pin\s*:?\s+([A-Za-z0-9][\w-]*)(?:\s+"([^"]*)")?(?:\s*->\s*(.*))?$/;
  const UNPIN_RE = /^unpin\s*:?\s+([A-Za-z0-9][\w-]*)$/;
  const STRING_RE = /^(string|unstring)\s*:?\s+([A-Za-z0-9][\w-]*)\s+([A-Za-z0-9][\w-]*)$/;
  const EFFECT_KEYS = ["pin", "unpin", "string", "unstring"];
  const CHOICE_RE = /^>\s*(.*?)\s*->\s*(.+)$/;
  const GET_RE = /^get\s+:?\s*([A-Za-z0-9][\w/-]*)$/i;
  const GOTO_RE = /^goto\s+(.+)$/i;
  // a scene line that is only `end` (or `return`) ends the scene and goes back to the room
  const END_RE = /^(end|return)$/i;
  const STMT_RE = /^(\d+)[.)]\s+(.+)$/;
  const PRESS_RE = /^press:\s*(.+)$/i;
  const PRESENT_RE = /^present:\s*([^:]+):\s*(.+)$/i;
  const SPEAKER_RE = /^(.+?)\s+([a-z][a-z0-9_-]*)$/;

  /** `hotspot`/`object` line with a target, or a `cork` line (target optional). */
  function spotLine(t) {
    const m = String(t || "").match(SPOT_RE);
    if (!m) return null;
    if (m[7] == null && m[1].toLowerCase() !== "cork") return null;
    return m;
  }

  function isSpotLine(t) {
    return !!spotLine(t);
  }

  /** A pin/unpin/string/unstring line -> an effect, else null. */
  function parseEffect(line) {
    const t = String(line || "").trim();
    let m = t.match(PIN_RE);
    if (m) {
      const label = m[2] != null && m[2].trim() ? m[2].trim() : m[1].replace(/[-_]+/g, " ");
      return { type: "pin", id: m[1].toLowerCase(), label, look: (m[3] || "").trim() };
    }
    m = t.match(UNPIN_RE);
    if (m) return { type: "unpin", id: m[1].toLowerCase() };
    m = t.match(STRING_RE);
    if (m) return { type: m[1], a: m[2].toLowerCase(), b: m[3].toLowerCase() };
    return null;
  }

  function stripBom(text) {
    return String(text || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  }

  function unquote(raw) {
    const s = String(raw || "").trim();
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      try { return JSON.parse(s.startsWith("'") ? '"' + s.slice(1, -1).replace(/"/g, '\\"') + '"' : s); }
      catch { return s.slice(1, -1); }
    }
    return s;
  }

  function parseFrontmatter(text) {
    const src = stripBom(text);
    if (!src.startsWith("---\n")) return { header: {}, body: src };
    const end = src.indexOf("\n---\n", 4);
    if (end < 0) return { header: {}, body: src };
    const rawHead = src.slice(4, end);
    let body = src.slice(end + 5);
    if (body.startsWith("\n")) body = body.slice(1);
    const header = {};
    for (const line of rawHead.split("\n")) {
      if (!line || line[0] === " " || line[0] === "\t" || line[0] === "#" || line[0] === "-") continue;
      const i = line.indexOf(":");
      if (i < 0) continue;
      header[line.slice(0, i).trim()] = unquote(line.slice(i + 1));
    }
    return { header, body };
  }

  function parseTarget(raw) {
    const s = String(raw || "").trim();
    if (!s) return null;
    const say = s.match(/^say:\s*(.+)$/i);
    if (say) return { type: "say", text: say[1].trim() };
    const get = s.match(/^get\s*:?\s*([A-Za-z0-9][\w/-]*)$/i);
    if (get) return { type: "get", slug: get[1] };
    const take = s.match(/^take\s*:?\s*([A-Za-z0-9][\w/-]*)$/i);
    if (take) return { type: "take", slug: take[1] };
    const named = s.match(/^(scene|room|testimony)\s*:\s*([A-Za-z0-9][\w/-]*)$/i);
    if (named) return { type: named[1].toLowerCase(), slug: named[2] };
    // `end` (also `return`): leave the scene, back to the room or testimony it was opened from
    if (END_RE.test(s)) return { type: "end" };
    return { type: "unknown", raw: s };
  }

  /** "x,y x,y x,y x,y" -> [[x,y]x4] in whole pixels, else null. */
  function parseQuad(text) {
    const m = String(text || "").trim().match(QUAD_RE);
    if (!m) return null;
    const n = m.slice(1, 9).map((v) => Math.round(Number(v)));
    return [[n[0], n[1]], [n[2], n[3]], [n[4], n[5]], [n[6], n[7]]];
  }

  function validQuad(q) {
    return Array.isArray(q) && q.length === 4 && q.every((p) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])));
  }

  function formatQuad(q) {
    return validQuad(q) ? q.map((p) => Math.round(Number(p[0])) + "," + Math.round(Number(p[1]))).join(" ") : "";
  }

  function slugOf(name) {
    return String(name || "").replace(/\.rosedoc$/i, "").trim();
  }

  function spotId(name) {
    return String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "spot";
  }

  /**
   * Room body -> hotspots. Each spot:
   * { kind: "zone"|"object", name, id, target, [x, y, w, h], look, image, z, needs, locked, extra }
   * Old decks (`hotspot Name (x,y wxh) -> target`, one line each) read the same as before.
   */
  function parseRoom(body) {
    const hotspots = [];
    let last = null;
    for (const line of stripBom(body).split("\n")) {
      const t = line.trim();
      if (last && t && !t.startsWith("#") && !isSpotLine(t)) {
        const sub = line.match(SPOT_SUB_RE);
        if (sub) {
          const key = sub[1].toLowerCase();
          const val = sub[2].trim();
          if (key === "z") last.z = Number.isFinite(Number(val)) && val !== "" ? Number(val) : null;
          else if (key === "id") { last.id = spotId(val); last.idSet = true; }
          else if (key === "quad" && last.kind === "zone" && parseQuad(val)) last.quad = parseQuad(val);
          else if (SPOT_KEYS.indexOf(key) >= 0) last[key] = val;
          else last.extra.push([sub[1], val]);
          continue;
        }
      }
      if (!t || t.startsWith("#")) { if (!t) last = null; continue; }
      const m = spotLine(t);
      if (!m) { last = null; continue; }
      const target = m[7] == null ? null : parseTarget(m[7]);
      const word = m[1].toLowerCase();
      const spot = {
        kind: word === "object" ? "object" : word === "cork" ? "cork" : "zone",
        name: m[2].trim(),
        id: spotId(m[2]),
        target,
        look: "",
        image: "",
        z: null,
        needs: "",
        locked: "",
        unlocked: "",
        consume: "",
        solved: "",
        shows: "",
        board: "",
        extra: [],
      };
      if (m[3] != null) {
        spot.x = Number(m[3]);
        spot.y = Number(m[4]);
        spot.w = Number(m[5]);
        spot.h = Number(m[6]);
      }
      hotspots.push(spot);
      last = spot;
    }
    return { hotspots };
  }

  /** "yes"/"true"/"on"/"1" (or a real true) -> true. */
  function isYes(v) {
    return v === true || YES_RE.test(String(v == null ? "" : v).trim());
  }

  function oneLine(text) {
    return String(text == null ? "" : text).replace(/[\r\n]+/g, " ").trim();
  }

  function cleanSpotName(name) {
    const s = oneLine(name).replace(/->/g, " ").replace(/[()]/g, "").replace(/\s+/g, " ").trim();
    return s || "Spot";
  }

  function targetText(t) {
    if (!t) return "say: …";
    if (t.type === "say") return "say: " + (oneLine(t.text) || "…");
    if (t.type === "get" || t.type === "take") return t.type + " " + t.slug;
    if (t.type === "unknown") return oneLine(t.raw) || "say: …";
    return t.type + ":" + t.slug;
  }

  /** One spot -> its markup lines (head line plus indented extras). */
  function formatSpot(spot) {
    const kind = spot.kind === "object" ? "object" : spot.kind === "cork" ? "cork" : "hotspot";
    let head = kind + " " + cleanSpotName(spot.name);
    const quad = kind === "hotspot" && validQuad(spot.quad) ? spot.quad : null;
    if (quad) {
      // the head box is always the quad's bounds
      const xs = quad.map((p) => Math.round(Number(p[0])));
      const ys = quad.map((p) => Math.round(Number(p[1])));
      spot = Object.assign({}, spot, { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) });
    }
    if (spot.x != null && Number.isFinite(Number(spot.x))) {
      const r = (n) => Math.round(Number(n) || 0);
      head += " (" + r(spot.x) + "," + r(spot.y) + " " + Math.max(1, r(spot.w)) + "x" + Math.max(1, r(spot.h)) + ")";
    }
    if (spot.kind !== "cork" || spot.target) head += " -> " + targetText(spot.target);
    const sub = [];
    if (quad) sub.push("quad: " + formatQuad(quad));
    if (spot.kind === "object" && spot.image) sub.push("image: " + oneLine(spot.image));
    if (spot.kind === "cork" && spot.shows) sub.push("shows: " + oneLine(spot.shows));
    if (spot.kind === "cork" && spot.board) sub.push("board: " + oneLine(spot.board));
    if (spot.z != null && spot.z !== "" && Number.isFinite(Number(spot.z))) sub.push("z: " + Math.round(Number(spot.z)));
    const look = oneLine(spot.look);
    if (look && !(spot.target && spot.target.type === "say" && oneLine(spot.target.text) === look)) sub.push("look: " + look);
    if (spot.needs) sub.push("needs: " + oneLine(spot.needs));
    if (spot.needs && spot.locked) sub.push("locked: " + oneLine(spot.locked));
    if (spot.needs && oneLine(spot.unlocked)) sub.push("unlocked: " + oneLine(spot.unlocked));
    if (spot.needs && isYes(spot.consume)) sub.push("consume: yes");
    if (isYes(spot.solved)) sub.push("solved: yes");
    (spot.extra || []).forEach(([k, v]) => sub.push(k + ": " + oneLine(v)));
    if (spot.idSet && spot.id) sub.push("id: " + spot.id);
    return [head].concat(sub.map((x) => "  " + x)).join("\n");
  }

  /**
   * Give a zone (or a boxless office prop) a picture: same name, box, look, action,
   * lock and id, now an `object` on top. box is used when the spot has none yet.
   */
  function toObject(spot, image, z, box) {
    const out = Object.assign({}, spot, { kind: "object", image: oneLine(image) });
    delete out.quad; // a picture fills its box
    if (out.x == null && box) Object.assign(out, { x: box.x, y: box.y, w: box.w, h: box.h });
    delete out.auto;
    if (z != null && Number.isFinite(Number(z))) out.z = Math.round(Number(z));
    return out;
  }

  /** Take an object's picture away: back to an invisible zone, everything else kept. */
  function toZone(spot) {
    const out = Object.assign({}, spot, { kind: "zone", image: "", z: null });
    return out;
  }

  /** A zone (or office prop) as a live cork board: same name, box, action, look and id. */
  function toCork(spot, box) {
    const out = Object.assign({}, spot, { kind: "cork", image: "", z: spot.z });
    delete out.quad; // pins lay out in a box
    if (out.x == null && box) Object.assign(out, { x: box.x, y: box.y, w: box.w, h: box.h });
    delete out.auto;
    return out;
  }

  /**
   * Rewrite a room body with new spots. Prose, comments and anything else that is
   * not a hotspot/object line (or its indented extras) is kept, in order, above the spots.
   */
  function serializeRoom(body, spots) {
    const keep = [];
    let inSpot = false;
    for (const raw of stripBom(body).split("\n")) {
      const t = raw.trim();
      if (isSpotLine(t)) { inSpot = true; continue; }
      if (inSpot && t && !t.startsWith("#") && SPOT_SUB_RE.test(raw)) continue;
      inSpot = false;
      if (!t && (!keep.length || !keep[keep.length - 1].trim())) continue;
      keep.push(raw.replace(/\s+$/, ""));
    }
    while (keep.length && !keep[keep.length - 1].trim()) keep.pop();
    const lines = (spots || []).map(formatSpot);
    let out = keep.length ? keep.join("\n") + "\n" : "";
    if (lines.length) out += (out ? "\n" : "") + lines.join("\n") + "\n";
    return out;
  }

  function isCommand(line) {
    return CHOICE_RE.test(line) || GET_RE.test(line) || GOTO_RE.test(line) || END_RE.test(line) || isSpotLine(line) || !!parseEffect(line);
  }

  function parseScene(body) {
    const beats = [];
    const lines = stripBom(body).split("\n");
    let speaker = null;
    let mood = "idle";
    let i = 0;
    while (i < lines.length) {
      const raw = lines[i];
      const line = raw.trim();
      i += 1;
      if (!line) {
        speaker = null;
        continue;
      }
      if (line.startsWith("#")) continue;
      const choice = line.match(CHOICE_RE);
      if (choice) {
        const items = [{ label: choice[1].trim(), target: parseTarget(choice[2]) }];
        while (i < lines.length) {
          const peek = lines[i].trim();
          if (!peek) { i += 1; continue; }
          const more = peek.match(CHOICE_RE);
          if (!more) break;
          items.push({ label: more[1].trim(), target: parseTarget(more[2]) });
          i += 1;
        }
        beats.push({ type: "choices", items });
        continue;
      }
      const get = line.match(GET_RE);
      if (get) {
        beats.push({ type: "get", slug: get[1] });
        continue;
      }
      const fx = parseEffect(line);
      if (fx) {
        beats.push(fx);
        continue;
      }
      const go = line.match(GOTO_RE);
      if (go) {
        beats.push({ type: "goto", target: parseTarget(go[1]) });
        continue;
      }
      if (END_RE.test(line)) {
        beats.push({ type: "end" });
        continue;
      }
      const sp = line.match(SPEAKER_RE);
      if (sp && !isCommand(line) && i < lines.length) {
        const maybeDialogue = lines[i];
        if (maybeDialogue != null && maybeDialogue.trim() && !isCommand(maybeDialogue.trim()) && !maybeDialogue.trim().startsWith("#")) {
          speaker = sp[1].trim();
          mood = sp[2];
          continue;
        }
      }
      beats.push({ type: "line", speaker: speaker || "", mood: mood || "idle", text: line });
    }
    return { beats };
  }

  function parseTestimony(body) {
    const statements = [];
    let current = null;
    for (const raw of stripBom(body).split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const stmt = line.match(STMT_RE);
      if (stmt) {
        current = { n: Number(stmt[1]), text: stmt[2].trim(), press: null, present: {} };
        statements.push(current);
        continue;
      }
      if (!current) continue;
      const press = line.match(PRESS_RE);
      if (press) {
        current.press = parseTarget(press[1]);
        continue;
      }
      const present = line.match(PRESENT_RE);
      if (present) {
        const slug = present[1].trim();
        current.present[slug] = parseTarget(present[2]);
      }
    }
    return { statements };
  }

  function parsePackage(text, meta) {
    const extra = meta || {};
    const { header, body } = parseFrontmatter(text);
    const kind = String(header.kind || extra.kind || "").trim().toLowerCase();
    const slug = slugOf(extra.slug || header.slug || header.id || "");
    const title = header.title || extra.title || slug || "Untitled";
    const pack = {
      slug,
      rel: extra.rel || "",
      kind,
      title,
      header,
      body,
      files: extra.files || [],
    };
    if (kind === "room") Object.assign(pack, parseRoom(body), { background: header.background || "" });
    else if (kind === "scene") Object.assign(pack, parseScene(body), { ending: (header.ending || "").toLowerCase() });
    else if (kind === "testimony") Object.assign(pack, parseTestimony(body), {
      speaker: header.speaker || header.name || title,
      mood: header.mood || "idle",
    });
    else if (kind === "case") {
      pack.start = header.start || "";
      pack.penalties = Math.max(1, parseInt(header.penalties || "5", 10) || 5);
      pack.gameover = header.gameover || "scene:game-over";
    } else if (kind === "character") {
      pack.name = header.name || title;
      pack.short = header.short || "";
    } else if (kind === "evidence") {
      pack.image = header.image || "";
      pack.description = body.trim();
    }
    if (!KIND_RE.test(kind)) pack.unknownKind = true;
    return pack;
  }

  function indexDeck(packages) {
    const bySlug = {};
    const byKind = { case: [], room: [], scene: [], character: [], evidence: [], testimony: [] };
    for (const raw of packages) {
      const pack = raw.beats || raw.hotspots || raw.statements || raw.kind ? raw : parsePackage(raw.text || raw.body || "", raw);
      if (!pack.slug) continue;
      bySlug[pack.slug] = pack;
      if (byKind[pack.kind]) byKind[pack.kind].push(pack);
    }
    const caseCard = byKind.case[0] || null;
    return { packages, bySlug, byKind, caseCard };
  }

  return {
    parseFrontmatter,
    parseTarget,
    parseRoom,
    serializeRoom,
    toObject,
    toZone,
    toCork,
    isSpotLine,
    parseEffect,
    EFFECT_KEYS,
    formatSpot,
    isYes,
    parseQuad,
    formatQuad,
    targetText,
    cleanSpotName,
    spotId,
    parseScene,
    parseTestimony,
    parsePackage,
    indexDeck,
    slugOf,
  };
});
