/* clueSTUDIO · Rosewood OS HIG posh pass: studio chrome behaviour.
   - title bar reads "clueSTUDIO" (· open case), hidden when seated in a Rosewood OS window
   - zone inspector rail collapses to a crisp slim rail; the toggle stays anchored where it was clicked
   - browser title tooltips become custom Rosewood tooltips (data-tip)
   - studio status messages are forwarded to the Rosewood OS toast bus when hosted
   The game itself is not changed. */
(() => {
  "use strict";
  const root = document.documentElement;
  const $ = (id) => document.getElementById(id);
  const APP = "clueSTUDIO";

  try { if (window.self !== window.top) root.setAttribute("data-rw-framed", "true"); } catch (e) { root.setAttribute("data-rw-framed", "true"); }
  function hosted() {
    return root.getAttribute("data-rosewood-hosted") === "true" || root.getAttribute("data-rw-framed") === "true";
  }

  /* ---------- skin tokens for the studio chrome ---------- */
  const TOKENS = ["--dex-role-bar", "--dex-role-bar-ink", "--dex-role-bar-edge", "--dex-role-win-beam", "--dex-role-panel",
    "--dex-role-app", "--dex-role-field", "--dex-role-field-edge", "--dex-role-edge-soft", "--dex-role-btn", "--dex-role-btn-ink",
    "--dex-role-btn-edge", "--dex-role-btn-hover", "--dex-role-select", "--dex-role-select-ink", "--dex-role-menu",
    "--dex-role-menu-ink", "--dex-role-menu-edge", "--dex-role-menu-hover", "--dex-role-cta-bg", "--dex-role-cta-bg-hover",
    "--dex-role-cta-border", "--dex-role-cta-ink", "--dex-role-cta-inset", "--dex-role-toast", "--dex-role-toast-ink",
    "--dex-role-toast-edge", "--dex-role-toast-shadow", "--dex-role-tip", "--dex-role-tip-ink", "--dex-role-tip-edge"];
  let tokenFor = "";
  function loadTokens() {
    const skin = root.getAttribute("data-kd-skin") || "";
    if (!skin || skin === tokenFor) return;
    tokenFor = skin;
    const base = new URL("/skins/", location.origin).href;
    const launcher = "http://127.0.0.1:43170/skins/";
    /* standalone: the launcher serves the skins, so ask it first and avoid a 404 on this ROM's own origin */
    const seated = /^\/rom\//.test(location.pathname);
    const order = seated || location.port === "43170" ? [base, launcher] : [launcher, base];
    const tryUrl = (i) => (i >= order.length ? Promise.resolve("") : fetch(order[i] + encodeURIComponent(skin) + "/tokens.css", { cache: "no-store" }).then((r) => (r.ok ? r.text() : Promise.reject())).catch(() => tryUrl(i + 1)));
    tryUrl(0).then((css) => {
      if (!css || tokenFor !== skin) return;
      const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
      const found = {};
      const re = /(--dex-[a-z0-9-]+)\s*:\s*([^;{}]+);/gi;
      let m;
      while ((m = re.exec(text))) { if (TOKENS.includes(m[1]) && !/[<>]/.test(m[2])) found[m[1]] = m[2].trim(); }
      let tag = $("rw-skin-tokens");
      if (!tag) { tag = document.createElement("style"); tag.id = "rw-skin-tokens"; document.head.appendChild(tag); }
      const lines = Object.keys(found).map((k) => k + ": " + found[k] + ";");
      tag.textContent = lines.length ? ":root {\n  " + lines.join("\n  ") + "\n}\n" : "";
    });
  }

  /* ---------- title bar ---------- */
  function caseName() {
    const play = $("screenPlay"), title = $("screenTitle");
    const open = (play && !play.hidden && play.classList.contains("is-on")) || (title && !title.hidden && title.classList.contains("is-on"));
    if (!open) return "";
    const c = $("kdCase");
    let t = c ? (c.textContent || "").trim() : "";
    if (!t) { const h = document.querySelector("#screenTitle .title-h, #screenTitle h1"); t = h ? (h.textContent || "").trim() : ""; }
    t = t.replace(/\s*·.*$/, "").trim();
    return t;
  }
  function dressBar() {
    const bar = document.querySelector(".kd-bar");
    if (!bar) return;
    bar.classList.add("rw-win-bar");
    bar.setAttribute("data-rw-standalone-header", "");
    const logo = bar.querySelector(".kd-logo");
    if (logo && !logo.querySelector(".rw-win-title")) {
      logo.innerHTML = "";
      const mk = (mode) => { const i = document.createElement("img"); i.className = "rw-cart-img rw-cart-" + mode; i.src = "/assets/icons/" + mode + "/clueSTUDIO_64.png"; i.alt = ""; i.setAttribute("aria-hidden", "true"); return i; };
      logo.appendChild(mk("dark"));
      logo.appendChild(mk("light"));
      const t = document.createElement("span");
      t.className = "rw-win-title";
      t.id = "rwWinTitle";
      logo.appendChild(t);
      logo.removeAttribute("title");
    }
    const t = $("rwWinTitle");
    if (t) {
      const name = caseName();
      const html = APP + (name ? ' <span class="rw-win-doc">· ' + name.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c])) + "</span>" : "");
      if (t.innerHTML !== html) t.innerHTML = html;
    }
    document.title = APP;
  }

  /* ---------- hosted: the window bar is hidden, so Play Test moves into the build strip ---------- */
  function placePlayTest() {
    const pt = $("kdPlayTest"), bar = document.querySelector(".kd-bar"), sub = $("buildSub");
    if (!pt || !bar || !sub) return;
    if (hosted()) {
      if (pt.parentElement !== sub) { sub.appendChild(pt); pt.classList.add("rw-pt-inline"); }
    } else if (pt.parentElement !== bar) {
      const win = bar.querySelector(".kd-win");
      bar.insertBefore(pt, win || null);
      pt.classList.remove("rw-pt-inline");
    }
  }

  /* ---------- zone inspector rail ---------- */
  const RAIL_KEY = "clueSTUDIO.inspectorShut";
  let shut = false;
  try { shut = localStorage.getItem(RAIL_KEY) === "1"; } catch (e) { /* private mode */ }
  const ICON_SHUT = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M14.5 4.5v15"/><path d="m8.5 9.5 2.5 2.5-2.5 2.5"/></svg>';
  const ICON_OPEN = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M14.5 4.5v15"/><path d="m10.5 9.5-2.5 2.5 2.5 2.5"/></svg>';
  function zoneCount() { return document.querySelectorAll("#buildZones .bz-row").length; }
  function applyRail() {
    const scr = $("screenPlay"), side = $("buildSide");
    if (!scr || !side) return;
    scr.classList.toggle("rw-rail-shut", shut);
    const btn = $("rwRailToggle");
    if (btn && btn.getAttribute("data-rw-shut") !== (shut ? "1" : "0")) {
      btn.setAttribute("data-rw-shut", shut ? "1" : "0");
      btn.innerHTML = shut ? ICON_OPEN : ICON_SHUT;
      btn.setAttribute("aria-expanded", shut ? "false" : "true");
      const label = shut ? "Show the zone inspector" : "Hide the zone inspector";
      btn.setAttribute("aria-label", label);
      btn.setAttribute("data-tip", label);
    }
    const strip = side.querySelector(".rw-rail-strip");
    if (strip) {
      const n = zoneCount();
      const c = strip.querySelector(".rw-rail-count");
      if (c && c.textContent !== String(n)) c.textContent = String(n);
    }
    if (scr.getAttribute("data-rw-shut") !== (shut ? "1" : "0")) {
      scr.setAttribute("data-rw-shut", shut ? "1" : "0");
      try { window.dispatchEvent(new Event("resize")); } catch (e) { /* ignore */ }
    }
  }
  function buildRail() {
    const side = $("buildSide");
    if (!side || $("rwRailToggle")) return;
    const head = document.createElement("div");
    head.className = "rw-rail-head";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "rw-ghost-btn rw-rail-toggle";
    btn.id = "rwRailToggle";
    btn.addEventListener("click", () => {
      shut = !shut;
      try { localStorage.setItem(RAIL_KEY, shut ? "1" : "0"); } catch (e) { /* ignore */ }
      applyRail();
    });
    head.appendChild(btn);
    const strip = document.createElement("div");
    strip.className = "rw-rail-strip";
    strip.setAttribute("aria-hidden", "true");
    strip.innerHTML = '<span class="rw-rail-count">0</span><span class="rw-rail-word">Zone inspector</span>';
    strip.addEventListener("click", () => { if (shut) btn.click(); });
    side.insertBefore(head, side.firstChild);
    side.insertBefore(strip, head.nextSibling);
    applyRail();
  }

  /* ---------- custom tooltips instead of browser title tooltips ---------- */
  let tip = null, tipFor = null, tipTimer = 0, suppress = false;
  function liftTitles(scope) {
    const list = [];
    if (scope.nodeType === 1 && scope.hasAttribute("title")) list.push(scope);
    if (scope.querySelectorAll) scope.querySelectorAll("[title]").forEach((e) => list.push(e));
    list.forEach((e) => {
      if (e.tagName === "TITLE") return;
      const t = e.getAttribute("title");
      e.removeAttribute("title");
      if (t && t.trim()) { e.setAttribute("data-tip", t.trim()); if (!e.getAttribute("aria-label") && !(e.textContent || "").trim()) e.setAttribute("aria-label", t.trim()); }
    });
  }
  function showTip(el) {
    const text = el.getAttribute("data-tip");
    if (!text) return;
    if (!tip) { tip = document.createElement("div"); tip.className = "rw-tooltip"; tip.id = "rwTip"; tip.setAttribute("role", "tooltip"); tip.hidden = true; document.body.appendChild(tip); }
    tip.textContent = text;
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = r.left + r.width / 2 - tw / 2;
    let y = r.bottom + 8;
    if (y + th > window.innerHeight - 6) y = r.top - th - 8;
    x = Math.max(6, Math.min(x, window.innerWidth - tw - 6));
    tip.style.left = Math.round(x) + "px";
    tip.style.top = Math.round(Math.max(6, y)) + "px";
    tipFor = el;
  }
  function hideTip() { if (tip) tip.hidden = true; tipFor = null; clearTimeout(tipTimer); }
  document.addEventListener("pointerover", (e) => {
    const el = e.target && e.target.closest ? e.target.closest("[data-tip]") : null;
    if (!el || el === tipFor || suppress) return;
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => showTip(el), 350);
  });
  document.addEventListener("pointerout", (e) => {
    const el = e.target && e.target.closest ? e.target.closest("[data-tip]") : null;
    if (el && !(e.relatedTarget && el.contains(e.relatedTarget))) { hideTip(); suppress = false; }
  });
  document.addEventListener("pointerdown", hideTip, true);
  document.addEventListener("click", () => { hideTip(); suppress = true; }, true);
  window.addEventListener("blur", hideTip);
  document.addEventListener("focusin", (e) => { const el = e.target.closest && e.target.closest("[data-tip]"); if (el && e.target.matches(":focus-visible")) showTip(el); });
  document.addEventListener("focusout", hideTip);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideTip(); });

  /* ---------- toasts: forward studio status to the Rosewood OS toast bus ---------- */
  let toastEl = null, toastTimer = 0, lastSent = "";
  function hostToast(message, kind) {
    if (!message) return;
    if (window.RosewoodToast && typeof window.RosewoodToast.show === "function" && window.RosewoodToast.hosted) {
      try { window.RosewoodToast.show(String(message), { kind: kind || "info" }); return; } catch (e) { /* fall through */ }
    }
    try { window.parent.postMessage({ type: "rosewood:toast", message: String(message), text: String(message), kind: kind || "info", rom: "smh.kd1", source: APP }, "*"); } catch (e) { /* optional */ }
    try { window.parent.postMessage({ desk: "cc.srf", t: "toast", message: String(message), kind: kind || "info" }, "*"); } catch (e) { /* optional */ }
  }
  function localToast(message, bad) {
    if (!toastEl) { toastEl = document.createElement("div"); toastEl.className = "rw-toast"; toastEl.setAttribute("role", "status"); toastEl.hidden = true; document.body.appendChild(toastEl); }
    toastEl.textContent = message;
    toastEl.classList.toggle("is-bad", !!bad);
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, bad ? 5200 : 3600);
  }
  const QUIET = /^(editing…|saving…|)$/;
  function onStatus(el) {
    const msg = (el.textContent || "").trim();
    if (!msg || QUIET.test(msg) || msg === lastSent) return;
    lastSent = msg;
    const bad = el.classList.contains("is-bad");
    if (hosted()) hostToast(msg, bad ? "error" : "info");
  }

  /* ---------- boot ---------- */
  function refresh() { dressBar(); placePlayTest(); buildRail(); loadTokens(); }
  function start() {
    refresh();
    liftTitles(document.documentElement);
    let scheduled = false;
    const mo = new MutationObserver((muts) => {
      let dirty = false;
      muts.forEach((m) => {
        if (m.type === "attributes" && m.attributeName === "title") liftTitles(m.target);
        m.addedNodes && m.addedNodes.forEach((n) => { if (n.nodeType === 1) liftTitles(n); });
        dirty = true;
      });
      if (dirty && !scheduled) {
        scheduled = true;
        setTimeout(() => {
          scheduled = false;
          mo.disconnect();
          try { dressBar(); placePlayTest(); buildRail(); } finally {
            mo.observe(document.documentElement, OBS);
          }
          applyRailSoon();
        }, 30);
      }
    });
    const OBS = { subtree: true, childList: true, attributes: true, attributeFilter: ["title", "hidden", "class", "data-kd-skin", "data-rosewood-hosted"] };
    mo.observe(document.documentElement, OBS);
    const st = $("bStatus") || null;
    const watchStatus = () => {
      const s = $("bStatus");
      if (s && !s.__rwWatched) {
        s.__rwWatched = true;
        new MutationObserver(() => onStatus(s)).observe(s, { childList: true, characterData: true, subtree: true });
      }
    };
    watchStatus();
    setInterval(watchStatus, 1500);
    document.addEventListener("kd:scheme", loadTokens);
    void st;
  }
  let railSoon = 0;
  function applyRailSoon() { clearTimeout(railSoon); railSoon = setTimeout(() => { const c = document.querySelector(".rw-rail-strip .rw-rail-count"); if (c) { const n = String(zoneCount()); if (c.textContent !== n) c.textContent = n; } }, 60); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
