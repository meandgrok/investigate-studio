"""INVESTIGATE Studio pass 2 browser checks: Light/Dark mode, studio sidebar layout, 4-corner zones,
and the Key -> Locked Box puzzle, built through the real UI. Runs on a throwaway temp copy of
missing-meow on a loopback server; the real decks are never touched.
python prod/kd1_sys/tests/e2e_studio_pass2.py [shots_dir]   (needs: pip playwright + chromium)
"""
from __future__ import annotations
import io, json, os, shutil, socket, subprocess, sys, tempfile, time
from pathlib import Path
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
SYS = HERE.parent
LIVE = SYS.parent / "decks" / "missing-meow"
SHOTS = Path(sys.argv[1]) if len(sys.argv) > 1 else None
MODES = ["light", "dark"]
VIEWPORTS = [(1366, 768), (1440, 900)]
SHOT_NAMES = {"light": "05-studio-light-archival.jpg", "dark": "06-studio-dark-slate.jpg"}
MIN_RATIO = 6.0
DOOR_RECT = "(110,30 246x326)"
DOOR_QUAD = [[110, 48], [352, 30], [356, 348], [118, 356]]
KEY_BOX = (20, 400, 90, 440)          # drawn on the floor by the door (clear of the desk quad)
LOCKBOX_BOX = (462, 40, 730, 240)     # drawn over the dark wall safe
LOCKED_MSG = "It's locked. Looks like it needs a small brass key."
UNLOCK_MSG = "You unlock the box and find the Secret Note!"
ROOM = """---
title: Back Office
kind: room
image: art/rooms/office.png
fit: cover
---
The back office. The desk sits at an angle; the door leans.

hotspot Door """ + DOOR_RECT + """ -> say: The red door. Somebody painted it in a hurry.
hotspot Desk (130,322 730x218) -> say: The blotter is greener than it has any right to be.
  quad: 232,330 772,322 860,540 130,540
hotspot Blinds (880,70 80x190) -> say: Blinds. Striped light.
"""

results = {"pass": 0, "fail": 0, "notes": []}
def check(cond, label):
    results["pass" if cond else "fail"] += 1
    if not cond: results["notes"].append("FAIL " + label)
    return cond

# WCAG text contrast for every visible input / select / textarea / button (value, text or placeholder)
# and every visible label-ish text, against the real backgrounds behind it (gradients give several).
AUDIT_JS = r"""() => {
  const parse = (c) => { const m = String(c).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
  const over = (top, bot) => { const a = top[3]; return [top[0]*a + bot[0]*(1-a), top[1]*a + bot[1]*(1-a), top[2]*a + bot[2]*(1-a), 1]; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4); }; return 0.2126*f(c[0]) + 0.7152*f(c[1]) + 0.0722*f(c[2]); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05); };
  const gradColors = (img) => (img.match(/rgba?\([^)]+\)/g) || []).map(parse);
  function bgs(el) {
    const chain = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) chain.push(n);
    let cands = [[255,255,255,1]];
    for (let i = chain.length - 1; i >= 0; i--) {
      const cs = getComputedStyle(chain[i]);
      const layers = [];
      if (cs.backgroundImage && cs.backgroundImage !== 'none') { const g = gradColors(cs.backgroundImage).filter(c => c[3] > 0.5); if (g.length && !/url\(/.test(cs.backgroundImage)) layers.push(g); }
      const bc = parse(cs.backgroundColor);
      const next = [];
      for (const c of cands) {
        let base = bc && bc[3] > 0 ? over(bc, c) : c;
        if (layers.length) layers[0].forEach(g => next.push(over(g, base))); else next.push(base);
      }
      cands = next.slice(0, 12);
    }
    return cands;
  }
  function opacity(el) { let o = 1; for (let n = el; n && n.nodeType === 1; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return o; }
  const seen = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width >= 2 && r.height >= 2 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.closest('[hidden]'); };
  const out = [];
  document.querySelectorAll('input, textarea, select, button').forEach((el) => {
    if (el.closest('.room-spots, .office-room, .build-layer, .bc-grid')) return;
    if (el.matches('input[type=checkbox], input[type=radio], input[type=file], input[type=hidden], .pin, .hotspot')) return;
    if (!seen(el)) return;
    const cs = getComputedStyle(el);
    let text = (el.tagName === 'SELECT' ? (el.selectedOptions[0] ? el.selectedOptions[0].textContent : '') : (el.value || el.textContent || '')).trim();
    let fg = parse(cs.color);
    let kind = 'control';
    if (!text && el.placeholder) { text = el.placeholder; fg = parse(getComputedStyle(el, '::placeholder').color) || fg; kind = 'placeholder'; }
    const own = bgs(el);
    const op = opacity(el);
    const parentBg = el.parentElement ? bgs(el.parentElement) : [[255,255,255,1]];
    fg = [fg[0], fg[1], fg[2], fg[3] * op];
    let worst = 99;
    if (text) own.forEach(b => { worst = Math.min(worst, ratio(over(fg, b), b)); });
    const bw = parseFloat(cs.borderTopWidth) || 0;
    let edge = 0;
    parentBg.forEach(pb => {
      let e = 0;
      if (bw >= 1 && cs.borderTopStyle !== 'none') { const bc = parse(cs.borderTopColor); e = Math.max(e, ratio(over([bc[0],bc[1],bc[2],bc[3]*op], pb), pb)); }
      own.forEach(b => { e = Math.max(e, ratio(b, pb)); });
      edge = edge === 0 ? e : Math.min(edge, e);
    });
    out.push({ kind, id: el.id || '', cls: String(el.className || '').slice(0, 40), tag: el.tagName, text: text.slice(0, 28), text_ratio: Math.round(worst*100)/100, edge_ratio: Math.round(edge*100)/100 });
  });
  const LABELS = 'label, .bc-label, .bc-kind, .bc-puzzle-h, .bc-puzzle-sum, .bc-note, .bc-empty, .bc-quad, .bc-shape-kind, .bc-zval, .bz-t, .bz-c, .bz-n, .bz-nm, .bz-ty, .bz-badge, .bb-tag, .bb-test-t, .bb-hint, .bb-status, .bb-roomname, .kd-case, .kd-logo, .office-status, .record-hint, .record-head h2, .new-case-label, .title-hint';
  document.querySelectorAll(LABELS).forEach((el) => {
    if (!seen(el)) return;
    const own = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
    const text = own || (el.children.length ? '' : el.textContent.trim());
    if (!text) return;
    const cs = getComputedStyle(el);
    let fg = parse(cs.color); fg = [fg[0], fg[1], fg[2], fg[3] * opacity(el)];
    let worst = 99;
    bgs(el).forEach(b => { worst = Math.min(worst, ratio(over(fg, b), b)); });
    out.push({ kind: 'label', id: el.id || '', cls: String(el.className || '').slice(0, 40), tag: el.tagName, text: text.slice(0, 28), text_ratio: Math.round(worst*100)/100, edge_ratio: 99 });
  });
  return out;
}"""

