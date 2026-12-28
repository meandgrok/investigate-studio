/* SMH Investigate Studio click builder: build in place on the room, play later.
   Browser only. Edits room pages through /api/build/*; never touches the play save.
   Build mode: draw zones on the art, drop PNG objects, give each a card (look, go to, take, scene, lock). */
(() => {
  "use strict";

  const H = () => window.KD1Host;
  const $ = (id) => document.getElementById(id);
  const W = 960;
  const HGT = 540;
  const MIN = 8;
  const UNDO_MAX = 25;
  const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
  // zones get 4 free corners (TL TR BR BL) and 4 edge grips; see shape.js
  const CORNERS = ["tl", "tr", "br", "bl"];
  const EDGES = [["n", 0, 1], ["e", 1, 2], ["s", 2, 3], ["w", 3, 0]];
  const NS = "http://www.w3.org/2000/svg";
  const ACTIONS = [
    ["look", "Look only"],
    ["room", "Go to room"],
    ["take", "Take item (into pocket)"],
    ["scene", "Start scene"],
    ["get", "Give evidence (stays here)"],
    ["testimony", "Start testimony"],
  ];

  const B = {
    on: false,
    slug: "",
    body: "",
    sha: "",
    spots: [],
    sel: -1,
    undo: [],
    chain: Promise.resolve(),
    timer: 0,
    drag: null,
    hover: -1,
    raf: 0,
    form: "",
    lockUi: false,
    panel: "",
    bgFit: "",
    starter: null,
    starterFor: "",
    pinScene: "",
  };

  /* —— helpers —— */

  function el(tag, props, kids) {
    const n = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (v == null || v === false) return;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k in n && typeof v !== "string") n[k] = v;
      else n.setAttribute(k, v === true ? "" : v);
    });
    (kids || []).forEach((c) => { if (c != null) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return n;
  }

  function loaded() { return H().loaded(); }
  function deckId() { return H().deckId(); }
  function room() { return loaded().indexed.bySlug[B.slug] || null; }
  function packsOf(kind) { return (loaded().indexed.byKind[kind] || []).slice(); }
  function titleOf(slug) { const p = loaded().indexed.bySlug[slug]; return p ? p.title : slug; }
  function isOffice(r) { return String((r && r.background) || "").toLowerCase() === "office"; }

  async function post(path, doc) {
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-KD1-Build": "1" },
        body: JSON.stringify(Object.assign({ d: deckId() }, doc)),
      });
      return await res.json();
    } catch (err) {
      return { ok: false, error: "server not answering" };
    }
  }

  function status(text, bad) {
    const s = $("bStatus");
    if (s) { s.textContent = text; s.classList.toggle("is-bad", !!bad); }
  }

  /* —— spots model —— */

  function spotsFrom(body, r) {
    const list = SMHParser.parseRoom(body).hotspots;
    list.forEach((sp) => {
      if (sp.x == null && sp.kind !== "object" && isOffice(r)) {
        const box = SMHArt.officeRect(sp.name);
        if (box) Object.assign(sp, box, { auto: true });
      }
    });
    return list;
  }

  function actionOf(sp) {
    if (sp.kind === "cork" && !sp.target) return "none";
    const t = sp.target || {};
    if (t.type === "say") return "look";
    if (ACTIONS.some(([a]) => a === t.type)) return t.type;
    return "keep";
  }

  function lookOf(sp) {
    const t = sp.target || {};
    if (t.type === "say") return t.text === "…" ? "" : (t.text || "");
    return sp.look || "";
  }

  function setLook(sp, text) {
    if (actionOf(sp) === "look") {
      sp.target = { type: "say", text: String(text || "").trim() || "…" };
      sp.look = "";
    } else {
      sp.look = text;
    }
  }

  function setAction(sp, act) {
    const look = lookOf(sp);
    if (act === "none") {
      sp.target = null;
      sp.look = look;
      return;
    }
    if (act === "look") {
      sp.target = { type: "say", text: look || "…" };
      sp.look = "";
    } else {
      sp.look = look;
      const keep = sp.target && sp.target.type === act ? sp.target.slug : "";
      sp.target = { type: act, slug: keep || "" };
    }
  }

  /** What goes in the file: auto office boxes stay boxless; an action without a pick yet is a look. */
  function writable(sp) {
    const o = Object.assign({}, sp);
    if (sp.auto) { delete o.x; delete o.y; delete o.w; delete o.h; }
    if (sp.kind === "cork" && !sp.target) return o;
    const t = sp.target || {};
    if (t.type !== "say" && t.type !== "unknown" && !t.slug) {
      o.target = { type: "say", text: lookOf(sp) || "…" };
      o.look = "";
    }
    return o;
  }

  function uniqueName(want, skip) {
    const base = SMHParser.cleanSpotName(want);
    const used = new Set(B.spots.filter((s) => s !== skip).map((s) => s.name.toLowerCase()));
    if (!used.has(base.toLowerCase())) return base;
    let n = 2;
    while (used.has((base + " " + n).toLowerCase())) n += 1;
    return base + " " + n;
  }

  function order(sp) {
    if (sp.z != null) return Number(sp.z);
    return sp.kind === "object" ? 1 : sp.kind === "cork" ? 150 : 100;
  }

  function maxObjectZ() {
    return B.spots.filter((s) => s.kind === "object").reduce((m, s) => Math.max(m, order(s)), 0);
  }

  /* —— saving —— */

  function bodyNow() {
    return SMHParser.serializeRoom(B.body, B.spots.map(writable));
  }

  function save() {
    clearTimeout(B.timer);
    B.timer = 0;
    if (!B.slug) return B.chain;
    const body = bodyNow();
    if (body === B.body) return B.chain;
    B.undo.push({ body: B.body });
    if (B.undo.length > UNDO_MAX) B.undo.shift();
    return push(body);
  }

  function saveSoon() {
    clearTimeout(B.timer);
    status("editing…");
    B.timer = setTimeout(save, 450);
  }

  function push(body) {
    const slug = B.slug;
    B.body = body;
    renderUndo();
    B.chain = B.chain.then(async () => {
      status("saving…");
      const res = await post("/api/build/room", { slug, body, sha: B.sha });
      if (res.ok) {
        if (slug === B.slug) B.sha = res.sha;
        H().patchPack(slug, body, res.sha);
        status("saved ✓");
        return;
      }
      if (res.error === "changed on disk") {
        status("This room changed on disk. Reloaded it; redo your last change.", true);
        await H().reload();
        if (slug === B.slug) load(slug, true);
        return;
      }
      status("Couldn't save: " + (res.error || "?"), true);
    });
    return B.chain;
  }

  function undo() {
    if (!B.undo.length) { status("Nothing to undo."); return; }
    clearTimeout(B.timer);
    const entry = B.undo.pop();
    if (entry.header) { setHeader(entry.header, true).then(() => status("background undone")); return; }
    if (entry.scene) { undoSceneLines(entry.scene); return; }
    const body = entry.body;
    const was = B.spots[B.sel] ? B.spots[B.sel].name : "";
    B.spots = spotsFrom(body, room());
    B.sel = was ? B.spots.findIndex((sp) => sp.name === was) : -1;
    B.form = "";
    push(body);
    renderAll();
    status("undone");
  }

  async function settle() {
    if (B.timer) save();
    await B.chain;
  }

  /* —— enter / leave —— */

  function load(slug, keepUndo) {
    const r = loaded().indexed.bySlug[slug];
    if (!r || r.kind !== "room") return false;
    if (slug !== B.slug && !keepUndo) B.undo = [];
    B.slug = slug;
    B.body = r.body || "";
    B.sha = r.sha || "";
    B.spots = spotsFrom(B.body, r);
    B.sel = -1;
    B.form = "";
    B.lockUi = false;
    renderAll();
    return true;
  }

  async function enter(slug) {
    if (M.on && B.on) closeMgr(false);
    if (!B.on) {
      B.on = true;
      $("screenPlay").classList.add("is-building");
      $("artboard").classList.add("is-studio");
      STUDIO_PARTS.forEach((id) => { $(id).hidden = false; });
      hintShell();
      if (H().scale) H().scale();
      $("roomSpots").hidden = true;
      $("textDock").hidden = true;
      const bb = $("btnBuild");
      bb.textContent = "▶ Play";
      bb.title = "Back to playing this room (Ctrl+B)";
      bb.hidden = false;
    } else {
      await settle();
    }
    load(slug);
  }

  function leave() {
    if (!B.on) return;
    if (B.timer) save();
    B.on = false;
    B.drag = null;
    B.panel = "";
    if (M.on) {
      M.on = false;
      M.form = "";
      M.confirm = false;
      $("screenPlay").classList.remove("is-mgr");
      $("buildZones").hidden = false;
      const mb = $("buildMgr");
      if (mb) { mb.hidden = true; mb.innerHTML = ""; }
    }
    $("screenPlay").classList.remove("is-building");
    $("artboard").classList.remove("is-studio");
    STUDIO_PARTS.forEach((id) => { $(id).hidden = true; });
    closePlayMenu();
    ["buildLayer", "buildCard", "buildZones", "buildTools", "buildHint"].forEach((id) => { $(id).innerHTML = ""; });
    ["--kd-s", "--kd-vp-w", "--kd-vp-h", "--kd-stage-col", "--kd-main-h", "--kd-thumb-h"].forEach((k) => $("screenPlay").style.removeProperty(k));
    if (H().scale) H().scale();
    const bb = $("btnBuild");
    bb.textContent = "✎ Build";
    bb.title = "Build this room (Ctrl+B)";
  }

  async function exit(fresh) {
    await settle();
    const slug = B.slug;
    leave();
    H().playAt(slug, !!fresh);
  }

  /** Play Test from the case's start room, on the test save. */
  async function exitStart() {
    await settle();
    leave();
    H().playAt("", true);
  }

  // shown only while building: second bar, tool row, hint line, inspector, map layer, room dock, Play Test
  const STUDIO_PARTS = ["buildSide", "buildLayer", "buildBar", "buildSub", "buildTools", "buildHint", "kdPlayTest"];

  function closePlayMenu() {
    const m = $("playTestMenu");
    if (m) m.hidden = true;
    const b = $("btnPlayTestMore");
    if (b) b.setAttribute("aria-expanded", "false");
  }

  /* —— stage —— */

  function pt(e) {
    const r = $("buildLayer").getBoundingClientRect();
    return {
      x: Math.round((e.clientX - r.left) * W / (r.width || W)),
      y: Math.round((e.clientY - r.top) * HGT / (r.height || HGT)),
    };
  }

  function renderStage() {
    const r = room();
    if (!r) return;
    H().drawRoomBase(r, B.spots);
    $("roomSpots").hidden = true;
    const layer = $("buildLayer");
    layer.innerHTML = "";
    layer.classList.toggle("is-empty", !B.spots.some((s) => s.x != null));
    const list = B.spots.map((sp, i) => ({ sp, i })).filter((o) => o.sp.x != null);
    list.sort((a, b) => order(a.sp) - order(b.sp) || a.i - b.i);
    list.forEach(({ sp, i }) => {
      const quad = sp.kind === "zone" ? SMHShape.asQuad(sp.quad) : null;
      const box = el("div", {
        class: "bspot kind-" + sp.kind + (i === B.sel ? " is-sel" : "") + (i === B.hover ? " is-hover" : "") + (sp.auto ? " is-auto" : "") + (quad ? " has-quad" : ""),
        "data-i": String(i),
        title: sp.name,
      });
      box.style.left = sp.x + "px";
      box.style.top = sp.y + "px";
      box.style.width = sp.w + "px";
      box.style.height = sp.h + "px";
      box.style.zIndex = String(i === B.sel ? 1000 : order(sp));
      if (sp.kind === "object") {
        const art = SMHArt.objectArt(loaded().images, r, sp.image, deckId());
        if (art.url) box.appendChild(el("img", { class: "bspot-img", src: art.url, alt: "", draggable: false }));
        else box.appendChild(el("span", { class: "bspot-ph", text: sp.image ? "missing " + sp.image : "pick a PNG" }));
      }
      if (sp.kind === "cork") {
        const mode = H().artFor("room", r).url ? "art" : "stand-in";
        const board = el("div", { class: "bcork " + H().corkBoardClass(sp, mode) });
        const pv = corkPreview(sp);
        H().drawCork(board, sp.w, sp.h, pv.pins, pv.strings, null);
        box.appendChild(board);
        box.appendChild(el("span", { class: "bcork-tag", text: pv.sample ? "sample pins" : "preview · in play: what you've found" }));
      }
      const tag = actionOf(sp);
      box.appendChild(el("span", { class: "bspot-name", text: sp.name + (tag === "look" ? "" : " · " + tag) + (sp.needs ? " · 🔒" : "") }));
      if (quad) box.appendChild(quadSvg(quad, sp));
      if (i === B.sel && sp.kind === "zone") quadHandles(box, sp);
      else if (i === B.sel) HANDLES.forEach((h) => box.appendChild(el("span", { class: "bh bh-" + h, "data-h": h })));
      layer.appendChild(box);
    });
    if (B.drag && B.drag.mode === "draw" && B.drag.box) {
      const g = el("div", { class: "bghost" });
      const b = B.drag.box;
      Object.assign(g.style, { left: b.x + "px", top: b.y + "px", width: b.w + "px", height: b.h + "px" });
      layer.appendChild(g);
    }
    placeCard();
    H().setStatus("building · " + r.title + " · " + r.slug);
  }

  /** The quad outline, drawn in the zone's box. Same polygon Play clips and hit-tests with. */
  function quadSvg(quad, sp) {
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "bquad");
    svg.setAttribute("width", String(sp.w));
    svg.setAttribute("height", String(sp.h));
    svg.setAttribute("viewBox", "0 0 " + sp.w + " " + sp.h);
    svg.setAttribute("aria-hidden", "true");
    const poly = document.createElementNS(NS, "polygon");
    poly.setAttribute("class", "bquad-poly");
    poly.setAttribute("points", SMHShape.svgPoints(quad, sp));
    svg.appendChild(poly);
    return svg;
  }

  /** 4 corner handles (skew) + 4 edge grips on a selected zone, placed on its polygon. */
  function quadHandles(box, sp) {
    const poly = SMHShape.spotPoly(sp);
    if (!poly) return;
    EDGES.forEach(([name, a, b]) => {
      const g = el("span", { class: "be be-" + name, "data-e": name, title: "Drag this edge" });
      g.style.left = ((poly[a][0] + poly[b][0]) / 2 - sp.x) + "px";
      g.style.top = ((poly[a][1] + poly[b][1]) / 2 - sp.y) + "px";
      box.appendChild(g);
    });
    CORNERS.forEach((c, k) => {
      const h = el("span", { class: "bq bq-" + c, "data-q": String(k), title: c.toUpperCase() + " corner · drag to skew" });
      h.style.left = (poly[k][0] - sp.x) + "px";
      h.style.top = (poly[k][1] - sp.y) + "px";
      box.appendChild(h);
    });
  }

  /** Topmost spot under a stage point, using the real polygon (quads) or box. */
  function hitAt(p) {
    const list = B.spots.map((sp, i) => ({ sp, i })).filter((o) => o.sp.x != null);
    list.sort((a, b) => (b.i === B.sel ? 1000 : order(b.sp)) - (a.i === B.sel ? 1000 : order(a.sp)) || b.i - a.i);
    const top = list.find((o) => SMHShape.hitSpot(o.sp, p.x, p.y));
    return top ? top.i : -1;
  }

  /** Redraw at most once a frame while dragging. */
  function stageSoon() {
    if (B.raf) return;
    B.raf = requestAnimationFrame(() => { B.raf = 0; renderStage(); syncBoxInputs(); });
  }

  function setHover(i) {
    if (B.hover === i) return;
    B.hover = i;
    document.querySelectorAll("#buildLayer .bspot").forEach((n) => n.classList.toggle("is-hover", Number(n.dataset.i) === i));
  }

  function select(i) {
    if (i >= 0) B.panel = "";
    if (B.sel === i) return;
    if (B.timer) save();
    B.sel = i;
    B.form = "";
    B.lockUi = false;
    renderStage();
    renderCard();
    renderZones();
    renderHint();
  }

  function clampBox(b) {
    b.w = Math.max(MIN, Math.min(W, Math.round(b.w)));
    b.h = Math.max(MIN, Math.min(HGT, Math.round(b.h)));
    b.x = Math.max(0, Math.min(W - b.w, Math.round(b.x)));
    b.y = Math.max(0, Math.min(HGT - b.h, Math.round(b.y)));
    return b;
  }

  function onDown(e) {
    if (!B.on || e.button !== 0) return;
    const p = pt(e);
    const handle = e.target.closest(".bh");
    const corner = e.target.closest(".bq");
    const edge = e.target.closest(".be");
    const hit = hitAt(p);
    if ((corner || edge) && B.sel >= 0) {
      const sp = B.spots[B.sel];
      const quad = SMHShape.spotPoly(sp);
      B.drag = corner
        ? { mode: "corner", q: Number(corner.dataset.q), start: p, quad, moved: false }
        : { mode: "edge", e: edge.dataset.e, start: p, quad, moved: false };
    } else if (handle && B.sel >= 0) {
      const sp = B.spots[B.sel];
      B.drag = { mode: "resize", h: handle.dataset.h, start: p, orig: { x: sp.x, y: sp.y, w: sp.w, h: sp.h }, moved: false };
    } else if (hit >= 0) {
      select(hit);
      const sp = B.spots[hit];
      B.drag = { mode: "move", start: p, orig: { x: sp.x, y: sp.y, w: sp.w, h: sp.h }, quad: SMHShape.asQuad(sp.quad), moved: false };
    } else {
      select(-1);
      B.drag = { mode: "draw", start: p, box: null, moved: false };
    }
    $("buildLayer").setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  function onMove(e) {
    const d = B.drag;
    if (!d) {
      if (B.on && e.target && e.target.closest && e.target.closest("#buildLayer")) setHover(hitAt(pt(e)));
      return;
    }
    const p = pt(e);
    const dx = p.x - d.start.x;
    const dy = p.y - d.start.y;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    d.moved = true;
    if (d.mode === "draw") {
      const x = Math.max(0, Math.min(d.start.x, p.x));
      const y = Math.max(0, Math.min(d.start.y, p.y));
      d.box = { x, y, w: Math.min(W, Math.max(d.start.x, p.x)) - x, h: Math.min(HGT, Math.max(d.start.y, p.y)) - y };
      renderStage();
      return;
    }
    const sp = B.spots[B.sel];
    if (!sp) return;
    const o = d.orig;
    if (d.mode === "corner" || d.mode === "edge") {
      const q = d.quad.map((pt0) => pt0.slice());
      const ks = d.mode === "corner" ? [d.q] : EDGES.find(([n]) => n === d.e).slice(1);
      // edges slide straight out (n/s up-down, e/w sideways), so a rectangle stays a rectangle
      const mx = d.mode === "edge" && (d.e === "n" || d.e === "s") ? 0 : dx;
      const my = d.mode === "edge" && (d.e === "e" || d.e === "w") ? 0 : dy;
      ks.forEach((k) => { q[k] = [Math.max(0, Math.min(W, d.quad[k][0] + mx)), Math.max(0, Math.min(HGT, d.quad[k][1] + my))]; });
      const bb = SMHShape.bbox(q);
      if (bb.w >= MIN && bb.h >= MIN) SMHShape.applyQuad(sp, q);
    } else if (d.mode === "move" && d.quad) {
      SMHShape.applyQuad(sp, SMHShape.translateQuad(d.quad, dx, dy));
    } else if (d.mode === "move") {
      Object.assign(sp, clampBox({ x: o.x + dx, y: o.y + dy, w: o.w, h: o.h }));
    } else {
      let { x, y, w, h } = o;
      if (d.h.includes("e")) w = o.w + dx;
      if (d.h.includes("s")) h = o.h + dy;
      if (d.h.includes("w")) { w = o.w - dx; x = o.x + dx; }
      if (d.h.includes("n")) { h = o.h - dy; y = o.y + dy; }
      if (w < MIN) { if (d.h.includes("w")) x = o.x + o.w - MIN; w = MIN; }
      if (h < MIN) { if (d.h.includes("n")) y = o.y + o.h - MIN; h = MIN; }
      // corner drag on an object keeps the picture's shape unless Shift is held
      if (sp.kind === "object" && d.h.length === 2 && !e.shiftKey && o.w && o.h) {
        const ratio = o.w / o.h;
        const nh = Math.max(MIN, Math.round(w / ratio));
        if (d.h.includes("n")) y = o.y + o.h - nh;
        h = nh;
      }
      Object.assign(sp, clampBox({ x, y, w, h }));
    }
    sp.auto = false;
    stageSoon();
  }

  function onUp() {
    const d = B.drag;
    B.drag = null;
    if (!d) return;
    if (d.mode === "draw") {
      if (d.box && d.box.w >= MIN * 2 && d.box.h >= MIN * 2) {
        addSpot("zone", d.box);
      } else {
        renderStage();
      }
      return;
    }
    if (d.moved) {
      if (B.raf) { cancelAnimationFrame(B.raf); B.raf = 0; }
      renderStage();
      if (d.mode === "corner" || d.mode === "edge") { renderCard(); renderZones(); } else syncBoxInputs();
      save();
    }
  }

  function addSpot(kind, box, extra) {
    const sp = Object.assign({
      kind,
      name: uniqueName(kind === "object" ? "Object" : kind === "cork" ? "Cork board" : "Zone"),
      target: kind === "cork" ? null : { type: "say", text: "…" },
      look: "",
      image: "",
      z: kind === "object" ? maxObjectZ() + 1 : null,
      needs: "",
      locked: "",
      shows: "",
      board: "",
      extra: [],
    }, clampBox(Object.assign({}, box)), extra || {});
    sp.id = SMHParser.spotId(sp.name);
    B.spots.push(sp);
    B.panel = "";
    B.sel = B.spots.length - 1;
    B.form = "";
    save();
    renderAll();
    const name = $("bName");
    if (name) { name.focus(); name.select(); }
    return sp;
  }

  function removeSel() {
    const sp = B.spots[B.sel];
    if (!sp) return;
    B.spots.splice(B.sel, 1);
    B.sel = -1;
    save();
    renderAll();
    status("removed " + sp.name + " · Ctrl+Z brings it back");
  }

  /* —— images —— */

  function readAsDataUrl(file) {
    return new Promise((ok, bad) => {
      const fr = new FileReader();
      fr.onload = () => ok(String(fr.result || ""));
      fr.onerror = () => bad(fr.error);
      fr.readAsDataURL(file);
    });
  }

  function naturalSize(url) {
    return new Promise((ok) => {
      const img = new Image();
      img.onload = () => ok({ w: img.naturalWidth || 160, h: img.naturalHeight || 160 });
      img.onerror = () => ok({ w: 160, h: 160 });
      img.src = url;
    });
  }

  async function upload(file, kind) {
    if (!/^image\/(png|webp|jpeg)$/.test(file.type || "") && !/\.(png|webp|jpe?g)$/i.test(file.name || "")) {
      status("PNG, WebP or JPG only.", true);
      return null;
    }
    status("uploading " + file.name + "…");
    const data = await readAsDataUrl(file);
    const res = await post("/api/build/upload", { name: file.name, data, kind: kind || "objects" });
    if (!res.ok) { status("Upload failed: " + (res.error || "?"), true); return null; }
    H().addImage(res.path, res.m);
    status("added " + res.path);
    return res.path;
  }

  function fitTo(nat, maxSide) {
    const s = Math.min(1, maxSide / Math.max(nat.w, nat.h));
    return { w: Math.max(MIN, Math.round(nat.w * s)), h: Math.max(MIN, Math.round(nat.h * s)) };
  }

  /** Point an object at a picture. New objects take the picture's shape. */
  async function setImage(sp, path, resize) {
    sp.image = path;
    const art = SMHArt.objectArt(loaded().images, room(), path, deckId());
    if (resize && art.url) {
      const nat = await naturalSize(art.url);
      const size = fitTo(nat, 240);
      const cx = sp.x + sp.w / 2;
      const cy = sp.y + sp.h / 2;
      Object.assign(sp, clampBox({ x: cx - size.w / 2, y: cy - size.h / 2, w: size.w, h: size.h }));
    }
    if (/^Object( \d+)?$/.test(sp.name)) {
      const stem = path.split("/").pop().replace(/\.[a-z]+$/i, "").replace(/[-_]+/g, " ");
      sp.name = uniqueName(stem.charAt(0).toUpperCase() + stem.slice(1), sp);
      sp.id = SMHParser.spotId(sp.name);
    }
    sp.fresh = false;
    save();
    renderAll();
  }

  async function dropFiles(files, p) {
    for (const file of files) {
      const path = await upload(file);
      if (!path) continue;
      const art = SMHArt.objectArt(loaded().images, room(), path, deckId());
      const size = fitTo(await naturalSize(art.url), 240);
      const sp = addSpot("object", { x: p.x - size.w / 2, y: p.y - size.h / 2, w: size.w, h: size.h }, { image: path });
      const stem = path.split("/").pop().replace(/\.[a-z]+$/i, "").replace(/[-_]+/g, " ");
      sp.name = uniqueName(stem.charAt(0).toUpperCase() + stem.slice(1), sp);
      sp.id = SMHParser.spotId(sp.name);
      save();
      renderAll();
      p = { x: p.x + 24, y: p.y + 24 };
    }
  }

  /* —— new packages —— */

  async function newRoom(title, backTo) {
    await settle();
    const body = backTo
      ? "hotspot Back (16,190 90x200) -> room:" + backTo + "\n  look: Back to " + SMHParser.cleanSpotName(titleOf(backTo)) + ".\n"
      : "";
    const res = await post("/api/build/new", { kind: "room", title, body });
    if (!res.ok) { status("Couldn't make the room: " + (res.error || "?"), true); return ""; }
    await H().reload();
    status("new room " + res.slug + " · its art slot is art/rooms/" + res.slug + ".png (960×540)");
    return res.slug;
  }

  async function newItem(title, image, body) {
    await settle();
    const res = await post("/api/build/new", { kind: "evidence", title, header: image ? { image } : {}, body: body || "" });
    if (!res.ok) { status("Couldn't make the item: " + (res.error || "?"), true); return ""; }
    await H().reload();
    return res.slug;
  }

  /* —— card —— */

  /** The inspector is docked in the studio sidebar now: always there, never over the art. */
  function placeCard() {
    const card = $("buildCard");
    card.hidden = false;
    card.classList.remove("on-left");
  }

  function quadText(sp) {
    const poly = SMHShape.spotPoly(sp);
    if (!poly) return "";
    return CORNERS.map((c, k) => c.toUpperCase() + " " + poly[k][0] + "," + poly[k][1]).join(" · ");
  }

  function syncBoxInputs() {
    const sp = B.spots[B.sel];
    if (!sp) return;
    const qt = $("bQuadText");
    if (qt) qt.textContent = quadText(sp);
    const qk = $("bShapeKind");
    if (qk) qk.textContent = SMHShape.asQuad(sp.quad) ? "Skewed · 4-corner quad" : "Rectangle";
    const rr = $("bResetRect");
    if (rr) rr.disabled = !SMHShape.asQuad(sp.quad);
    ["x", "y", "w", "h"].forEach((k) => {
      const inp = $("bBox_" + k);
      if (inp && document.activeElement !== inp) inp.value = sp[k] == null ? "" : String(sp[k]);
    });
  }

  function options(list, current, empty) {
    const out = [el("option", { value: "", text: empty || "— pick —" })];
    list.forEach((p) => out.push(el("option", { value: p.slug, text: p.title + " · " + p.slug, selected: p.slug === current })));
    return out;
  }

  function row(label, kids, cls) {
    return el("div", { class: "bc-row" + (cls ? " " + cls : "") }, [el("label", { class: "bc-label", text: label })].concat(kids));
  }

  /* —— Action Type: four mockup buttons over the six real actions —— */
  const TYPES = [
    ["inspect", "Inspect Clue", ["look", "get"]],
    ["pickup", "Pick Up", ["take"]],
    ["door", "Door", ["room"]],
    ["dialogue", "Dialogue", ["scene", "testimony"]],
  ];
  const SUBS = {
    inspect: [["look", "Just a look"], ["get", "Gives evidence"]],
    dialogue: [["scene", "Scene"], ["testimony", "Testimony"]],
  };
  function typeOf(act) {
    const t = TYPES.find((x) => x[2].includes(act));
    return t ? t[0] : "";
  }
  /** The short word in the zone list (mockup: inspect / pick up / door / dialogue). */
  function typeWord(sp) {
    const act = actionOf(sp);
    if (act === "none") return "pins only";
    if (act === "keep") return "as written";
    if (act === "get") return "evidence";
    if (act === "testimony") return "testimony";
    return { inspect: "inspect", pickup: "pick up", door: "door", dialogue: "dialogue" }[typeOf(act)] || act;
  }

  function pickAction(sp, act) {
    if (actionOf(sp) === act) return;
    setAction(sp, act);
    B.form = "";
    save();
    renderAll();
  }

  function actionRows(sp, act, card) {
    const cur = typeOf(act);
    const seg = el("div", { class: "bc-seg", id: "bActType", role: "radiogroup", "aria-label": "Action type" },
      TYPES.map(([key, label, acts]) => el("button", {
        type: "button", class: "bc-seg-btn" + (key === cur ? " is-on" : ""), id: "bAct_" + key, role: "radio",
        "aria-checked": key === cur ? "true" : "false", text: label,
        onclick: () => { if (!acts.includes(actionOf(sp))) pickAction(sp, acts[0]); },
      })));
    card.appendChild(row(sp.kind === "cork" ? "When the board is clicked" : "Action type", [seg], "bc-row-type"));
    const extra = (SUBS[cur] || []).map(([a, label]) => el("button", {
      type: "button", class: "bc-sub-btn" + (a === act ? " is-on" : ""), id: "bSub_" + a, "aria-pressed": a === act ? "true" : "false",
      text: label, onclick: () => pickAction(sp, a),
    }));
    if (sp.kind === "cork") extra.push(el("button", {
      type: "button", class: "bc-sub-btn" + (act === "none" ? " is-on" : ""), id: "bAct_none", "aria-pressed": act === "none" ? "true" : "false",
      text: "Nothing (just the pins)", onclick: () => pickAction(sp, "none"),
    }));
    if (extra.length) card.appendChild(el("div", { class: "bc-subs", role: "group", "aria-label": "kind" }, extra));
    if (act === "keep") card.appendChild(el("p", { class: "bc-note", id: "bKept", text: "Kept as written: " + SMHParser.targetText(sp.target) + ". Pick a type to change it." }));
  }

  function renderCard() {
    const card = $("buildCard");
    card.innerHTML = "";
    const sp = B.spots[B.sel];
    if (!sp) {
      card.hidden = false;
      if (B.panel === "bg") { card.appendChild(bgPanel()); return; }
      card.appendChild(el("p", { class: "bc-empty", id: "bEmpty", text: "Pick a zone in the list above, or click one on the room. Drag on the room to draw a new zone." }));
      return;
    }
    const act = actionOf(sp);
    const kindWord = sp.kind === "object" ? "OBJECT" : sp.kind === "cork" ? "CORK BOARD" : "ZONE";

    card.appendChild(el("div", { class: "bc-head bc-editing" }, [
      el("span", { class: "bc-kind" }, ["EDITING " + kindWord + " ", el("b", { text: String(B.sel + 1).padStart(2, "0") })]),
      el("button", { type: "button", class: "btn-ghost bc-x", text: "×", title: "Close (Esc)", "aria-label": "Close inspector", onclick: () => select(-1) }),
    ]));

    card.appendChild(row(sp.kind === "object" ? "Object name" : sp.kind === "cork" ? "Board name" : "Zone name", [el("input", {
      id: "bName", class: "bc-input", value: sp.name, maxlength: "60",
      oninput: (e) => { sp.name = SMHParser.cleanSpotName(e.target.value); sp.id = SMHParser.spotId(sp.name); renderStage(); saveSoon(); },
      onchange: (e) => { sp.name = uniqueName(e.target.value, sp); sp.id = SMHParser.spotId(sp.name); e.target.value = sp.name; save(); renderStage(); renderZones(); },
    })]));

    const lockOn = !!sp.needs || B.lockUi;
    if (!lockOn) {
      actionRows(sp, act, card);
      targetRows(sp, act, card);
    }
    puzzleSection(sp, act, lockOn, card);
    if (!lockOn) card.appendChild(lookRow(sp, "Examine text"));

    if (sp.kind === "cork") card.appendChild(corkOptions(sp));
    else if (sp.kind === "object") card.appendChild(imagePicker(sp));
    else if (B.form === "picture") card.appendChild(pictureForm(sp));

    const more = [];
    if (sp.kind === "zone" && B.form !== "picture") more.push(el("button", {
      type: "button", id: "bGivePic", class: "btn-ghost",
      text: sp.auto ? "Give it a picture… (replaces the built-in " + sp.name.toLowerCase() + ")" : "Give it a picture…",
      title: "Turn this into a PNG object: same box, name, look and action",
      onclick: () => { B.form = "picture"; renderCard(); },
    }));
    if (sp.kind === "zone") more.push(el("button", {
      type: "button", id: "bMakeCork", class: "btn-ghost",
      text: sp.auto ? "Make it a cork board (replaces the drawn " + sp.name.toLowerCase() + ")" : "Make it a cork board",
      title: "Same box, name and action; in play it shows pins for what you've found",
      onclick: () => {
        const i = B.sel;
        B.spots[i] = SMHParser.toCork(sp, sp.x != null ? { x: sp.x, y: sp.y, w: sp.w, h: sp.h } : null);
        B.form = "";
        save();
        renderAll();
        status("cork board ✓ · Ctrl+Z undoes");
      },
    }));
    more.push(
      el("button", { type: "button", id: "bSendBack", class: "btn-ghost", text: "Send back", title: "Behind the other zones and objects", onclick: () => { sp.z = Math.min(...B.spots.map(order)) - 1; save(); renderAll(); } }),
      el("button", { type: "button", id: "bBringFront", class: "btn-ghost", text: "Bring front", title: "In front of the other zones and objects", onclick: () => { sp.z = Math.max(...B.spots.map(order)) + 1; save(); renderAll(); } }),
    );
    card.appendChild(el("div", { class: "bc-more", id: "bMore" }, more));

    // Advanced: the pixel math (box, corners, layer), closed unless she opens it
    const adv = el("details", { class: "bc-adv", id: "bAdvanced" });
    if (B.adv) adv.open = true;
    adv.addEventListener("toggle", () => { B.adv = adv.open; });
    adv.appendChild(el("summary", { class: "bc-adv-sum", id: "bAdvancedSum", text: "Advanced · box, corners, layer" }));
    const box = el("div", { class: "bc-box" }, ["x", "y", "w", "h"].map((k) => el("label", {}, [k, el("input", {
      id: "bBox_" + k, type: "number", class: "bc-num", value: sp[k] == null ? "" : String(sp[k]),
      onchange: (e) => {
        const v = Number(e.target.value);
        if (!Number.isFinite(v)) return;
        if (sp.x == null) Object.assign(sp, { x: 400, y: 200, w: 120, h: 100 });
        const from = { x: sp.x, y: sp.y, w: sp.w, h: sp.h };
        sp[k] = v;
        sp.auto = false;
        Object.assign(sp, clampBox({ x: sp.x, y: sp.y, w: sp.w, h: sp.h }));
        // a skewed zone keeps its shape, stretched into the new box
        if (SMHShape.asQuad(sp.quad)) SMHShape.applyQuad(sp, SMHShape.fitQuad(sp.quad, from, { x: sp.x, y: sp.y, w: sp.w, h: sp.h }));
        save();
        renderStage();
        syncBoxInputs();
      },
    })])));
    if (sp.kind === "zone" && sp.x != null) {
      const skewed = !!SMHShape.asQuad(sp.quad);
      adv.appendChild(row("Shape · 4 corners", [
        el("div", { class: "bc-shape" }, [
          el("span", { id: "bShapeKind", class: "bc-shape-kind" + (skewed ? " is-skew" : ""), text: skewed ? "Skewed · 4-corner quad" : "Rectangle" }),
          el("button", { type: "button", id: "bResetRect", class: "btn-ghost", text: "Reset to rectangle", disabled: !skewed,
            title: "Square it back up to its bounding box",
            onclick: () => { delete sp.quad; save(); renderAll(); status("back to a rectangle ✓ · Ctrl+Z undoes"); } }),
        ]),
        el("p", { id: "bQuadText", class: "bc-quad", text: quadText(sp) }),
        el("p", { class: "bc-note", text: "Drag a corner to skew it onto an angled thing. Drag inside to move it." }),
      ], "bc-shape-row"));
    }
    adv.appendChild(row(sp.auto ? "Box (office spot)" : "Box · 960×540", [box]));
    adv.appendChild(el("p", { class: "bc-zval", id: "bLayer", text: "layer " + order(sp) }));
    card.appendChild(adv);

    card.appendChild(el("div", { class: "bc-foot" }, [
      el("button", Object.assign({ type: "button", class: "btn-ghost bc-done", id: "bDone", text: "Done", onclick: () => { if (!pickBlocked(sp)) select(-1); } },
        pickBlocked(sp) ? { disabled: true, "aria-describedby": "bPickNeed", title: "Choose an item to pick up first" } : {})),
      el("button", { type: "button", class: "btn-ghost bc-del", id: "bDelete", text: "Delete " + (sp.kind === "object" ? "object" : sp.kind === "cork" ? "board" : "zone"), onclick: removeSel }),
    ]));
    placeCard();
  }

  /** Look line textarea (also the discovery note when the action is a plain look). */
  function lookRow(sp, label) {
    return row(label, [el("textarea", {
      id: "bLook", class: "bc-input", rows: "3", placeholder: label === "Discovery note" ? "What the player reads once it's open" : "What you see when you click it",
      oninput: (e) => { setLook(sp, e.target.value.replace(/[\r\n]+/g, " ")); saveSoon(); },
      onchange: () => save(),
    }, [lookOf(sp)])]);
  }

  /** The pickers an action needs (room, item, scene...), appended to box. */
  function targetRows(sp, act, box, itemLabel) {
    const t = sp.target || {};
    if (act === "room") {
      const rooms = packsOf("room").filter((p) => p.slug !== B.slug);
      const pick = el("select", { id: "bRoom", class: "bc-input", onchange: (e) => {
        if (e.target.value === "__new") { B.form = "room"; renderCard(); return; }
        t.slug = e.target.value; save(); renderAll();
      } }, options(rooms, t.slug, "— pick a room —").concat([el("option", { value: "__new", text: "＋ New room here…" })]));
      box.appendChild(row("Door to room", [pick]));
      if (B.form === "room") box.appendChild(newForm("New room name", sp.name.replace(/^(door|way|go) (to )?/i, "") || "New room", async (title) => {
        const slug = await newRoom(title, B.slug);
        if (!slug) return;
        sp.target = { type: "room", slug };
        B.form = "";
        save();
        renderAll();
      }));
      if (t.slug) box.appendChild(el("button", { type: "button", id: "bGoBuild", class: "btn-ghost bc-wide", text: "Build in " + titleOf(t.slug) + " →", onclick: () => enter(t.slug) }));
    } else if (act === "take" || act === "get") {
      const items = packsOf("evidence");
      const pick = el("select", { id: "bItem", class: "bc-input", onchange: (e) => {
        if (e.target.value === "__new") { B.form = "item"; renderCard(); return; }
        t.slug = e.target.value; save(); renderAll();
      } }, options(items, t.slug, "— pick an item —").concat([el("option", { value: "__new", text: itemLabel ? "＋ New reward item…" : "＋ New item from this…" })]));
      box.appendChild(row(itemLabel || (act === "take" ? "Item picked up" : "Evidence it gives"), [pick]));
      // right under its own field, so an open New item form or the sticky Done row never covers it
      if (act === "take" && !t.slug) box.appendChild(el("p", { class: "bc-need", id: "bPickNeed", role: "alert", text: "Choose an item to pick up" }));
      if (B.form === "item" || (!t.slug && !items.length)) box.appendChild(newForm(itemLabel ? "Reward item name" : "Item name", itemLabel ? "" : sp.name, async (title) => {
        const slug = await newItem(title, !itemLabel && sp.kind === "object" ? sp.image : "", itemLabel ? "" : lookOf(sp));
        if (!slug) return;
        sp.target = { type: act, slug };
        B.form = "";
        save();
        renderAll();
      }));
      if (act === "take") box.appendChild(el("p", { class: "bc-note", text: "In play it leaves the room and goes in your pocket (and your Evidence)." }));
    } else if (act === "scene" || act === "testimony") {
      const sceneOpts = options(packsOf(act), t.slug).concat(act === "scene" ? [el("option", { value: "__new", text: "＋ New scene…" })] : []);
      const pick = el("select", { id: "bScene", class: "bc-input", onchange: (e) => {
        if (e.target.value === "__new") { B.form = "newscene"; renderCard(); return; }
        t.slug = e.target.value; save(); renderAll();
      } }, sceneOpts);
      box.appendChild(row(act === "scene" ? "Scene" : "Testimony", [pick]));
      if (act === "scene" && t.slug && loaded().indexed.bySlug[t.slug]) box.appendChild(el("button", {
        type: "button", id: "bEditScene", class: "btn-ghost bc-wide", text: "Edit scene dialogue →",
        title: "Open this scene in Scenes & Cast", onclick: () => openSC("scenes", t.slug) }));
      if (act === "scene" && B.form === "newscene") box.appendChild(newForm("New scene title", "", async (title) => {
        const slug = await newPackageOf("scene", title, "");
        if (!slug) return;
        sp.target = { type: "scene", slug };
        B.form = "";
        save();
        await settle();
        await openSC("scenes", slug);
        status("new scene " + slug + " ✓ · write its dialogue, then Save Scene");
      }));
    }
  }

  const UNLOCK_ACTS = [
    ["give", "Give / reveal an item"],
    ["room", "Open / go to a room"],
    ["note", "Show discovery note / mark solved"],
  ];
  function unlockActOf(act) { return act === "get" ? "give" : act === "room" ? "room" : act === "look" ? "note" : "other"; }

  /** Plain words for what the lock does in play. */
  function puzzleSummary(sp) {
    if (!sp.needs) return "Pick the item the player must be holding.";
    const t = sp.target || {};
    const ua = unlockActOf(actionOf(sp));
    let then = "shows the note";
    if (ua === "give") then = t.slug ? "gives " + titleOf(t.slug) : "gives… (pick the reward item)";
    else if (ua === "room") then = t.slug ? "opens " + titleOf(t.slug) : "opens… (pick the room)";
    else if (ua === "other") then = SMHParser.targetText(t);
    if (SMHParser.isYes(sp.solved)) then += " and marks it solved";
    return "In play: without " + titleOf(sp.needs) + " → “" + (String(sp.locked || "").trim() || "It won't budge. Maybe with " + titleOf(sp.needs) + ".") +
      "” · holding it → " + then + (SMHParser.isYes(sp.consume) ? " (key used up)" : "") + ". It stays open after.";
  }

  function checkRow(id, on, label, onSet) {
    return el("label", { class: "bc-check" }, [
      el("input", { type: "checkbox", id, checked: !!on, onchange: (e) => onSet(e.target.checked) }),
      " " + label,
    ]);
  }

  /** Lock & Item Puzzle: "Required item to unlock" -> what happens when it opens. */
  function puzzleSection(sp, act, lockOn, card) {
    const items = packsOf("evidence");
    const need = el("select", { id: "bNeeds", class: "bc-input", onchange: (e) => {
      const v = e.target.value;
      if (v === "__new") { B.lockUi = true; B.form = "needs-item"; renderCard(); return; }
      if (!v) {
        sp.needs = ""; sp.locked = ""; sp.unlocked = ""; sp.consume = "";
        B.lockUi = false;
        B.form = "";
        save();
        renderAll();
        return;
      }
      const first = !sp.needs;
      sp.needs = v;
      B.lockUi = true;
      // most locks hand something over: start on "Give / reveal an item"
      if (first && actionOf(sp) === "look") setAction(sp, "get");
      B.form = "";
      save();
      renderAll();
    } }, [el("option", { value: "", text: lockOn && !sp.needs ? "— pick the key / clue —" : "None (always open)", selected: !sp.needs })]
      .concat(items.map((p) => el("option", { value: p.slug, text: p.title + " · " + p.slug, selected: p.slug === sp.needs })))
      .concat([el("option", { value: "__new", text: "＋ New item…" })]));
    card.appendChild(row("Required item to unlock", [need], "bc-row-need"));
    if (B.form === "needs-item" || (lockOn && !sp.needs && !items.length)) card.appendChild(newForm("New item name", "", async (title) => {
      const slug = await newItem(title, "", "");
      if (!slug) return;
      const first = !sp.needs;
      sp.needs = slug;
      if (first && actionOf(sp) === "look") setAction(sp, "get");
      B.form = "";
      save();
      renderAll();
    }));
    if (!lockOn) return;
    const pz = el("section", { class: "bc-puzzle is-on", id: "bPuzzle", "aria-label": "Lock and item puzzle" });
    pz.appendChild(el("p", { class: "bc-puzzle-h", text: "🔒 Locked until the player holds " + (sp.needs ? titleOf(sp.needs) : "an item") }));
    pz.appendChild(row("Locked message", [el("input", { id: "bLocked", class: "bc-input", value: sp.locked || "", placeholder: "It's locked. Looks like it needs a small brass key.",
      oninput: (e) => { sp.locked = e.target.value; saveSoon(); sumNow(); }, onchange: () => save() })]));
    const ua = unlockActOf(act);
    const uaSel = el("select", { id: "bUnlockAct", class: "bc-input", onchange: (e) => {
      const v = e.target.value;
      if (v === "other") return;
      setAction(sp, v === "give" ? "get" : v === "room" ? "room" : "look");
      B.form = "";
      save();
      renderAll();
    } }, UNLOCK_ACTS.map(([v, label]) => el("option", { value: v, text: label, selected: v === ua }))
      .concat(ua === "other" ? [el("option", { value: "other", text: "Kept: " + SMHParser.targetText(sp.target), selected: true })] : []));
    pz.appendChild(row("When unlocked (holding item)", [uaSel], "bc-row-strong"));
    if (ua === "give") targetRows(sp, "get", pz, "Reward item");
    else if (ua === "room") targetRows(sp, "room", pz);
    else if (ua === "other") targetRows(sp, act, pz);
    pz.appendChild(lookRow(sp, ua === "note" ? "Discovery note" : "Look line (once open)"));
    pz.appendChild(row("Unlock message", [el("input", { id: "bUnlocked", class: "bc-input", value: sp.unlocked || "",
      placeholder: ua === "room" ? "The hatch swings open." : ua === "note" ? "The drawer clicks open." : "You unlock the box and find the Secret Note!",
      oninput: (e) => { sp.unlocked = e.target.value; saveSoon(); }, onchange: () => save() })]));
    if (ua === "note") pz.appendChild(checkRow("bSolved", SMHParser.isYes(sp.solved), "Mark the puzzle solved", (on) => { sp.solved = on ? "yes" : ""; save(); sumNow(); }));
    pz.appendChild(checkRow("bConsume", SMHParser.isYes(sp.consume), "Use up (consume) the key when unlocked", (on) => { sp.consume = on ? "yes" : ""; save(); sumNow(); }));
    const sum = el("p", { class: "bc-puzzle-sum", id: "bPuzzleSum", text: puzzleSummary(sp) });
    function sumNow() { sum.textContent = puzzleSummary(sp); renderZones(); }
    pz.appendChild(sum);
    card.appendChild(pz);
  }

  /* —— studio sidebar: zones in this room —— */

  function zoneBadges(sp) {
    const out = [];
    if (sp.kind === "object" || sp.kind === "cork") out.push(el("span", { class: "bz-badge bz-kind", text: sp.kind }));
    if (SMHShape.asQuad(sp.quad)) out.push(el("span", { class: "bz-badge bz-quad", text: "◇ 4-corner", title: "Skewed to 4 corners" }));
    if (sp.needs) out.push(el("span", { class: "bz-badge bz-lock", text: "🔒 " + titleOf(sp.needs), title: "Locked until holding " + titleOf(sp.needs) }));
    if (sp.x == null) out.push(el("span", { class: "bz-badge", text: "not placed" }));
    out.push(el("span", { class: "bz-ty", text: typeWord(sp) }));
    return out;
  }

  function renderZones() {
    const box = $("buildZones");
    if (!box || !B.on) return;
    box.innerHTML = "";
    const r = room();
    box.appendChild(el("div", { class: "bz-head" }, [
      el("span", { class: "bz-t", text: "ZONE INSPECTOR" }),
      el("span", { class: "bz-c", id: "bZoneCount", text: B.spots.length + (B.spots.length === 1 ? " zone · " : " zones · ") + (r ? r.title : B.slug) }),
    ]));
    const list = el("div", { class: "bz-list", id: "bZoneList", role: "listbox", "aria-label": "zones" });
    if (!B.spots.length) list.appendChild(el("p", { class: "bc-note bz-none", text: "No zones yet. Drag on the room to draw one." }));
    B.spots.forEach((sp, i) => {
      const on = i === B.sel;
      list.appendChild(el("button", {
        type: "button", class: "bz-row" + (on ? " is-sel" : ""), id: "bZone_" + i, "data-i": String(i), role: "option", "aria-selected": on ? "true" : "false",
        title: sp.name, onclick: () => {
          if (sp.x == null) { Object.assign(sp, { x: 400 + (i % 5) * 12, y: 200 + (i % 5) * 12, w: 120, h: 90 }); save(); }
          select(i);
          renderHint();
        },
      }, [el("span", { class: "bz-n", text: String(i + 1).padStart(2, "0") }), el("span", { class: "bz-nm", text: sp.name })].concat(zoneBadges(sp))));
    });
    box.appendChild(list);
    const selRow = list.querySelector(".is-sel");
    // keep the picked row in view without scrolling anything outside the list
    if (selRow) {
      const top = selRow.offsetTop - list.offsetTop;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (top + selRow.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top + selRow.offsetHeight - list.clientHeight;
    }
  }

  /** Pick Up needs its item before the zone can be put down (it would not save as a pick up). */
  function pickBlocked(sp) { return !!sp && actionOf(sp) === "take" && !(sp.target && sp.target.slug); }

  /** Escape closes a New room form (the dock's + Add Room, or the Door's ＋ New room here…). */
  function closeRoomForm() {
    if (B.form === "barroom") { B.form = ""; renderBar(); const b = $("bAddRoom"); if (b) b.focus(); return true; }
    if (B.form === "room") { B.form = ""; renderCard(); const s = $("bRoom"); if (s) s.focus(); return true; }
    if (B.form === "newscene") { B.form = ""; renderCard(); const s = $("bScene"); if (s) s.focus(); return true; }
    return false;
  }

  function newForm(label, value, onMake) {
    const inp = el("input", { class: "bc-input", id: "bNewName", value: value || "", maxlength: "80" });
    const go = async () => { const v = inp.value.trim(); if (!v) return; btn.disabled = true; await onMake(v); };
    const btn = el("button", { type: "button", class: "btn-start btn-sm", id: "bNewMake", text: "Create", onclick: go });
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } });
    return el("div", { class: "bc-new" }, [
      el("label", { class: "bc-label", text: label }), inp,
      el("div", { class: "bc-z" }, [btn, el("button", { type: "button", class: "btn-ghost", text: "cancel", onclick: () => { B.form = ""; renderCard(); } })]),
    ]);
  }

  function pictureGrid(current, onPick, only) {
    const grid = el("div", { class: "bc-grid" });
    const imgs = Object.keys(loaded().images || {}).filter((p) => p !== "__index" && (only
      ? only.test(p)
      : /^art\//i.test(p) && !/^art\/(rooms|scenes|chars|profiles)\//i.test(p) && !/^art\/cover\./i.test(p)));
    const first = only ? /^art\/rooms\//i : /^art\/objects\//i;
    imgs.sort((a, b) => (first.test(b) - first.test(a)) || a.localeCompare(b));
    imgs.forEach((p) => {
      const art = SMHArt.objectArt(loaded().images, room(), p, deckId());
      grid.appendChild(el("button", {
        type: "button", class: "bc-thumb" + (p === current ? " is-on" : ""), title: p, "data-path": p,
        onclick: () => onPick(p),
      }, [el("img", { src: art.url, alt: p, draggable: false })]));
    });
    if (!imgs.length) grid.appendChild(el("span", { class: "bc-note", text: "No pictures yet. Upload a PNG or drop one on the room." }));
    return grid;
  }

  function uploadButton(id, onPath, kind) {
    const file = el("input", { type: "file", id, accept: "image/png,image/webp,image/jpeg", hidden: true, onchange: async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const path = await upload(f, kind);
      if (path) await onPath(path);
    } });
    return [file, el("button", { type: "button", class: "btn-ghost bc-wide", text: "Upload PNG… (goes in art/objects/)", onclick: () => file.click() })];
  }

  function imagePicker(sp) {
    const wrap = el("div", { class: "bc-img" });
    wrap.appendChild(el("label", { class: "bc-label", text: "Picture" + (sp.image ? " · " + sp.image : "") }));
    wrap.appendChild(pictureGrid(sp.image, (p) => setImage(sp, p, sp.fresh || !sp.image)));
    uploadButton("bUpload", (path) => setImage(sp, path, sp.fresh || !sp.image)).forEach((n) => wrap.appendChild(n));
    wrap.appendChild(el("button", {
      type: "button", id: "bDropPic", class: "btn-ghost bc-wide", text: "Remove picture (back to an invisible zone)",
      onclick: () => toZone(sp),
    }));
    return wrap;
  }

  /* —— convert: zone / office prop <-> object —— */

  async function givePicture(sp, path, fit) {
    const i = B.spots.indexOf(sp);
    if (i < 0) return;
    const top = Math.max(0, ...B.spots.filter((s) => s !== sp).map(order)) + 1;
    const box = sp.x != null ? { x: sp.x, y: sp.y, w: sp.w, h: sp.h } : { x: 400, y: 200, w: 120, h: 90 };
    const next = SMHParser.toObject(sp, path, top, box);
    if (fit) {
      const art = SMHArt.objectArt(loaded().images, room(), path, deckId());
      if (art.url) {
        // fit the picture's shape inside the old box, centered
        const nat = await naturalSize(art.url);
        const s = Math.min(box.w / nat.w, box.h / nat.h);
        const w = Math.max(MIN, Math.round(nat.w * s));
        const h = Math.max(MIN, Math.round(nat.h * s));
        Object.assign(next, clampBox({ x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h }));
      }
    }
    B.spots[i] = next;
    B.sel = i;
    B.form = "";
    save();
    renderAll();
    status(next.name + " has a picture now · Ctrl+Z undoes");
  }

  function toZone(sp) {
    const i = B.spots.indexOf(sp);
    if (i < 0) return;
    B.spots[i] = SMHParser.toZone(sp);
    B.form = "";
    save();
    renderAll();
    status(sp.name + " is an invisible zone again · Ctrl+Z undoes");
  }

  function pictureForm(sp) {
    const wrap = el("div", { class: "bc-new bc-img", id: "bPicForm" });
    wrap.appendChild(el("label", { class: "bc-label", text: "Pick a PNG for " + sp.name }));
    const fit = el("input", { type: "checkbox", id: "bFitPic" });
    wrap.appendChild(el("label", { class: "bc-check" }, [fit, " Fit the picture's shape (else keep the box)"]));
    wrap.appendChild(pictureGrid("", (p) => givePicture(sp, p, fit.checked)));
    uploadButton("bPicUpload", (path) => givePicture(sp, path, fit.checked)).forEach((n) => wrap.appendChild(n));
    wrap.appendChild(el("button", { type: "button", class: "btn-ghost", text: "cancel", onclick: () => { B.form = ""; renderCard(); } }));
    return wrap;
  }

  /* —— live cork board —— */

  /** Every pin the deck can make (scene and spot lines), plus its evidence: for the Build preview. */
  function deckPins() {
    const loops = [];
    const strings = [];
    const seen = {};
    const take = (fx) => {
      if (!fx) return;
      if (fx.type === "pin" && !seen[fx.id]) { seen[fx.id] = 1; loops.push({ id: fx.id, kind: "loop", label: fx.label }); }
      if (fx.type === "string") strings.push([fx.a, fx.b]);
    };
    packsOf("scene").forEach((sc) => (sc.beats || []).forEach(take));
    packsOf("room").forEach((rm) => (rm.hotspots || []).forEach((h) => (h.extra || []).forEach(([k, v]) => {
      if (SMHParser.EFFECT_KEYS.indexOf(String(k).toLowerCase()) >= 0) take(SMHParser.parseEffect(k.toLowerCase() + " " + v));
    })));
    // also the starter lines typed in the card but not added yet
    if (B.starter) B.starter.split("\n").forEach((ln) => take(SMHParser.parseEffect(ln)));
    return { loops, strings };
  }

  function corkPreview(sp) {
    const want = String(sp.shows || "all").toLowerCase();
    const d = deckPins();
    let pins = [];
    if (want !== "evidence") pins = pins.concat(d.loops);
    if (want !== "loops") pins = pins.concat(packsOf("evidence").map((e) => ({ id: e.slug, kind: "evidence", label: e.title })));
    if (pins.length) return { pins, strings: d.strings, sample: false };
    return {
      sample: true,
      pins: [{ id: "a", kind: "loop", label: "a clue" }, { id: "b", kind: "evidence", label: "an item" }, { id: "c", kind: "loop", label: "???" }],
      strings: [["a", "b"]],
    };
  }

  /** Starter lines for a scene: from an "OPEN LOOPS: a, b and c" line if it has one. */
  function starterFor(sceneSlug) {
    const sc = loaded().indexed.bySlug[sceneSlug];
    if (!sc) return "";
    const text = String(sc.body || "");
    const m = text.match(/^.*OPEN LOOPS:\s*(.+)$/im);
    if (!m) return "";
    const parts = m[1].split(/\s*,\s*(?:and\s+)?|\s+and\s+/).map((x) => x.trim().replace(/\.+$/, "").replace(/\?\.$/, "?")).filter(Boolean)
      .map((x) => { const said = x.match(/\b(?:says|reads)\s+(.+)$/i); return said ? said[1].trim() : x; });
    const evidence = packsOf("evidence");
    const used = {};
    const ids = parts.map((label, i) => {
      const ev = evidence.find((e) => String(e.title).toLowerCase() === label.toLowerCase());
      if (ev) return { id: ev.slug, label, ev: true };
      let id = SMHParser.spotId(label);
      if (id === "spot" || !/[a-z]/.test(id)) id = "loop-" + (i + 1);
      while (used[id]) id += "-x";
      used[id] = 1;
      return { id, label, ev: false };
    });
    const lines = ids.filter((x) => !x.ev).map((x) => "pin " + x.id + ' "' + x.label.replace(/"/g, "'") + '"');
    for (let i = 1; i < ids.length; i += 1) lines.push("string " + ids[i - 1].id + " " + ids[i].id);
    return lines.join("\n");
  }

  function scenePinLines(sceneSlug) {
    const sc = loaded().indexed.bySlug[sceneSlug];
    if (!sc) return [];
    return String(sc.body || "").split("\n").map((l) => l.trim()).filter((l) => SMHParser.parseEffect(l));
  }

  async function addSceneLines(sceneSlug, text) {
    await settle();
    const lines = String(text || "").split("\n").map((l) => l.trim()).filter(Boolean);
    const bad = lines.find((l) => !SMHParser.parseEffect(l));
    if (bad) { status("Not a pin line: " + bad, true); return false; }
    if (!lines.length) { status("Nothing to add.", true); return false; }
    const sc = loaded().indexed.bySlug[sceneSlug];
    status("adding pins to " + titleOf(sceneSlug) + "…");
    const res = await post("/api/build/scene-lines", { slug: sceneSlug, add: lines, sha: sc ? sc.sha || "" : "" });
    if (!res.ok) { status("Couldn't add pins: " + (res.error || "?"), true); if (res.error === "changed on disk") await H().reload(); return false; }
    if (res.prev != null) {
      B.undo.push({ scene: { slug: sceneSlug, prev: res.prev, sha: res.sha } });
      if (B.undo.length > UNDO_MAX) B.undo.shift();
    }
    B.starter = null;
    await H().reload();
    load(B.slug, true);
    B.sel = B.spots.findIndex((x) => x.kind === "cork");
    renderAll();
    status(res.added && res.added.length ? "added " + res.added.length + " line(s) to " + titleOf(sceneSlug) + " ✓ · Ctrl+Z undoes" : "already there");
    return true;
  }

  async function undoSceneLines(entry) {
    await settle();
    const res = await post("/api/build/scene-lines", { slug: entry.slug, restore: entry.prev, sha: entry.sha });
    if (!res.ok) { status("Couldn't undo the pins: " + (res.error === "changed on disk" ? "the scene changed since" : res.error || "?"), true); return; }
    const sel = B.sel;
    B.starter = null;
    await H().reload();
    load(B.slug, true);
    B.sel = sel;
    renderAll();
    status("pins undone");
  }

  function corkOptions(sp) {
    const wrap = el("div", { class: "bc-cork", id: "bCorkOpts" });
    wrap.appendChild(row("Shows", [el("select", { id: "bShows", class: "bc-input", onchange: (e) => { sp.shows = e.target.value === "all" ? "" : e.target.value; save(); renderAll(); } },
      [["all", "Everything: found items + loops"], ["evidence", "Only items / evidence"], ["loops", "Only loops (facts pinned by scenes)"]]
        .map(([v, t]) => el("option", { value: v, text: t, selected: (sp.shows || "all") === v })))]));
    wrap.appendChild(row("Board", [el("select", { id: "bBoard", class: "bc-input", onchange: (e) => { sp.board = e.target.value === "auto" ? "" : e.target.value; save(); renderAll(); } },
      [["auto", "Auto: see-through on your picture"], ["cork", "Draw a cork board"], ["clear", "See-through (pins only)"]]
        .map(([v, t]) => el("option", { value: v, text: t, selected: (sp.board || "auto") === v })))]));
    const t = sp.target || {};
    const scenes = packsOf("scene");
    const pick = B.pinScene && loaded().indexed.bySlug[B.pinScene] ? B.pinScene : (t.type === "scene" && t.slug ? t.slug : (scenes[0] ? scenes[0].slug : ""));
    if (pick) starterBlock(wrap, pick);
    else wrap.appendChild(el("p", { class: "bc-note", text: "Scenes pin loops with lines like  pin who-am-i \"who am I\"  (see MARKUP.md)." }));
    wrap.appendChild(el("button", {
      type: "button", class: "btn-ghost bc-wide", id: "bCorkToZone", text: "Make it a plain zone",
      onclick: () => {
        const i = B.sel;
        const z = Object.assign({}, sp, { kind: "zone", shows: "", board: "" });
        if (!z.target) z.target = { type: "say", text: sp.look || "…" };
        if (!sp.target) z.look = "";
        B.spots[i] = z;
        save();
        renderAll();
      },
    }));
    return wrap;
  }

  function starterBlock(wrap, pick) {
    const scenes = packsOf("scene");
    const have = scenePinLines(pick);
    wrap.appendChild(el("div", { class: "bc-sub", text: "Loops (facts) come from scene lines" }));
    wrap.appendChild(row("Scene", [el("select", { id: "bPinScene", class: "bc-input", onchange: (e) => { B.pinScene = e.target.value; B.starter = null; renderCard(); } },
      options(scenes, pick))]));
    if (have.length) wrap.appendChild(el("pre", { class: "bc-pre", id: "bPinHave", text: have.join("\n") }));
    if (B.starter == null || B.starterFor !== pick) {
      B.starter = have.length ? "" : starterFor(pick);
      B.starterFor = pick;
      setTimeout(renderStage, 0); // the preview shows the starter pins too
    }
    const ta = el("textarea", { id: "bStarter", class: "bc-input bc-mono", rows: "4",
      placeholder: 'pin who-am-i "who am I" -> look line\nstring who-am-i case-street-pin',
      oninput: (e) => { B.starter = e.target.value; renderStage(); } }, [B.starter || ""]);
    wrap.appendChild(ta);
    wrap.appendChild(el("button", {
      type: "button", class: "btn-ghost bc-wide", id: "bAddStarter",
      text: (have.length ? "Add these lines to " : "Add starter pins to ") + titleOf(pick),
      title: "Writes these lines into the scene page, above its choices. Ctrl+Z undoes.",
      onclick: () => addSceneLines(pick, ta.value),
    }));
    wrap.appendChild(el("p", { class: "bc-note", text: "Nothing is written until you click. Pins you collect in play are saved in the play save, never in the deck." }));
  }

  /* —— room background —— */

  function bgState(r) {
    const h = (r && r.header) || {};
    const bg = String(h.background || "");
    return {
      image: h.image || null,
      fit: h.fit || null,
      background: bg && bg.toLowerCase() !== "office" ? bg : null,
    };
  }

  /** Change a room's art keys. want: { image, fit, background } with null = remove. Undoable. */
  async function setHeader(want, fromUndo) {
    await settle();
    const r = room();
    if (!r) return false;
    const prev = bgState(r);
    const set = {};
    const unset = [];
    Object.keys(want).forEach((k) => {
      if (want[k] == null) { if (prev[k] != null) unset.push(k); } else if (want[k] !== prev[k]) set[k] = want[k];
    });
    if (!Object.keys(set).length && !unset.length) return true;
    status("saving background…");
    const slug = B.slug;
    const res = await post("/api/build/room-header", { slug, set, unset, sha: B.sha });
    if (!res.ok) {
      status("Couldn't change the background: " + (res.error || "?"), true);
      if (res.error === "changed on disk") { await H().reload(); load(slug, true); }
      return false;
    }
    if (!fromUndo) {
      const back = {};
      Object.keys(want).forEach((k) => { back[k] = prev[k]; });
      B.undo.push({ header: back });
      if (B.undo.length > UNDO_MAX) B.undo.shift();
    }
    await H().reload();
    const fresh = loaded().indexed.bySlug[slug];
    if (fresh && slug === B.slug) { B.sha = fresh.sha || ""; B.body = fresh.body || B.body; }
    status(fromUndo ? "undone" : "background saved ✓ · Ctrl+Z undoes");
    renderAll();
    return true;
  }

  function bgNote(path) {
    const box = $("bBgNote");
    if (!box) return;
    box.textContent = "";
    const art = SMHArt.objectArt(loaded().images, room(), path, deckId());
    if (!art.url) return;
    naturalSize(art.url).then((nat) => {
      if (!$("bBgNote")) return;
      const ratio = nat.w / nat.h;
      const ok = Math.abs(ratio - 16 / 9) < 0.02;
      $("bBgNote").textContent = nat.w + "×" + nat.h + (ok
        ? " · 16:9, lines up with the 960×540 stage"
        : " · not 16:9 (" + ratio.toFixed(2) + ":1). Fill crops the edges; Fit adds dark bars. Spots keep their 960×540 places.");
      $("bBgNote").classList.toggle("is-warn", !ok);
    });
  }

  function bgPanel() {
    const r = room();
    const st = bgState(r);
    const res = H().artFor("room", r);
    const current = st.image || st.background || "";
    const wrap = el("div", { id: "bBgPanel" });
    wrap.appendChild(el("div", { class: "bc-head" }, [
      el("span", { class: "bc-kind", text: "ROOM BACKGROUND · 960×540" }),
      el("button", { type: "button", class: "btn-ghost bc-x", text: "×", title: "Close", onclick: () => { B.panel = ""; renderAll(); } }),
    ]));
    let now = "none yet: " + (isOffice(r) ? "the built-in office" : "a placeholder");
    if (res.found) now = res.found + (current ? "" : " (found by its file name)");
    wrap.appendChild(el("p", { class: "bc-note", id: "bBgNow", text: "Now: " + now }));
    const fit = st.fit === "cover" || (!st.fit && !current) ? "cover" : (st.fit || "contain");
    const fitRow = el("div", { class: "bc-z" }, [["cover", "Fill (crop)"], ["contain", "Fit (bars)"]].map(([v, label]) => el("button", {
      type: "button", class: "btn-ghost" + (fit === v ? " is-on" : ""), id: "bFit_" + v, text: label,
      onclick: () => { if (current) setHeader({ fit: v }); else { B.bgFit = v; renderCard(); } },
    })));
    if (!current && B.bgFit) fitRow.querySelectorAll("button").forEach((x) => x.classList.toggle("is-on", x.id === "bFit_" + B.bgFit));
    wrap.appendChild(fitRow);
    wrap.appendChild(el("p", { class: "bc-note", id: "bBgNote" }));
    const pick = (p) => setHeader({ image: p, fit: current ? (st.fit || "cover") : (B.bgFit || "cover") });
    const grid = pictureGrid(current, pick, /^art\/(rooms|scenes|objects)\//i);
    wrap.appendChild(grid);
    const [file, btn] = uploadButton("bBgUpload", pick, "rooms");
    btn.textContent = "Upload PNG… (goes in art/rooms/)";
    wrap.appendChild(file);
    wrap.appendChild(btn);
    wrap.appendChild(el("button", {
      type: "button", class: "btn-ghost bc-wide", id: "bBgClear", text: "Clear background",
      disabled: !current,
      onclick: () => setHeader({ image: null, fit: null, background: null }),
    }));
    if (!current && res.found) wrap.appendChild(el("p", { class: "bc-note", text: "This picture comes from its file name. Clearing can't remove it; rename " + res.found + " to stop it." }));
    wrap.appendChild(el("p", { class: "bc-note", text: isOffice(r)
      ? "Office: with a picture, the drawn office hides. Its props stay as invisible zones (dotted here) and picture objects stay."
      : "Spots keep their 960×540 places." }));
    if (current) setTimeout(() => bgNote(current), 0);
    return wrap;
  }

  /* —— bar —— */

  function renderUndo() {
    const u = $("bUndo");
    if (u) u.disabled = !B.undo.length;
  }

  /** Tool row above the map: + Zone, + Object, + Cork, Background, Undo. */
  function renderTools() {
    const bar = $("buildTools");
    if (!bar || !B.on) return;
    bar.innerHTML = "";
    const center = () => ({ x: 400, y: 190 });
    const tool = (id, text, title, onclick, extra) => el("button", Object.assign({ type: "button", class: "bt-tool", id, text, title, onclick }, extra || {}));
    bar.appendChild(tool("bAddZone", "+ Zone", "Or drag on the room", () => addSpot("zone", Object.assign(center(), { w: 160, h: 120 }))));
    bar.appendChild(tool("bAddObject", "+ Object", "Or drop a PNG on the room", () => addSpot("object", Object.assign(center(), { w: 160, h: 160 }), { fresh: true })));
    bar.appendChild(tool("bAddCork", "+ Cork", "A live cork board: pins what you've found as you play", () => addSpot("cork", Object.assign(center(), { w: 240, h: 180 }))));
    bar.appendChild(el("span", { class: "bt-sep", "aria-hidden": "true" }));
    const bg = tool("bBgBtn", "Background…", "Pick this room's picture", () => {
      B.panel = B.panel === "bg" ? "" : "bg";
      if (B.panel) { B.sel = -1; B.form = ""; }
      renderAll();
    });
    if (B.panel === "bg") bg.classList.add("is-on");
    bar.appendChild(bg);
    const mg = tool("bMgrBtn", "Objects & Rooms", "Every item and room in the case, including items not on a scene", () => {
      if (M.on && !scMode()) closeMgr(true); else openMgr();
    });
    if (M.on && !scMode()) mg.classList.add("is-on");
    bar.appendChild(mg);
    const scb = tool("bSCBtn", "Scenes & Cast", "Every scene's dialogue and every character's portraits", () => {
      if (scMode()) closeMgr(true); else { if (M.on) M.mode = ""; openSC(); }
    });
    if (scMode()) scb.classList.add("is-on");
    bar.appendChild(scb);
    bar.appendChild(tool("bUndo", "↶ Undo", "Ctrl+Z", undo, { disabled: !B.undo.length }));
  }

  /** The line under the map: keys on the left, selection and save state on the right (built once). */
  function hintShell() {
    const h = $("buildHint");
    if (!h || h.childNodes.length) return;
    const k = (key, what) => el("span", { class: "bh-k" }, [key + " ", el("b", { text: what })]);
    h.appendChild(el("span", { class: "bh-keys" }, [
      el("span", { text: "Drag to draw · drop a PNG · corners skew" }),
      k("Del", "remove"), k("arrows", "nudge"), k("Ctrl+Z", "undo"),
    ]));
    h.appendChild(el("span", { class: "bh-loose", id: "bLoose" }));
    h.appendChild(el("span", { class: "bh-sel", id: "bSelInfo" }));
    h.appendChild(el("span", { class: "bb-status", id: "bStatus", role: "status", "aria-live": "polite" }));
  }

  function renderHint() {
    const info = $("bSelInfo");
    if (!info || !B.on) return;
    const n = B.spots.length;
    const what = (sp) => (sp.kind === "object" ? "Object " : sp.kind === "cork" ? "Board " : "Zone ");
    info.textContent = (B.sel >= 0 && B.spots[B.sel] ? what(B.spots[B.sel]) + String(B.sel + 1).padStart(2, "0") + " selected · " : "") + n + (n === 1 ? " zone" : " zones") + " in room";
    const loose = B.spots.filter((s) => s.x == null).length;
    const l = $("bLoose");
    if (l) l.textContent = loose ? loose + " not on the room yet: pick it in the list to place it" : "";
  }

  /** Bottom dock: every room as a picture tile, then + Add Room. */
  function renderBar() {
    const bar = $("buildBar");
    bar.innerHTML = "";
    const rooms = packsOf("room");
    bar.appendChild(el("div", { class: "bb-head" }, [
      el("span", { class: "bb-tag", text: "ROOMS" }),
      el("small", { class: "bb-count", text: rooms.length + (rooms.length === 1 ? " room" : " rooms") }),
    ]));
    const strip = el("div", { class: "bb-rooms", id: "bRoomStrip", role: "tablist", "aria-label": "rooms" });
    rooms.forEach((p, k) => {
      const on = p.slug === B.slug;
      const art = H().artFor ? H().artFor("room", p) : null;
      const url = art && art.url ? art.url : "";
      strip.appendChild(el("button", {
        type: "button", class: "bb-roomchip" + (on ? " is-on" : ""), id: "bRoom_" + p.slug, role: "tab", "aria-selected": on ? "true" : "false",
        title: on ? p.title + " (building now)" : "Build in " + p.title, onclick: () => { if (!on) enter(p.slug); },
      }, [
        url ? el("img", { class: "bb-thumb", src: url, alt: "" }) : el("span", { class: "bb-thumb bb-thumb-none", "aria-hidden": "true" }),
        el("span", { class: "bb-roomname" }, [el("i", { text: String(k + 1).padStart(2, "0") }), p.title]),
      ]));
    });
    strip.appendChild(el("button", { type: "button", class: "bb-addroom" + (B.form === "barroom" ? " is-on" : ""), id: "bAddRoom", text: "+ Add Room", title: "A new room (gets a Back zone to this one)",
      onclick: () => { B.form = B.form === "barroom" ? "" : "barroom"; renderBar(); } }));
    const rowEl = el("div", { class: "bb-row bb-row-rooms" }, [strip]);
    if (B.form === "barroom") {
      rowEl.appendChild(newForm("New room (gets a Back zone to this one)", "New room", async (title) => {
        const slug = await newRoom(title, B.slug);
        B.form = "";
        if (slug) enter(slug); else renderBar();
      }));
    }
    bar.appendChild(rowEl);
  }

  /** Size the map to the window: as big as fits beside the inspector, the dock takes what's left below. */
  let layoutPass = false;
  function layout() {
    if (!B.on) return;
    const scr = $("screenPlay");
    if (!scr) return;
    const Wd = scr.clientWidth;
    const Hd = scr.clientHeight;
    if (!Wd || !Hd) return;
    const sub = $("buildSub").offsetHeight || 0;
    const tools = $("buildTools").offsetHeight || 34;
    const hint = $("buildHint").offsetHeight || 22;
    const FRAME = 9;
    const PADX = 14;
    const chromeH = 10 + tools + 8 + hint + 8 + 6 + FRAME * 2;
    const dockMin = 118;
    const inspMin = (scr.classList.contains("rw-rail-shut") || scr.clientWidth <= 560) ? 48 : Math.round(Math.max(390, Math.min(540, Wd * 0.31))); // Rosewood rail collapse gives the room the freed width
    const s = Math.max(0.25, Math.min((Wd - inspMin - PADX * 2 - FRAME * 2) / W, (Hd - sub - dockMin - chromeH) / HGT));
    const st = scr.style;
    st.setProperty("--kd-s", s.toFixed(5));
    st.setProperty("--kd-vp-w", (W * s).toFixed(2) + "px");
    st.setProperty("--kd-vp-h", (HGT * s).toFixed(2) + "px");
    st.setProperty("--kd-stage-col", Math.ceil(W * s + PADX * 2 + FRAME * 2) + "px");
    st.setProperty("--kd-main-h", Math.ceil(HGT * s + chromeH) + "px");
    const dock = Hd - sub - Math.ceil(HGT * s + chromeH);
    st.setProperty("--kd-thumb-h", Math.round(Math.max(48, Math.min(100, dock - 72))) + "px");
    if (!layoutPass && (($("buildTools").offsetHeight || 34) !== tools || ($("buildHint").offsetHeight || 22) !== hint)) {
      // the toolbar and hint wrap once the stage column takes its new width: size again with the settled heights
      layoutPass = true;
      try { layout(); } finally { layoutPass = false; }
    }
  }

  function renderAll() {
    if (!B.on) return;
    renderStage();
    if (scMode()) renderSC(); else renderMgr();
    if (scMode()) renderSCCard(); else { $("buildCard").classList.remove("sc-card"); if (M.on) renderMgrCard(); else renderCard(); }
    renderZones();
    renderTools();
    renderHint();
    renderBar();
    const r = room();
    if (H().caseInfo) H().caseInfo(r);
    layout();
  }

  /* —— wiring —— */

  function wire() {
    const layer = $("buildLayer");
    layer.addEventListener("pointerdown", onDown);
    layer.addEventListener("pointermove", onMove);
    layer.addEventListener("pointerup", onUp);
    layer.addEventListener("pointercancel", onUp);
    layer.addEventListener("pointerleave", () => { if (!B.drag) setHover(-1); });
    layer.addEventListener("dragover", (e) => {
      if (!B.on) return;
      e.preventDefault();
      layer.classList.add("is-drop");
    });
    layer.addEventListener("dragleave", () => layer.classList.remove("is-drop"));
    layer.addEventListener("drop", (e) => {
      if (!B.on) return;
      e.preventDefault();
      layer.classList.remove("is-drop");
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      if (files.length) dropFiles(files, pt(e));
    });

    // title bar: one Play Test (a fresh play from this room on the test save); ▾ picks where it starts
    const menu = $("playTestMenu");
    const more = $("btnPlayTestMore");
    $("btnPlayTest").addEventListener("click", () => { if (!B.on) return; closePlayMenu(); exit(true); });
    more.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!B.on) return;
      const open = menu.hidden;
      menu.hidden = !open;
      more.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) { const f = menu.querySelector("button"); if (f) f.focus(); }
    });
    menu.addEventListener("click", (e) => {
      const b = e.target.closest("[data-pt]");
      if (!b || !B.on) return;
      closePlayMenu();
      if (b.dataset.pt === "start") exitStart();
      else exit(b.dataset.pt === "room");
    });
    menu.addEventListener("keydown", (e) => {
      const items = Array.from(menu.querySelectorAll("button"));
      const k = items.indexOf(document.activeElement);
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closePlayMenu(); more.focus(); }
      else if (e.key === "ArrowDown") { e.preventDefault(); items[(k + 1) % items.length].focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); items[(k - 1 + items.length) % items.length].focus(); }
    });
    document.addEventListener("click", (e) => { if (!menu.hidden && !e.target.closest("#kdPlayTest")) closePlayMenu(); });

    // second bar: back to the case files (work is already saved)
    $("bCaseFiles").addEventListener("click", async () => {
      if (!B.on) return;
      await settle();
      leave();
      if (H().caseFiles) H().caseFiles();
    });

    // the footer button toggles; app.js only enters
    $("btnBuild").addEventListener("click", (e) => {
      if (!B.on) return;
      e.stopImmediatePropagation();
      exit(false);
    }, true);

    document.addEventListener("keydown", (e) => {
      if (!B.on || e.defaultPrevented) return; // e.g. the Ctrl+B that just opened Build
      const tag = (e.target && e.target.tagName) || "";
      const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key === "b" || e.key === "B")) { e.preventDefault(); exit(false); return; }
      if (e.key === "Escape" && closeRoomForm()) { e.preventDefault(); return; }
      if (e.key === "Escape" && M.on && M.form) { e.preventDefault(); M.form = ""; renderMgr(); return; }
      if (e.key === "Escape" && scMode() && SC.form) { e.preventDefault(); SC.form = ""; renderMgr(); return; }
      if (typing) {
        if (e.key === "Escape") e.target.blur();
        return;
      }
      if (scMode()) {
        if (e.key === "Escape") {
          if (SC.confirm) { SC.confirm = false; renderSCCard(); }
          else if (SC.pick) { SC.pick = ""; renderSCCard(); }
          else closeMgr(true);
        }
        return;
      }
      if (M.on) {
        if (e.key === "Escape") {
          if (M.confirm) { M.confirm = false; renderMgrCard(); }
          else if (M.form) { M.form = ""; renderMgr(); }
          else closeMgr(true);
        }
        return;
      }
      if (mod && (e.key === "z" || e.key === "Z")) { e.preventDefault(); undo(); return; }
      if (e.key === "Escape") {
        if (B.sel < 0 && B.panel) { B.panel = ""; renderAll(); return; }
        select(-1);
        return;
      }
      const sp = B.spots[B.sel];
      if (!sp) return;
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); removeSel(); return; }
      const step = e.shiftKey ? 10 : 1;
      const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (mv && sp.x != null) {
        e.preventDefault();
        if (SMHShape.asQuad(sp.quad)) SMHShape.applyQuad(sp, SMHShape.translateQuad(sp.quad, mv[0], mv[1]));
        else Object.assign(sp, clampBox({ x: sp.x + mv[0], y: sp.y + mv[1], w: sp.w, h: sp.h }));
        sp.auto = false;
        renderStage();
        syncBoxInputs();
        saveSoon();
      }
    });
  }

  /* —— Objects & Rooms manager (Build only) ——
     Swaps the main stage area for a grid of every evidence card / room. The docked right
     sidebar edits the picked one. Writes go through /api/build/evidence, evidence-delete, room-title. */

  const M = { on: false, tab: "objects", sel: "", form: "", confirm: false, back: "", spot: -1 };

  const STARTER_TEXT = "Nothing here yet. Press Build to make this room.";

  function mgrRefs(slug) {
    const want = String(slug || "").toLowerCase();
    const given = [];
    const needed = [];
    const other = [];
    let placed = false;
    const idx = loaded().indexed;
    const all = idx.packages || [];
    const isGiven = (t) => !!t && (t.type === "get" || t.type === "take") && String(t.slug || "").toLowerCase() === want;
    all.forEach((p) => {
      if (p.kind === "room") {
        const spots = spotsFrom(p.body || "", p);
        spots.forEach((sp, i) => {
          const ref = { room: p.slug, roomTitle: p.title, spot: sp.name, index: i };
          if (isGiven(sp.target)) {
            if (sp.kind === "object") placed = true;
            given.push(Object.assign({ jump: true }, ref));
          }
          if (sp.needs && String(sp.needs).toLowerCase() === want) needed.push(Object.assign({ jump: true }, ref));
        });
        String(p.body || "").split("\n").forEach((line) => {
          const g = line.trim().match(/^get\s+:?\s*([A-Za-z0-9][\w/-]*)$/i);
          if (g && g[1].toLowerCase() === want) given.push({ room: p.slug, roomTitle: p.title, spot: "", jump: false });
        });
      } else if (p.kind === "scene") {
        String(p.body || "").split("\n").forEach((line) => {
          const t = line.trim();
          const g = t.match(/^get\s+:?\s*([A-Za-z0-9][\w/-]*)$/i);
          const ch = t.match(/^>\s*.*?\s*->\s*(?:get|take)\s*:?\s*([A-Za-z0-9][\w/-]*)$/i);
          if ((g && g[1].toLowerCase() === want) || (ch && ch[1].toLowerCase() === want)) {
            given.push({ room: "", roomTitle: "Scene · " + p.title, spot: "", jump: false });
          }
        });
      } else if (p.kind === "testimony") {
        String(p.body || "").split("\n").forEach((line) => {
          const pr = line.trim().match(/^present:\s*([^:]+):/i);
          if (pr && pr[1].trim().toLowerCase() === want) other.push({ room: "", roomTitle: "Testimony · " + p.title, spot: "", jump: false });
        });
      }
      // cork pins named after the object count as a use (they can't be deleted out from under it)
      String(p.body || "").split("\n").forEach((line) => {
        const t = line.trim();
        const pin = t.match(/^(?:pin|unpin)\s*:?\s+([A-Za-z0-9][\w-]*)/i);
        const st = t.match(/^(?:string|unstring)\s*:?\s+([A-Za-z0-9][\w-]*)\s+([A-Za-z0-9][\w-]*)/i);
        if ((pin && pin[1].toLowerCase() === want) || (st && [st[1], st[2]].some((x) => x.toLowerCase() === want))) {
          other.push({ room: p.kind === "room" ? p.slug : "", roomTitle: (p.kind === "room" ? "" : p.kind + " · ") + p.title, spot: "cork pin", jump: false });
        }
      });
    });
    const used = placed || given.length > 0 || needed.length > 0 || other.length > 0;
    const status = placed ? "On scene" : (given.length ? "Off scene" : (used ? "Off scene" : "Unused"));
    return { given, needed, other, placed, used, status };
  }

  /* —— room props: `object` lines in rooms that don't hand over an evidence card —— */

  function handsEvidence(sp) {
    const t = sp.target || {};
    return (t.type === "take" || t.type === "get") && !!t.slug && !!loaded().indexed.bySlug[t.slug] &&
      loaded().indexed.bySlug[t.slug].kind === "evidence";
  }

  /** Every scene-only room prop. An object that gives/takes an evidence card is that card's On scene placement, so it isn't listed twice. */
  function mgrProps() {
    const out = [];
    packsOf("room").forEach((r) => {
      spotsFrom(r.body || "", r).forEach((sp, i) => {
        if (sp.kind !== "object" || handsEvidence(sp)) return;
        out.push({ key: "prop:" + r.slug + ":" + i, room: r.slug, roomTitle: r.title, index: i, sp });
      });
    });
    return out;
  }

  function mgrPropArt(prop) {
    const r = loaded().indexed.bySlug[prop.room];
    if (!prop.sp.image) return "";
    const art = SMHArt.objectArt(loaded().images, r, prop.sp.image, deckId());
    return art && art.url ? art.url : "";
  }

  /** Save one room's spots through the usual room save (atomic, sha-checked). Keeps Build's undo in step. */
  async function mgrSaveRoomSpots(roomSlug, spots, baseBody, sha) {
    const body = SMHParser.serializeRoom(baseBody, spots.map(writable));
    const res = await post("/api/build/room", { slug: roomSlug, body, sha: sha || "" });
    if (!res.ok) {
      status("Couldn't save the object: " + (res.error || "?"), true);
      if (res.error === "changed on disk") {
        await H().reload();
        if (roomSlug === B.slug) load(roomSlug, true);
        renderAll();
      }
      return false;
    }
    H().patchPack(roomSlug, body, res.sha);
    if (roomSlug === B.slug) {
      B.undo.push({ body: B.body });
      if (B.undo.length > UNDO_MAX) B.undo.shift();
      B.body = body;
      B.sha = res.sha;
      B.spots = spotsFrom(body, room());
      if (B.sel >= B.spots.length) B.sel = -1;
    }
    status("object saved ✓");
    return true;
  }

  /** Change one prop: fn(spot, spots) may edit it or remove it (return "delete"). */
  async function mgrEditProp(prop, fn) {
    await settle();
    const r = loaded().indexed.bySlug[prop.room];
    if (!r) return false;
    const current = prop.room === B.slug;
    const baseBody = current ? B.body : (r.body || "");
    const sha = current ? B.sha : (r.sha || "");
    const spots = current ? B.spots.slice() : spotsFrom(baseBody, r);
    const sp = spots[prop.index];
    if (!sp || sp.kind !== "object" || sp.name !== prop.sp.name) {
      status("This object moved in " + prop.roomTitle + ". Pick it again.", true);
      await H().reload();
      renderAll();
      return false;
    }
    const copy = Object.assign({}, sp);
    const what = fn(copy, spots);
    if (what === "delete") spots.splice(prop.index, 1);
    else spots[prop.index] = copy;
    const ok = await mgrSaveRoomSpots(prop.room, spots, baseBody, sha);
    if (ok) renderAll();
    return ok;
  }

  function mgrPropCard(card, prop) {
    const sp = prop.sp;
    const tag = "Room prop · " + prop.roomTitle;
    card.appendChild(el("div", { class: "bc-head bc-editing" }, [
      el("span", { class: "bc-kind" }, ["OBJECT ", el("b", { text: tag.toUpperCase() })]),
    ]));
    card.appendChild(row("Name", [el("input", { id: "bmPropName", class: "bc-input", value: sp.name, maxlength: "60", spellcheck: "true",
      onchange: (e) => {
        const v = SMHParser.cleanSpotName(e.target.value);
        if (!e.target.value.trim() || v === sp.name) { e.target.value = sp.name; return; }
        mgrEditProp(prop, (c, spots) => {
          const used = new Set(spots.filter((x, k) => k !== prop.index).map((x) => x.name.toLowerCase()));
          let name = v, n = 2;
          while (used.has(name.toLowerCase())) name = v + " " + n++;
          c.name = name;
          if (!c.idSet) c.id = SMHParser.spotId(name);
        });
      } })]));

    const pic = el("div", { class: "bc-img", id: "bmPic" });
    pic.appendChild(el("label", { class: "bc-label", text: "Picture" + (sp.image ? " · " + sp.image : "") }));
    pic.appendChild(pictureGrid(sp.image || "", (path) => { if (path !== sp.image) mgrEditProp(prop, (c) => { c.image = path; }); }, /^art\/(objects|evidence)\//i));
    const [file, up] = uploadButton("bmUpload", (path) => mgrEditProp(prop, (c) => { c.image = path; }), "objects");
    pic.appendChild(file);
    pic.appendChild(up);
    pic.appendChild(el("button", { type: "button", class: "btn-ghost bc-wide", id: "bmPicClear", text: "Clear picture", disabled: !sp.image,
      onclick: () => mgrEditProp(prop, (c) => { c.image = ""; }) }));
    card.appendChild(pic);

    const look = lookOf(sp);
    card.appendChild(row("Look / Say text", [el("textarea", { id: "bmPropLook", class: "bc-input", rows: "3", spellcheck: "true",
      placeholder: "What you see when you click it",
      onchange: (e) => { const v = e.target.value.replace(/[\r\n]+/g, " ").trim(); if (v !== look) mgrEditProp(prop, (c) => setLook(c, v)); } }, [look])]));

    const act = actionOf(sp);
    if (act !== "look" && act !== "none") {
      card.appendChild(el("p", { class: "bc-note", id: "bmPropAct", text: "When clicked: " + SMHParser.targetText(sp.target) + ". Change that in Build." }));
    }

    card.appendChild(row("Found in", [refList([{ jump: true, room: prop.room, roomTitle: prop.roomTitle, spot: sp.name, index: prop.index }], "")]));

    const foot = el("div", { class: "bc-foot bm-foot" });
    if (M.confirm) {
      foot.appendChild(el("div", { class: "bc-new bm-confirm", id: "bmConfirm" }, [
        el("p", { class: "bc-note", text: "Delete “" + sp.name + "” from " + prop.roomTitle + "? Ctrl+Z in Build brings it back." }),
        el("div", { class: "bc-z" }, [
          el("button", { type: "button", class: "btn-ghost bc-del", id: "bmDeleteYes", text: "Delete", onclick: async () => {
            M.confirm = false;
            if (await mgrEditProp(prop, () => "delete")) { M.sel = ""; status("deleted " + sp.name + " from " + prop.roomTitle); renderAll(); }
          } }),
          el("button", { type: "button", class: "btn-ghost", id: "bmDeleteNo", text: "Keep", onclick: () => { M.confirm = false; renderMgrCard(); } }),
        ]),
      ]));
    } else {
      foot.appendChild(el("button", { type: "button", class: "btn-ghost bc-del", id: "bmDelete", text: "Delete object",
        title: "Remove this object from " + prop.roomTitle, onclick: () => { M.confirm = true; renderMgrCard(); } }));
    }
    card.appendChild(foot);
  }

  function mgrItemArt(p) {
    const res = H().artFor("evidence", p);
    return res && res.url ? res.url : "";
  }

  function mgrRoomArt(p) {
    const res = H().artFor("room", p);
    return res && res.url ? res.url : "";
  }

  function mgrShell() {
    let box = $("buildMgr");
    if (!box) {
      box = el("section", { class: "build-mgr", id: "buildMgr", "aria-label": "Objects and Rooms", hidden: true });
      $("kdViewport").insertAdjacentElement("afterend", box);
    }
    return box;
  }

  async function openMgr() {
    if (!B.on) return;
    await settle();
    M.mode = "";
    if (!M.on) { M.back = B.slug; M.spot = B.sel; }
    M.on = true;
    M.form = "";
    M.confirm = false;
    B.panel = "";
    B.sel = -1;
    $("screenPlay").classList.add("is-mgr");
    $("buildZones").hidden = true;
    renderAll();
  }

  function closeMgr(restore) {
    if (!M.on) return;
    M.on = false;
    M.mode = "";
    SC.scene = null;
    SC.cast = null;
    M.form = "";
    M.confirm = false;
    $("screenPlay").classList.remove("is-mgr");
    $("buildZones").hidden = false;
    if (restore && M.back && M.back !== B.slug && loaded().indexed.bySlug[M.back]) load(M.back, true);
    if (restore && M.spot >= 0 && M.spot < B.spots.length) B.sel = M.spot;
    renderAll();
  }

  async function mgrJump(ref) {
    if (!ref.jump) return;
    await settle();
    closeMgr(false);
    if (ref.room !== B.slug) await enter(ref.room);
    if (ref.index >= 0 && ref.index < B.spots.length) select(ref.index);
    status("jumped to " + ref.roomTitle + " · " + ref.spot);
  }

  function refLabel(ref) {
    return ref.roomTitle + (ref.spot ? " · " + ref.spot : "");
  }

  function refList(refs, empty) {
    const list = el("div", { class: "bm-refs" });
    if (!refs.length) list.appendChild(el("p", { class: "bc-note", text: empty }));
    refs.forEach((ref, k) => {
      if (ref.jump) {
        list.appendChild(el("button", { type: "button", class: "bm-ref", id: "bmRef_" + k + "_" + ref.room, text: refLabel(ref),
          title: "Go to this spot in Build", onclick: () => mgrJump(ref) }));
      } else {
        list.appendChild(el("span", { class: "bm-ref is-plain", text: refLabel(ref) }));
      }
    });
    return list;
  }

  function mgrNameForm(kind) {
    const inp = el("input", { class: "bc-input", id: "bmNewName", maxlength: "80", spellcheck: "true",
      placeholder: kind === "room" ? "Room name" : "Object name" });
    const go = async () => {
      const v = inp.value.trim();
      if (!v) { inp.focus(); return; }
      btn.disabled = true;
      if (kind === "room") {
        const slug = await newRoom(v, "");
        if (!slug) { btn.disabled = false; return; }
        M.form = "";
        M.sel = slug;
        renderAll();
        status("new room " + slug + " ✓");
      } else {
        const slug = await newItem(v, "", "");
        if (!slug) { btn.disabled = false; return; }
        M.form = "";
        M.sel = slug;
        renderAll();
        const n = $("bmName");
        if (n) n.focus();
        status("new object " + slug + " ✓ · set its picture and description");
      }
    };
    const btn = el("button", { type: "button", class: "btn-start btn-sm", id: "bmNewMake", text: "Create", onclick: go });
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); go(); }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); M.form = ""; renderMgr(); }
    });
    const form = el("div", { class: "bc-new bm-new", id: "bmNewForm" }, [
      el("label", { class: "bc-label", text: kind === "room" ? "New room name" : "New object name" }), inp,
      el("div", { class: "bc-z" }, [btn, el("button", { type: "button", class: "btn-ghost", id: "bmNewCancel", text: "cancel",
        onclick: () => { M.form = ""; renderMgr(); } })]),
    ]);
    setTimeout(() => inp.focus(), 0);
    return form;
  }

  function tile(id, url, name, meta, on, onclick, tag, tagCls) {
    const pic = url
      ? el("img", { class: "bm-pic", src: url, alt: "", draggable: false })
      : el("span", { class: "bm-pic bm-pic-none", "aria-hidden": "true", text: "no picture" });
    return el("button", { type: "button", class: "bm-tile" + (on ? " is-sel" : ""), id, role: "option",
      "aria-selected": on ? "true" : "false", title: name, onclick }, [
      el("span", { class: "bm-picbox" }, [pic]),
      el("span", { class: "bm-name", text: name }),
      tag ? el("span", { class: "bm-tag " + (tagCls || ""), text: tag }) : null,
      meta ? el("span", { class: "bm-meta", text: meta }) : null,
    ]);
  }

  function renderMgr() {
    if (scMode()) { renderSC(); return; }
    const box = mgrShell();
    box.classList.remove("is-sc");
    box.hidden = !(B.on && M.on);
    if (!B.on || !M.on) { box.innerHTML = ""; return; }
    box.innerHTML = "";
    const objects = M.tab === "objects";
    const tabs = el("div", { class: "bm-tabs", role: "tablist", "aria-label": "Objects or Rooms" }, [
      el("button", { type: "button", class: "bt-tool bm-tab" + (objects ? " is-on" : ""), id: "bmTabObjects", role: "tab",
        "aria-selected": objects ? "true" : "false", text: "Objects", onclick: () => { M.tab = "objects"; M.form = ""; M.confirm = false; renderAll(); } }),
      el("button", { type: "button", class: "bt-tool bm-tab" + (!objects ? " is-on" : ""), id: "bmTabRooms", role: "tab",
        "aria-selected": !objects ? "true" : "false", text: "Rooms", onclick: () => { M.tab = "rooms"; M.form = ""; M.confirm = false; renderAll(); } }),
    ]);
    box.appendChild(el("div", { class: "bm-head" }, [
      el("button", { type: "button", class: "bt-tool", id: "bmBack", text: "← Back to room", title: "Back to the room in Build",
        onclick: () => closeMgr(true) }),
      el("span", { class: "bm-title", text: "OBJECTS & ROOMS" }),
      tabs,
    ]));
    const props = objects ? mgrProps() : [];
    const list = objects ? packsOf("evidence") : packsOf("room");
    if (M.sel && !list.some((p) => p.slug === M.sel) && !props.some((x) => x.key === M.sel)) M.sel = "";
    const total = list.length + props.length;
    const top = el("div", { class: "bm-top" }, [
      el("button", { type: "button", class: "bt-tool", id: objects ? "bmNewItem" : "bmNewRoom", text: objects ? "+ New object" : "+ New room",
        title: objects ? "Make an object ahead of time; wire it to a spot later" : "Make a new room",
        onclick: () => { M.form = M.form === "new" ? "" : "new"; renderMgr(); } }),
      el("span", { class: "bm-count", text: total + (objects ? (total === 1 ? " object" : " objects") : (list.length === 1 ? " room" : " rooms")) }),
    ]);
    box.appendChild(top);
    if (M.form === "new") box.appendChild(mgrNameForm(objects ? "object" : "room"));
    const grid = el("div", { class: "bm-grid", id: "bmGrid", role: "listbox", "aria-label": objects ? "objects" : "rooms" });
    if (!total) grid.appendChild(el("p", { class: "bc-note", text: objects ? "No objects yet. + New object makes one." : "No rooms yet." }));
    list.forEach((p) => {
      const on = p.slug === M.sel;
      const pick = async () => {
        M.sel = p.slug;
        M.confirm = false;
        if (!objects && p.slug !== B.slug) { await settle(); load(p.slug, true); return; }
        renderAll();
      };
      if (objects) {
        const r = mgrRefs(p.slug);
        grid.appendChild(tile("bmItem_" + p.slug, mgrItemArt(p), p.title, "", on, pick, r.status, "is-" + r.status.split(" ")[0].toLowerCase()));
      } else {
        const spots = spotsFrom(p.body || "", p);
        const zones = spots.filter((s) => s.kind !== "object").length;
        const objs = spots.filter((s) => s.kind === "object").length;
        const exits = spots.filter((s) => s.target && s.target.type === "room" && s.target.slug).map((s) => titleOf(s.target.slug));
        const meta = zones + (zones === 1 ? " zone" : " zones") + " · " + objs + (objs === 1 ? " object" : " objects") +
          (exits.length ? " · → " + Array.from(new Set(exits)).join(", ") : "");
        grid.appendChild(tile("bmRoom_" + p.slug, mgrRoomArt(p), p.title, meta, on, pick));
      }
    });
    props.forEach((prop) => {
      const on = prop.key === M.sel;
      grid.appendChild(tile("bmProp_" + prop.room + "_" + prop.index, mgrPropArt(prop), prop.sp.name, "", on,
        () => { M.sel = prop.key; M.confirm = false; renderAll(); }, "Room prop · " + prop.roomTitle, "is-prop"));
    });
    box.appendChild(grid);
    const sel = grid.querySelector(".is-sel");
    if (sel) sel.scrollIntoView({ block: "nearest" });
  }

  async function mgrSaveItem(slug, doc, sha) {
    const res = await post("/api/build/evidence", Object.assign({ slug, sha: sha || "" }, doc));
    if (!res.ok) {
      status("Couldn't save the object: " + (res.error || "?"), true);
      // keep what she typed in the boxes; only a changed-on-disk card is reloaded
      if (res.error === "changed on disk") { await H().reload(); renderAll(); }
      return false;
    }
    await H().reload();
    status("object saved ✓");
    renderAll();
    return true;
  }

  async function mgrDeleteItem(slug) {
    const res = await post("/api/build/evidence-delete", { slug });
    M.confirm = false;
    if (!res.ok) {
      status(res.error === "still used" ? "Not deleted: something still uses this object." : "Couldn't delete: " + (res.error || "?"), true);
      await H().reload();
      renderAll();
      return;
    }
    M.sel = "";
    await H().reload();
    status("deleted " + slug);
    renderAll();
  }

  function mgrItemCard(card, p) {
    const refs = mgrRefs(p.slug);
    const h = p.header || {};
    card.appendChild(el("div", { class: "bc-head bc-editing" }, [
      el("span", { class: "bc-kind" }, ["OBJECT ", el("b", { text: refs.status.toUpperCase() })]),
    ]));
    card.appendChild(row("Name", [el("input", { id: "bmName", class: "bc-input", value: p.title, maxlength: "120", spellcheck: "true",
      onchange: (e) => { const v = e.target.value.trim(); if (v && v !== p.title) mgrSaveItem(p.slug, { title: v }, p.sha); else e.target.value = p.title; } })]));

    const pic = el("div", { class: "bc-img", id: "bmPic" });
    pic.appendChild(el("label", { class: "bc-label", text: "Picture" + (h.image ? " · " + h.image : "") }));
    const cur = h.image || "";
    pic.appendChild(pictureGrid(cur, (path) => { if (path !== cur) mgrSaveItem(p.slug, { image: path }, p.sha); }, /^art\/(objects|evidence)\//i));
    const [file, up] = uploadButton("bmUpload", (path) => mgrSaveItem(p.slug, { image: path }, p.sha), "objects");
    pic.appendChild(file);
    pic.appendChild(up);
    pic.appendChild(el("button", { type: "button", class: "btn-ghost bc-wide", id: "bmPicClear", text: "Clear picture", disabled: !cur,
      onclick: () => mgrSaveItem(p.slug, { image: "" }, p.sha) }));
    if (!cur) {
      const found = H().artFor("evidence", p);
      if (found && found.found) pic.appendChild(el("p", { class: "bc-note", text: "Now showing " + found.found + " (found by its file name)." }));
    }
    card.appendChild(pic);

    const body = String(p.body || "").replace(/^\n+|\s+$/g, "");
    card.appendChild(row("Description", [el("textarea", { id: "bmDesc", class: "bc-input", rows: "5", spellcheck: "true",
      placeholder: "What Evidence shows in play",
      onchange: (e) => { if (e.target.value.replace(/\s+$/g, "") !== body) mgrSaveItem(p.slug, { body: e.target.value }, p.sha); } }, [body])]));
    if (body === STARTER_TEXT) card.appendChild(el("p", { class: "bc-note is-warn", id: "bmStarter", text: "This is the starter room's placeholder line. Write the object's own description." }));

    card.appendChild(row("Given by", [refList(refs.given, "Nothing hands this object over yet.")]));
    card.appendChild(row("Needed by", [refList(refs.needed.concat(refs.other.filter((o) => o.spot !== "cork pin")), "No lock needs this object.")]));
    const pins = refs.other.filter((o) => o.spot === "cork pin");
    if (pins.length) card.appendChild(row("Pinned on", [refList(pins, "")]));

    const foot = el("div", { class: "bc-foot bm-foot" });
    if (M.confirm) {
      foot.appendChild(el("div", { class: "bc-new bm-confirm", id: "bmConfirm" }, [
        el("p", { class: "bc-note", text: "Delete “" + p.title + "”? This removes its card from the case." }),
        el("div", { class: "bc-z" }, [
          el("button", { type: "button", class: "btn-ghost bc-del", id: "bmDeleteYes", text: "Delete", onclick: () => mgrDeleteItem(p.slug) }),
          el("button", { type: "button", class: "btn-ghost", id: "bmDeleteNo", text: "Keep", onclick: () => { M.confirm = false; renderMgrCard(); } }),
        ]),
      ]));
    } else {
      foot.appendChild(el("button", { type: "button", class: "btn-ghost bc-del", id: "bmDelete", text: "Delete object", disabled: refs.used,
        title: refs.used ? "In use" : "Delete this unused object", onclick: () => { M.confirm = true; renderMgrCard(); } }));
      if (refs.used) foot.appendChild(el("p", { class: "bc-note", id: "bmDeleteHint", text: "In use: remove it from the spots above before deleting." }));
    }
    card.appendChild(foot);
  }

  async function mgrRenameRoom(slug, title, sha) {
    await settle();
    const res = await post("/api/build/room-title", { slug, title, sha: sha || "" });
    if (!res.ok) {
      status("Couldn't rename the room: " + (res.error || "?"), true);
      if (res.error === "changed on disk") { await H().reload(); renderAll(); }
      return;
    }
    await H().reload();
    if (slug === B.slug) load(slug, true);
    status("room renamed ✓");
    renderAll();
  }

  function mgrRoomCard(card, p) {
    card.appendChild(el("div", { class: "bc-head bc-editing" }, [el("span", { class: "bc-kind" }, ["ROOM ", el("b", { text: p.slug })])]));
    card.appendChild(row("Title", [el("input", { id: "bmRoomTitle", class: "bc-input", value: p.title, maxlength: "120", spellcheck: "true",
      onchange: (e) => { const v = e.target.value.trim(); if (v && v !== p.title) mgrRenameRoom(p.slug, v, p.sha); else e.target.value = p.title; } })]));
    const spots = spotsFrom(p.body || "", p);
    const exits = spots.filter((s) => s.target && s.target.type === "room" && s.target.slug);
    const ex = el("div", { class: "bm-refs" });
    if (!exits.length) ex.appendChild(el("p", { class: "bc-note", text: "No exits." }));
    exits.forEach((s, i) => ex.appendChild(el("span", { class: "bm-ref is-plain", text: s.name + " → " + titleOf(s.target.slug) , id: "bmExit_" + i })));
    card.appendChild(row("Exits", [ex]));
    card.appendChild(el("button", { type: "button", class: "btn-ghost bc-wide", id: "bmBuildRoom", text: "Build in this room →",
      onclick: async () => { await settle(); closeMgr(false); if (p.slug !== B.slug) await enter(p.slug); } }));
    // picking a room loads it in Build behind the manager, so the usual Background panel edits that room
    const bg = bgPanel();
    const x = bg.querySelector(".bc-x");
    if (x) x.remove();
    card.appendChild(bg);
  }

  function renderMgrCard() {
    if (scMode()) { renderSCCard(); return; }
    const card = $("buildCard");
    card.classList.remove("sc-card");
    card.innerHTML = "";
    card.hidden = false;
    if (M.tab === "objects" && M.sel && M.sel.startsWith("prop:")) {
      const prop = mgrProps().find((x) => x.key === M.sel);
      if (prop) { mgrPropCard(card, prop); return; }
    }
    const p = M.sel ? loaded().indexed.bySlug[M.sel] : null;
    if (!p || (M.tab === "objects" ? p.kind !== "evidence" : p.kind !== "room")) {
      card.appendChild(el("p", { class: "bc-empty", id: "bmEmpty", text: M.tab === "objects"
        ? "Pick an object to edit its name, picture and description."
        : "Pick a room to rename it, change its background, or build in it." }));
      return;
    }
    if (M.tab === "objects") mgrItemCard(card, p);
    else mgrRoomCard(card, p);
  }

  /* —— Scenes & Cast manager (Build only) ——
     Same shell as Objects & Rooms: the grid takes the stage area, the docked sidebar edits the
     picked scene or character. Writes go through /api/build/new, scene, character,
     scene-delete, character-delete and upload (kind chars / scenes). Scene bodies are read into
     beats and written back line by line, so cork lines and anything unknown stay as written. */

  const SC = { tab: "scenes", sel: "", form: "", confirm: false, pick: "", scene: null, cast: null, moodName: "" };
  const BASE_MOODS = ["idle", "think", "nervous", "surprise", "happy", "angry", "shocked", "smug"];

  function scMode() { return M.on && M.mode === "sc"; }

  function imgUrl(path) {
    if (!path) return "";
    const imgs = loaded().images || {};
    const key = Object.keys(imgs).find((p) => p.toLowerCase() === path.toLowerCase());
    const m = key ? imgs[key] : null;
    return "/api/file?d=" + encodeURIComponent(deckId()) + "&p=" + encodeURIComponent(key || path) + (m != null ? "&v=" + encodeURIComponent(String(m)) : "");
  }

  function charBySpeaker(name) {
    const want = String(name || "").trim().toLowerCase();
    if (!want) return null;
    return packsOf("character").find((c) => String(c.name || c.title || "").trim().toLowerCase() === want || c.slug.toLowerCase() === want) || null;
  }

  function portraitUrl(ch, mood) {
    if (!ch) return "";
    const res = H().artFor ? H().artFor("portrait", ch, mood || "") : null;
    return res && res.url ? res.url : "";
  }

  /** Portraits in art/chars/: { path, stem } */
  function charArt() {
    return Object.keys(loaded().images || {}).filter((p) => /^art\/chars\/[^/]+\.(png|webp|jpe?g)$/i.test(p))
      .map((p) => ({ path: p, stem: p.split("/").pop().replace(/\.[a-z]+$/i, "") }));
  }

  /** Mood files of one character: [{ mood, path }] */
  function moodFiles(slug) {
    const pre = String(slug).toLowerCase() + ".";
    const out = [];
    charArt().forEach((a) => {
      const s = a.stem.toLowerCase();
      if (s.startsWith(pre) && s.length > pre.length) {
        const mood = s.slice(pre.length);
        if (!out.some((x) => x.mood === mood)) out.push({ mood, path: a.path });
      }
    });
    return out.sort((a, b) => a.mood.localeCompare(b.mood));
  }

  function defaultFile(slug) {
    const hit = charArt().find((a) => a.stem.toLowerCase() === String(slug).toLowerCase());
    return hit ? hit.path : "";
  }

  function moodsSpoken(ch) {
    const out = [];
    if (!ch) return out;
    const names = [ch.slug, ch.name, ch.title].map((x) => String(x || "").trim().toLowerCase());
    packsOf("scene").forEach((sc) => (sc.beats || []).forEach((b) => {
      if (b.type === "line" && b.speaker && names.includes(b.speaker.trim().toLowerCase())) {
        const m = String(b.mood || "idle").toLowerCase();
        if (!out.includes(m)) out.push(m);
      }
    }));
    packsOf("testimony").forEach((t) => {
      if (names.includes(String(t.speaker || "").trim().toLowerCase())) {
        const m = String(t.mood || "idle").toLowerCase();
        if (!out.includes(m)) out.push(m);
      }
    });
    return out;
  }

  function silhouette(cls) {
    return el("span", { class: (cls || "") + " sc-sil", "aria-hidden": "true" }, [
      el("span", { class: "sc-sil-head" }), el("span", { class: "sc-sil-body" }),
    ]);
  }

  function faceImg(url, cls) {
    return url ? el("img", { class: cls || "", src: url, alt: "", draggable: false }) : silhouette(cls);
  }

  /* —— scene body <-> beats —— */

  const SC_CHOICE_RE = /^>\s*(.*?)\s*->\s*(.+)$/;
  const SC_GET_RE = /^get\s+:?\s*([A-Za-z0-9][\w/-]*)$/i;
  const SC_GOTO_RE = /^goto\s+(.+)$/i;
  const SC_SPEAKER_RE = /^(.+?)\s+([a-z][a-z0-9_-]*)$/;
  const SC_TARGET_RE = /^(scene|room|testimony)\s*:\s*([A-Za-z0-9][\w-]*)$/i;
  // `end` (also `return`): end the scene / conversation and go back to the room
  const SC_END_RE = /^(end|return)$/i;

  function scIsCommand(line) {
    return SC_CHOICE_RE.test(line) || SC_GET_RE.test(line) || SC_GOTO_RE.test(line) || SC_END_RE.test(line) || SMHParser.isSpotLine(line) || !!SMHParser.parseEffect(line);
  }

  function splitTarget(raw) {
    const v = String(raw || "").trim();
    if (SC_END_RE.test(v)) return { ttype: "end", slug: "" };
    const m = v.match(SC_TARGET_RE);
    return m ? { ttype: m[1].toLowerCase(), slug: m[2] } : null;
  }
  /** Target as written: `scene:slug`, or `end` for end scene / return to room. */
  function targetOut(b) {
    return b.ttype === "end" ? "end" : b.ttype + ":" + b.slug;
  }

  /** Scene body -> editable beats. Mirrors parser.js parseScene, keeping each beat's source lines. */
  function parseBeats(body) {
    const beats = [];
    const lines = String(body || "").replace(/\r\n?/g, "\n").split("\n");
    let speaker = "";
    let mood = "idle";
    let i = 0;
    const raw = (text) => beats.push({ type: "raw", lines: [text], orig: text });
    while (i < lines.length) {
      const src = lines[i];
      const line = src.trim();
      i += 1;
      if (!line) {
        speaker = "";
        beats.forEach((b) => { if (b.type === "line") b.open = false; });
        if (beats.length && !(beats[beats.length - 1].type === "raw" && beats[beats.length - 1].lines.every((x) => !x.trim()))) {
          beats.push({ type: "raw", lines: [""] });
        }
        continue;
      }
      if (line.startsWith("#")) { raw(src); continue; }
      const ch = line.match(SC_CHOICE_RE);
      if (ch) {
        const t = splitTarget(ch[2]);
        if (t) beats.push({ type: "choice", label: ch[1].trim(), ttype: t.ttype, slug: t.slug, orig: src });
        else raw(src);
        continue;
      }
      if (SC_END_RE.test(line)) { beats.push({ type: "end", orig: src }); continue; }
      const g = line.match(SC_GET_RE);
      if (g) { beats.push({ type: "get", slug: g[1], orig: src }); continue; }
      if (SMHParser.parseEffect(line)) { raw(src); continue; }
      const go = line.match(SC_GOTO_RE);
      if (go) {
        const t = splitTarget(go[1]);
        if (t) beats.push({ type: "goto", ttype: t.ttype, slug: t.slug, orig: src });
        else raw(src);
        continue;
      }
      const sp = line.match(SC_SPEAKER_RE);
      if (sp && !scIsCommand(line) && i < lines.length) {
        const next = lines[i];
        if (next != null && next.trim() && !scIsCommand(next.trim()) && !next.trim().startsWith("#")) {
          speaker = sp[1].trim();
          mood = sp[2];
          continue;
        }
      }
      if (SMHParser.isSpotLine(line)) { raw(src); continue; }
      const last = beats[beats.length - 1];
      if (last && last.type === "line" && last.open && last.speaker === speaker && last.mood === mood) {
        last.lines.push(line);
      } else {
        beats.push({ type: "line", speaker, mood: speaker ? mood : "idle", lines: [line], open: true });
      }
    }
    beats.forEach((b) => { delete b.open; });
    // blank lines only separate blocks; serializeBeats puts the needed ones back
    return beats.filter((b) => !(b.type === "raw" && b.lines.every((x) => !x.trim())));
  }

  function beatLine(b) {
    if (b.type === "choice") return "> " + String(b.label || "").replace(/[\r\n]+/g, " ").trim() + " -> " + targetOut(b);
    if (b.type === "get") return "get " + b.slug;
    if (b.type === "goto") return "goto " + targetOut(b);
    if (b.type === "end") return "end";
    return "";
  }

  /** Beats -> scene body. Unchanged command beats keep their exact source line. */
  function serializeBeats(beats) {
    const out = [];
    let cur = "";
    const blank = () => { if (out.length && out[out.length - 1] !== "") out.push(""); };
    beats.forEach((b) => {
      if (b.type === "line") {
        const text = b.lines.map((x) => String(x).trim()).filter(Boolean);
        if (!text.length) return;
        if (b.speaker) {
          const mood = String(b.mood || "idle").trim() || "idle";
          if (cur !== b.speaker + "\u0000" + mood) {
            blank();
            out.push(b.speaker + " " + mood);
            cur = b.speaker + "\u0000" + mood;
          }
          out.push(...text);
        } else {
          if (cur) { blank(); cur = ""; }
          out.push(...text);
        }
        return;
      }
      if (b.type === "raw") {
        (b.lines || []).forEach((x) => out.push(x));
        if ((b.lines || []).some((x) => !x.trim())) cur = "";
        return;
      }
      const line = beatLine(b);
      out.push(b.orig != null && !b.edited ? b.orig : line);
    });
    while (out.length && out[out.length - 1] === "") out.pop();
    return out.length ? out.join("\n") + "\n" : "";
  }

  /* —— open / switch —— */

  async function openSC(tab, sel) {
    if (!B.on) return;
    await settle();
    if (!M.on) { M.back = B.slug; M.spot = B.sel; }
    M.on = true;
    M.mode = "sc";
    M.form = "";
    M.confirm = false;
    B.panel = "";
    B.sel = -1;
    SC.tab = tab || SC.tab || "scenes";
    SC.form = "";
    SC.confirm = false;
    SC.pick = "";
    $("screenPlay").classList.add("is-mgr");
    $("buildZones").hidden = true;
    if (sel) scSelect(SC.tab, sel); else renderAll();
    if (!sel) renderAll();
  }

  function scSelect(tab, slug) {
    SC.tab = tab;
    SC.sel = slug || "";
    SC.confirm = false;
    SC.pick = "";
    SC.scene = null;
    SC.cast = null;
    const p = slug ? loaded().indexed.bySlug[slug] : null;
    if (p && tab === "scenes" && p.kind === "scene") {
      const h = p.header || {};
      SC.scene = { slug, sha: p.sha || "", title: p.title, ending: String(h.ending || "").toLowerCase(),
        background: String(h.background || ""), beats: parseBeats(p.body || ""), dirty: false };
    }
    if (p && tab === "cast" && p.kind === "character") {
      SC.cast = { slug, sha: p.sha || "", name: p.name || p.title, body: String(p.body || "").replace(/^\n+|\s+$/g, ""), dirty: false };
    }
    renderAll();
  }

  function scUnsaved() {
    return !!((SC.scene && SC.scene.dirty) || (SC.cast && SC.cast.dirty));
  }

  async function newPackageOf(kind, title, body) {
    await settle();
    const res = await post("/api/build/new", { kind, title, body: body || "" });
    if (!res.ok) { status("Couldn't make the " + kind + ": " + (res.error || "?"), true); return ""; }
    await H().reload();
    return res.slug;
  }

  /* —— manager grid —— */

  function scNameForm(kind) {
    const inp = el("input", { class: "bc-input", id: "scNewName", maxlength: "80", spellcheck: "true",
      placeholder: kind === "scene" ? "Scene title" : "Character name" });
    const go = async () => {
      const v = inp.value.trim();
      if (!v) { inp.focus(); return; }
      btn.disabled = true;
      const slug = await newPackageOf(kind, v, kind === "scene" ? "" : "");
      if (!slug) { btn.disabled = false; return; }
      SC.form = "";
      scSelect(kind === "scene" ? "scenes" : "cast", slug);
      status("new " + kind + " " + slug + " ✓");
    };
    const btn = el("button", { type: "button", class: "btn-start btn-sm", id: "scNewMake", text: "Create", onclick: go });
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); go(); }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); SC.form = ""; renderMgr(); }
    });
    setTimeout(() => inp.focus(), 0);
    return el("div", { class: "bc-new bm-new", id: "scNewForm" }, [
      el("label", { class: "bc-label", text: kind === "scene" ? "New scene title" : "New character name" }), inp,
      el("div", { class: "bc-z" }, [btn, el("button", { type: "button", class: "btn-ghost", id: "scNewCancel", text: "cancel",
        onclick: () => { SC.form = ""; renderMgr(); } })]),
    ]);
  }

  function sceneSpeakers(p) {
    const out = [];
    (p.beats || SMHParser.parseScene(p.body || "").beats).forEach((b) => {
      if (b.type === "line" && b.speaker && !out.some((x) => x.speaker === b.speaker && x.mood === b.mood)) out.push({ speaker: b.speaker, mood: b.mood });
    });
    return out;
  }

  function renderSC() {
    const box = mgrShell();
    box.hidden = !(B.on && scMode());
    if (!B.on || !scMode()) { box.innerHTML = ""; return; }
    box.innerHTML = "";
    box.classList.add("is-sc");
    const scenes = SC.tab === "scenes";
    const tabBtn = (key, label, id) => el("button", { type: "button", class: "bt-tool bm-tab" + (SC.tab === key ? " is-on" : ""), id, role: "tab",
      "aria-selected": SC.tab === key ? "true" : "false", text: label,
      onclick: () => { if (SC.tab !== key) { SC.tab = key; SC.sel = ""; SC.scene = null; SC.cast = null; } SC.form = ""; SC.confirm = false; SC.pick = ""; renderAll(); } });
    box.appendChild(el("div", { class: "bm-head" }, [
      el("button", { type: "button", class: "bt-tool", id: "scBack", text: "← Back to room", title: "Back to the room in Build",
        onclick: () => closeMgr(true) }),
      el("span", { class: "bm-title", text: "SCENES & CAST" }),
      el("div", { class: "bm-tabs", role: "tablist", "aria-label": "Scenes or Cast" }, [tabBtn("scenes", "Scenes", "scTabScenes"), tabBtn("cast", "Cast", "scTabCast")]),
    ]));
    const list = scenes ? packsOf("scene") : packsOf("character");
    if (SC.sel && !list.some((p) => p.slug === SC.sel)) { SC.sel = ""; }
    box.appendChild(el("div", { class: "bm-top" }, [
      el("button", { type: "button", class: "bt-tool", id: scenes ? "scNewScene" : "scNewChar", text: scenes ? "＋ New scene" : "＋ New character",
        title: scenes ? "Make a new scene, then write its dialogue" : "Make a new character, then give it a portrait",
        onclick: () => { SC.form = SC.form === "new" ? "" : "new"; renderMgr(); } }),
      el("span", { class: "bm-count", text: list.length + (scenes ? (list.length === 1 ? " scene" : " scenes") : (list.length === 1 ? " character" : " characters")) }),
    ]));
    if (SC.form === "new") box.appendChild(scNameForm(scenes ? "scene" : "character"));
    const grid = el("div", { class: "bm-grid sc-grid" + (scenes ? "" : " sc-grid-cast"), id: "scGrid", role: "listbox", "aria-label": scenes ? "scenes" : "cast" });
    if (!list.length) grid.appendChild(el("p", { class: "bc-note", text: scenes ? "No scenes yet. ＋ New scene makes one." : "No characters yet. ＋ New character makes one." }));
    list.forEach((p) => {
      const on = p.slug === SC.sel;
      if (scenes) {
        const beats = p.beats || [];
        const lines = beats.filter((b) => b.type === "line").length;
        const choices = beats.filter((b) => b.type === "choices").reduce((n, b) => n + b.items.length, 0);
        const speakers = sceneSpeakers(p);
        const art = H().artFor ? H().artFor("scene", p) : null;
        const chips = el("span", { class: "sc-chips" }, speakers.slice(0, 6).map((s) => {
          const ch = charBySpeaker(s.speaker);
          return el("span", { class: "sc-chip", title: s.speaker + " · " + s.mood }, [faceImg(portraitUrl(ch, s.mood), "sc-chip-img")]);
        }));
        const end = String((p.header || {}).ending || "").toLowerCase();
        grid.appendChild(el("button", { type: "button", class: "bm-tile sc-tile" + (on ? " is-sel" : ""), id: "scScene_" + p.slug, role: "option",
          "aria-selected": on ? "true" : "false", title: p.title, onclick: () => scSelect("scenes", p.slug) }, [
          el("span", { class: "bm-picbox sc-bgbox" }, [art && art.url ? el("img", { class: "bm-pic", src: art.url, alt: "", draggable: false })
            : el("span", { class: "bm-pic bm-pic-none", text: "no background" })]),
          el("span", { class: "bm-name", text: p.title }),
          el("span", { class: "bm-meta", text: p.slug }),
          el("span", { class: "bm-meta", text: lines + (lines === 1 ? " line" : " lines") + " · " + choices + (choices === 1 ? " choice" : " choices") }),
          end ? el("span", { class: "bm-tag sc-end is-" + end, text: "ending: " + end }) : null,
          speakers.length ? chips : null,
        ]));
      } else {
        const moods = moodFiles(p.slug);
        grid.appendChild(el("button", { type: "button", class: "bm-tile sc-tile sc-cast-tile" + (on ? " is-sel" : ""), id: "scChar_" + p.slug, role: "option",
          "aria-selected": on ? "true" : "false", title: p.name || p.title, onclick: () => scSelect("cast", p.slug) }, [
          el("span", { class: "bm-picbox sc-facebox" }, [faceImg(portraitUrl(p), "bm-pic sc-face")]),
          el("span", { class: "bm-name", text: p.name || p.title }),
          el("span", { class: "bm-meta", text: p.slug }),
          el("span", { class: "bm-meta", text: moods.length + (moods.length === 1 ? " mood portrait" : " mood portraits") }),
        ]));
      }
    });
    box.appendChild(grid);
    const sel = grid.querySelector(".is-sel");
    if (sel) sel.scrollIntoView({ block: "nearest" });
  }

  /* —— uploads —— */

  async function uploadPortrait(file, slug, mood) {
    if (!/^image\/(png|webp|jpeg)$/.test(file.type || "") && !/\.(png|webp|jpe?g)$/i.test(file.name || "")) {
      status("PNG, WebP or JPG only.", true);
      return "";
    }
    status("uploading " + file.name + "…");
    const data = await readAsDataUrl(file);
    const res = await post("/api/build/upload", { name: file.name, data, kind: "chars", slug, mood: mood || "" });
    if (!res.ok) { status("Upload failed: " + (res.error || "?"), true); return ""; }
    await H().reload();
    status("saved " + res.path + " ✓");
    return res.path;
  }

  function fileButton(id, label, onFile, title) {
    const file = el("input", { type: "file", id: id + "File", accept: "image/png,image/webp,image/jpeg", hidden: true, onchange: async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = "";
      if (f) await onFile(f);
    } });
    return [file, el("button", { type: "button", class: "btn-ghost bc-wide", id, text: label, title: title || "", onclick: () => file.click() })];
  }

  /** Copy an existing art/chars picture into this character's portrait slot (default or mood). */
  async function assignPortrait(path, slug, mood) {
    try {
      const res = await fetch(imgUrl(path));
      if (!res.ok) { status("Couldn't read " + path, true); return false; }
      const blob = await res.blob();
      const data = await readAsDataUrl(blob);
      const out = await post("/api/build/upload", { name: path.split("/").pop(), data, kind: "chars", slug, mood: mood || "" });
      if (!out.ok) { status("Couldn't assign: " + (out.error || "?"), true); return false; }
      await H().reload();
      status("portrait set from " + path + " ✓");
      return true;
    } catch (err) {
      status("Couldn't read " + path, true);
      return false;
    }
  }

  function charArtGrid(current, onPick) {
    const grid = el("div", { class: "bc-grid sc-artgrid" });
    const list = charArt().map((a) => a.path).sort();
    list.forEach((p) => grid.appendChild(el("button", { type: "button", class: "bc-thumb" + (p.toLowerCase() === String(current || "").toLowerCase() ? " is-on" : ""),
      title: p, "data-path": p, onclick: () => onPick(p) }, [el("img", { src: imgUrl(p), alt: p, draggable: false })])));
    if (!list.length) grid.appendChild(el("span", { class: "bc-note", text: "No portraits in art/chars/ yet." }));
    return grid;
  }

  /* —— Cast card —— */

  function renderCastCard(card) {
    const c = SC.cast;
    const p = loaded().indexed.bySlug[c.slug];
    if (!p) { SC.cast = null; card.appendChild(el("p", { class: "bc-empty", text: "Pick a character." })); return; }
    card.appendChild(el("div", { class: "bc-head bc-editing" }, [el("span", { class: "bc-kind" }, ["CHARACTER ", el("b", { text: c.slug })])]));
    card.appendChild(row("Display name", [el("input", { id: "scName", class: "bc-input", value: c.name, maxlength: "120", spellcheck: "true",
      oninput: (e) => { c.name = e.target.value; c.dirty = true; } })]));
    card.appendChild(el("p", { class: "bc-note sc-slugnote", id: "scSlugNote",
      text: "Slug: " + c.slug + " · scenes name this speaker by its display name. Portraits: art/chars/" + c.slug + ".png" }));
    card.appendChild(row("Profile / bio", [el("textarea", { id: "scBio", class: "bc-input", rows: "4", spellcheck: "true",
      placeholder: "Shown in Evidence → Profiles during play", oninput: (e) => { c.body = e.target.value; c.dirty = true; } }, [c.body])]));

    // default portrait
    const pic = el("div", { class: "bc-img sc-portrait", id: "scPortrait" });
    const def = defaultFile(c.slug);
    pic.appendChild(el("label", { class: "bc-label", text: "Default portrait" + (def ? " · " + def : "") }));
    pic.appendChild(el("div", { class: "sc-portrow" }, [
      el("span", { class: "sc-portprev" }, [faceImg(portraitUrl(p), "sc-portimg")]),
      el("div", { class: "sc-portbtns" }, (() => {
        const [file, up] = fileButton("scUploadPortrait", "Upload portrait…", async (f) => { await uploadPortrait(f, c.slug, ""); renderAll(); },
          "Saved as art/chars/" + c.slug + ".png");
        return [file, up, el("button", { type: "button", class: "btn-ghost bc-wide", id: "scPickPortrait",
          text: SC.pick === "default" ? "Close art/chars" : "Pick from art/chars…",
          onclick: () => { SC.pick = SC.pick === "default" ? "" : "default"; renderMgrCard(); } })];
      })()),
    ]));
    if (!def && portraitUrl(p)) {
      const r = H().artFor("portrait", p);
      if (r && r.found) pic.appendChild(el("p", { class: "bc-note", text: "Now showing " + r.found + "." }));
    }
    if (SC.pick === "default") pic.appendChild(charArtGrid(def, async (path) => {
      if (await assignPortrait(path, c.slug, "")) SC.pick = "";
      renderAll();
    }));
    card.appendChild(pic);

    // mood portraits
    const moods = moodFiles(c.slug);
    const spoken = moodsSpoken(p);
    const mb = el("div", { class: "bc-img sc-moods", id: "scMoods" });
    mb.appendChild(el("label", { class: "bc-label", text: "Mood portraits" }));
    const ml = el("div", { class: "sc-moodlist" });
    moods.forEach((m) => ml.appendChild(el("div", { class: "sc-mood", id: "scMood_" + m.mood, title: m.path }, [
      el("span", { class: "sc-moodpic" }, [el("img", { src: imgUrl(m.path), alt: "", draggable: false })]),
      el("span", { class: "sc-moodname", text: m.mood }),
    ])));
    if (!moods.length) ml.appendChild(el("p", { class: "bc-note", text: "No mood portraits yet. Every mood uses the default portrait." }));
    mb.appendChild(ml);
    const missing = spoken.filter((m) => !moods.some((x) => x.mood === m));
    if (missing.length) mb.appendChild(el("p", { class: "bc-note", text: "Spoken moods without their own file: " + missing.join(", ") + " (uses the default portrait)." }));
    const moodInp = el("input", { id: "scMoodName", class: "bc-input sc-moodinp", value: SC.moodName || "", maxlength: "32", spellcheck: "false",
      placeholder: "mood, e.g. happy", list: "scMoodList", oninput: (e) => { SC.moodName = e.target.value; } });
    const dl = el("datalist", { id: "scMoodList" }, Array.from(new Set(BASE_MOODS.concat(spoken))).map((m) => el("option", { value: m })));
    const moodOk = () => {
      const m = String(SC.moodName || "").trim().toLowerCase().replace(/\s+/g, "-");
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(m)) { status("Mood is one word, like happy, angry or shocked.", true); moodInp.focus(); return ""; }
      return m;
    };
    const [mfile, mup] = fileButton("scUploadMood", "Upload mood portrait…", async (f) => {
      const m = moodOk();
      if (!m) return;
      if (await uploadPortrait(f, c.slug, m)) SC.moodName = "";
      renderAll();
    }, "Saved as art/chars/" + c.slug + ".<mood>.png");
    mb.appendChild(el("div", { class: "sc-addmood" }, [
      el("label", { class: "bc-label", text: "Add mood portrait" }),
      el("div", { class: "sc-addmood-row" }, [moodInp, dl, mfile, mup,
        el("button", { type: "button", class: "btn-ghost", id: "scPickMood", text: SC.pick === "mood" ? "Close" : "Pick from art/chars…",
          onclick: () => { if (SC.pick !== "mood" && !moodOk()) return; SC.pick = SC.pick === "mood" ? "" : "mood"; renderMgrCard(); } })]),
    ]));
    if (SC.pick === "mood") mb.appendChild(charArtGrid("", async (path) => {
      const m = moodOk();
      if (!m) return;
      if (await assignPortrait(path, c.slug, m)) { SC.pick = ""; SC.moodName = ""; }
      renderAll();
    }));
    card.appendChild(mb);

    card.appendChild(el("div", { class: "bc-foot bm-foot sc-foot" }, [
      el("button", { type: "button", class: "btn-start btn-sm", id: "scSaveChar", text: "Save Character", onclick: () => saveCast() }),
      el("span", { class: "bc-note sc-dirty", id: "scCharDirty", text: c.dirty ? "unsaved changes" : "" }),
    ]));
    card.appendChild(scDeleteFoot("character", c.slug, c.name));
  }

  async function saveCast() {
    const c = SC.cast;
    if (!c) return;
    const name = String(c.name || "").trim();
    if (!name) { status("The character needs a name.", true); return; }
    const res = await post("/api/build/character", { slug: c.slug, sha: c.sha, name, body: c.body });
    if (!res.ok) {
      status("Couldn't save the character: " + (res.error || "?"), true);
      if (res.error === "changed on disk") { await H().reload(); scSelect("cast", c.slug); }
      return;
    }
    await H().reload();
    const keep = c.slug;
    scSelect("cast", keep);
    status("character saved ✓");
  }

  /* —— delete (only when nothing uses it) —— */

  function scRefs(kind, slug) {
    const want = slug.toLowerCase();
    const out = [];
    const idx = loaded().indexed;
    if (kind === "scene") {
      const link = new RegExp("(?:->|:)\\s*scene\\s*:\\s*" + want.replace(/[-]/g, "\\-") + "\\b", "i");
      (idx.packages || []).forEach((p) => {
        if (p.slug === slug) return;
        let hit = link.test(String(p.body || ""));
        const h = p.header || {};
        ["start", "gameover"].forEach((k) => { if (new RegExp("^scene\\s*:\\s*" + want + "$", "i").test(String(h[k] || "").trim())) hit = true; });
        if (hit) out.push((p.kind === "room" ? "Room" : p.kind.charAt(0).toUpperCase() + p.kind.slice(1)) + " · " + p.title);
      });
    } else {
      const p = idx.bySlug[slug];
      const names = [slug, p && p.name, p && p.title].map((x) => String(x || "").trim().toLowerCase());
      packsOf("scene").forEach((s) => {
        if ((s.beats || []).some((b) => b.type === "line" && names.includes(String(b.speaker || "").trim().toLowerCase()))) out.push("Scene · " + s.title);
      });
      packsOf("testimony").forEach((t) => { if (names.includes(String(t.speaker || "").trim().toLowerCase())) out.push("Testimony · " + t.title); });
    }
    return out;
  }

  function scDeleteFoot(kind, slug, name) {
    const refs = scRefs(kind, slug);
    const foot = el("div", { class: "bc-foot bm-foot" });
    if (SC.confirm) {
      foot.appendChild(el("div", { class: "bc-new bm-confirm", id: "scConfirm" }, [
        el("p", { class: "bc-note", text: "Delete “" + name + "”? This removes its card from the case." + (kind === "character" ? " Its portraits stay in art/chars/." : "") }),
        el("div", { class: "bc-z" }, [
          el("button", { type: "button", class: "btn-ghost bc-del", id: "scDeleteYes", text: "Delete", onclick: async () => {
            const res = await post("/api/build/" + kind + "-delete", { slug });
            SC.confirm = false;
            if (!res.ok) { status(res.error === "still used" ? "Not deleted: something still uses this " + kind + "." : "Couldn't delete: " + (res.error || "?"), true); renderMgrCard(); return; }
            SC.sel = ""; SC.scene = null; SC.cast = null;
            await H().reload();
            status("deleted " + slug);
            renderAll();
          } }),
          el("button", { type: "button", class: "btn-ghost", id: "scDeleteNo", text: "Keep", onclick: () => { SC.confirm = false; renderMgrCard(); } }),
        ]),
      ]));
    } else {
      foot.appendChild(el("button", { type: "button", class: "btn-ghost bc-del", id: "scDelete", text: "Delete " + kind, disabled: refs.length > 0,
        title: refs.length ? "In use" : "Delete this unused " + kind, onclick: () => { SC.confirm = true; renderMgrCard(); } }));
      if (refs.length) foot.appendChild(el("p", { class: "bc-note", id: "scDeleteHint", text: "In use by " + refs.join(", ") + ". Unlink it there before deleting." }));
    }
    return foot;
  }

  /* —— Scene card —— */

  function targetOptions(ttype, current) {
    const list = packsOf(ttype);
    const out = [el("option", { value: "", text: "— pick —" })];
    list.forEach((p) => out.push(el("option", { value: p.slug, text: p.title + " · " + p.slug, selected: p.slug === current })));
    if (current && !list.some((p) => p.slug === current)) out.push(el("option", { value: current, text: current + " (missing)", selected: true }));
    return out;
  }

  const END_NOTE = "Back to the room (or testimony) the scene was opened from.";
  const TARGET_TYPES = [["scene", "scene"], ["room", "room"], ["testimony", "testimony"], ["end", "end · return to room"]];
  function targetTypeOptions(current) {
    return TARGET_TYPES.map(([v, label]) => el("option", { value: v, text: label, selected: v === current }));
  }

  function moveBeat(beats, i, d) {
    const j = i + d;
    if (j < 0 || j >= beats.length) return;
    const t = beats[i]; beats[i] = beats[j]; beats[j] = t;
  }

  function beatTools(s, i) {
    const b = s.beats;
    return el("span", { class: "sc-btools" }, [
      el("button", { type: "button", class: "btn-ghost sc-bt", id: "scUp_" + i, text: "↑", title: "Move up", "aria-label": "Move beat up", disabled: i === 0,
        onclick: () => { moveBeat(b, i, -1); s.dirty = true; renderMgrCard(); } }),
      el("button", { type: "button", class: "btn-ghost sc-bt", id: "scDown_" + i, text: "↓", title: "Move down", "aria-label": "Move beat down", disabled: i === b.length - 1,
        onclick: () => { moveBeat(b, i, 1); s.dirty = true; renderMgrCard(); } }),
      el("button", { type: "button", class: "btn-ghost sc-bt sc-rm", id: "scRemove_" + i, text: "×", title: "Remove", "aria-label": "Remove beat",
        onclick: () => { b.splice(i, 1); s.dirty = true; renderMgrCard(); } }),
    ]);
  }

  function beatEditor(s, b, i) {
    const box = el("div", { class: "sc-beat sc-beat-" + b.type, id: "scBeat_" + i });
    const kindLabel = { line: b.speaker ? "Dialogue" : "Narration", choice: "Choice", get: "Action · get", goto: "Action · goto", end: "End scene", raw: "Kept as written" }[b.type] || b.type;
    box.appendChild(el("div", { class: "sc-bhead" }, [el("span", { class: "sc-bkind", text: String(i + 1).padStart(2, "0") + " · " + kindLabel }), beatTools(s, i)]));
    const edit = () => { b.edited = true; s.dirty = true; };
    if (b.type === "line") {
      const cast = packsOf("character");
      const known = b.speaker ? charBySpeaker(b.speaker) : null;
      const spk = el("select", { id: "scSpeaker_" + i, class: "bc-input sc-speaker", onchange: (e) => {
        const v = e.target.value;
        if (v === "") b.speaker = "";
        else { const ch = cast.find((c) => c.slug === v); b.speaker = ch ? (ch.name || ch.title) : v; }
        edit(); renderMgrCard();
      } }, [el("option", { value: "", text: "(Narration)", selected: !b.speaker })]
        .concat(cast.map((c) => el("option", { value: c.slug, text: c.name || c.title, selected: !!known && known.slug === c.slug })))
        .concat(b.speaker && !known ? [el("option", { value: b.speaker, text: b.speaker + " (not in Cast)", selected: true })] : []));
      const top = el("div", { class: "sc-linerow" });
      if (b.speaker) top.appendChild(el("span", { class: "sc-faceprev", title: (known ? known.name || known.title : b.speaker) + " · " + b.mood },
        [faceImg(portraitUrl(known, b.mood), "sc-faceprev-img")]));
      const fields = el("div", { class: "sc-linefields" }, [spk]);
      if (b.speaker) {
        const moods = Array.from(new Set(["idle"].concat(known ? moodFiles(known.slug).map((m) => m.mood) : [], known ? moodsSpoken(known) : [], BASE_MOODS, [b.mood])));
        const msel = el("select", { id: "scMood_" + i, class: "bc-input sc-moodsel", title: "Mood", onchange: (e) => {
          if (e.target.value === "__custom") { b.custom = true; renderMgrCard(); return; }
          b.mood = e.target.value; b.custom = false; edit(); renderMgrCard();
        } }, moods.filter(Boolean).map((m) => el("option", { value: m, text: m, selected: m === b.mood && !b.custom }))
          .concat([el("option", { value: "__custom", text: "custom…", selected: !!b.custom })]));
        fields.appendChild(msel);
        if (b.custom) fields.appendChild(el("input", { id: "scMoodCustom_" + i, class: "bc-input sc-moodcustom", value: b.mood, maxlength: "32", placeholder: "mood",
          onchange: (e) => { const v = e.target.value.trim().toLowerCase().replace(/[^a-z0-9_-]/g, ""); if (v) b.mood = v; b.custom = false; edit(); renderMgrCard(); } }));
      }
      top.appendChild(fields);
      box.appendChild(top);
      box.appendChild(el("textarea", { id: "scText_" + i, class: "bc-input sc-text", rows: String(Math.max(2, b.lines.length)), spellcheck: "true",
        placeholder: b.speaker ? "What they say (each line is one text box)" : "Narration (each line is one text box)",
        oninput: (e) => { b.lines = e.target.value.replace(/\r/g, "").split("\n"); s.dirty = true; dirtyNote(); } }, [b.lines.join("\n")]));
    } else if (b.type === "choice") {
      box.appendChild(el("input", { id: "scLabel_" + i, class: "bc-input", value: b.label, maxlength: "120", spellcheck: "true", placeholder: "Choice label",
        oninput: (e) => { b.label = e.target.value; edit(); dirtyNote(); } }));
      box.appendChild(el("div", { class: "sc-target" }, [
        el("select", { id: "scTType_" + i, class: "bc-input", onchange: (e) => { b.ttype = e.target.value; b.slug = ""; edit(); renderMgrCard(); } },
          targetTypeOptions(b.ttype)),
        b.ttype === "end"
          ? el("span", { class: "bc-note sc-endnote", id: "scTEnd_" + i, text: END_NOTE })
          : el("select", { id: "scTSlug_" + i, class: "bc-input", onchange: (e) => { b.slug = e.target.value; edit(); } }, targetOptions(b.ttype, b.slug)),
      ]));
    } else if (b.type === "get") {
      box.appendChild(el("div", { class: "sc-target" }, [el("span", { class: "sc-kw", text: "get" }),
        el("select", { id: "scGet_" + i, class: "bc-input", onchange: (e) => { b.slug = e.target.value; edit(); } },
          [el("option", { value: "", text: "— pick an item —" })].concat(packsOf("evidence").map((p) => el("option", { value: p.slug, text: p.title + " · " + p.slug, selected: p.slug === b.slug })))
            .concat(b.slug && !packsOf("evidence").some((p) => p.slug === b.slug) ? [el("option", { value: b.slug, text: b.slug, selected: true })] : []))]));
    } else if (b.type === "goto") {
      box.appendChild(el("div", { class: "sc-target" }, [el("span", { class: "sc-kw", text: "goto" }),
        el("select", { id: "scGType_" + i, class: "bc-input", onchange: (e) => { b.ttype = e.target.value; b.slug = ""; edit(); renderMgrCard(); } },
          targetTypeOptions(b.ttype)),
        b.ttype === "end"
          ? el("span", { class: "bc-note sc-endnote", id: "scGEnd_" + i, text: END_NOTE })
          : el("select", { id: "scGSlug_" + i, class: "bc-input", onchange: (e) => { b.slug = e.target.value; edit(); } }, targetOptions(b.ttype, b.slug))]));
    } else if (b.type === "end") {
      box.appendChild(el("p", { class: "bc-note sc-endnote", text: "Ends the scene here. " + END_NOTE + " (written as " + String(b.orig || "end").trim() + ")" }));
    } else {
      box.appendChild(el("pre", { class: "sc-raw", text: (b.lines || []).join("\n") }));
      box.appendChild(el("p", { class: "bc-note", text: "Kept exactly as written (cork pin / string line or other markup)." }));
    }
    return box;
  }

  function dirtyNote() {
    const n = $("scSceneDirty");
    if (n && SC.scene) n.textContent = SC.scene.dirty ? "unsaved changes" : "";
    const c = $("scCharDirty");
    if (c && SC.cast) c.textContent = SC.cast.dirty ? "unsaved changes" : "";
  }

  function addBeat(s, beat) {
    s.beats.push(beat);
    s.dirty = true;
    renderMgrCard();
    const last = $("scBeat_" + (s.beats.length - 1));
    if (last) { last.scrollIntoView({ block: "nearest" }); const f = last.querySelector("textarea, input"); if (f) f.focus(); }
  }

  function renderSceneCard(card) {
    const s = SC.scene;
    const p = loaded().indexed.bySlug[s.slug];
    if (!p) { SC.scene = null; card.appendChild(el("p", { class: "bc-empty", text: "Pick a scene." })); return; }
    card.appendChild(el("div", { class: "bc-head bc-editing" }, [el("span", { class: "bc-kind" }, ["SCENE ", el("b", { text: s.slug })])]));
    card.appendChild(row("Title", [el("input", { id: "scTitle", class: "bc-input", value: s.title, maxlength: "120", spellcheck: "true",
      oninput: (e) => { s.title = e.target.value; s.dirty = true; dirtyNote(); } })]));

    // background
    const bg = el("div", { class: "bc-img sc-bg", id: "scBg" });
    const art = H().artFor ? H().artFor("scene", Object.assign({}, p, { header: Object.assign({}, p.header, { background: s.background }) })) : null;
    bg.appendChild(el("label", { class: "bc-label", text: "Background" + (s.background ? " · " + s.background : (art && art.found ? " · " + art.found : " · none")) }));
    bg.appendChild(el("div", { class: "sc-bgrow" }, [
      el("span", { class: "sc-bgprev" }, [art && art.url ? el("img", { src: art.url, alt: "", draggable: false }) : el("span", { class: "bm-pic-none", text: "no background" })]),
      el("div", { class: "sc-portbtns" }, (() => {
        const [file, up] = fileButton("scUploadBg", "Upload background…", async (f) => {
          const path = await upload(f, "scenes");
          if (path) { s.background = path; s.dirty = true; }
          renderMgrCard();
        }, "Goes in art/scenes/");
        up.textContent = "Upload background…";
        return [file, up,
          el("button", { type: "button", class: "btn-ghost bc-wide", id: "scPickBg", text: SC.pick === "bg" ? "Close pictures" : "Pick picture…",
            onclick: () => { SC.pick = SC.pick === "bg" ? "" : "bg"; renderMgrCard(); } }),
          el("button", { type: "button", class: "btn-ghost bc-wide", id: "scClearBg", text: "Clear background", disabled: !s.background,
            onclick: () => { s.background = ""; s.dirty = true; renderMgrCard(); } })];
      })()),
    ]));
    if (SC.pick === "bg") bg.appendChild(pictureGrid(s.background, (path) => { s.background = path; s.dirty = true; SC.pick = ""; renderMgrCard(); }, /^art\/(scenes|rooms)\//i));
    card.appendChild(bg);

    if (s.ending === "lose") card.appendChild(el("p", { class: "bc-note", id: "scLose", text: "ending: lose (kept as written)." }));
    else card.appendChild(checkRow("scEndingWin", s.ending === "win", "Ending: win (marks the case solved)", (on) => { s.ending = on ? "win" : ""; s.dirty = true; dirtyNote(); }));

    card.appendChild(el("label", { class: "bc-label sc-beats-label", text: "Dialogue & beats" }));
    const list = el("div", { class: "sc-beats", id: "scBeats" });
    if (!s.beats.length) list.appendChild(el("p", { class: "bc-note", text: "Empty scene. Add a line, narration, choice or action." }));
    s.beats.forEach((b, i) => list.appendChild(beatEditor(s, b, i)));
    card.appendChild(list);
    const lastBeat = s.beats[s.beats.length - 1];
    const endsItself = lastBeat && (lastBeat.type === "choice" || lastBeat.type === "goto" || lastBeat.type === "end");
    card.appendChild(el("p", { class: "bc-note sc-endhint", id: "scEndHint",
      text: endsItself
        ? "A scene also ends on its own: after its last line with no choice or goto, the next click returns to the room."
        : "After the last line, the next click ends the scene and returns to the room. To end a conversation from a choice, pick “end · return to room” as its target, or add an End scene beat." }));
    const firstChar = packsOf("character")[0];
    card.appendChild(el("div", { class: "sc-add", id: "scAdd" }, [
      el("button", { type: "button", class: "btn-ghost", id: "scAddLine", text: "+ Add line", onclick: () => {
        const prev = [...s.beats].reverse().find((b) => b.type === "line" && b.speaker);
        addBeat(s, { type: "line", speaker: prev ? prev.speaker : (firstChar ? firstChar.name || firstChar.title : ""), mood: prev ? prev.mood : "idle", lines: [""] });
      } }),
      el("button", { type: "button", class: "btn-ghost", id: "scAddNarr", text: "+ Add narration", onclick: () => addBeat(s, { type: "line", speaker: "", mood: "idle", lines: [""] }) }),
      el("button", { type: "button", class: "btn-ghost", id: "scAddChoice", text: "+ Add choice", onclick: () => {
        const rooms = packsOf("room");
        addBeat(s, { type: "choice", label: "", ttype: "room", slug: rooms.some((r) => r.slug === B.slug) ? B.slug : (rooms[0] ? rooms[0].slug : "") });
      } }),
      el("button", { type: "button", class: "btn-ghost", id: "scAddAction", text: "+ Add action", onclick: () => addBeat(s, { type: "get", slug: "" }) }),
      el("button", { type: "button", class: "btn-ghost", id: "scAddGoto", text: "+ Add goto", onclick: () => addBeat(s, { type: "goto", ttype: "room", slug: B.slug || "" }) }),
      el("button", { type: "button", class: "btn-ghost", id: "scAddEnd", text: "+ End scene", title: "End scene / return to room", onclick: () => addBeat(s, { type: "end" }) }),
    ]));

    card.appendChild(el("div", { class: "bc-foot bm-foot sc-foot" }, [
      el("button", { type: "button", class: "btn-start btn-sm", id: "scSaveScene", text: "Save Scene", onclick: () => saveScene() }),
      el("span", { class: "bc-note sc-dirty", id: "scSceneDirty", text: s.dirty ? "unsaved changes" : "" }),
    ]));
    card.appendChild(scDeleteFoot("scene", s.slug, s.title));
  }

  async function saveScene() {
    const s = SC.scene;
    if (!s) return;
    const title = String(s.title || "").trim();
    if (!title) { status("The scene needs a title.", true); return; }
    const noTarget = (b) => b.ttype !== "end" && !b.slug;
    const bad = s.beats.find((b) => (b.type === "choice" && (!String(b.label || "").trim() || noTarget(b))) || (b.type === "get" && !b.slug) || (b.type === "goto" && noTarget(b)));
    if (bad) { status("A choice or action is missing its label or target.", true); return; }
    const doc = { slug: s.slug, sha: s.sha, title, background: s.background, body: serializeBeats(s.beats) };
    if (s.ending !== "lose") doc.ending = s.ending;
    await settle();
    const res = await post("/api/build/scene", doc);
    if (!res.ok) {
      status("Couldn't save the scene: " + (res.error || "?"), true);
      if (res.error === "changed on disk") { await H().reload(); scSelect("scenes", s.slug); }
      return;
    }
    await H().reload();
    scSelect("scenes", s.slug);
    status("scene saved ✓ · Play plays it now");
  }

  function renderSCCard() {
    const card = $("buildCard");
    card.innerHTML = "";
    card.hidden = false;
    card.classList.add("sc-card");
    if (SC.tab === "cast" && SC.cast && SC.cast.slug === SC.sel) renderCastCard(card);
    else if (SC.tab === "scenes" && SC.scene && SC.scene.slug === SC.sel) renderSceneCard(card);
    else card.appendChild(el("p", { class: "bc-empty", id: "scEmpty", text: SC.tab === "cast"
      ? "Pick a character to edit its name, profile and portraits."
      : "Pick a scene to edit its title, background and dialogue." }));
    // editor body scrolls on its own; Save / Delete sit below it, never over the beats
    const kids = Array.from(card.children);
    const feet = kids.filter((k) => k.classList.contains("bm-foot"));
    if (feet.length) {
      const body = el("div", { class: "sc-cardbody" });
      kids.filter((k) => !feet.includes(k)).forEach((k) => body.appendChild(k));
      card.appendChild(body);
      card.appendChild(el("div", { class: "sc-cardfoot" }, feet));
    }
  }

  window.KDBuilder = {
    enter,
    leave,
    exit,
    isOn: () => B.on,
    layout,
    state: B,
    settle,
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
  else wire();
})();
