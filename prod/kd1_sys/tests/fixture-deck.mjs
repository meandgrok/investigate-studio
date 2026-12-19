/* Write the frozen missing-meow fixture to a temp folder and return its path. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export function fixtureDeck() {
  const doc = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "missing-meow.json"), "utf8"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kd1-fixture-"));
  for (const [rel, text] of Object.entries(doc.files)) {
    const full = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text, "utf8");
  }
  process.on("exit", () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* temp */ } });
  return root;
}