# Layout: no horizontal overflow, artboard inside the window, sidebar/stage/bars side by side with no
# overlap, and every visible control fully inside its own panel (nothing clipped).
LAYOUT_JS = r"""(building) => {
  const bad = [];
  const R = (el) => el.getBoundingClientRect();
  const vis = (el) => { const r = R(el); const cs = getComputedStyle(el); return r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none' && !el.closest('[hidden]'); };
  const W = innerWidth, H = innerHeight;
  if (document.documentElement.scrollWidth > W + 1) bad.push('page scrolls sideways ' + document.documentElement.scrollWidth + '>' + W);
  if (document.documentElement.scrollHeight > H + 1) bad.push('page scrolls down ' + document.documentElement.scrollHeight + '>' + H);
  const art = R(document.getElementById('artboard'));
  if (art.left < -1 || art.top < -1 || art.right > W + 1 || art.bottom > H + 1) bad.push('artboard outside window ' + JSON.stringify([art.left, art.top, art.right, art.bottom].map(Math.round)));
  const bar = R(document.querySelector('.kd-bar'));
  if (bar.bottom > art.top + 1) bad.push('top bar overlaps artboard');
  const stage = R(document.getElementById('playStage'));
  const band = R(document.getElementById('playBand'));
  const foot = R(document.querySelector('.play-bar'));
  const side = document.getElementById('buildSide');
  const ov = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  if (ov(stage, band)) bad.push('stage overlaps band');
  if (ov(band, foot)) bad.push('band overlaps footer');
  if (building) {
    if (!vis(side)) bad.push('sidebar not shown');
    const s = R(side);
    if (ov(s, stage) || ov(s, band) || ov(s, foot)) bad.push('sidebar overlaps stage/band/footer');
    if (Math.abs(s.top - stage.top) > 1.5 || Math.abs(s.bottom - foot.bottom) > 1.5) bad.push('sidebar not full height');
    const card = document.getElementById('buildCard');
    if (card.closest('.play-stage')) bad.push('inspector floats over the stage');
  }
  const panels = ['.kd-bar', '#buildSide', '#playBand', '.play-bar', '#buildZones'];
  document.querySelectorAll('button, input, select, textarea').forEach((el) => {
    if (!vis(el) || el.closest('.room-spots, .office-room, .build-layer, .bc-grid, .bb-rooms')) return;
    const r = R(el);
    // the inspector scrolls up/down inside the sidebar; anything else must sit fully in the window
    const scrolls = !!el.closest('#buildCard');
    if (r.left < -1 || r.right > W + 1 || (!scrolls && (r.top < -1 || r.bottom > H + 1))) { bad.push('off-window ' + (el.id || el.className)); return; }
    for (const sel of panels) {
      const p = el.closest(sel);
      if (!p) continue;
      const pr = R(p);
      if (r.left < pr.left - 1 || r.right > pr.right + 1) bad.push('clipped sideways in ' + sel + ': ' + (el.id || el.textContent.trim().slice(0, 20)));
      if (sel !== '#buildSide' && (r.top < pr.top - 1 || r.bottom > pr.bottom + 1)) bad.push('clipped up/down in ' + sel + ': ' + (el.id || el.textContent.trim().slice(0, 20)));
      break;
    }
  });
  // top bar items never sit on top of each other
  const items = [...document.querySelectorAll('.kd-bar > *')].filter(vis).filter(e => !e.classList.contains('kd-drag')).map(e => [e.id || e.className, R(e)]);
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) if (ov(items[i][1], items[j][1])) bad.push('top bar overlap ' + items[i][0] + ' / ' + items[j][0]);
  // controls inside the bottom strip rows never overlap
  document.querySelectorAll('.bb-row').forEach((row) => {
    const kids = [...row.querySelectorAll(':scope > *')].filter(vis).map(e => [e.id || e.className, R(e)]);
    for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) if (ov(kids[i][1], kids[j][1])) bad.push('strip overlap ' + kids[i][0] + ' / ' + kids[j][0]);
  });
  return bad;
}"""

