/* SMH Investigate Studio player */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const OFFICE_MAP = {
    window: "hotWindow",
    door: "hotDoor",
    cat: "hotCat",
    cork: "hotCork",
    lamp: "hotLamp",
    phone: "hotPhone",
    mug: "hotMug",
    clock: "officeClock",
    nameplate: "hotName",
    "in tray": "inTray",
    intray: "inTray",
    tray: "inTray",
  };

  const screenPicker = $("screenPicker");
  const screenTitle = $("screenTitle");
  const screenPlay = $("screenPlay");
  const fit = $("fit");
  const artboard = $("artboard");

  let decks = [];
  let currentDeckId = "";
  let currentDeckName = "";
  let game = null;
  let recordTab = "evidence";
  let recordOpen = false;
  let presenting = false;
  let selectedRecord = "";
  // "Play from here" runs on its own save, so a test play never clobbers Continue.
  let trying = false;

  function saveKey(id, test) {
    return "smh.kd1.save." + id + ((test == null ? trying : test) ? ".try" : "");
  }

  function writeSave() {
    if (!game || !currentDeckId) return;
    try {
      const s = game.snapshot();
      const payload = {
        collected: s.collected,
        taken: s.taken,
        unlocked: s.unlocked,
        solved: s.solved,
        pins: s.pins,
        strings: s.strings,
        penaltiesLeft: s.penaltiesLeft,
        location: s.location,
        statementIndex: s.statementIndex,
        ended: s.ended,
      };
      localStorage.setItem(saveKey(currentDeckId), JSON.stringify(payload));
    } catch { /* localStorage may be blocked */ }
  }

  function readSave(id) {
    try {
      const raw = localStorage.getItem(saveKey(id, false));
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function scale() {
    if (!fit || !artboard) return;
    // Build mode fills the window at real size (no scaled artboard); the builder sizes the map itself
    if (artboard.classList.contains("is-studio")) {
      artboard.style.transform = "none";
      artboard.style.width = "";
      artboard.style.removeProperty("--kd-ps");
      if (window.KDBuilder && window.KDBuilder.layout) window.KDBuilder.layout();
      return;
    }
    // Build mode docks the studio sidebar beside the stage, so the artboard is wider then
    // Fit the artboard's height to the window, then widen it so the backdrop fills the window (no side bands).
    // The play stage itself stays 960 wide inside (zone coordinates are 960x540).
    artboard.style.width = "";
    const baseW = artboard.offsetWidth || 960, baseH = artboard.offsetHeight || 720;
    const s = Math.min(fit.clientWidth / baseW, fit.clientHeight / baseH);
    artboard.style.width = Math.max(baseW, Math.floor(fit.clientWidth / s)) + "px";
    artboard.style.transform = "scale(" + s + ")";
    artboard.style.setProperty("--kd-ps", String(s));
  }

  /** Top bar: case · room (or scene) you are in. */
  function caseInfo(pack) {
    const box = $("kdCase");
    if (!box) return;
    box.textContent = "";
    if (!currentDeckName) return;
    const b = document.createElement("b");
    b.textContent = currentDeckName;
    box.appendChild(b);
    if (pack && pack.title) box.appendChild(document.createTextNode(" · " + pack.title));
  }

  function showScreen(which) {
    if (which !== "play") { const box = $("kdCase"); if (box) box.textContent = ""; }
    const map = { picker: screenPicker, title: screenTitle, play: screenPlay };
    Object.entries(map).forEach(([key, el]) => {
      if (!el) return;
      const on = key === which;
      el.hidden = !on;
      el.classList.toggle("is-on", on);
    });
  }

  function setStatus(text) {
    const el = $("officeStatus");
    if (el) el.textContent = text;
  }

  function tickClock() {
    const clock = $("officeClock");
    if (!clock) return;
    const m = String(new Date().getMinutes()).padStart(2, "0");
    clock.textContent = "2:" + m;
  }

  async function loadDecks() {
    const hint = $("pickerHint");
    const list = $("deckList");
    try {
      const res = await fetch("/api/decks");
      const doc = await res.json();
      decks = doc.decks || [];
      list.innerHTML = "";
      if (!decks.length) {
        hint.textContent = "No cases yet. Press START A NEW CASE to make your first one.";
        return;
      }
      decks.forEach((d) => {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = d.name || d.id;
        btn.addEventListener("click", () => openTitle(d.id));
        li.appendChild(btn);
        list.appendChild(li);
      });
      hint.textContent = "A case is a folder of rosedocs.";
    } catch (err) {
      hint.textContent = "Could not read case files.";
    }
  }

  async function fetchDeck(id) {
    const res = await fetch("/api/deck?id=" + encodeURIComponent(id));
    const doc = await res.json();
    if (!doc.ok) throw new Error(doc.error || "no deck");
    const packages = (doc.packages || []).map((p) => SMHParser.parsePackage(
      "---\n" + Object.entries(p.header || {}).map(([k, v]) => k + ": " + JSON.stringify(v)).join("\n") + "\n---\n\n" + (p.body || ""),
      { slug: p.slug, rel: p.rel, files: p.files || [], title: p.title }
    ));
    // parsePackage already got header from reconstructed file.md; keep files/rel
    packages.forEach((pack, i) => {
      const raw = doc.packages[i];
      pack.files = raw.files || [];
      pack.rel = raw.rel || pack.rel;
      pack.sha = raw.sha || "";
    });
    const images = doc.images || {};
    images.__index = SMHArt.makeIndex(doc.images || {});
    return { name: doc.name, indexed: SMHParser.indexDeck(packages), images };
  }

  /* —— art slots —— */

  function artFor(type, pack, mood) {
    if (!loaded) return null;
    return SMHArt.resolve(loaded.images, type, pack, { deckId: currentDeckId, mood });
  }

  function artImg(res, alt) {
    const img = document.createElement("img");
    img.className = "art-img";
    img.alt = alt || "";
    img.decoding = "async";
    img.draggable = false;
    img.src = res.url;
    return img;
  }

  /** Fill a slot box with the art, or a dashed placeholder naming the file to draw. */
  function fillSlot(box, res, title, opts) {
    const o = opts || {};
    box.innerHTML = "";
    box.style.width = (o.w || res.w) + "px";
    box.style.height = (o.h || res.h) + "px";
    box.classList.toggle("has-art", !!res.url);
    box.classList.toggle("no-art", !res.url);
    if (res.url) {
      box.appendChild(artImg(res, title));
      return true;
    }
    if (o.empty) return false;
    const ph = SMHArt.placeholderNode(document, res, title, o.small ? "art-ph-small" : "");
    ph.style.width = "100%";
    ph.style.height = "100%";
    if (res.type === "room" || res.type === "scene") {
      const cap = document.createElement("span");
      cap.className = "art-ph-empty";
      cap.textContent = "No art yet";
      ph.querySelector(".art-ph-label").prepend(cap);
    }
    if (o.extra) {
      const more = document.createElement("span");
      more.className = "art-ph-extra";
      more.textContent = o.extra;
      ph.querySelector(".art-ph-label").appendChild(more);
    }
    box.appendChild(ph);
    return false;
  }

  function renderCover() {
    const box = $("coverSlot");
    const card = loaded && loaded.indexed.caseCard;
    if (!box) return;
    const res = artFor("cover", card || { slug: "cover", header: {} });
    fillSlot(box, res, card ? card.title : "");
    const link = $("lnkArtList");
    if (link) link.href = "/art-list?d=" + encodeURIComponent(currentDeckId);
  }

  let loaded = null;

  async function openTitle(id) {
    if (window.KDBuilder && KDBuilder.isOn()) KDBuilder.leave();
    try {
      loaded = await fetchDeck(id);
    } catch (err) {
      $("pickerHint").textContent = String(err.message || err);
      return;
    }
    currentDeckId = id;
    currentDeckName = loaded.name;
    const card = loaded.indexed.caseCard;
    $("titleSku").textContent = "SMH.KD1";
    $("titleH").textContent = card ? card.title : loaded.name;
    $("titleSub").textContent = "Something Mattered Here · Investigate Studio";
    $("titleWhisper").textContent = ((card && card.body) || "").trim();
    renderCover();
    const save = readSave(id);
    $("btnContinue").hidden = !save;
    showScreen("title");
  }

  function begin(fromSave) {
    if (window.KDBuilder && KDBuilder.isOn()) KDBuilder.leave();
    trying = false;
    game = SMHEngine.createGame(loaded.indexed);
    game.start();
    if (fromSave) {
      const save = readSave(currentDeckId);
      if (save) {
        game.state.collected = Array.isArray(save.collected) ? save.collected.slice() : [];
        game.state.taken = Array.isArray(save.taken) ? save.taken.slice() : [];
        game.state.unlocked = Array.isArray(save.unlocked) ? save.unlocked.map(String) : [];
        game.state.solved = Array.isArray(save.solved) ? save.solved.map(String) : [];
        game.state.pins = Array.isArray(save.pins) ? save.pins.filter((p) => p && p.id).map((p) => ({ id: String(p.id), label: String(p.label || p.id), look: String(p.look || "") })) : [];
        game.state.strings = Array.isArray(save.strings) ? save.strings.filter((x) => Array.isArray(x) && x.length === 2).map((x) => [String(x[0]), String(x[1])]) : [];
        if (typeof save.penaltiesLeft === "number") game.state.penaltiesLeft = save.penaltiesLeft;
        if (typeof save.statementIndex === "number") game.state.statementIndex = save.statementIndex;
        if (save.location && save.location.type && save.location.slug) {
          try { game.jump(save.location); } catch { /* keep start */ }
        }
        if (save.ended) game.state.ended = save.ended;
      }
    }
    presenting = false;
    recordOpen = false;
    $("record").hidden = true;
    showScreen("play");
    render();
    writeSave();
  }

  function renderPortrait(speaker, mood) {
    const box = $("portrait");
    const tag = $("nameTag");
    if (!box) return;
    const character = speaker && game ? game.characterFor(speaker) : null;
    box.innerHTML = "";
    box.style.backgroundImage = "";
    box.classList.remove("has-art", "no-art");
    if (character) {
      const res = artFor("portrait", character, mood);
      const m = String(mood || "idle").toLowerCase();
      fillSlot(box, res, (character.name || character.title) + " · " + m, {
        extra: "mood art: art/chars/" + character.slug + "." + m + ".png",
      });
    } else if (speaker) {
      box.style.width = "";
      box.style.height = "";
      const initial = speaker.trim().charAt(0).toUpperCase();
      box.innerHTML = '<div class="portrait-fallback"><div class="sil-ears"></div><div class="sil-head"></div><div class="sil-body"></div><div class="portrait-initial"></div></div>';
      box.querySelector(".portrait-initial").textContent = initial || "?";
    }
    box.hidden = !speaker;
    if (tag) {
      tag.hidden = !speaker;
      tag.textContent = speaker || "";
    }
  }

  function renderSceneArt(pack) {
    const layer = $("sceneArt");
    if (!layer) return;
    layer.innerHTML = "";
    if (!pack) return;
    const res = artFor("scene", pack);
    if (res && res.url) layer.appendChild(artImg(res, ""));
    else {
      const cap = document.createElement("p");
      cap.className = "scene-empty";
      cap.textContent = "No art yet";
      layer.appendChild(cap);
    }
  }

  /** Play fills the window: the stage keeps its 960x540 shape and the row around it takes a soft,
   *  blurred copy of whatever art is on stage (or the look's quiet empty tone when there is none). */
  function syncBackdrop() {
    const bd = $("stageBackdrop");
    if (!bd) return;
    const dlg = $("stageDialogue"), gen = $("stageGeneric");
    let img = null;
    if (dlg && !dlg.hidden) img = $("sceneArt") ? $("sceneArt").querySelector("img") : null;
    else if (gen && !gen.hidden) img = $("roomArt") ? $("roomArt").querySelector("img") : null;
    const src = img ? img.getAttribute("src") : "";
    bd.style.setProperty("--kd-backdrop", src ? 'url("' + src.replace(/["\\]/g, "\\$&") + '")' : "none");
    bd.classList.toggle("has-art", !!src);
  }
  (() => {
    const obs = new MutationObserver(syncBackdrop);
    ["stageDialogue", "stageGeneric", "stageOffice", "roomArt", "sceneArt"].forEach((id) => {
      const n = $(id);
      if (n) obs.observe(n, { attributes: true, attributeFilter: ["hidden"], childList: true });
    });
  })();

  /** An empty room's "No art yet" stack steps aside so it never sits on a zone's name tag
   *  (play and Build): the first clear spot of centre, top, bottom, then the sides. */
  const CAP_SPOTS = [[0.5, 0.5], [0.5, 0.2], [0.5, 0.8], [0.25, 0.5], [0.75, 0.5], [0.25, 0.2], [0.75, 0.2], [0.25, 0.8], [0.75, 0.8]];
  function clearCaptions() {
    document.querySelectorAll(".play-stage .art-ph").forEach((ph) => {
      const lab = ph.querySelector(".art-ph-label");
      if (!lab || !lab.querySelector(".art-ph-empty") || !ph.offsetWidth) return;
      lab.style.transform = "";
      const stage = ph.closest(".play-stage");
      const pad = 6;
      const tags = Array.from(stage.querySelectorAll(".room-spot-name, .bspot-name"))
        .filter((t) => t.offsetParent && getComputedStyle(t).opacity !== "0")
        .map((t) => t.getBoundingClientRect()).filter((r) => r.width && r.height);
      const pr = ph.getBoundingClientRect(), lr = lab.getBoundingClientRect();
      const k = pr.width / ph.offsetWidth || 1;
      let best = null;
      for (const [fx, fy] of CAP_SPOTS) {
        const left = Math.min(Math.max(pr.left + pr.width * fx - lr.width / 2, pr.left), pr.right - lr.width);
        const top = Math.min(Math.max(pr.top + pr.height * fy - lr.height / 2, pr.top), pr.bottom - lr.height);
        let hit = 0;
        tags.forEach((r) => {
          const w = Math.min(left + lr.width, r.right + pad) - Math.max(left, r.left - pad);
          const h = Math.min(top + lr.height, r.bottom + pad) - Math.max(top, r.top - pad);
          if (w > 0 && h > 0) hit += w * h;
        });
        if (!best || hit < best.hit) best = { hit, dx: left - lr.left, dy: top - lr.top };
        if (!hit) break;
      }
      if (best && (best.dx || best.dy)) lab.style.transform = "translate(" + (best.dx / k).toFixed(1) + "px, " + (best.dy / k).toFixed(1) + "px)";
    });
  }
  let capFrame = 0;
  const queueCaptions = () => { if (!capFrame) capFrame = requestAnimationFrame(() => { capFrame = 0; clearCaptions(); }); };
  (() => {
    const obs = new MutationObserver(queueCaptions);
    document.querySelectorAll(".play-stage").forEach((n) => obs.observe(n, { childList: true, subtree: true }));
    window.addEventListener("resize", queueCaptions);
    document.addEventListener("kd:scheme", queueCaptions);
  })();

  function officeId(name) {
    return OFFICE_MAP[String(name || "").trim().toLowerCase()] || "";
  }

  function bindOffice(hotspots) {
    const wanted = {};
    (hotspots || []).forEach((h) => {
      // a prop that was given a picture is an object now: its PNG replaces the built-in drawing;
      // a live cork board replaces the drawn one (and its painted pins)
      if (h.kind === "object" || h.kind === "cork") return;
      const id = officeId(h.name);
      if (id) wanted[id] = h.name;
    });
    document.querySelectorAll("#stageOffice .hotspot").forEach((el) => {
      const name = wanted[el.id];
      el.hidden = !name;
      el.tabIndex = name ? 0 : -1;
      if (name && el.tagName !== "BUTTON") el.setAttribute("role", "button");
      el.onclick = name ? () => { game.useHotspot(name); after(); } : null;
      el.onkeydown = name ? (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); game.useHotspot(name); after(); }
      } : null;
    });
  }

  /** Room stage: her art, else the built-in office stand-in, else a labeled placeholder. */
  /** Just the room's background (art, built-in office, or placeholder). Returns the mode. */
  function drawRoomBase(room, liveSpots) {
    const res = artFor("room", room);
    const office = String((room && room.background) || "").toLowerCase() === "office";
    const mode = res.url ? "art" : (office ? "stand-in" : "placeholder");
    $("stageOffice").hidden = mode !== "stand-in";
    $("stageGeneric").hidden = mode === "stand-in";
    if (mode === "stand-in") bindOffice(liveSpots || []);
    else fillSlot($("roomArt"), res, room ? room.title : "");
    // `fit: cover` fills the 960×540 stage (crops); otherwise the picture fits inside (bars)
    const bgImg = $("roomArt").querySelector("img");
    if (bgImg) bgImg.style.objectFit = String((room && room.header && room.header.fit) || "").toLowerCase() === "cover" ? "cover" : "contain";
    const tag = $("roomArtTag");
    tag.hidden = mode !== "stand-in";
    if (mode === "stand-in") {
      const t = SMHArt.placeholderText(res, room.title);
      tag.textContent = t.name + " · " + t.size + " · " + t.path + " · built-in office until then";
    }
    return mode;
  }

  function renderRoom(room) {
    // taken objects are gone from the room for this play only; the room page keeps them
    const live = Object.assign({}, room, { hotspots: game ? game.roomSpots(room.slug) : room.hotspots });
    const mode = drawRoomBase(room, live.hotspots);
    room = live;
    renderSpots(room, mode);
  }

  function spotOrder(b) {
    if (b.spot && b.spot.z != null) return Number(b.spot.z);
    return b.kind === "object" ? 1 : b.kind === "cork" ? 150 : 100;
  }

  /**
   * Fill a cork board element with note cards and red string.
   * pins: [{ id, kind: "loop"|"evidence", label }]; strings: [[idA, idB]]
   * onPin(pin) is called on click (omit for a preview).
   */
  function drawCork(box, w, h, pins, strings, onPin) {
    box.querySelectorAll(".cork-pins, .cork-strings").forEach((n) => n.remove());
    const wrap = document.createElement("div");
    wrap.className = "cork-pins";
    const byId = {};
    pins.forEach((p) => { byId[p.id] = p; });
    const lay = SMHArt.corkLayout(w, h, pins.map((p) => p.id));
    const heads = {};
    lay.forEach((L) => {
      const p = L.more ? null : byId[L.id];
      const card = document.createElement(onPin ? "button" : "span");
      card.className = "pin live-pin" + (p && p.kind === "evidence" ? " is-evidence" : "") + (L.more ? " is-more" : "");
      Object.assign(card.style, {
        left: L.x + "px", top: L.y + "px", width: L.w + "px", height: L.h + "px",
        transform: "rotate(" + L.rot + "deg)", fontSize: L.font + "px",
      });
      const text = document.createElement("span");
      text.className = "live-pin-text";
      text.textContent = L.more ? "+" + L.more + " more" : p.label;
      card.appendChild(text);
      if (onPin) {
        card.type = "button";
        card.title = L.more ? "More pins in your Evidence" : (p.kind === "evidence" ? p.label + " · Evidence" : p.label);
        card.setAttribute("aria-label", card.title);
        card.dataset.pin = L.more ? "" : p.id;
        card.addEventListener("click", (e) => { e.stopPropagation(); onPin(L.more ? null : p); });
      }
      if (!L.more) heads[L.id] = [L.x + L.w * 0.5, L.y + 2];
      wrap.appendChild(card);
    });
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "cork-strings");
    svg.setAttribute("width", String(w));
    svg.setAttribute("height", String(h));
    svg.setAttribute("viewBox", "0 0 " + w + " " + h);
    svg.setAttribute("aria-hidden", "true");
    let drawn = 0;
    (strings || []).forEach(([a, b]) => {
      const A = heads[a];
      const B = heads[b];
      if (!A || !B) return;
      const sag = Math.min(18, Math.hypot(B[0] - A[0], B[1] - A[1]) * 0.12);
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", "M" + A[0] + " " + A[1] + " Q" + (A[0] + B[0]) / 2 + " " + ((A[1] + B[1]) / 2 + sag) + " " + B[0] + " " + B[1]);
      path.setAttribute("class", "cork-string");
      path.dataset.ends = a + "|" + b;
      svg.appendChild(path);
      drawn += 1;
    });
    Object.keys(heads).forEach((id) => {
      const c = document.createElementNS(NS, "circle");
      c.setAttribute("cx", String(heads[id][0]));
      c.setAttribute("cy", String(heads[id][1]));
      c.setAttribute("r", "3.6");
      c.setAttribute("class", "cork-head");
      svg.appendChild(c);
    });
    box.appendChild(wrap);
    box.appendChild(svg);
    return { pins: lay.length, strings: drawn };
  }

  function corkBoardClass(spot, mode) {
    const want = String((spot && spot.board) || "").toLowerCase();
    const board = want === "cork" || want === "clear" ? want : (mode === "art" ? "clear" : "cork");
    return "room-cork board-" + board;
  }

  function openRecordAt(slug) {
    recordOpen = true;
    presenting = false;
    recordTab = "evidence";
    selectedRecord = slug;
    renderRecord();
  }

  function renderSpots(room, mode) {
    const layer = $("roomSpots");
    layer.innerHTML = "";
    layer.hidden = false;
    layer.className = "room-spots mode-" + mode;
    const boxes = SMHArt.hotspotBoxes(room).map((b, i) => ({ b, i, kind: b.kind, spot: b.spot, name: b.name, x: b.x, y: b.y, w: b.w, h: b.h }));
    boxes.sort((a, b) => spotOrder(a) - spotOrder(b) || a.i - b.i);
    boxes.forEach((b) => {
      if (b.x == null) return;
      if (b.kind === "cork") { layer.appendChild(corkSpot(b, mode)); return; }
      // the built-in office already has clickable props; draw outlines only for those
      const outlineOnly = mode === "stand-in" && b.kind !== "object" && !!officeId(b.name);
      const el = document.createElement(outlineOnly ? "div" : "button");
      el.className = "room-spot" + (b.kind === "object" ? " room-obj" : "") + (outlineOnly ? "" : " is-live");
      el.style.left = b.x + "px";
      el.style.top = b.y + "px";
      el.style.width = b.w + "px";
      el.style.height = b.h + "px";
      el.style.zIndex = String(spotOrder(b));
      el.style.setProperty("--i", String(b.i));
      // a 4-corner zone: the clickable area and the outline are the quad itself
      const quad = b.kind === "zone" && b.spot && SMHShape.asQuad(b.spot.quad);
      if (quad) {
        el.classList.add("is-quad");
        el.style.clipPath = SMHShape.clipPath(quad, b);
        el.dataset.quad = SMHShape.formatQuad(quad);
        const NS = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(NS, "svg");
        svg.setAttribute("class", "room-spot-quad");
        svg.setAttribute("width", String(b.w));
        svg.setAttribute("height", String(b.h));
        svg.setAttribute("viewBox", "0 0 " + b.w + " " + b.h);
        svg.setAttribute("aria-hidden", "true");
        const poly = document.createElementNS(NS, "polygon");
        poly.setAttribute("points", SMHShape.svgPoints(quad, b));
        svg.appendChild(poly);
        el.appendChild(svg);
      }
      if (b.kind === "object") {
        const art = SMHArt.objectArt(loaded.images, room, b.spot.image, currentDeckId);
        if (art.url) {
          const img = artImg(art, "");
          img.className = "room-obj-img";
          el.appendChild(img);
        } else {
          el.classList.add("no-art");
        }
      }
      const label = document.createElement("span");
      label.className = "room-spot-name";
      label.textContent = b.name;
      if (quad) {
        // centred in the quad, where the clip can't cut it off
        const c = quad.reduce((m, p) => [m[0] + p[0] / 4, m[1] + p[1] / 4], [0, 0]);
        label.classList.add("is-mid");
        label.style.left = Math.round(c[0] - b.x) + "px";
        label.style.top = Math.round(c[1] - b.y) + "px";
      }
      el.appendChild(label);
      if (outlineOnly) {
        el.setAttribute("aria-hidden", "true");
      } else {
        el.type = "button";
        el.title = (b.spot && b.spot.look) || b.name;
        el.setAttribute("aria-label", b.name);
        el.addEventListener("click", (e) => {
          // same polygon test as Build; keyboard clicks (detail 0) have no point and always count
          if (quad && e.detail > 0 && !SMHShape.hitSpot(b.spot, stagePoint(e).x, stagePoint(e).y)) return;
          game.useHotspot(b.name);
          after();
        });
      }
      layer.appendChild(el);
    });
  }

  /** A pointer event -> 960×540 stage pixels (the artboard is scaled to fit the window). */
  function stagePoint(e) {
    const r = $("roomSpots").getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * 960 / (r.width || 960),
      y: (e.clientY - r.top) * 540 / (r.height || 540),
    };
  }

  function corkSpot(b, mode) {
    const sp = b.spot;
    const el = document.createElement("div");
    el.className = "room-spot is-live " + corkBoardClass(sp, mode);
    Object.assign(el.style, { left: b.x + "px", top: b.y + "px", width: b.w + "px", height: b.h + "px", zIndex: String(spotOrder(b)) });
    el.dataset.cork = b.name;
    const label = document.createElement("span");
    label.className = "room-spot-name";
    label.textContent = b.name;
    el.appendChild(label);
    if (sp.target) {
      // the board itself still does what it did (e.g. the look-cork scene); pins sit on top
      el.tabIndex = 0;
      el.setAttribute("role", "button");
      el.setAttribute("aria-label", b.name);
      el.title = sp.look || b.name;
      const use = () => { game.useHotspot(b.name); after(); };
      el.addEventListener("click", use);
      el.addEventListener("keydown", (e) => { if (e.target === el && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); use(); } });
    } else {
      el.classList.add("no-target");
    }
    const s = game.snapshot();
    drawCork(el, b.w, b.h, game.boardPins(sp.shows), s.strings, (p) => {
      if (!p) { openRecordAt(""); return; }
      if (p.kind === "evidence") { openRecordAt(p.id); return; }
      game.readPin(p.id);
      after();
    });
    return el;
  }

  function renderPocket(s, inRoom) {
    const box = $("pocket");
    if (!box) return;
    const items = (s.collected || []);
    box.hidden = !(inRoom && items.length);
    const list = $("pocketItems");
    list.innerHTML = "";
    if (box.hidden) return;
    items.forEach((slug) => {
      const ev = game.evidenceFor(slug);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pocket-item art-slot";
      btn.title = ev ? ev.title : slug;
      btn.setAttribute("aria-label", btn.title);
      fillSlot(btn, artFor("evidence", ev || { slug, header: {} }), "", { w: 22, h: 22, empty: true });
      if (!btn.querySelector("img")) btn.textContent = (btn.title || "?").charAt(0).toUpperCase();
      btn.addEventListener("click", () => openRecordAt(slug));
      list.appendChild(btn);
    });
  }

  function renderExamine(hotspots) {
    const rail = $("examineList");
    const box = $("examineButtons");
    const on = !!(hotspots && hotspots.length);
    rail.hidden = !on;
    box.innerHTML = "";
    (hotspots || []).forEach((h) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = h.name;
      btn.addEventListener("click", () => { game.useHotspot(h.name); after(); });
      box.appendChild(btn);
    });
  }

  function renderTestimony(s) {
    const rail = $("stmtRail");
    const list = $("stmtList");
    const on = s.location && s.location.type === "testimony";
    rail.hidden = !on;
    list.innerHTML = "";
    if (!on) return;
    (s.statements || []).forEach((stmt, i) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = stmt.n + ". " + stmt.text;
      btn.classList.toggle("is-on", i === s.statementIndex);
      btn.addEventListener("click", () => { game.selectStatement(i); after(); });
      li.appendChild(btn);
      list.appendChild(li);
    });
  }

  function renderPenalties(s) {
    const meter = $("penaltyMeter");
    const rec = $("btnRecord");
    const playing = !!game;
    meter.hidden = !playing;
    rec.hidden = !playing;
    meter.innerHTML = "";
    for (let i = 0; i < s.penaltiesMax; i += 1) {
      const pip = document.createElement("span");
      pip.className = "penalty-pip" + (i >= s.penaltiesLeft ? " is-gone" : "");
      meter.appendChild(pip);
    }
  }

  function renderText(s) {
    const dock = $("textDock");
    const nameEl = $("textName");
    const body = $("textBody");
    const choices = $("choiceRow");
    const say = s.say;
    const line = s.line;
    const notice = s.notice;
    const show = !!(say || (line && line.text) || notice || (s.choices && s.choices.length));
    dock.hidden = !show;
    if (say) {
      nameEl.hidden = true;
      body.textContent = say;
    } else if (line && line.text) {
      nameEl.hidden = !line.speaker;
      nameEl.textContent = line.speaker || "";
      body.textContent = line.text;
    } else if (notice) {
      nameEl.hidden = true;
      body.textContent = notice;
    } else {
      nameEl.hidden = true;
      body.textContent = "";
    }
    const hasChoices = s.choices && s.choices.length;
    choices.hidden = !hasChoices;
    choices.innerHTML = "";
    (s.choices || []).forEach((c, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = c.label;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        game.choose(i);
        after();
      });
      choices.appendChild(btn);
    });
    $("textBox").querySelector(".textbox-next").hidden = !!hasChoices;
  }

  function renderRecord() {
    const rec = $("record");
    rec.hidden = !recordOpen;
    if (!recordOpen || !game) return;
    const s = game.snapshot();
    $("tabEvidence").classList.toggle("is-on", recordTab === "evidence");
    $("tabProfiles").classList.toggle("is-on", recordTab === "profiles");
    $("recordHint").textContent = presenting
      ? "Choose evidence to present."
      : "Evidence never writes back to the deck.";
    const list = $("recordList");
    const detail = $("recordDetail");
    list.innerHTML = "";
    detail.hidden = true;
    const showDetail = (res, title, text, fallback) => {
      detail.hidden = false;
      const icon = $("recordIcon");
      if (!res.url && fallback && fallback.url) {
        fillSlot(icon, fallback, title, { w: res.w, h: res.h });
      } else {
        fillSlot(icon, res, title, { small: true });
      }
      $("recordText").textContent = title + "\n\n" + (text || "");
    };
    const thumb = (res) => {
      const t = document.createElement("span");
      t.className = "record-thumb art-slot";
      fillSlot(t, res, "", { w: 40, h: 40, empty: true });
      return t;
    };
    if (recordTab === "evidence") {
      if (!s.collected.length) {
        const empty = document.createElement("li");
        empty.className = "record-empty";
        empty.textContent = "No evidence yet.";
        list.appendChild(empty);
        return;
      }
      s.collected.forEach((slug) => {
        const ev = game.evidenceFor(slug);
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        const evRes = artFor("evidence", ev || { slug, header: {} });
        btn.appendChild(thumb(evRes));
        btn.appendChild(document.createTextNode(ev ? ev.title : slug));
        btn.classList.toggle("is-on", selectedRecord === slug);
        btn.addEventListener("click", () => {
          if (presenting) {
            presenting = false;
            recordOpen = false;
            game.present(slug);
            after();
            return;
          }
          selectedRecord = slug;
          list.querySelectorAll("button").forEach((b) => b.classList.toggle("is-on", b === btn));
          showDetail(evRes, ev ? ev.title : slug, ev ? (ev.description || ev.body || "") : "");
        });
        li.appendChild(btn);
        list.appendChild(li);
      });
    } else {
      const people = game.indexed.byKind.character || [];
      if (!people.length) {
        const empty = document.createElement("li");
        empty.className = "record-empty";
        empty.textContent = "No profiles in this deck.";
        list.appendChild(empty);
        return;
      }
      people.forEach((ch) => {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        const prRes = artFor("profile", ch);
        const portrait = artFor("portrait", ch);
        btn.appendChild(thumb(prRes.url ? prRes : portrait));
        btn.appendChild(document.createTextNode(ch.name || ch.title));
        btn.addEventListener("click", () => {
          list.querySelectorAll("button").forEach((b) => b.classList.toggle("is-on", b === btn));
          showDetail(prRes, ch.name || ch.title, (ch.body || "").trim(), portrait);
        });
        li.appendChild(btn);
        list.appendChild(li);
      });
    }
  }

  function render() {
    if (!game) return;
    const s = game.snapshot();
    const loc = s.location || {};
    const room = loc.type === "room" ? game.pack(loc.slug) : null;
    caseInfo(loc.slug ? game.pack(loc.slug) : null);
    const inRoom = !!(loc.type === "room" && room);
    $("stageDialogue").hidden = inRoom;
    screenPlay.classList.toggle("in-room", inRoom);
    if (inRoom) {
      renderRoom(room);
    } else {
      $("stageOffice").hidden = true;
      $("stageGeneric").hidden = true;
      $("roomSpots").hidden = true;
      $("roomArtTag").hidden = true;
      renderSceneArt(loc.slug ? game.pack(loc.slug) : null);
    }
    renderExamine(inRoom ? s.hotspots : []);
    renderPocket(s, inRoom);
    const bb = $("btnBuild");
    if (bb) bb.hidden = !inRoom;
    const startRoom = String((game.indexed.caseCard && game.indexed.caseCard.start) || "").replace(/^room:\s*/i, "");
    $("playHint").hidden = !(inRoom && loc.slug === startRoom && !s.say);
    renderTestimony(s);
    renderPenalties(s);
    renderText(s);
    const speaker = s.say ? "" : (s.line && s.line.speaker) || "";
    const mood = (s.line && s.line.mood) || "idle";
    if (loc.type !== "room") renderPortrait(speaker, mood);
    if (s.notice && $("blotterNote")) {
      $("blotterNote").textContent = s.notice;
    }
    let status = "smh.kd1";
    if (loc.type === "room") status = "examining · " + (room ? room.title : loc.slug);
    else if (loc.type === "scene") status = (s.ended === "win" ? "case closed · " : "talking · ") + loc.slug;
    else if (loc.type === "testimony") status = "testimony · " + loc.slug;
    if (s.ended === "lose") status = "the case went cold";
    if (trying) status = "test play · " + status;
    setStatus(status);
    renderRecord();
  }

  function after() {
    render();
    writeSave();
  }

  /* —— click builder host —— builder.js edits rooms; the game only ever reads them. */

  function rebuildPack(old, body, sha) {
    const text = "---\n" + Object.entries(old.header || {}).map(([k, v]) => k + ": " + JSON.stringify(v)).join("\n") + "\n---\n\n" + body;
    const fresh = SMHParser.parsePackage(text, { slug: old.slug, rel: old.rel, files: old.files, title: old.title });
    fresh.files = old.files || [];
    fresh.rel = old.rel;
    fresh.sha = sha;
    return fresh;
  }

  window.KD1Host = {
    $,
    deckId: () => currentDeckId,
    loaded: () => loaded,
    game: () => game,
    artFor,
    artImg,
    fillSlot,
    drawRoomBase,
    drawCork,
    corkBoardClass,
    setStatus,
    async reload() {
      loaded = await fetchDeck(currentDeckId);
      return loaded;
    },
    patchPack(slug, body, sha) {
      const old = loaded.indexed.bySlug[slug];
      if (!old) return;
      const fresh = rebuildPack(old, body, sha);
      const list = loaded.indexed.packages.map((p) => (p === old || p.slug === slug ? fresh : p));
      loaded.indexed = SMHParser.indexDeck(list);
    },
    addImage(path, m) {
      loaded.images[path] = m;
      const copy = Object.assign({}, loaded.images);
      delete copy.__index;
      loaded.images.__index = SMHArt.makeIndex(copy);
    },
    /** Back to the case files screen. */
    caseFiles() { showScreen("picker"); },
    /** Leave Build into Play at a room (no slug: the case's start). fresh: new game + test save; else keep what's in your pocket. */
    playAt(slug, fresh) {
      const old = game;
      game = SMHEngine.createGame(loaded.indexed);
      game.start();
      if (fresh || !old) {
        trying = true;
      } else {
        game.state.collected = old.state.collected.slice();
        game.state.taken = old.state.taken.slice();
        game.state.unlocked = old.state.unlocked.slice();
        game.state.solved = old.state.solved.slice();
        game.state.pins = old.state.pins.map((p) => Object.assign({}, p));
        game.state.strings = old.state.strings.map((x) => x.slice());
        game.state.penaltiesLeft = old.state.penaltiesLeft;
      }
      if (slug) { try { game.jump({ type: "room", slug }); } catch { /* stay at start */ } }
      if (fresh) game.state.notice = "";
      presenting = false;
      recordOpen = false;
      $("record").hidden = true;
      showScreen("play");
      after();
    },
    renderPlay() { render(); },
    caseInfo,
    scale,
  };

  function advanceFromUi() {
    if (!game) return;
    const s = game.snapshot();
    if (s.choices && s.choices.length) return;
    if (s.location && s.location.type === "testimony" && !s.say) return;
    game.advance();
    after();
  }

  /* —— new case: a fresh deck, opened straight into Build on its first room —— */

  function newCaseForm(open) {
    $("newCaseForm").hidden = !open;
    $("btnNewCase").hidden = open;
    if (open) {
      const inp = $("newCaseName");
      inp.value = "";
      inp.focus();
    }
  }

  async function makeCase() {
    const title = $("newCaseName").value.trim();
    const hint = $("pickerHint");
    if (!title) { $("newCaseName").focus(); return; }
    const btn = $("btnNewCaseMake");
    btn.disabled = true;
    hint.textContent = "making " + title + "…";
    let doc = null;
    try {
      const res = await fetch("/api/new-deck", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-KD1-Build": "1" },
        body: JSON.stringify({ title }),
      });
      doc = await res.json();
    } catch {
      doc = { ok: false, error: "server not answering" };
    }
    btn.disabled = false;
    if (!doc || !doc.ok) {
      hint.textContent = "Couldn't make the case: " + ((doc && doc.error) || "?");
      return;
    }
    newCaseForm(false);
    await loadDecks();
    await openTitle(doc.id);
    if (currentDeckId !== doc.id || !loaded) return;
    window.KD1Host.playAt(doc.room, true);
    if (window.KDBuilder) window.KDBuilder.enter(doc.room);
  }

  $("btnNewCase").addEventListener("click", () => newCaseForm(true));
  $("btnNewCaseCancel").addEventListener("click", () => newCaseForm(false));
  $("btnNewCaseMake").addEventListener("click", makeCase);
  $("newCaseName").addEventListener("keydown", (e) => {
    e.stopPropagation(); // the play keys (Space/Enter advance) must not eat typing here
    if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); makeCase(); }
    else if (e.key === "Escape") { e.preventDefault(); newCaseForm(false); }
  });
  $("btnBackFiles").addEventListener("click", () => loadDecks());

  $("btnStart").addEventListener("click", () => begin(false));
  $("btnContinue").addEventListener("click", () => begin(true));
  $("btnBackFiles").addEventListener("click", () => showScreen("picker"));
  // back to the title re-reads the deck, so newly dropped art shows up on Continue
  $("btnTitle").addEventListener("click", () => { if (currentDeckId) openTitle(currentDeckId); else showScreen("title"); });
  $("textBox").addEventListener("click", advanceFromUi);
  $("btnRecord").addEventListener("click", () => {
    recordOpen = true;
    presenting = false;
    renderRecord();
    $("record").hidden = false;
  });
  $("recordClose").addEventListener("click", () => {
    recordOpen = false;
    presenting = false;
    $("record").hidden = true;
  });
  $("record").addEventListener("click", (e) => {
    if (e.target === $("record")) {
      recordOpen = false;
      presenting = false;
      $("record").hidden = true;
    }
  });
  $("tabEvidence").addEventListener("click", () => { recordTab = "evidence"; renderRecord(); });
  $("tabProfiles").addEventListener("click", () => { recordTab = "profiles"; renderRecord(); });
  $("btnPress").addEventListener("click", () => { if (game) { game.press(); after(); } });
  $("btnPresent").addEventListener("click", () => {
    if (!game) return;
    presenting = true;
    recordTab = "evidence";
    recordOpen = true;
    renderRecord();
    $("record").hidden = false;
  });

  $("btnBuild").addEventListener("click", () => {
    if (!game || !window.KDBuilder || KDBuilder.isOn()) return;
    const loc = game.snapshot().location || {};
    if (loc.type === "room") KDBuilder.enter(loc.slug);
  });

  document.addEventListener("keydown", (e) => {
    if (window.KDBuilder && KDBuilder.isOn()) return; // the builder has its own keys
    if ((e.ctrlKey || e.metaKey) && (e.key === "b" || e.key === "B") && game && !recordOpen) {
      const loc = game.snapshot().location || {};
      if (loc.type === "room" && window.KDBuilder) { e.preventDefault(); KDBuilder.enter(loc.slug); }
      return;
    }
    if (e.key === "Escape" && recordOpen) {
      recordOpen = false;
      presenting = false;
      $("record").hidden = true;
      return;
    }
    if (e.key === " " || e.key === "Enter") {
      if (recordOpen) return;
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "BUTTON" && e.target.id !== "textBox") return;
      e.preventDefault();
      advanceFromUi();
    }
  });

  window.addEventListener("resize", scale);
  scale();
  tickClock();
  setInterval(tickClock, 15000);
  showScreen("picker");
  loadDecks();
})();
