#!/usr/bin/env node
/* SMH Investigate Studio art list.
   node prod/kd1_sys/art-list.mjs [deck-id] [--write] [--json]
   Lists every image a deck can use, with its slot, size, file path and whether it exists.
   --write saves ART_LIST.md in the deck folder (the only file it ever writes). */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const parser = require("./parser.js");
const art = require("./art.js");

const here = path.dirname(fileURLToPath(import.meta.url));
const ROM = path.resolve(here, "..", "..");
const ART_EXT = /\.(png|jpe?g|webp)$/i;

function unquote(v) {
  const s = String(v || "").trim();
  if (s.startsWith('"')) { try { return JSON.parse(s); } catch { return s.replace(/^"|"$/g, ""); } }
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  return s;
}

export function readDecks(storeFile) {
  let text = "";
  try { text = fs.readFileSync(storeFile, "utf8").replace(/^\uFEFF/, ""); } catch { return []; }
  const rows = [];
  let inside = false;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^[ -]/.test(line)) { inside = line.split(":")[0].trim() === "decks"; continue; }
    if (!inside) continue;
    let s = line.trim();
    if (s.startsWith("- ")) { rows.push({}); s = s.slice(2); }
    const i = s.indexOf(":");
    if (rows.length && i > 0) rows[rows.length - 1][s.slice(0, i).trim()] = unquote(s.slice(i + 1));
  }
  return rows.filter((r) => r.id);
}

const visible = (name) => !name.startsWith(".") && !name.startsWith("_");

export function loadDeck(root) {
  const packages = [];
  const images = {};
  const walk = (dir, rel, depth) => {
    if (depth > 8) return;
    let names = [];
    try { names = fs.readdirSync(dir).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())); } catch { return; }
    for (const name of names) {
      if (!visible(name)) continue;
      const full = path.join(dir, name);
      const relPath = rel ? rel + "/" + name : name;
      let st;
      try { st = fs.lstatSync(full); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (/\.rosedoc$/i.test(name) && fs.existsSync(path.join(full, "file.md"))) {
          const text = fs.readFileSync(path.join(full, "file.md"), "utf8");
          packages.push(parser.parsePackage(text, { slug: name.replace(/\.rosedoc$/i, ""), rel: relPath }));
        }
        walk(full, relPath, depth + 1);
      } else if (st.isFile() && ART_EXT.test(name)) {
        images[relPath] = Math.floor(st.mtimeMs / 1000);
      }
    }
  };
  walk(root, "", 0);
  return { indexed: parser.indexDeck(packages), images };
}

export function buildArtList(root, name) {
  const { indexed, images } = loadDeck(root);
  const list = art.artList(indexed, images);
  return { list, markdown: art.artListMarkdown(name, list) };
}

function main(argv) {
  const args = argv.filter((a) => !a.startsWith("--"));
  const write = argv.includes("--write");
  const json = argv.includes("--json");
  const decks = readDecks(path.join(process.env.KD1_STORE || path.join(ROM, "store"), "decks.yaml"));
  const want = args[0] || (decks[0] && decks[0].id);
  const row = decks.find((d) => d.id === want);
  if (!row) {
    console.error("no such deck: " + want + " (decks: " + decks.map((d) => d.id).join(", ") + ")");
    return 1;
  }
  const root = path.isAbsolute(row.path) ? row.path : path.resolve(ROM, row.path);
  const { list, markdown } = buildArtList(root, row.name || row.id);
  if (write) {
    const out = path.join(root, "ART_LIST.md");
    fs.writeFileSync(out, markdown, { encoding: "utf8" });
    console.error("wrote " + out);
  }
  if (json) console.log(JSON.stringify(list, null, 2));
  else if (!write) console.log(markdown);
  const c = list.counts;
  console.error("needed " + c.requiredHave + "/" + c.required + " · optional " + c.optionalHave + "/" + c.optional + " · total " + c.total);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
