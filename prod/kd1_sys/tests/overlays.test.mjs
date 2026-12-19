import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sys = path.resolve(here, "..");

function read(name) {
  const text = fs.readFileSync(path.join(sys, name), "utf8");
  assert.equal(text.charCodeAt(0) === 0xfeff, false, "BOM in " + name);
  return text;
}

const css = read("app.css");
const html = read("index.html");
const js = read("app.js");

function hasHiddenAttr(markup, id) {
  const re = new RegExp("<[^>]*\\sid=\"" + id + "\"[^>]*>");
  const m = markup.match(re);
  assert.ok(m, "missing element #" + id);
  assert.match(m[0], /\shidden(?:\s|=|>)/, "#" + id + " should start hidden: " + m[0]);
}

test("Court Record starts hidden, along with other overlays and dialogs", () => {
  hasHiddenAttr(html, "record");
  hasHiddenAttr(html, "recordDetail");
  hasHiddenAttr(html, "choiceRow");
  hasHiddenAttr(html, "buildLayer");
  // the inspector (#buildCard) is docked inside the studio sidebar, which starts hidden
  hasHiddenAttr(html, "buildSide");
  assert.match(html, /<aside[^>]*id="buildSide"[\s\S]*?id="buildCard"[\s\S]*?<\/aside>/, "#buildCard sits inside #buildSide");
  hasHiddenAttr(html, "btnTestRun");
  hasHiddenAttr(html, "buildBar");
  hasHiddenAttr(html, "pocket");
  hasHiddenAttr(html, "btnBuild");
  hasHiddenAttr(html, "stmtRail");
  hasHiddenAttr(html, "textDock");
  hasHiddenAttr(html, "examineList");
  hasHiddenAttr(html, "penaltyMeter");
  hasHiddenAttr(html, "btnRecord");
  hasHiddenAttr(html, "btnContinue");
  hasHiddenAttr(html, "nameTag");
  hasHiddenAttr(html, "textName");
  hasHiddenAttr(html, "stageOffice");
  hasHiddenAttr(html, "stageGeneric");
  hasHiddenAttr(html, "stageDialogue");
});

test("[hidden] overrides author display rules so close can actually hide overlays", () => {
  assert.match(css, /\.record\s*\{[^}]*display:\s*flex/s);
  assert.match(css, /\.choice-row\s*\{[^}]*display:\s*flex/s);
  assert.match(css, /\.stmt-rail\s*\{[^}]*display:\s*flex/s);
  assert.match(
    css,
    /\[hidden\]\s*\{\s*display:\s*none\s*!important\s*;\s*\}/
  );
  assert.match(html, /href="\/app\.css\?v=\d+"/);
});

test("close, backdrop click and Escape set the Court Record hidden", () => {
  assert.match(js, /let recordOpen = false;/);
  const close = js.match(/\$\("recordClose"\)\.addEventListener\("click", \(\) => \{([\s\S]*?)\}\);/);
  assert.ok(close, "recordClose handler missing");
  assert.match(close[1], /recordOpen = false;/);
  assert.match(close[1], /\$\("record"\)\.hidden = true;/);
  const backdrop = js.match(/\$\("record"\)\.addEventListener\("click", \(e\) => \{([\s\S]*?)\}\);/);
  assert.ok(backdrop, "record backdrop handler missing");
  assert.match(backdrop[1], /recordOpen = false;/);
  assert.match(backdrop[1], /\$\("record"\)\.hidden = true;/);
  const esc = js.match(/if \(e\.key === "Escape" && recordOpen\) \{([\s\S]*?)return;/);
  assert.ok(esc, "Escape handler missing");
  assert.match(esc[1], /recordOpen = false;/);
  assert.match(esc[1], /\$\("record"\)\.hidden = true;/);
});
