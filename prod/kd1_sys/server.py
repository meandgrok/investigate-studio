#!/usr/bin/env python3
"""Investigate Studio — smh.kd1. Point-and-click game engine (story-deck reader), loopback only."""

from __future__ import annotations

import base64
import hashlib
import json
import mimetypes
import os
import re
import secrets
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

SKU = "smh.kd1"
HERE = Path(__file__).resolve().parent

def _skins_dir(start: Path) -> Path:
    for p in [start, *start.resolve().parents]:
        cand = p / "Maker_CC" / "ROM_DECK" / "skins"
        if (cand / "dsc_serve.py").is_file():
            return cand
    return Path()


_SK = _skins_dir(HERE)
if _SK.is_dir() and str(_SK) not in sys.path:
    sys.path.insert(0, str(_SK))
try:
    import dsc_serve as _dsc_serve
except ImportError:
    _dsc_serve = None

ROM = HERE.parents[1]
STORE = Path(os.environ.get("KD1_STORE") or (ROM / "store"))
DECKS_FILE = STORE / "decks.yaml"
HOST = os.environ.get("KD1_HOST", "127.0.0.1")
if HOST not in ("127.0.0.1", "localhost", "::1"):
    HOST = "127.0.0.1"  # loopback only: this rom has no LAN lock
PORT = int(os.environ.get("KD1_PORT", "43142"))
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
ART_EXT = {".png", ".jpg", ".jpeg", ".webp"}
IMAGE_MIME = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
}
MAX_IMAGES = 4000
MAX_POST = 12 * 1024 * 1024  # an uploaded PNG arrives as base64 JSON
MAX_UPLOAD = 8 * 1024 * 1024
MAX_PAGE = 256 * 1024
NEW_KINDS = {"room": "rooms", "evidence": "evidence"}

STATIC = {
    "/": "index.html",
    "/index.html": "index.html",
    "/app.css": "app.css",
    "/app.js": "app.js",
    "/parser.js": "parser.js",
    "/shape.js": "shape.js",
    "/theme.js": "theme.js",
    "/themes.css": "themes.css",
    "/engine.js": "engine.js",
    "/office.css": "office.css",
    "/fonts.css": "fonts.css",
    "/art.js": "art.js",
    "/builder.js": "builder.js",
    "/builder.css": "builder.css",
    "/studio.css": "studio.css",
    "/art-list": "art-list.html",
    "/art-list.html": "art-list.html",
}


def _val(raw: str) -> str:
    raw = raw.strip()
    if raw.startswith('"'):
        try:
            return str(json.loads(raw))
        except ValueError:
            return raw.strip('"')
    if raw.startswith("'") and raw.endswith("'") and len(raw) >= 2:
        return raw[1:-1].replace("''", "'")
    return raw


def read_rows(path: Path, key: str) -> list[dict[str, str]]:
    try:
        text = path.read_text(encoding="utf-8-sig")
    except OSError:
        return []
    rows: list[dict[str, str]] = []
    inside = False
    for line in text.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if not line.startswith((" ", "-")):
            inside = line.split(":", 1)[0].strip() == key
            continue
        if not inside:
            continue
        s = line.strip()
        if s.startswith("- "):
            rows.append({})
            s = s[2:]
        if rows and ":" in s:
            k, v = s.split(":", 1)
            rows[-1][k.strip()] = _val(v)
    return rows


def deck_rows() -> list[dict[str, str]]:
    return [r for r in read_rows(DECKS_FILE, "decks") if r.get("id")]


def deck_root(did: str) -> Path | None:
    for row in deck_rows():
        if row.get("id") != did:
            continue
        raw = (row.get("path") or "").strip()
        if not raw:
            return None
        p = Path(raw)
        if not p.is_absolute():
            p = (ROM / p).resolve()
        return p if p.is_dir() else None
    return None


