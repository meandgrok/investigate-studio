/* SMH Investigate Studio · zone shapes. Browser + Node.
   A zone is a box (x,y wxh) on the 960×540 stage, or a 4-corner quad that hugs an angled
   thing (a book on a desk, a door in perspective). Play and Build hit-test through here,
   so the outline you see and the area you can click are the same polygon. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SMHShape = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const STAGE_W = 960;
  const STAGE_H = 540;
  const CORNERS = ["tl", "tr", "br", "bl"];
  const EPS = 1e-9;

  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
  }

  /** A clean [[x,y]x4] (TL, TR, BR, BL), or null. */
  function asQuad(q) {
    if (!Array.isArray(q) || q.length !== 4) return null;
    const out = [];
    for (const p of q) {
      if (!Array.isArray(p) || p.length < 2) return null;
      const x = num(p[0]);
      const y = num(p[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      out.push([x, y]);
    }
    return out;
  }

  function rectPoly(b) {
    const x = num(b.x), y = num(b.y), w = num(b.w), h = num(b.h);
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  }

  /** The polygon a spot is hit-tested and drawn with: its quad, else its box. null if boxless. */
  function spotPoly(spot) {
    if (!spot) return null;
    const q = asQuad(spot.quad);
    if (q) return q;
    if (spot.x == null || !Number.isFinite(num(spot.x))) return null;
    return rectPoly(spot);
  }

  function bbox(poly) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    poly.forEach(([x, y]) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); });
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  function onSegment(px, py, ax, ay, bx, by) {
    const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
    if (Math.abs(cross) > 1e-7 * Math.max(1, Math.hypot(bx - ax, by - ay))) return false;
    return px >= Math.min(ax, bx) - EPS && px <= Math.max(ax, bx) + EPS && py >= Math.min(ay, by) - EPS && py <= Math.max(ay, by) + EPS;
  }

  /**
   * Point in polygon (even-odd ray cast). Points on an edge or corner count as inside, so a
   * plain box behaves exactly like the old x<=px<=x+w test. Works for convex, concave and
   * self-crossing (bow-tie) quads.
   */
  function pointInPolygon(pt, poly) {
    const px = num(Array.isArray(pt) ? pt[0] : pt && pt.x);
    const py = num(Array.isArray(pt) ? pt[1] : pt && pt.y);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !poly || poly.length < 3) return false;
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if (onSegment(px, py, xj, yj, xi, yi)) return true;
      if ((yi > py) !== (yj > py)) {
        const xCross = xj + ((py - yj) * (xi - xj)) / (yi - yj);
        if (px < xCross) inside = !inside;
      }
    }
    return inside;
  }

  /** Does a click at stage point (x,y) land on this spot? */
  function hitSpot(spot, x, y) {
    const poly = spotPoly(spot);
    return !!poly && pointInPolygon([x, y], poly);
  }

  /** Is this quad just an axis-aligned rectangle (TL,TR,BR,BL)? */
  function isRect(q) {
    q = asQuad(q);
    if (!q) return false;
    const [tl, tr, br, bl] = q;
    return tl[1] === tr[1] && bl[1] === br[1] && tl[0] === bl[0] && tr[0] === br[0] && tr[0] > tl[0] && bl[1] > tl[1];
  }

  function clampPt(p, w, h) {
    return [Math.max(0, Math.min(w == null ? STAGE_W : w, Math.round(p[0]))), Math.max(0, Math.min(h == null ? STAGE_H : h, Math.round(p[1])))];
  }

  /** Whole pixels, inside the stage. */
  function cleanQuad(q) {
    q = asQuad(q);
    return q ? q.map((p) => clampPt(p)) : null;
  }

  /** Move all four corners together, stopping at the stage edges (shape never changes). */
  function translateQuad(q, dx, dy) {
    q = asQuad(q);
    if (!q) return null;
    const b = bbox(q);
    const mx = Math.max(-b.x, Math.min(STAGE_W - (b.x + b.w), Math.round(dx)));
    const my = Math.max(-b.y, Math.min(STAGE_H - (b.y + b.h), Math.round(dy)));
    return q.map(([x, y]) => [Math.round(x + mx), Math.round(y + my)]);
  }

  /** Map a quad from one box into another (when the x/y/w/h fields are typed). */
  function fitQuad(q, from, to) {
    q = asQuad(q);
    if (!q) return null;
    const sx = from.w ? to.w / from.w : 1;
    const sy = from.h ? to.h / from.h : 1;
    return cleanQuad(q.map(([x, y]) => [to.x + (x - from.x) * sx, to.y + (y - from.y) * sy]));
  }

  /** Set a spot's quad and keep its box (x,y wxh) on the quad's bounds. A plain rectangle drops the quad. */
  function applyQuad(spot, q) {
    q = cleanQuad(q);
    if (!q) { delete spot.quad; return spot; }
    const b = bbox(q);
    spot.x = b.x; spot.y = b.y; spot.w = Math.max(1, b.w); spot.h = Math.max(1, b.h);
    if (isRect(q)) delete spot.quad;
    else spot.quad = q;
    return spot;
  }

  /** "x,y x,y x,y x,y" (TL TR BR BL) -> quad, else null. */
  function parseQuad(text) {
    const pts = String(text || "").trim().split(/\s+/).map((t) => t.split(","));
    if (pts.length !== 4) return null;
    const q = asQuad(pts.map((p) => (p.length === 2 && p[0] !== "" && p[1] !== "" ? [Number(p[0]), Number(p[1])] : null)));
    return q ? q.map(([x, y]) => [Math.round(x), Math.round(y)]) : null;
  }

  function formatQuad(q) {
    q = asQuad(q);
    return q ? q.map(([x, y]) => Math.round(x) + "," + Math.round(y)).join(" ") : "";
  }

  /** Polygon points relative to a box's top-left, for an SVG <polygon> or a CSS clip-path. */
  function localPoints(poly, box) {
    return poly.map(([x, y]) => [x - box.x, y - box.y]);
  }

  function svgPoints(poly, box) {
    return localPoints(poly, box).map(([x, y]) => x + "," + y).join(" ");
  }

  function clipPath(poly, box) {
    return "polygon(" + localPoints(poly, box).map(([x, y]) => x + "px " + y + "px").join(", ") + ")";
  }

  return {
    STAGE_W,
    STAGE_H,
    CORNERS,
    asQuad,
    rectPoly,
    spotPoly,
    bbox,
    pointInPolygon,
    hitSpot,
    isRect,
    cleanQuad,
    translateQuad,
    fitQuad,
    applyQuad,
    parseQuad,
    formatQuad,
    svgPoints,
    clipPath,
  };
});
