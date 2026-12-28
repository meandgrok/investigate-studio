/* SMH Investigate Studio · its own fixed look (Lilah's Look A / Look D) on every screen.
   The only link to the OS skin:
   - light or dark: the current OS skin's scheme picks Look A (light) or Look D (dark);
   - the top title-bar strip (.kd-bar) wears that skin's caption tokens (--dex-cap-*), nothing below it.
   No in-rom toggle and no Theme picker: dsc-load.js is not loaded, so no skin can repaint this rom.
   Which skin is current, strongest first (same order as dsc-load.js):
     3 desk  : the Surface desk calls window.__dsc.apply(skin) (desk-embed.js) when seated on it
     2 desk  : GET <launcher 43170>/skins/current, or <desk>/skins/active when seated under /rom/<id>/
     1 shelf : GET /skins/active on this rom's own server (the launcher's active.json)
     0       : prefers-color-scheme, and Lilah's own bar
   Re-asked on focus, when the window becomes visible, and every 5 s while visible. Never writes anything. */
(() => {
  "use strict";
  const root = document.documentElement;
  const LAUNCHER = "http://127.0.0.1:43170/skins/";
  const SEATED = /^\/rom\/[^/]+/.test(location.pathname);
  const BASE = new URL("/skins/", location.origin).href;
  const mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  let skin = null;      // { code, name, scheme, v }
  let rank = -1;
  let barFor = "";      // skin code whose caption tokens are on the strip
  // a source that failed (404, refused, bad JSON) is skipped, then retried after 1, 2, 4 ... 15 minutes
  const BACKOFF0 = 60000, BACKOFF_MAX = 15 * 60000;
  const failed = {}; // url -> { n, until }
  const resting = (u) => !!(failed[u] && Date.now() < failed[u].until);
  function fail(u) { const n = failed[u] ? failed[u].n + 1 : 0; failed[u] = { n, until: Date.now() + Math.min(BACKOFF0 * Math.pow(2, n), BACKOFF_MAX) }; }

  const schemeOf = (s) => (s && String(s.scheme || "").toLowerCase() === "light" ? "light" : "dark");

  function paint() {
    const mode = skin ? schemeOf(skin) : (mq && mq.matches ? "dark" : "light");
    if (root.getAttribute("data-kd-theme") !== mode) root.setAttribute("data-kd-theme", mode);
    if (skin) root.setAttribute("data-kd-skin", skin.code); else root.removeAttribute("data-kd-skin");
    try { document.dispatchEvent(new CustomEvent("kd:scheme", { detail: { mode, skin: skin ? skin.code : "", scheme: skin ? schemeOf(skin) : "" } })); } catch (e) { /* old engine */ }
    bar();
  }

  /** Only custom properties from the skin's ":root" rules, re-homed on the title-bar strip. */
  function capTokens(cssText) {
    const out = [];
    const text = String(cssText || "").replace(/\/\*[\s\S]*?\*\//g, "");
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = re.exec(text))) {
      const sels = m[1].split(",").map((x) => x.trim());
      if (!sels.length || !sels.every((x) => x === ":root" || x === "html")) continue;
      m[2].split(";").forEach((d) => {
        const k = d.indexOf(":");
        if (k < 0) return;
        const name = d.slice(0, k).trim();
        const val = d.slice(k + 1).trim();
        if (/^--dex-[a-z0-9-]+$/i.test(name) && val && !/[<>{}]/.test(val)) out.push(name + ": " + val + ";");
      });
    }
    return out;
  }

  function bar() {
    const code = skin && skin.code ? String(skin.code) : "";
    if (code === barFor) return;
    barFor = code;
    let tag = document.getElementById("kd-skin-bar");
    if (!code) { if (tag) tag.remove(); document.querySelectorAll(".kd-bar").forEach((b) => b.removeAttribute("data-skin")); return; }
    fetch((SEATED ? BASE : LAUNCHER) + encodeURIComponent(code) + "/tokens.css", { cache: "no-store" })
      .then((r) => (r.ok ? r.text() : ""))
      .then((css) => {
        if (barFor !== code) return;
        const decl = capTokens(css);
        if (!tag) { tag = document.createElement("style"); tag.id = "kd-skin-bar"; document.head.appendChild(tag); }
        tag.textContent = decl.length ? ".kd-bar[data-skin] {\n  " + decl.join("\n  ") + "\n}\n" : "";
        document.querySelectorAll(".kd-bar").forEach((b) => { if (decl.length) b.setAttribute("data-skin", code); else b.removeAttribute("data-skin"); });
      })
      .catch(() => { /* no skin file: Lilah's own bar stays */ });
  }

  function take(s, r) {
    if (!s || !s.code || r < rank) return;
    const same = skin && skin.code === s.code && schemeOf(skin) === schemeOf(s) && (skin.v || 1) === (s.v || 1);
    skin = { code: String(s.code), name: String(s.name || s.code), scheme: schemeOf(s), v: s.v || 1 };
    rank = r;
    if (!same) { if (barFor === skin.code) barFor = ""; paint(); }
  }

  function urls() {
    const all = SEATED ? [[BASE + "active", 2]] : [[LAUNCHER + "current", 2], [BASE + "active", 1]];
    return all.filter(([u]) => !resting(u));
  }

  function ask() {
    const list = urls();
    const at = (i) => {
      if (i >= list.length) { if (!skin) paint(); return Promise.resolve(); }
      const [u, r] = list[i];
      return fetch(u, { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((d) => {
          if (!d || !d.skin || !d.skin.code) { fail(u); return at(i + 1); }
          delete failed[u];
          const desk = d.from ? d.from === "desk" : r === 2;
          take(d.skin, desk ? 2 : 1);
          return undefined;
        })
        .catch(() => { fail(u); return at(i + 1); });
    };
    return at(0);
  }

  // The Surface desk hands over its skin here. A stub __dsc also keeps any later dsc-load.js
  // from running (it returns early when __dsc exists), so nothing can repaint the rom.
  window.__dsc = {
    apply(s) { take(s, 3); },
    reloadSheets() { barFor = ""; bar(); },
    refresh: ask,
    choice: () => "native",
    current: () => (skin ? Object.assign({}, skin) : null),
  };

  paint();
  ask();
  if (mq && mq.addEventListener) mq.addEventListener("change", () => { if (!skin) paint(); });
  window.addEventListener("focus", ask);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) ask(); });
  setInterval(() => { if (!document.hidden) ask(); }, 5000);

  window.KDTheme = {
    get: () => root.getAttribute("data-kd-theme") || "light",
    skin: () => (skin ? Object.assign({}, skin) : null),
    refresh: ask,
    _capTokens: capTokens,
  };
})();