def flat_fields(text: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in text.split("\n"):
        if not line or line[0] in " \t-#" or ":" not in line:
            continue
        k, v = line.split(":", 1)
        out[k.strip()] = _val(v)
    return out


def split_page(text: str) -> tuple[str | None, str]:
    if text.startswith("---\n"):
        end = text.find("\n---\n", 4)
        if end >= 0:
            head = text[4:end]
            body = text[end + 5:]
            if body.startswith("\n"):
                body = body[1:]
            return head, body
    return None, text


def is_rosedoc(p: Path) -> bool:
    return p.name.lower().endswith(".rosedoc")


def visible(p: Path) -> bool:
    return not p.name.startswith(("_", "."))


def iter_packages(root: Path) -> list[Path]:
    found: list[Path] = []

    def walk(folder: Path) -> None:
        try:
            kids = list(folder.iterdir())
        except OSError:
            return
        for child in sorted(kids, key=lambda x: x.name.lower()):
            if not visible(child) or not child.is_dir():
                continue
            if is_rosedoc(child):
                if (child / "file.md").is_file():
                    found.append(child)
                continue
            walk(child)

    walk(root)
    return found


def package_payload(root: Path, folder: Path) -> dict[str, Any]:
    try:
        rel = folder.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        rel = folder.name
    raw = (folder / "file.md").read_text(encoding="utf-8-sig")
    head, body = split_page(raw)
    header = flat_fields(head or "")
    files: list[str] = []
    for child in folder.iterdir():
        if child.is_file() and child.suffix.lower() in IMAGE_EXT and visible(child):
            files.append(child.name)
        elif child.is_dir() and visible(child) and child.name.lower() in ("portraits", "images"):
            for nested in child.iterdir():
                if nested.is_file() and nested.suffix.lower() in IMAGE_EXT and visible(nested):
                    files.append(f"{child.name}/{nested.name}")
    slug = folder.name[: -len(".rosedoc")] if folder.name.lower().endswith(".rosedoc") else folder.name
    return {
        "sha": page_sha(folder / "file.md"),
        "slug": slug,
        "rel": rel,
        "kind": (header.get("kind") or "").strip().lower(),
        "title": header.get("title") or slug,
        "header": header,
        "body": body,
        "files": files,
    }


def under(root: Path, rel: str) -> Path | None:
    rel = str(rel or "")
    if "\\" in rel or ":" in rel or "\x00" in rel or rel.startswith("/"):
        return None
    parts = [x for x in rel.split("/") if x]
    for x in parts:
        if x in (".", "..") or x.startswith("."):
            return None
    try:
        base = root.resolve()
        p = base.joinpath(*parts).resolve()
        p.relative_to(base)
    except (OSError, ValueError):
        return None
    return p


def deck_images(root: Path) -> dict[str, int]:
    """Every art-capable image inside the deck, as deck-relative posix path -> mtime."""
    out: dict[str, int] = {}
    base = root.resolve()

    def walk(folder: Path, depth: int) -> None:
        if depth > 8 or len(out) >= MAX_IMAGES:
            return
        try:
            kids = sorted(folder.iterdir(), key=lambda x: x.name.lower())
        except OSError:
            return
        for child in kids:
            if not visible(child) or child.is_symlink():
                continue
            if child.is_dir():
                walk(child, depth + 1)
            elif child.is_file() and child.suffix.lower() in ART_EXT:
                try:
                    rel = child.resolve().relative_to(base).as_posix()
                    out[rel] = int(child.stat().st_mtime)
                except (OSError, ValueError):
                    continue

    walk(base, 0)
    return out


# —— click builder writes ——
# The reader never writes. Only these build calls do, and only inside a deck listed in
# store/decks.yaml: a room page body, a new room/evidence package, or an image in art/objects/.
# Every write is UTF-8 without a BOM, through a temp file and os.replace (atomic on Windows too).

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")


def page_sha(path: Path) -> str:
    try:
        return hashlib.sha1(path.read_bytes()).hexdigest()
    except OSError:
        return ""


def atomic_write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name("." + path.name + ".tmp-" + secrets.token_hex(4))
    try:
        with open(tmp, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def text_bytes(text: str, crlf: bool = False) -> bytes:
    text = text.replace("\ufeff", "").replace("\r\n", "\n").replace("\r", "\n")
    if crlf:
        text = text.replace("\n", "\r\n")
    return text.encode("utf-8")


def slugify(text: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", str(text or "").lower()).strip("-")
    return s[:48].strip("-") or "untitled"


def yq(text: str) -> str:
    """A YAML/frontmatter double-quoted value (JSON strings are valid YAML)."""
    return json.dumps(" ".join(str(text or "").split()), ensure_ascii=False)


def find_package(root: Path, slug: str) -> Path | None:
    for folder in iter_packages(root):
        if folder.name[: -len(".rosedoc")] == slug:
            return folder
    return None


def touch_rosedoc(folder: Path) -> None:
    """Bump `updated:` in rosedoc.yaml, the way DATBOX does on save."""
    meta = folder / "rosedoc.yaml"
    try:
        raw = meta.read_bytes().decode("utf-8-sig")
    except OSError:
        return
    now = str(int(time.time()))
    if re.search(r"(?m)^updated:\s*\S*\s*$", raw):
        new = re.sub(r"(?m)^updated:\s*\S*\s*$", "updated: " + now, raw, count=1)
    else:
        new = raw.rstrip("\n") + "\nupdated: " + now + "\n"
    atomic_write(meta, text_bytes(new, "\r\n" in raw))


def save_room(root: Path, slug: str, body: str, sha: str) -> dict[str, Any]:
    if not SLUG_RE.match(slug or ""):
        return {"ok": False, "code": 400, "error": "bad slug"}
    folder = find_package(root, slug)
    if folder is None:
        return {"ok": False, "code": 404, "error": "no such room"}
    page = folder / "file.md"
    raw_bytes = page.read_bytes()
    current = hashlib.sha1(raw_bytes).hexdigest()
    if sha and sha != current:
        return {"ok": False, "code": 409, "error": "changed on disk", "sha": current}
    raw = raw_bytes.decode("utf-8-sig")
    crlf = "\r\n" in raw
    norm = raw.replace("\r\n", "\n")
    head, _old = split_page(norm)
    if head is None or flat_fields(head).get("kind", "").strip().lower() != "room":
        return {"ok": False, "code": 400, "error": "not a room page"}
    body = str(body or "").replace("\r\n", "\n").replace("\r", "\n").replace("\ufeff", "")
    if len(body) > MAX_PAGE:
        return {"ok": False, "code": 413, "error": "page too big"}
    text = "---\n" + head + "\n---\n\n" + body.lstrip("\n")
    if not text.endswith("\n"):
        text += "\n"
    data = text_bytes(text, crlf)
    atomic_write(page, data)
    touch_rosedoc(folder)
    return {"ok": True, "slug": slug, "sha": hashlib.sha1(data).hexdigest()}


def new_package(root: Path, kind: str, title: str, slug: str = "", body: str = "",
                header: dict[str, str] | None = None) -> dict[str, Any]:
    if kind not in NEW_KINDS:
        return {"ok": False, "code": 400, "error": "kind must be room or evidence"}
    title = " ".join(str(title or "").split())[:120]
    if not title:
        return {"ok": False, "code": 400, "error": "needs a title"}
    taken = {f.name[: -len(".rosedoc")] for f in iter_packages(root)}
    base = slugify(slug or title)
    pick, n = base, 2
    while pick in taken:
        pick = f"{base}-{n}"
        n += 1
    folder_dir = root / NEW_KINDS[kind]
    folder = folder_dir / (pick + ".rosedoc")
    if folder.exists():
        return {"ok": False, "code": 409, "error": "already there"}
    lines = ["---", "title: " + yq(title), "kind: " + kind]
    for k, v in (header or {}).items():
        k = str(k)
        if not re.match(r"^[a-z][a-z0-9_-]{0,31}$", k) or k in ("title", "kind"):
            continue
        v = " ".join(str(v or "").split())
        if k == "image" and v and not under(root, v):
            continue
        if v:
            lines.append(k + ": " + v)
    lines += ["---", ""]
    body = str(body or "").replace("\r\n", "\n").replace("\r", "\n").replace("\ufeff", "")[:MAX_PAGE]
    page = "\n".join(lines) + "\n" + body.strip("\n") + ("\n" if body.strip() else "")
    mint_package(folder, title, page)
    rel = folder.resolve().relative_to(root.resolve()).as_posix()
    return {"ok": True, "slug": pick, "rel": rel, "kind": kind}


def mint_package(folder: Path, title: str, page: str) -> None:
    """Write one rosedoc package (file.md + the four DATBOX sidecars), the way DATBOX mints."""
    folder_dir = folder.parent
    now = int(time.time())
    order = 1 + sum(1 for c in folder_dir.iterdir() if c.is_dir() and is_rosedoc(c)) if folder_dir.is_dir() else 1
    crate = "crate." + secrets.token_hex(8).upper()
    page_id = "pg-" + "".join(secrets.choice("abcdefghijklmnopqrstuvwxyz0123456789") for _ in range(9))
    rosedoc = (
        "rosedoc: 1\n"
        f"crate: {crate}\n"
        f"title: {yq(title)}\n"
        f"created: {now}\n"
        f'page_id: "{page_id}"\n'
        f"order: {order}\n"
        'mark: ""\n'
        f"updated: {now}\n"
        f"sku: {SKU}\n"
    )
    meta = (
        "io:\n  fields: []\nab:\n  fields: []\ndx:\n  fields: []\ntps:\n  stamps:\n"
        f"    - {{ id: created-{now}, title: created, at: {now}, grain: day }}\n"
    )
    folder.mkdir(parents=True)
    atomic_write(folder / "file.md", text_bytes(page))
    atomic_write(folder / "rosedoc.yaml", text_bytes(rosedoc))
    atomic_write(folder / "meta.yaml", text_bytes(meta))
    atomic_write(folder / "cu-tags.yaml", text_bytes("next: 1\nthoughts: []\n"))
    atomic_write(folder / "cabinet.notes", b"")


# —— new case (a fresh deck) ——
# The case-files screen's "Start a new case" makes a new deck folder under prod/decks/ with a
# case card, a first room and the two ending scenes, then lists it in store/decks.yaml.

DECKS_HOME = ROM / "prod" / "decks"


def _decks_yaml_add(row: dict[str, str]) -> None:
    """Add one row under `decks:` in store/decks.yaml, keeping everything else as written."""
    try:
        raw = DECKS_FILE.read_bytes().decode("utf-8-sig")
    except OSError:
        raw = ""
    crlf = "\r\n" in raw
    lines = raw.replace("\r\n", "\n").split("\n") if raw else []
    while lines and lines[-1] == "":
        lines.pop()
    entry = ["  - id: " + row["id"], "    name: " + yq(row["name"]), "    path: " + row["path"]]
    head = next((i for i, ln in enumerate(lines)
                 if not ln.startswith((" ", "-", "#")) and ln.split(":", 1)[0].strip() == "decks"), None)
    if head is None:
        lines += ([""] if lines else []) + ["decks:"] + entry
    else:
        if lines[head].split(":", 1)[1].strip() in ("[]", "{}"):
            lines[head] = "decks:"
        end = head + 1
        while end < len(lines) and (not lines[end].strip() or lines[end].startswith((" ", "-", "#"))):
            end += 1
        while end > head + 1 and not lines[end - 1].strip():
            end -= 1
        lines[end:end] = entry
    atomic_write(DECKS_FILE, text_bytes("\n".join(lines) + "\n", crlf))


def new_deck(title: str) -> dict[str, Any]:
    title = " ".join(str(title or "").split())[:120]
    if not title:
        return {"ok": False, "code": 400, "error": "needs a title"}
    taken = {r.get("id", "") for r in deck_rows()}
    base = slugify(title)
    pick, n = base, 2
    while pick in taken or (DECKS_HOME / pick).exists():
        pick = f"{base}-{n}"
        n += 1
    root = DECKS_HOME / pick
    room = "first-room"
    root.mkdir(parents=True)
    mint_package(root / (pick + ".rosedoc"), title, (
        "---\n"
        f"title: {yq(title)}\n"
        "kind: case\n"
        f"start: room:{room}\n"
        "penalties: 5\n"
        "gameover: scene:game-over\n"
        "---\n\n"
        "A new case. Write a short synopsis here; it shows on the title card.\n"
    ))
    mint_package(root / "rooms" / (room + ".rosedoc"), "First room", (
        "---\n"
        f"title: {yq('First room')}\n"
        "kind: room\n"
        "---\n\n"
        "hotspot Look around (40,40 200x120) -> say: Nothing here yet. Press Build to make this room.\n"
    ))
    mint_package(root / "scenes" / "win.rosedoc", "Case solved", (
        "---\n"
        f"title: {yq('Case solved')}\n"
        "kind: scene\n"
        "ending: win\n"
        "---\n\n"
        "Case closed.\n"
    ))
    mint_package(root / "scenes" / "game-over.rosedoc", "The case went cold", (
        "---\n"
        f"title: {yq('The case went cold')}\n"
        "kind: scene\n"
        "ending: lose\n"
        "---\n\n"
        "The trail went cold.\n"
    ))
    for sub in ("rooms", "objects", "scenes", "chars", "evidence"):
        (root / "art" / sub).mkdir(parents=True, exist_ok=True)
    try:
        rel = root.resolve().relative_to(ROM.resolve()).as_posix()
    except ValueError:
        rel = root.resolve().as_posix()
    _decks_yaml_add({"id": pick, "name": title, "path": rel})
    return {"ok": True, "id": pick, "name": title, "room": room, "path": rel}


def image_kind(data: bytes) -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if len(data) > 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    return ""


HEADER_SET = {"image", "fit", "background"}
FITS = {"cover", "contain"}


def _art_ok(root: Path, value: str) -> bool:
    p = under(root, value)
    return bool(p and p.is_file() and p.suffix.lower() in ART_EXT)


def save_room_header(root: Path, slug: str, set_: dict[str, Any], unset: list[Any], sha: str) -> dict[str, Any]:
    """Set or clear a room's art keys (image:, fit:, a picture background:). Body untouched."""
    if not SLUG_RE.match(slug or ""):
        return {"ok": False, "code": 400, "error": "bad slug"}
    folder = find_package(root, slug)
    if folder is None:
        return {"ok": False, "code": 404, "error": "no such room"}
    page = folder / "file.md"
    raw_bytes = page.read_bytes()
    current = hashlib.sha1(raw_bytes).hexdigest()
    if sha and sha != current:
        return {"ok": False, "code": 409, "error": "changed on disk", "sha": current}
    raw = raw_bytes.decode("utf-8-sig")
    crlf = "\r\n" in raw
    norm = raw.replace("\r\n", "\n")
    head, _body = split_page(norm)
    if head is None or flat_fields(head).get("kind", "").strip().lower() != "room":
        return {"ok": False, "code": 400, "error": "not a room page"}
    fields = flat_fields(head)
    set_ = {str(k): " ".join(str(v or "").split()) for k, v in (set_ or {}).items()}
    unset = [str(k) for k in (unset or [])]
    for k, v in set_.items():
        if k not in HEADER_SET:
            return {"ok": False, "code": 400, "error": "can't set " + k}
        if k == "fit" and v not in FITS:
            return {"ok": False, "code": 400, "error": "fit is cover or contain"}
        if k in ("image", "background") and not _art_ok(root, v):
            return {"ok": False, "code": 400, "error": "no such picture in the deck"}
    for k in unset:
        if k not in HEADER_SET:
            return {"ok": False, "code": 400, "error": "can't clear " + k}
        if k == "background" and fields.get("background", "").strip().lower() == "office":
            return {"ok": False, "code": 400, "error": "background: office stays"}
    if "background" in set_ and fields.get("background", "").strip().lower() == "office":
        return {"ok": False, "code": 400, "error": "background: office stays; use image:"}
    lines = head.split("\n")
    out: list[str] = []
    done: set[str] = set()
    for line in lines:
        key = line.split(":", 1)[0].strip() if (":" in line and line[:1] not in " \t-#") else ""
        if key in unset:
            continue
        if key in set_:
            if key not in done:
                out.append(key + ": " + set_[key])
                done.add(key)
            continue
        out.append(line)
    for k, v in set_.items():
        if k not in done:
            out.append(k + ": " + v)
    end = norm.find("\n---\n", 4)
    text = "---\n" + "\n".join(out) + norm[end:]
    data = text_bytes(text, crlf)
    if data == raw_bytes:
        return {"ok": True, "slug": slug, "sha": current}
    atomic_write(page, data)
    touch_rosedoc(folder)
    return {"ok": True, "slug": slug, "sha": hashlib.sha1(data).hexdigest()}


# cork-board pin lines a scene may gain from the builder (same shapes parser.js reads)
PIN_LINE_RE = re.compile(r'^(pin\s*:?\s+[A-Za-z0-9][\w-]*(\s+"[^"\r\n]*")?(\s*->\s*[^\r\n]*)?'
                         r'|unpin\s*:?\s+[A-Za-z0-9][\w-]*'
                         r'|(un)?string\s*:?\s+[A-Za-z0-9][\w-]*\s+[A-Za-z0-9][\w-]*)$')


def add_scene_lines(root: Path, slug: str, add: list[Any], sha: str) -> dict[str, Any]:
    """Add pin/string lines to a scene, just above its first choice (or at the end).
    Lines already in the scene are skipped. Returns the previous text so Undo can put it back."""
    if not SLUG_RE.match(slug or ""):
        return {"ok": False, "code": 400, "error": "bad slug"}
    want: list[str] = []
    for raw in add or []:
        if isinstance(raw, (dict, list)) or "\n" in str(raw) or "\r" in str(raw):
            return {"ok": False, "code": 400, "error": "one line each"}
        line = " ".join(str(raw or "").split())
        if not line:
            continue
        if len(line) > 240 or not PIN_LINE_RE.match(line):
            return {"ok": False, "code": 400, "error": "not a pin line: " + line[:60]}
        want.append(line)
    if not want:
        return {"ok": False, "code": 400, "error": "no lines"}
    folder = find_package(root, slug)
    if folder is None:
        return {"ok": False, "code": 404, "error": "no such scene"}
    page = folder / "file.md"
    raw_bytes = page.read_bytes()
    current = hashlib.sha1(raw_bytes).hexdigest()
    if sha and sha != current:
        return {"ok": False, "code": 409, "error": "changed on disk", "sha": current}
    raw = raw_bytes.decode("utf-8")
    crlf = "\r\n" in raw
    norm = raw.replace("\r\n", "\n")
    head, body = split_page(norm)
    if head is None or flat_fields(head).get("kind", "").strip().lower() != "scene":
        return {"ok": False, "code": 400, "error": "not a scene page"}
    have = {ln.strip() for ln in body.split("\n")}
    new = [ln for ln in dict.fromkeys(want) if ln not in have]
    if not new:
        return {"ok": True, "slug": slug, "sha": current, "added": [], "prev": None}
    lines = norm.split("\n")
    # body starts after the closing --- of the frontmatter
    start = next(i for i in range(1, len(lines)) if lines[i].strip() == "---") + 1
    at = next((i for i in range(start, len(lines)) if lines[i].lstrip().startswith(">")), None)
    if at is None:
        while len(lines) > start and lines[-1] == "":
            lines.pop()
        lines += [""] + new + [""]
    else:
        block = new + [""]
        if at > start and lines[at - 1].strip():
            block = [""] + block
        lines[at:at] = block
    text = "\n".join(lines)
    data = text_bytes(text, crlf)
    atomic_write(page, data)
    touch_rosedoc(folder)
    return {"ok": True, "slug": slug, "sha": hashlib.sha1(data).hexdigest(), "added": new, "prev": raw}


def restore_scene(root: Path, slug: str, prev: str, sha: str) -> dict[str, Any]:
    """Undo of add_scene_lines: put the old text back, only if nothing else changed since."""
    if not SLUG_RE.match(slug or ""):
        return {"ok": False, "code": 400, "error": "bad slug"}
    folder = find_package(root, slug)
    if folder is None:
        return {"ok": False, "code": 404, "error": "no such scene"}
    page = folder / "file.md"
    current = hashlib.sha1(page.read_bytes()).hexdigest()
    if not sha or sha != current:
        return {"ok": False, "code": 409, "error": "changed on disk", "sha": current}
    prev = str(prev or "")
    head, _b = split_page(prev.replace("\r\n", "\n"))
    if head is None or flat_fields(head).get("kind", "").strip().lower() != "scene" or len(prev) > MAX_PAGE:
        return {"ok": False, "code": 400, "error": "not a scene page"}
    data = prev.encode("utf-8")
    atomic_write(page, data)
    touch_rosedoc(folder)
    return {"ok": True, "slug": slug, "sha": hashlib.sha1(data).hexdigest()}


def save_upload(root: Path, name: str, b64: str, kind: str = "objects") -> dict[str, Any]:
    try:
        data = base64.b64decode(str(b64 or "").split(",")[-1], validate=True)
    except (ValueError, TypeError):
        return {"ok": False, "code": 400, "error": "not base64"}
    if not data or len(data) > MAX_UPLOAD:
        return {"ok": False, "code": 413, "error": "image must be under 8 MB"}
    ext = image_kind(data)
    if not ext:
        return {"ok": False, "code": 415, "error": "PNG, WebP or JPG only"}
    stem = slugify(Path(str(name or "object")).stem)
    if kind == "rooms":
        # bg- keeps an upload from quietly becoming another room's art/rooms/<slug>.png
        stem = stem if stem.startswith("bg-") else "bg-" + stem
    folder = root / "art" / ("rooms" if kind == "rooms" else "objects")
    pick, n = stem, 2
    while True:
        target = folder / (pick + ext)
        if not target.exists():
            break
        if target.read_bytes() == data:  # same picture dropped twice: reuse it
            break
        pick = f"{stem}-{n}"
        n += 1
    if not target.exists():
        atomic_write(target, data)
    rel = target.resolve().relative_to(root.resolve()).as_posix()
    return {"ok": True, "path": rel, "m": int(target.stat().st_mtime)}


def list_decks() -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for row in deck_rows():
        item = {"id": row.get("id", ""), "name": row.get("name") or row.get("id", "")}
        root = deck_root(item["id"])
        item["ok"] = bool(root)
        out.append(item)
    return out


class Handler(BaseHTTPRequestHandler):
    server_version = "InvestigateStudio/1"

    def log_message(self, fmt: str, *args: Any) -> None:
        if sys.stderr is None:  # pythonw.exe started by hand has no stderr
            return
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _json(self, code: int, doc: dict[str, Any]) -> None:
        raw = json.dumps(doc, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _bytes(self, code: int, raw: bytes, mime: str, cache: str = "no-cache") -> None:
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(raw)

    def _q(self) -> dict[str, str]:
        return {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if _dsc_serve is not None and path.startswith("/skins/") and _dsc_serve.try_serve(self, path, start=HERE):
            return
        q = self._q()
        try:
            if path == "/api/health":
                return self._json(200, {
                    "ok": True,
                    "sku": SKU,
                    "service": "investigate-studio",
                    "title": "Investigate Studio",
                })
            if path == "/api/decks":
                return self._json(200, {"ok": True, "decks": list_decks()})
            if path == "/api/deck":
                did = q.get("id") or q.get("d") or ""
                root = deck_root(did)
                if root is None:
                    return self._json(404, {"ok": False, "error": "no such deck"})
                packages = [package_payload(root, folder) for folder in iter_packages(root)]
                name = next((r.get("name") or did for r in deck_rows() if r.get("id") == did), did)
                return self._json(200, {
                    "ok": True,
                    "id": did,
                    "name": name,
                    "packages": packages,
                    "images": deck_images(root),
                })
            if path == "/api/file":
                did = q.get("d") or q.get("id") or ""
                root = deck_root(did)
                if root is None:
                    return self._json(404, {"ok": False, "error": "no such deck"})
                target = under(root, q.get("p") or "")
                if target is None or not target.is_file():
                    return self._json(404, {"ok": False, "error": "no such file"})
                if target.suffix.lower() not in IMAGE_EXT:
                    return self._json(403, {"ok": False, "error": "not an image"})
                mime = IMAGE_MIME[target.suffix.lower()]
                return self._bytes(200, target.read_bytes(), mime, "max-age=60")
            if path == "/MARKUP.md":
                doc = ROM / "prod" / "MARKUP.md"
                if doc.is_file():
                    return self._bytes(200, doc.read_bytes(), "text/markdown; charset=utf-8")
            if path in STATIC:
                f = HERE / STATIC[path]
                raw = f.read_bytes()
                mime = (mimetypes.guess_type(f.name)[0] or "text/plain") + "; charset=utf-8"
                if f.suffix == ".js":
                    mime = "text/javascript; charset=utf-8"
                elif f.suffix == ".css":
                    mime = "text/css; charset=utf-8"
                return self._bytes(200, raw, mime)
            if path.startswith("/fonts/"):
                name = path[len("/fonts/"):]
                if "/" in name or "\\" in name or name.startswith("."):
                    return self._json(404, {"ok": False, "error": "not here"})
                f = HERE / "fonts" / name
                if not f.is_file():
                    return self._json(404, {"ok": False, "error": "not here"})
                mime = "font/woff2" if f.suffix == ".woff2" else (mimetypes.guess_type(f.name)[0] or "application/octet-stream")
                return self._bytes(200, f.read_bytes(), mime, "max-age=86400")
            return self._json(404, {"ok": False, "error": "not here"})
        except Exception as e:  # noqa: BLE001
            return self._json(500, {"ok": False, "error": type(e).__name__})


def _post_ok(handler: "Handler") -> str:
    """Build calls only from this rom's own page: loopback Host, JSON, and our header."""
    port = handler.server.server_address[1]
    host = (handler.headers.get("Host") or "").strip().lower()
    if host not in (f"127.0.0.1:{port}", f"localhost:{port}", f"[::1]:{port}"):
        return "bad host"
    if handler.headers.get("X-KD1-Build") != "1":
        return "missing build header"
    ctype = (handler.headers.get("Content-Type") or "").split(";")[0].strip().lower()
    if ctype != "application/json":
        return "json only"
    origin = handler.headers.get("Origin")
    if origin and origin.lower() not in (f"http://127.0.0.1:{port}", f"http://localhost:{port}", f"http://[::1]:{port}"):
        return "bad origin"
    return ""


def do_POST(self: "Handler") -> None:
    path = urlparse(self.path).path
    try:
        why = _post_ok(self)
        if why:
            return self._json(403, {"ok": False, "error": why})
        size = int(self.headers.get("Content-Length") or "0")
        if size <= 0 or size > MAX_POST:
            return self._json(413, {"ok": False, "error": "body size"})
        doc = json.loads(self.rfile.read(size).decode("utf-8"))
        if not isinstance(doc, dict):
            return self._json(400, {"ok": False, "error": "bad body"})
        if path == "/api/new-deck":
            out = new_deck(str(doc.get("title") or ""))
            code = int(out.pop("code", 200)) if not out.get("ok") else 200
            return self._json(code, out)
        did = str(doc.get("d") or "")
        root = deck_root(did)
        if root is None:
            return self._json(404, {"ok": False, "error": "no such deck"})
        if path == "/api/build/room":
            out = save_room(root, str(doc.get("slug") or ""), str(doc.get("body") or ""), str(doc.get("sha") or ""))
        elif path == "/api/build/new":
            hdr = doc.get("header") if isinstance(doc.get("header"), dict) else {}
            out = new_package(root, str(doc.get("kind") or ""), str(doc.get("title") or ""),
                              str(doc.get("slug") or ""), str(doc.get("body") or ""), hdr)
        elif path == "/api/build/upload":
            out = save_upload(root, str(doc.get("name") or ""), str(doc.get("data") or ""),
                              "rooms" if doc.get("kind") == "rooms" else "objects")
        elif path == "/api/build/room-header":
            st = doc.get("set") if isinstance(doc.get("set"), dict) else {}
            un = doc.get("unset") if isinstance(doc.get("unset"), list) else []
            out = save_room_header(root, str(doc.get("slug") or ""), st, un, str(doc.get("sha") or ""))
        elif path == "/api/build/scene-lines":
            if doc.get("restore") is not None:
                out = restore_scene(root, str(doc.get("slug") or ""), str(doc.get("restore") or ""), str(doc.get("sha") or ""))
            else:
                add = doc.get("add") if isinstance(doc.get("add"), list) else []
                out = add_scene_lines(root, str(doc.get("slug") or ""), add, str(doc.get("sha") or ""))
        else:
            return self._json(404, {"ok": False, "error": "not here"})
        code = int(out.pop("code", 200)) if not out.get("ok") else 200
        return self._json(code, out)
    except (ValueError, UnicodeDecodeError):
        return self._json(400, {"ok": False, "error": "bad json"})
    except Exception as e:  # noqa: BLE001
        return self._json(500, {"ok": False, "error": type(e).__name__})


Handler.do_POST = do_POST  # type: ignore[attr-defined]


def main() -> None:
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Investigate Studio - {SKU} - http://{HOST}:{PORT}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\noffice closed")


if __name__ == "__main__":
    main()