def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p

def main():
    tmp = Path(tempfile.mkdtemp(prefix="kd1-e2e2-"))
    deck = tmp / "meow"
    shutil.copytree(LIVE, deck)
    pk = deck / "rooms" / "back-office.rosedoc"
    shutil.copytree(deck / "rooms" / "office.rosedoc", pk)
    for y in pk.glob("*.yaml"):
        y.write_text(y.read_text("utf-8").replace("office", "back-office"), "utf-8")
    (pk / "file.md").write_text(ROOM, "utf-8")
    store = tmp / "store"; store.mkdir()
    (store / "decks.yaml").write_text("schema: smh.kd1.decks.v1\ndecks:\n- id: meow\n  name: The Missing Meow (test copy)\n  path: " + json.dumps(str(deck)) + "\n", "utf-8")
    before = {p.relative_to(tmp).as_posix() for p in tmp.rglob("*") if p.is_file()}
    live_before = {p.relative_to(LIVE).as_posix(): p.stat().st_mtime_ns for p in LIVE.rglob("*") if p.is_file()}
    port = free_port()
    env = dict(os.environ, KD1_STORE=str(store), KD1_PORT=str(port), PYTHONDONTWRITEBYTECODE="1")
    srv = subprocess.Popen([sys.executable, str(SYS / "server.py")], cwd=str(SYS), env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f"http://127.0.0.1:{port}/"
    page_md = lambda: (pk / "file.md").read_text("utf-8")
    audits = {}
    layouts = {}
    try:
        for _ in range(50):
            try:
                socket.create_connection(("127.0.0.1", port), 0.2).close(); break
            except OSError: time.sleep(0.1)
        with sync_playwright() as pw:
            br = pw.chromium.launch()
            def new_ctx(vp):
                return br.new_context(viewport={"width": vp[0], "height": vp[1]})
            def open_page(ctx, query=""):
                pg = ctx.new_page()
                errs = []
                pg.on("console", lambda m: errs.append("console: " + m.text) if m.type == "error" and "ERR_CONNECTION_REFUSED" not in m.text else None)
                pg.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
                pg.on("requestfailed", lambda r: errs.append("requestfailed: " + r.url) if ":43170/" not in r.url else results.setdefault("launcher_offline", set()).add(r.url))
                pg.on("response", lambda r: errs.append(f"http {r.status}: {r.url}") if r.status >= 400 else None)
                pg.goto(base + query)
                pg.wait_for_selector("#deckList button")
                return pg, errs
            def into_build(pg, room="back-office"):
                pg.click("#deckList button")
                pg.wait_for_selector("#btnStart", state="visible")
                pg.click("#btnStart")
                pg.wait_for_timeout(250)
                pg.evaluate("r => { KD1Host.playAt(r, true); return KDBuilder.enter(r); }", room)
                pg.wait_for_selector("#buildLayer .bspot")
                pg.wait_for_timeout(150)
            def stage_xy(pg, x, y):
                r = pg.eval_on_selector("#buildLayer", "e => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width]; }")
                s = r[2] / 960
                return r[0] + x * s, r[1] + y * s
            def drag(pg, a, b):
                pg.mouse.move(*a); pg.mouse.down(); pg.mouse.move(*b, steps=10); pg.mouse.up()
            def wait_saved(pg):
                pg.wait_for_function("() => /saved|undone|back to a rectangle/.test(document.getElementById('bStatus').textContent)", timeout=6000)
                pg.wait_for_timeout(250)
            def settle(pg):
                pg.evaluate("() => KDBuilder.settle()"); pg.wait_for_timeout(150)
            def spot(pg, name):
                return pg.evaluate("n => { const s = KDBuilder.state.spots.find(s => s.name === n); return s ? JSON.parse(JSON.stringify(s)) : null; }", name)
            def theme(pg):
                return pg.evaluate("() => document.documentElement.getAttribute('data-kd-theme')")

            # ---- A. Light / Dark toggle: default, click, persistence, ?theme= ----
            ctx = new_ctx((1366, 768))
            pg, errs = open_page(ctx)
            check(theme(pg) == "light", "defaults to Light mode")
            check(pg.locator("#kdMode button").count() == 2 and pg.locator("#kdTheme").count() == 0, "a 2-button Light/Dark toggle replaced the 4-theme dropdown")
            check(pg.get_attribute("#kdMode_light", "aria-pressed") == "true" and pg.get_attribute("#kdMode_dark", "aria-pressed") == "false", "Light shows pressed")
            pg.click("#kdMode_dark")
            check(theme(pg) == "dark" and pg.get_attribute("#kdMode_dark", "aria-pressed") == "true", "click Dark switches to Dark")
            check(pg.evaluate("() => localStorage.getItem('smh.kd1.ui-theme')") == "dark", "Dark saved in localStorage")
            bg_dark = pg.evaluate("() => getComputedStyle(document.querySelector('.kd-bar')).backgroundColor")
            pg.reload(); pg.wait_for_selector("#deckList button")
            check(theme(pg) == "dark", "Dark survives a reload")
            pg.click("#kdMode_light")
            bg_light = pg.evaluate("() => getComputedStyle(document.querySelector('.kd-bar')).backgroundImage + getComputedStyle(document.querySelector('.kd-bar')).backgroundColor")
            check(theme(pg) == "light" and bg_dark != bg_light, f"click Light switches back ({bg_dark} vs {bg_light[:40]})")
            pg.reload(); pg.wait_for_selector("#deckList button")
            check(theme(pg) == "light", "Light survives a reload")
            pg.goto(base + "?theme=dark"); pg.wait_for_selector("#deckList button")
            check(theme(pg) == "dark", "?theme=dark")
            pg.goto(base + "?theme=light"); pg.wait_for_selector("#deckList button")
            check(theme(pg) == "light", "?theme=light")
            pg.evaluate("() => localStorage.setItem('smh.kd1.ui-theme', 'noir-ink')"); pg.goto(base); pg.wait_for_selector("#deckList button")
            check(theme(pg) == "dark", "an old 'noir-ink' pick lands on Dark")
            pg.evaluate("() => localStorage.setItem('smh.kd1.ui-theme', 'bogus')"); pg.goto(base); pg.wait_for_selector("#deckList button")
            check(theme(pg) == "light", "unknown pick falls back to Light")
            check(not errs, "no errors in theme flow: " + "; ".join(errs[:4]))
            ctx.close()

            # ---- B. 4-corner zones: corner drags, save, interior move, polygon hit, reset, undo, reload ----
            ctx = new_ctx((1440, 900))
            pg, errs = open_page(ctx, "?theme=light")
            into_build(pg)
            check(pg.is_visible("#buildSide") and pg.locator("#bZoneList .bz-row").count() == 3, "studio sidebar lists the room's 3 zones")
            check(pg.locator("#bEmpty").count() == 1, "inspector shows its empty state before a pick")
            pg.mouse.click(*stage_xy(pg, 233, 190))
            pg.wait_for_selector(".bspot.is-sel .bq-tl")
            check(pg.locator(".bspot.is-sel .bq").count() == 4 and pg.locator(".bspot.is-sel .be").count() == 4, "4 corner handles + 4 edge grips")
            check(pg.locator("#bZone_0.is-sel").count() == 1, "clicking the door on the room selects its row in the Zones list")
            for k, c in enumerate(["tl", "tr", "br", "bl"]):
                h = pg.locator(f".bspot.is-sel .bq-{c}").bounding_box()
                drag(pg, (h["x"] + h["width"]/2, h["y"] + h["height"]/2), stage_xy(pg, *DOOR_QUAD[k]))
                wait_saved(pg)
            q = spot(pg, "Door")["quad"]
            near = lambda a, b: a and all(abs(a[k][i] - b[k][i]) <= 3 for k in range(4) for i in range(2))
            check(near(q, DOOR_QUAD), f"door quad after corner drags {q}")
            xs = [p[0] for p in q]; ys = [p[1] for p in q]
            head = f"hotspot Door ({min(xs)},{min(ys)} {max(xs)-min(xs)}x{max(ys)-min(ys)}) -> say: The red door. Somebody painted it in a hurry.\n  quad: " + " ".join(f"{x},{y}" for x, y in q) + "\n"
            check(head in page_md(), "door quad + synced bounds saved in file.md")
            check("  quad: 232,330 772,322 860,540 130,540" in page_md() and "hotspot Blinds (880,70 80x190)" in page_md(), "other zones untouched")
            check("4-corner" in pg.inner_text("#bZone_0"), "Zones list badges the door as 4-corner")
            drag(pg, stage_xy(pg, 233, 200), stage_xy(pg, 263, 210)); wait_saved(pg)
            check(spot(pg, "Door")["quad"] == [[x + 30, y + 10] for x, y in q], "interior drag moves all 4 corners")
            drag(pg, stage_xy(pg, 263, 210), stage_xy(pg, 233, 200)); wait_saved(pg)
            pg.keyboard.press("ArrowRight"); pg.wait_for_timeout(700); settle(pg)
            check(spot(pg, "Door")["quad"] == [[x + 1, y] for x, y in q], "arrow key nudges the quad 1px")
            pg.keyboard.press("ArrowLeft"); pg.wait_for_timeout(700); settle(pg)
            pg.mouse.click(*stage_xy(pg, 120, 34))
            check(pg.evaluate("() => KDBuilder.state.sel") == -1, "editor: bbox corner outside the quad does not select the door")
            pg.click("#bZone_1"); pg.wait_for_selector("#bResetRect")
            check(pg.evaluate("() => KDBuilder.state.spots[KDBuilder.state.sel].name") == "Desk", "Zones list row selects the desk")
            pg.click("#bResetRect"); wait_saved(pg)
            check("quad: 232,330" not in page_md() and "hotspot Desk (130,322 730x218)" in page_md(), "Reset to rectangle saved")
            pg.click("#bUndo"); wait_saved(pg)
            check("  quad: 232,330 772,322 860,540 130,540" in page_md(), "Undo brings the desk quad back")
            pg.reload(); pg.wait_for_selector("#deckList button"); into_build(pg)
            pts = pg.evaluate("() => { const i = KDBuilder.state.spots.findIndex(s => s.name === 'Door'); return document.querySelector('.bspot[data-i=\"' + i + '\"] .bquad-poly').getAttribute('points'); }")
            check(pts == " ".join(f"{x-min(xs)},{y-min(ys)}" for x, y in q), f"reloaded outline is the same polygon {pts}")
            pg.click("#btnTestRun")
            pg.wait_for_selector("#roomSpots .room-spot.is-quad")
            check(not pg.is_visible("#buildSide") and not pg.is_visible("#btnTestRun"), "top-bar Test Run leaves Build into a fresh play")
            def sxy(x, y):
                r = pg.eval_on_selector("#roomSpots", "e => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width]; }")
                s = r[2] / 960; return r[0] + x * s, r[1] + y * s
            ix, iy = sxy(233, 190); ox, oy = sxy(120, 34)
            label_at = lambda x, y: pg.evaluate(f"() => {{ const e = document.elementFromPoint({x}, {y}); return e && e.closest('.room-spot') ? e.closest('.room-spot').getAttribute('aria-label') : ''; }}")
            check(label_at(ix, iy) == "Door" and label_at(ox, oy) != "Door", "play hit area is the quad, not its bounding box")
            pg.mouse.click(ox, oy); pg.wait_for_timeout(250)
            check("red door" not in (pg.evaluate("() => document.getElementById('textDock').hidden ? '' : document.getElementById('textBody').textContent")), "play: click outside the quad does nothing")
            pg.mouse.click(ix, iy); pg.wait_for_timeout(250)
            check("red door" in pg.inner_text("#textBody"), "play: click inside the quad triggers the door")
            check(not errs, "no errors in quad flow: " + "; ".join(errs[:4]))
            ctx.close()

            # ---- C. Key -> Locked Box puzzle, built in the Zone Inspector, saved, reloaded, played ----
            ctx = new_ctx((1366, 768))
            pg, errs = open_page(ctx, "?theme=light")
            into_build(pg)
            n0 = pg.locator("#bZoneList .bz-row").count()
            drag(pg, stage_xy(pg, KEY_BOX[0], KEY_BOX[1]), stage_xy(pg, KEY_BOX[2], KEY_BOX[3])); wait_saved(pg)
            check(pg.locator("#bZoneList .bz-row").count() == n0 + 1, "drawn zone appears in the Zones list")
            pg.fill("#bName", "Brass Key"); pg.press("#bName", "Tab"); wait_saved(pg)
            pg.select_option("#bAction", "take")
            pg.select_option("#bItem", "__new")
            pg.fill("#bNewName", "Brass Key"); pg.click("#bNewMake")
            pg.wait_for_function("() => document.getElementById('bItem') && document.getElementById('bItem').value === 'brass-key'", timeout=8000); wait_saved(pg)
            check("hotspot Brass Key (" in page_md() and "-> take brass-key" in page_md(), "key zone saved as a take")
            check((deck / "evidence" / "brass-key.rosedoc" / "file.md").exists() or any(deck.rglob("brass-key.rosedoc")), "Brass Key item card created")
            drag(pg, stage_xy(pg, LOCKBOX_BOX[0], LOCKBOX_BOX[1]), stage_xy(pg, LOCKBOX_BOX[2], LOCKBOX_BOX[3])); wait_saved(pg)
            pg.fill("#bName", "Locked Box"); pg.press("#bName", "Tab"); wait_saved(pg)
            check(pg.is_visible("#bPuzzle") and "lock & item puzzle" in pg.inner_text("#bPuzzle").lower(), "Lock & Item Puzzle section is in the inspector")
            check(not pg.is_checked("#bLock") and pg.locator("#bNeeds").count() == 0, "lock starts off with its fields folded away")
            pg.check("#bLock")
            pg.wait_for_selector("#bNeeds")
            opts = pg.eval_on_selector("#bNeeds", "s => [...s.options].map(o => o.value)")
            check("brass-key" in opts and "__new" in opts and "damp-card" in opts, f"Required item lists every item plus ＋ New item ({opts})")
            ua = pg.eval_on_selector("#bUnlockAct", "s => [...s.options].map(o => o.textContent)")
            check(ua[:3] == ["Give / reveal an item", "Open / go to a room", "Show discovery note / mark solved"], f"unlock actions in plain words {ua}")
            check(pg.eval_on_selector("#bUnlockAct", "s => s.value") == "give", "unlock action starts on Give / reveal an item")
            check(pg.is_visible("#bConsume") and pg.is_visible("#bUnlocked") and pg.is_visible("#bLocked"), "locked message, unlock message and consume are all there")
            pg.select_option("#bNeeds", "brass-key"); wait_saved(pg)
            pg.fill("#bLocked", LOCKED_MSG); pg.press("#bLocked", "Tab"); wait_saved(pg)
            pg.select_option("#bItem", "__new")
            pg.fill("#bNewName", "Secret Note"); pg.click("#bNewMake")
            pg.wait_for_function("() => document.getElementById('bItem') && document.getElementById('bItem').value === 'secret-note'", timeout=8000); wait_saved(pg)
            pg.fill("#bUnlocked", UNLOCK_MSG); pg.press("#bUnlocked", "Tab"); wait_saved(pg)
            settle(pg)
            md = page_md()
            want = ("-> get secret-note\n  needs: brass-key\n  locked: " + LOCKED_MSG + "\n  unlocked: " + UNLOCK_MSG + "\n")
            check("hotspot Locked Box (" in md and want in md, "locked box puzzle saved as Markdown lines in file.md")
            check("consume:" not in md, "consume stays off unless ticked")
            sumtxt = pg.inner_text("#bPuzzleSum")
            check("Brass Key" in sumtxt and "gives Secret Note" in sumtxt, f"plain-words summary ({sumtxt[:90]})")
            check("🔒 Brass Key" in pg.inner_text("#bZoneList"), "Zones list shows the lock badge")
            # consume on/off round-trips too
            pg.check("#bConsume"); wait_saved(pg)
            check("  consume: yes\n" in page_md(), "consume: yes written when ticked")
            pg.uncheck("#bConsume"); wait_saved(pg)
            check("consume:" not in page_md(), "consume line removed when unticked")
            # reload: everything comes back in the UI
            pg.reload(); pg.wait_for_selector("#deckList button"); into_build(pg)
            i_box = pg.evaluate("() => KDBuilder.state.spots.findIndex(s => s.name === 'Locked Box')")
            pg.click(f"#bZone_{i_box}"); pg.wait_for_selector("#bNeeds")
            check(pg.is_checked("#bLock") and pg.eval_on_selector("#bNeeds", "s => s.value") == "brass-key", "after reload: locked until holding Brass Key")
            check(pg.input_value("#bLocked") == LOCKED_MSG and pg.input_value("#bUnlocked") == UNLOCK_MSG, "after reload: both messages")
            check(pg.eval_on_selector("#bItem", "s => s.value") == "secret-note" and pg.eval_on_selector("#bUnlockAct", "s => s.value") == "give", "after reload: gives Secret Note")
            # play it: box before key, key, box with key, box again
            pg.click("#bPlayHere")
            pg.wait_for_selector("#roomSpots .room-spot")
            def sxy2(x, y):
                r = pg.eval_on_selector("#roomSpots", "e => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width]; }")
                s = r[2] / 960; return r[0] + x * s, r[1] + y * s
            def click_spot(name, x, y):
                pg.mouse.click(*sxy2(x, y)); pg.wait_for_timeout(300)
                return pg.evaluate("() => document.getElementById('textDock').hidden ? '' : document.getElementById('textBody').textContent")
            def dismiss():
                if pg.is_visible("#textBox"): pg.click("#textBox"); pg.wait_for_timeout(150)
            def record_items():
                pg.click("#btnRecord"); pg.wait_for_timeout(200)
                t = pg.inner_text("#recordList"); pg.click("#recordClose"); pg.wait_for_timeout(150)
                return t
            bx, by = (LOCKBOX_BOX[0] + LOCKBOX_BOX[2]) / 2, (LOCKBOX_BOX[1] + LOCKBOX_BOX[3]) / 2
            kx, ky = (KEY_BOX[0] + KEY_BOX[2]) / 2, (KEY_BOX[1] + KEY_BOX[3]) / 2
            t1 = click_spot("Locked Box", bx, by)
            check(LOCKED_MSG in t1, f"box before key shows the locked message ({t1[:60]!r})")
            dismiss()
            check("Secret Note" not in record_items(), "Secret Note NOT granted before the key")
            t2 = click_spot("Brass Key", kx, ky)
            check("Brass Key" in t2, f"clicking the key picks it up ({t2[:60]!r})")
            dismiss()
            rec = record_items()
            check("Brass Key" in rec and "Secret Note" not in rec, "Brass Key in the Court Record")
            check(pg.locator('#roomSpots .room-spot[aria-label="Brass Key"]').count() == 0, "taken key leaves the room")
            t3 = click_spot("Locked Box", bx, by)
            check(UNLOCK_MSG in t3, f"box while holding the key shows the unlock message ({t3[:60]!r})")
            dismiss()
            check("Secret Note" in record_items(), "Secret Note IS granted")
            t4 = click_spot("Locked Box", bx, by)
            check(LOCKED_MSG not in t4, "stays unlocked on later clicks")
            dismiss()
            check(not errs, "no errors in puzzle flow: " + "; ".join(errs[:4]))
            ctx.close()

            # ---- D. every mode x laptop size: contrast audit, layout, errors, images, screenshots ----
            for mode in MODES:
                for vp in VIEWPORTS:
                    ctx = new_ctx(vp)
                    pg, errs = open_page(ctx, "?theme=" + mode)
                    key = f"{mode}@{vp[0]}x{vp[1]}"
                    rows = []
                    pg.click("#btnNewCase"); pg.wait_for_timeout(150)
                    rows += pg.evaluate(AUDIT_JS)
                    pg.click("#btnNewCaseCancel")
                    into_build(pg)
                    lay = pg.evaluate(LAYOUT_JS, True)
                    rows += pg.evaluate(AUDIT_JS)                       # empty inspector
                    i_box = pg.evaluate("() => KDBuilder.state.spots.findIndex(s => s.name === 'Locked Box')")
                    pg.click(f"#bZone_{i_box}"); pg.wait_for_selector("#bNeeds")
                    pg.wait_for_timeout(200)
                    lay += pg.evaluate(LAYOUT_JS, True)
                    rows += pg.evaluate(AUDIT_JS)                       # locked box: full puzzle section
                    if vp == (1366, 768) and SHOTS:
                        SHOTS.mkdir(parents=True, exist_ok=True)
                        pg.mouse.move(5, 5); pg.wait_for_timeout(200)
                        raw = SHOTS / ("_raw-" + mode + ".png")
                        pg.screenshot(path=str(raw))
                        results.setdefault("raw_shots", []).append(str(raw))
                    pg.select_option("#bUnlockAct", "room"); pg.wait_for_selector("#bRoom")
                    rows += pg.evaluate(AUDIT_JS)                       # room picker variant
                    pg.click("#bUndo"); pg.wait_for_timeout(400); settle(pg)
                    pg.click("#bZone_1"); pg.wait_for_selector("#bResetRect")
                    rows += pg.evaluate(AUDIT_JS)                       # skewed desk: shape rows
                    pg.click("#bBgBtn"); pg.wait_for_timeout(200)
                    rows += pg.evaluate(AUDIT_JS)                       # background panel
                    lay += pg.evaluate(LAYOUT_JS, True)
                    pg.click("#bBgBtn"); pg.wait_for_timeout(100)
                    pg.click("#bAddRoom"); pg.wait_for_selector("#bNewName")
                    rows += pg.evaluate(AUDIT_JS)                       # new room form in the strip
                    lay += pg.evaluate(LAYOUT_JS, True)
                    pg.click("#bAddRoom")
                    pg.evaluate("() => KDBuilder.exit(true)"); pg.wait_for_timeout(300)
                    lay += pg.evaluate(LAYOUT_JS, False)
                    check(pg.evaluate("() => document.getElementById('artboard').getBoundingClientRect().width") > 0 and not pg.is_visible("#buildSide"), f"{key} play mode hides the sidebar")
                    pg.click("#btnRecord"); pg.wait_for_timeout(200)
                    rows += pg.evaluate(AUDIT_JS)
                    check(theme(pg) == mode, f"{key} mode applied")
                    broken = pg.evaluate("() => [...document.images].filter(i => i.getBoundingClientRect().width > 0 && (!i.complete || !i.naturalWidth)).map(i => i.src)")
                    bad_text = [r for r in rows if r["text"] and r["text_ratio"] < MIN_RATIO]
                    bad_edge = [r for r in rows if r["kind"] != "label" and r["edge_ratio"] < 3]
                    texts = [r["text_ratio"] for r in rows if r["text"]]
                    audits[key] = {"checked": len(rows), "controls": sum(1 for r in rows if r["kind"] != "label"), "labels": sum(1 for r in rows if r["kind"] == "label"),
                                   "placeholders": sum(1 for r in rows if r["kind"] == "placeholder"), "min_text": min(texts or [99]),
                                   "min_edge": min([r["edge_ratio"] for r in rows if r["kind"] != "label"] or [99]), "fails": len(bad_text) + len(bad_edge),
                                   "bad_text": bad_text[:6], "bad_edge": bad_edge[:4]}
                    layouts[key] = sorted(set(lay))[:8]
                    check(not bad_text, f"{key} text contrast >= {MIN_RATIO}:1 on every control, placeholder and label")
                    check(not bad_edge, f"{key} control edges >= 3:1")
                    check(not lay, f"{key} layout integrity: " + "; ".join(sorted(set(lay))[:5]))
                    check(not broken, f"{key} broken images {broken[:3]}")
                    check(not errs, f"{key} console/page errors: " + "; ".join(errs[:4]))
                    ctx.close()
            br.close()
        after = {p.relative_to(tmp).as_posix() for p in tmp.rglob("*") if p.is_file()}
        new_json = [a for a in after - before if a.lower().endswith(".json")]
        check(not new_json, f"no .json written ({new_json})")
        live_after = {p.relative_to(LIVE).as_posix(): p.stat().st_mtime_ns for p in LIVE.rglob("*") if p.is_file()}
        check(live_after == live_before, "the real missing-meow deck was never touched")
    finally:
        srv.terminate()
        try: srv.wait(5)
        except Exception: srv.kill()
        shutil.rmtree(tmp, ignore_errors=True)
    # screenshots: compressed JPGs, each under 300 KB (raw PNGs removed)
    shots = {}
    for raw in results.get("raw_shots", []):
        from PIL import Image
        raw = Path(raw)
        mode = raw.stem.replace("_raw-", "")
        out = raw.parent / SHOT_NAMES[mode]
        im = Image.open(raw).convert("RGB")
        for q in range(88, 40, -4):
            im.save(out, "JPEG", quality=q, optimize=True, progressive=True)
            if out.stat().st_size < 300 * 1024: break
        raw.unlink()
        shots[str(out)] = {"bytes": out.stat().st_size, "size": im.size, "quality": q}
    results["shots"] = shots
    check(all(v["bytes"] < 300 * 1024 for v in shots.values()) and sum(v["bytes"] for v in shots.values()) < 600 * 1024, f"screenshots under 300 KB each / 600 KB total {shots}")
    for k, a in audits.items():
        print(f"AUDIT {k}: {a['checked']} checked ({a['controls']} controls incl. {a['placeholders']} placeholders, {a['labels']} labels) min text {a['min_text']}:1 min edge {a['min_edge']}:1 fails {a['fails']}")
    print(json.dumps({"pass": results["pass"], "fail": results["fail"], "notes": results["notes"], "audits": {k: {"bad_text": a["bad_text"], "bad_edge": a["bad_edge"]} for k, a in audits.items() if a["fails"]}, "layout": layouts,
                      "shots": results.get("shots", {})}, indent=1, default=str))
    return 1 if results["fail"] else 0

if __name__ == "__main__":
    sys.exit(main())
