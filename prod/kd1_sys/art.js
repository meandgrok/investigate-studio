/* SMH Investigate Studio art slots. Browser + Node.
   Every place art belongs has a fixed slot size and a file the reader looks for
   inside the deck folder. Missing art shows a labeled placeholder instead. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SMHArt = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const EXTS = ["png", "webp", "jpg", "jpeg"];
  const EXT_RE = /\.(png|webp|jpe?g)$/i;

  // Slot sizes in stage pixels (the window is 960x720; the play stage is 960x540).
  const SLOTS = {
    cover: { label: "Case cover", w: 480, h: 270, dir: "" },
    room: { label: "Room background", w: 960, h: 540, dir: "rooms" },
    scene: { label: "Scene background", w: 960, h: 540, dir: "scenes" },
    portrait: { label: "Character portrait", w: 300, h: 400, dir: "chars" },
    evidence: { label: "Evidence icon", w: 160, h: 160, dir: "evidence" },
    profile: { label: "Profile icon", w: 160, h: 160, dir: "profiles" },
  };

  // Where the built-in Case Street office draws its props on the 960x540 stage.
  // Used to outline hotspots that have no (x,y wxh) box when the room is `background: office`.
  const OFFICE_RECTS = {
    window: [67, 18, 403, 140],
    door: [0, 43, 28, 497],
    cork: [768, 27, 168, 188],
    clock: [666, 134, 44, 21],
    lamp: [86, 214, 88, 110],
    phone: [94, 422, 56, 48],
    mug: [694, 434, 34, 32],
    nameplate: [346, 458, 98, 26],
    "in tray": [775, 303, 92, 78],
    cat: [115, 493, 64, 36],
  };
  const OFFICE_ALIASES = { intray: "in tray", tray: "in tray" };

  function slugSafe(id) {
    return String(id || "").trim();
  }

  /** Clean a deck-relative path. Returns "" for anything that tries to leave the deck. */
  function cleanRel(raw) {
    let s = String(raw || "").trim().replace(/\\/g, "/");
    if (!s || s.indexOf("\0") >= 0 || /^[a-z]+:/i.test(s) || s.startsWith("/")) return "";
    const parts = s.split("/").filter((x) => x && x !== ".");
    if (!parts.length) return "";
    for (const p of parts) {
      if (p === ".." || p.startsWith(".")) return "";
    }
    return parts.join("/");
  }

  /** images: { "art/rooms/office.png": mtime, ... } from /api/deck. Case-insensitive lookup. */
  function makeIndex(images) {
    const byLower = {};
    Object.keys(images || {}).forEach((p) => {
      byLower[p.toLowerCase()] = { path: p, m: images[p] };
    });
    return byLower;
  }

  function find(index, rel) {
    const clean = cleanRel(rel);
    if (!clean || !EXT_RE.test(clean)) return null;
    return index[clean.toLowerCase()] || null;
  }

  function findStem(index, stem) {
    for (const ext of EXTS) {
      const hit = find(index, stem + "." + ext);
      if (hit) return hit;
    }
    return null;
  }

  function join(dir, name) {
    return dir ? dir + "/" + name : name;
  }

  /** `image:` override: package folder first, then the deck folder. */
  function findOverride(index, pack, value) {
    const v = cleanRel(value);
    if (!v) return null;
    return find(index, join(pack && pack.rel, v)) || find(index, v);
  }

  function urlFor(deckId, hit) {
    if (!hit) return "";
    return "/api/file?d=" + encodeURIComponent(deckId || "") + "&p=" + encodeURIComponent(hit.path) +
      (hit.m != null ? "&v=" + encodeURIComponent(String(hit.m)) : "");
  }

  function expectedPath(type, id, mood) {
    const slot = SLOTS[type];
    if (type === "cover") return "art/cover.png";
    const name = mood ? slugSafe(id) + "." + mood : slugSafe(id);
    return join("art/" + slot.dir, name + ".png");
  }

  /**
   * Resolve one slot.
   * type: cover | room | scene | portrait | evidence | profile
   * pack: the parsed package (case card for cover)
   * opts: { mood, deckId }
   * Returns { type, w, h, label, expected, found, url, from }
   */
  function resolve(images, type, pack, opts) {
    const o = opts || {};
    const slot = SLOTS[type];
    if (!slot) throw new Error("unknown art slot: " + type);
    const index = images && images.__index ? images.__index : makeIndex(images);
    const id = pack ? pack.slug : "";
    const header = (pack && pack.header) || {};
    const mood = String(o.mood || "").toLowerCase().replace(/[^a-z0-9_-]/g, "");
    let hit = null;
    let from = "";
    const tries = [];

    if (type === "portrait" && mood) {
      tries.push(["mood", () => findStem(index, "art/chars/" + id + "." + mood)]);
      // legacy: mood files inside the character package (idle.png, portraits/think.png)
      tries.push(["package", () => findStem(index, join(pack && pack.rel, mood)) ||
        findStem(index, join(pack && pack.rel, "portraits/" + mood))]);
    }
    if (header.image) tries.push(["image:", () => findOverride(index, pack, header.image)]);
    if (type === "room" && header.background && String(header.background).toLowerCase() !== "office") {
      tries.push(["background:", () => findOverride(index, pack, header.background)]);
    }
    if (type === "scene" && header.background) {
      tries.push(["background:", () => findOverride(index, pack, header.background)]);
    }
    if (type === "cover") tries.push(["convention", () => findStem(index, "art/cover")]);
    else tries.push(["convention", () => findStem(index, "art/" + slot.dir + "/" + id)]);
    if (type === "evidence") {
      tries.push(["package", () => findStem(index, join(pack && pack.rel, "image"))]);
    }
    for (const [label, fn] of tries) {
      hit = fn();
      if (hit) { from = label; break; }
    }
    return {
      type,
      id,
      w: slot.w,
      h: slot.h,
      label: slot.label,
      mood: type === "portrait" ? (mood || "") : "",
      expected: expectedPath(type, id, ""),
      found: hit ? hit.path : "",
      url: urlFor(o.deckId, hit),
      from,
    };
  }

  /** Text a placeholder box shows: slot name, exact size, file path to draw. */
  function placeholderText(res, title) {
    return {
      name: res.label + (title ? " · " + title : ""),
      size: res.w + "×" + res.h,
      path: res.expected,
    };
  }

  /** Build a placeholder DOM node (browser only). */
  function placeholderNode(doc, res, title, extraClass) {
    const t = placeholderText(res, title);
    const box = doc.createElement("div");
    box.className = "art-ph" + (extraClass ? " " + extraClass : "");
    box.setAttribute("data-slot", res.type);
    box.style.width = res.w + "px";
    box.style.height = res.h + "px";
    const inner = doc.createElement("div");
    inner.className = "art-ph-label";
    [["art-ph-name", t.name], ["art-ph-size", t.size], ["art-ph-path", t.path]].forEach(([cls, text]) => {
      const s = doc.createElement("span");
      s.className = cls;
      s.textContent = text;
      inner.appendChild(s);
    });
    box.appendChild(inner);
    return box;
  }

  function officeRect(name) {
    let key = String(name || "").trim().toLowerCase();
    key = OFFICE_ALIASES[key] || key;
    const r = OFFICE_RECTS[key];
    return r ? { x: r[0], y: r[1], w: r[2], h: r[3] } : null;
  }

  /** Hotspots with a stage box: their own (x,y wxh), or the built-in office spot. */
  function hotspotBoxes(room) {
    const office = !!(room && String(room.background || "").toLowerCase() === "office");
    return ((room && room.hotspots) || []).map((h) => {
      const kind = h.kind || "zone";
      let box;
      if (h.x != null) box = { name: h.name, x: h.x, y: h.y, w: h.w, h: h.h, own: true };
      else {
        const r = office && kind !== "object" ? officeRect(h.name) : null;
        box = r ? Object.assign({ name: h.name, own: false }, r) : { name: h.name, x: null };
      }
      // kind and the spot itself ride along, kept out of the plain box shape
      Object.defineProperty(box, "kind", { value: kind, enumerable: false });
      Object.defineProperty(box, "spot", { value: h, enumerable: false });
      return box;
    });
  }

  /* —— live cork board —— */

  function hash01(text, salt) {
    let h = 2166136261 ^ (salt || 0);
    const s = String(text || "");
    for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % 10007) / 10007;
  }

  const CARD_W = 104;
  const CARD_H = 40;
  const MIN_SCALE = 0.5;

  function gridFor(W, H, n, pad) {
    let best = null;
    for (let cols = 1; cols <= n; cols += 1) {
      const rows = Math.ceil(n / cols);
      const cellW = (W - pad * 2) / cols;
      const cellH = (H - pad * 2) / rows;
      const s = Math.min(1, cellW / (CARD_W + 14), cellH / (CARD_H + 16));
      // biggest cards win; when cards are full size either way, pick cells shaped most like a card
      const shape = Math.abs(Math.log((cellW / cellH) / ((CARD_W + 14) / (CARD_H + 16))));
      if (!best || s > best.s + 1e-9 || (Math.abs(s - best.s) <= 1e-9 && shape < best.shape)) best = { cols, rows, cellW, cellH, s, shape };
    }
    return best;
  }

  /**
   * Lay out note cards on a cork board, w×h pixels. Same ids -> same places (no randomness),
   * one card per grid cell so cards never overlap, each a little tilted and nudged inside its cell.
   * Too many for the box: the last card becomes "+N more".
   * Returns [{ id, x, y, w, h, rot, font, more }] (x,y = the card's top-left, unrotated).
   */
  function corkLayout(W, H, ids) {
    const list = (ids || []).slice();
    if (!list.length || W < 20 || H < 20) return [];
    const pad = 6;
    let n = list.length;
    let g = gridFor(W, H, n, pad);
    while (n > 1 && g.s < MIN_SCALE) { n -= 1; g = gridFor(W, H, n, pad); }
    const shown = n < list.length ? list.slice(0, n - 1).concat(["+" + (list.length - n + 1)]) : list;
    const w = CARD_W * g.s;
    const h = CARD_H * g.s;
    return shown.map((id, i) => {
      const more = i === shown.length - 1 && n < list.length;
      const col = i % g.cols;
      const row = Math.floor(i / g.cols);
      const rot = (hash01(id, 7) * 2 - 1) * 4;
      const rad = Math.abs(rot) * Math.PI / 180;
      const bw = w * Math.cos(rad) + h * Math.sin(rad);
      const bh = w * Math.sin(rad) + h * Math.cos(rad);
      const slackX = Math.max(0, g.cellW - bw);
      const slackY = Math.max(0, g.cellH - bh);
      const ox = slackX / 2 + (hash01(id, 3) * 2 - 1) * slackX * 0.35;
      const oy = slackY / 2 + (hash01(id, 5) * 2 - 1) * slackY * 0.35;
      const r1 = (n) => Math.round(n * 10) / 10;
      return {
        id: more ? "" : id,
        more: more ? list.length - n + 1 : 0,
        x: r1(pad + col * g.cellW + ox + (bw - w) / 2),
        y: r1(pad + row * g.cellH + oy + (bh - h) / 2),
        w: r1(w),
        h: r1(h),
        rot: r1(rot),
        font: r1(Math.max(7, 11 * g.s)),
      };
    });
  }

  /** A room object's PNG: `image:` from the room package first, then from the deck folder. */
  function objectArt(images, room, image, deckId) {
    const index = images && images.__index ? images.__index : makeIndex(images);
    const hit = image ? findOverride(index, room, image) : null;
    return { found: hit ? hit.path : "", url: urlFor(deckId, hit), expected: cleanRel(image) };
  }

  function characterFor(indexed, name) {
    const want = String(name || "").trim().toLowerCase();
    if (!want) return null;
    return (indexed.byKind.character || []).find((c) => {
      const n = String(c.name || c.title || "").toLowerCase();
      return n === want || String(c.slug).toLowerCase() === want;
    }) || null;
  }

  /** Moods each character actually speaks with, in first-use order. */
  function moodsUsed(indexed) {
    const out = {};
    const add = (speaker, mood) => {
      const ch = characterFor(indexed, speaker);
      if (!ch) return;
      const list = out[ch.slug] || (out[ch.slug] = []);
      const m = String(mood || "idle").toLowerCase();
      if (list.indexOf(m) < 0) list.push(m);
    };
    (indexed.byKind.scene || []).forEach((sc) => {
      (sc.beats || []).forEach((b) => { if (b.type === "line" && b.speaker) add(b.speaker, b.mood); });
    });
    (indexed.byKind.testimony || []).forEach((t) => add(t.speaker, t.mood));
    return out;
  }

  /**
   * Every image a deck can use. required=false rows are optional extras with a fallback.
   * Row: { slot, label, id, title, w, h, path, exists, found, required, note }
   */
  function artList(indexed, images, opts) {
    const o = opts || {};
    const index = makeIndex(images);
    const imgs = Object.assign({ __index: index }, images);
    const rows = [];
    const push = (res, title, required, note) => {
      rows.push({
        slot: res.type,
        label: res.label,
        id: res.id,
        title: title || res.id,
        w: res.w,
        h: res.h,
        path: res.expected,
        exists: !!res.found,
        found: res.found,
        required,
        note: note || "",
      });
    };
    const caseCard = indexed.caseCard;
    push(resolve(imgs, "cover", caseCard || { slug: "cover", header: {} }, o), (caseCard && caseCard.title) || "Cover", true, "title screen");
    (indexed.byKind.room || []).forEach((room) => {
      const boxes = hotspotBoxes(room).filter((b) => b.x != null);
      const note = boxes.length
        ? "hotspots: " + boxes.map((b) => b.name + " (" + b.x + "," + b.y + " " + b.w + "x" + b.h + ")").join("; ")
        : "no hotspot boxes yet";
      push(resolve(imgs, "room", room, o), room.title, true, note);
      (room.hotspots || []).filter((h) => h.kind === "object").forEach((h) => {
        const res = objectArt(imgs, room, h.image, o.deckId);
        rows.push({
          slot: "object",
          label: "Room object",
          id: room.slug + "/" + (h.id || h.name),
          title: h.name + " · " + room.title,
          w: h.w || 0,
          h: h.h || 0,
          path: res.expected || "(no image: set one in Build)",
          exists: !!res.found,
          found: res.found,
          required: true,
          note: "PNG with transparency, drawn at its box size on the room",
        });
      });
    });
    const moods = moodsUsed(indexed);
    (indexed.byKind.character || []).forEach((ch) => {
      push(resolve(imgs, "portrait", ch, o), ch.name || ch.title, true, "default portrait, used for any mood without its own file");
      (moods[ch.slug] || []).forEach((m) => {
        const res = resolve(imgs, "portrait", ch, Object.assign({}, o, { mood: m }));
        const hit = findStem(index, "art/chars/" + ch.slug + "." + m);
        rows.push({
          slot: "portrait-mood",
          label: "Mood portrait",
          id: ch.slug + "." + m,
          title: (ch.name || ch.title) + " · " + m,
          w: res.w,
          h: res.h,
          path: expectedPath("portrait", ch.slug, m),
          exists: !!hit,
          found: hit ? hit.path : "",
          required: false,
          note: "optional, falls back to the default portrait",
        });
      });
      push(resolve(imgs, "profile", ch, o), ch.name || ch.title, false, "optional, Evidence shows the portrait if missing");
    });
    (indexed.byKind.evidence || []).forEach((ev) => {
      push(resolve(imgs, "evidence", ev, o), ev.title, true, "Evidence");
    });
    (indexed.byKind.scene || []).forEach((sc) => {
      push(resolve(imgs, "scene", sc, o), sc.title, false, "optional, behind the dialogue");
    });
    (indexed.byKind.testimony || []).forEach((t) => {
      push(resolve(imgs, "scene", t, o), t.title, false, "optional, behind the testimony");
    });
    const required = rows.filter((r) => r.required);
    return {
      rows,
      counts: {
        total: rows.length,
        required: required.length,
        requiredHave: required.filter((r) => r.exists).length,
        optional: rows.length - required.length,
        optionalHave: rows.filter((r) => !r.required && r.exists).length,
      },
    };
  }

  const SLOT_ORDER = ["cover", "room", "object", "portrait", "portrait-mood", "profile", "evidence", "scene"];
  const SLOT_HEAD = {
    cover: "Case cover",
    room: "Rooms",
    object: "Room objects (PNG cutouts)",
    portrait: "Character portraits",
    "portrait-mood": "Mood portraits (optional)",
    profile: "Profile icons (optional)",
    evidence: "Evidence icons",
    scene: "Scene backgrounds (optional)",
  };

  function md(text) {
    return String(text || "").replace(/\|/g, "\\|");
  }

  function artListMarkdown(deckName, list) {
    const c = list.counts;
    const out = [];
    out.push("# Art list · " + deckName);
    out.push("");
    out.push("Every image this case can use. Put each file inside the deck folder at the path shown.");
    out.push("PNG, JPG or WebP all work (the reader tries .png, .webp, .jpg, .jpeg). Draw at the size shown,");
    out.push("or exactly 2× for crisp art. Images are fit inside the box without stretching.");
    out.push("");
    out.push("Needed: " + c.requiredHave + " of " + c.required + " done. Optional extras: " + c.optionalHave + " of " + c.optional + " done.");
    out.push("");
    out.push("Regenerate: `node prod\\kd1_sys\\art-list.mjs <deck-id>` or open http://127.0.0.1:43142/art-list");
    for (const slot of SLOT_ORDER) {
      const rows = list.rows.filter((r) => r.slot === slot);
      if (!rows.length) continue;
      out.push("");
      out.push("## " + SLOT_HEAD[slot]);
      out.push("");
      out.push("| Done | What | Size | File | Notes |");
      out.push("| --- | --- | --- | --- | --- |");
      rows.forEach((r) => {
        const file = r.exists && r.found.toLowerCase() !== r.path.toLowerCase() ? r.found + " (expected " + r.path + ")" : r.path;
        out.push("| " + (r.exists ? "yes" : "no") + " | " + md(r.title) + " | " + r.w + "×" + r.h + " | `" + md(file) + "` | " + md(r.note) + " |");
      });
    }
    out.push("");
    return out.join("\n");
  }

  return {
    EXTS,
    SLOTS,
    OFFICE_RECTS,
    cleanRel,
    makeIndex,
    resolve,
    expectedPath,
    placeholderText,
    placeholderNode,
    officeRect,
    hotspotBoxes,
    objectArt,
    corkLayout,
    moodsUsed,
    artList,
    artListMarkdown,
  };
});
