"""BioLit DSH plugin worker: JSON-in / JSON-out boundary to the paper library.

Two modes:
  * one-shot:  python worker.py <method>   (JSON args on stdin, one JSON reply on stdout)
  * serve:     python worker.py serve      (newline-delimited JSON requests/replies)

In ``serve`` mode file descriptor 1 is redirected to stderr right after saving
a private protocol channel, so stray ``print`` calls (or native libraries) can
never corrupt the JSON protocol lines.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
from datetime import datetime, timezone
import re
import sqlite3
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import yaml

PROJECT_DIR = Path(__file__).resolve().parent
_LIB_DIR = PROJECT_DIR / "python-lib"
if str(_LIB_DIR) not in sys.path:
    sys.path.insert(0, str(_LIB_DIR))

from biolit.service import BioLit  # noqa: E402
from biolit.taxonomy import Taxonomy  # noqa: E402

ILLEGAL = re.compile(r'[<>:"/\\|?*\x00-\x1f]')

INBOX_LIMIT = 5000


def emit(obj: Any) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False))
    sys.stdout.flush()


def data_dir() -> Path:
    return Path(os.environ.get("BIOLIT_DATA_DIR") or (PROJECT_DIR / "data")).resolve()


def taxonomy_path() -> Path:
    return Path(os.environ.get("BIOLIT_TAXONOMY") or (PROJECT_DIR / "taxonomy.yaml")).resolve()


def get_service() -> BioLit:
    return BioLit(data_dir(), taxonomy_path())


def atomic_write_text(path: Path, text: str) -> None:
    """Write via a temp file + os.replace so a crash never leaves a torn file."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".tmp{os.getpid()}")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def db_connect() -> sqlite3.Connection:
    db = data_dir() / "_data" / "library.db"
    if not db.exists():
        get_service().ensure_ready()
    conn = sqlite3.connect(str(db), timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 10000")
    return conn


def load_taxonomy() -> dict[str, Any]:
    raw = yaml.safe_load(taxonomy_path().read_text(encoding="utf-8"))
    if not isinstance(raw, dict) or not isinstance(raw.get("domains"), list):
        raise ValueError("taxonomy.yaml 格式不正确")
    return raw


def safe_component(name: str) -> str:
    return ILLEGAL.sub("_", name).strip().rstrip(". ") or "_"


def paper_row(row: sqlite3.Row, tags: list[str] | None = None) -> dict[str, Any]:
    d = dict(row)
    return {
        "uid": d.get("uid"),
        "title": d.get("title") or "",
        "authors": d.get("authors") or "",
        "year": d.get("year"),
        "venue": d.get("venue") or "",
        "doi": d.get("doi") or "",
        "paper_type": d.get("paper_type") or "",
        "status": d.get("status") or "",
        "primary_category": d.get("primary_category") or "",
        "read_status": d.get("read_status") or "",
        "importance": d.get("importance") or "",
        "file_path": d.get("file_path") or "",
        "page_count": d.get("page_count") or 0,
        "text_status": d.get("text_status") or "",
        "added_at": d.get("added_at") or "",
        "tags": tags or [],
    }


def fetch_papers(conn: sqlite3.Connection, codes: list[str] | None = None,
                 status: str | None = None, limit: int = 500) -> list[dict[str, Any]]:
    sql = "SELECT * FROM papers WHERE 1=1"
    params: list[Any] = []
    if codes:
        if len(codes) == 1:
            sql += " AND primary_category = ?"
            params.append(codes[0])
        else:
            sql += f" AND primary_category IN ({','.join('?' for _ in codes)})"
            params.extend(codes)
    if status:
        sql += " AND status = ?"
        params.append(status)
    sql += " ORDER BY added_at DESC, paper_id DESC LIMIT ?"
    params.append(limit)
    rows = conn.execute(sql, params).fetchall()
    tag_map: dict[int, list[str]] = {}
    if rows:
        ids = [r["paper_id"] for r in rows]
        placeholders = ",".join("?" for _ in ids)
        for t in conn.execute(
            f"SELECT paper_id, tag_type, tag FROM paper_tags WHERE paper_id IN ({placeholders})", ids
        ):
            tag_map.setdefault(t["paper_id"], []).append(f"{t['tag_type']}:{t['tag']}")
    return [paper_row(r, tag_map.get(r["paper_id"], [])) for r in rows]


def build_count_tree(raw: dict[str, Any], counts: dict[str, int]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Counts-only tree for the UI.

    Paper rows are no longer attached to tree nodes (beta.11): with a
    thousands-strong library the old design duplicated every paper into
    every ancestor node, making each ``get_state`` payload O(papers x depth).
    Counts come from one SQL GROUP BY and are aggregated bottom-up.
    """
    leaves_out: list[dict[str, Any]] = []

    def walk(items: list[Any], parent: str | None, depth: int, path_names: list[str]) -> list[dict[str, Any]]:
        result = []
        for item in items:
            code = str(item.get("code") or "").strip()
            name = str(item.get("name") or "").strip()
            node = {
                "code": code,
                "name": name,
                "description": str(item.get("description") or ""),
                "level": depth,
                "parent": parent,
                "children": [],
                "count": int(counts.get(code, 0)),
            }
            names = path_names + [name]
            kids = item.get("children") or []
            if kids:
                node["children"] = walk(kids, code, depth + 1, names)
                node["count"] += sum(k["count"] for k in node["children"])
            else:
                leaves_out.append({"code": code, "name": name, "path_label": " > ".join(names)})
            result.append(node)
        return result

    tree = walk(raw["domains"], None, 1, [])
    return tree, leaves_out


def get_state(_args: dict[str, Any] | None = None) -> dict[str, Any]:
    raw = load_taxonomy()
    conn = db_connect()
    try:
        counts = {
            str(r["primary_category"]): int(r["n"])
            for r in conn.execute(
                "SELECT primary_category, COUNT(*) AS n FROM papers "
                "WHERE primary_category IS NOT NULL GROUP BY primary_category"
            )
        }
        total = int(conn.execute("SELECT COUNT(*) FROM papers").fetchone()[0])
        library = int(conn.execute("SELECT COUNT(*) FROM papers WHERE status='library'").fetchone()[0])
        inbox_pending = int(conn.execute("SELECT COUNT(*) FROM papers WHERE status='inbox'").fetchone()[0])
        archived = int(conn.execute("SELECT COUNT(*) FROM papers WHERE status='archived'").fetchone()[0])
        reading_active = int(conn.execute(
            "SELECT COUNT(*) FROM papers WHERE read_status IN ('skimming','close_reading')"
        ).fetchone()[0])
        inbox_rows = conn.execute(
            "SELECT * FROM papers WHERE status='inbox' ORDER BY added_at DESC, paper_id DESC LIMIT ?",
            (INBOX_LIMIT,),
        ).fetchall()
        tag_map: dict[int, list[str]] = {}
        if inbox_rows:
            ids = [r["paper_id"] for r in inbox_rows]
            ph = ",".join("?" for _ in ids)
            for t in conn.execute(
                f"SELECT paper_id, tag_type, tag FROM paper_tags WHERE paper_id IN ({ph})", ids
            ):
                tag_map.setdefault(t["paper_id"], []).append(f"{t['tag_type']}:{t['tag']}")
        inbox = [paper_row(r, tag_map.get(r["paper_id"], [])) for r in inbox_rows]
        tree, leaves = build_count_tree(raw, counts)
        return {
            "stats": {
                "papers_total": total,
                "library": library,
                "inbox_pending": inbox_pending,
                "archived": archived,
                "reading_active": reading_active,
                "taxonomy_nodes": sum(1 for _ in iter_nodes(raw)),
                "taxonomy_leaves": len(leaves),
                "inbox_loaded": len(inbox),
            },
            "tree": tree,
            "leaves": leaves,
            "inbox": inbox,
        }
    finally:
        conn.close()


def iter_nodes(raw: dict[str, Any]):
    def walk(items: list[Any]):
        for item in items:
            yield item
            yield from walk(item.get("children") or [])
    yield from walk(raw.get("domains") or [])


def list_papers(args: dict[str, Any]) -> dict[str, Any]:
    conn = db_connect()
    try:
        category = args.get("category") or None
        codes = None
        if category:
            raw = load_taxonomy()
            all_nodes = {str(n["code"]): n for n in iter_nodes(raw)}
            if category not in all_nodes:
                raise ValueError(f"未知分类代码：{category}")
            codes = [c for c in all_nodes if c == category or c.startswith(category + ".")]
        return {"papers": fetch_papers(conn, codes=codes, status=args.get("status") or None,
                                       limit=max(1, min(100000, int(args.get("limit") or 500))))}
    finally:
        conn.close()


def get_paper(args: dict[str, Any]) -> dict[str, Any]:
    uid = str(args.get("uid") or "").strip()
    if not uid:
        raise ValueError("缺少论文编号 uid")
    conn = db_connect()
    try:
        row = conn.execute("SELECT * FROM papers WHERE uid = ?", (uid,)).fetchone()
        if not row:
            raise ValueError(f"找不到论文：{uid}")
        tags = [f"{t['tag_type']}:{t['tag']}" for t in conn.execute(
            "SELECT tag_type, tag FROM paper_tags WHERE paper_id = ?", (row["paper_id"],)
        )]
        p = paper_row(row, tags)
        pdf = data_dir() / p["file_path"]
        note_path = pdf.with_suffix(".md")
        p["note_path"] = note_path.as_posix()
        p["note"] = note_path.read_text(encoding="utf-8") if note_path.exists() else ""
        p["pdf_exists"] = pdf.exists()
        p["pdf_abs"] = str(pdf.resolve()) if pdf.exists() else ""
        return {"paper": p}
    finally:
        conn.close()


def write_upload_files(args: dict[str, Any]) -> dict[str, Any]:
    """Write base64 PDF payloads into 00_inbox without scanning.

    An empty file list is allowed: the client uploads large batches in
    chunks and may call this with no pending files.
    """
    files = args.get("files") or []
    if not files:
        return {"written": [], "errors": []}
    inbox = data_dir() / "00_inbox"
    inbox.mkdir(parents=True, exist_ok=True)
    written: list[str] = []
    errors: list[str] = []
    for f in files[:100]:
        name = Path(str(f.get("name") or "")).name
        if not name.lower().endswith(".pdf"):
            errors.append(f"{name}: 不是 PDF 文件")
            continue
        name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip().rstrip(". ")
        if not name:
            errors.append("空文件名")
            continue
        raw = base64.b64decode(str(f.get("data_base64") or ""), validate=True)
        if not raw.startswith(b"%PDF"):
            errors.append(f"{name}: 文件头不是 PDF")
            continue
        target = inbox / name
        stem, suffix = target.stem, target.suffix
        i = 2
        while target.exists():
            target = inbox / f"{stem}_{i}{suffix}"
            i += 1
        target.write_bytes(raw)
        written.append(target.name)
    return {"written": written, "errors": errors}


def scan_inbox(_args: dict[str, Any] | None = None) -> dict[str, Any]:
    events = get_service().scan_inbox()
    scan_errors = [e for e in events if e.get("action") == "error"]
    return {
        "ok": not scan_errors,
        "events": events,
        "errors": [f"{e.get('file')}: {e.get('error')}" for e in scan_errors],
    }


def upload_pdfs(args: dict[str, Any]) -> dict[str, Any]:
    up = write_upload_files(args)
    scan = scan_inbox({})
    state = get_state()
    return {
        "written": up["written"],
        "errors": up["errors"],
        "scan": scan,
        "inbox": state["inbox"],
        "stats": state["stats"],
    }


def _find_node_line(lines: list[str], code: str) -> tuple[int, int] | None:
    """Return (line_index, indent) of `- code: "XX"` or `- {code: "XX"`."""
    for i, line in enumerate(lines):
        m = re.match(r"^(\s*)-\s+(?:\{\s*)?code:\s*[\"']?([^\"',}\s]+)", line)
        if m and m.group(2) == code:
            return i, len(m.group(1))
    return None


def _children_range(lines: list[str], parent_line: int, parent_indent: int) -> tuple[int, int] | None:
    """Find the children: line and the end index (exclusive) of its list block."""
    i = parent_line + 1
    while i < len(lines):
        line = lines[i]
        if not line.strip():
            i += 1
            continue
        indent = len(line) - len(line.lstrip(" "))
        if indent <= parent_indent:
            return None
        if re.match(r"^\s*children:\s*$", line):
            child_indent = indent + 2
            j = i + 1
            last = j
            while j < len(lines):
                cur = lines[j]
                if not cur.strip():
                    j += 1
                    continue
                cur_indent = len(cur) - len(cur.lstrip(" "))
                if cur_indent < child_indent:
                    break
                if cur_indent == child_indent and not cur.lstrip().startswith("- "):
                    break
                last = j + 1
                j += 1
            return i, last
        # reached next sibling or shallower block before children:
        if re.match(r"^\s*-\s+", line) and indent == parent_indent:
            return None
        i += 1
    return None


def _validate_category_name(name: str) -> None:
    if not name:
        raise ValueError("分类名称不能为空")
    if ILLEGAL.search(name) or name.endswith((".", " ")):
        raise ValueError("分类名称含有不能用于文件夹的字符，或不能以点/空格结尾")


def _insert_category_into_text(text: str, parent: str, name: str, description: str) -> tuple[str, str]:
    """Return (new_text, code) with one category inserted; does not write disk."""
    _validate_category_name(name)
    raw = yaml.safe_load(text)
    if not isinstance(raw, dict) or not isinstance(raw.get("domains"), list):
        raise ValueError("taxonomy.yaml 格式不正确")
    nodes = {str(n["code"]): n for n in iter_nodes(raw)}
    if parent and parent not in nodes:
        raise ValueError(f"未知父分类：{parent}")

    siblings = [nodes[parent].get("children") or []] if parent else [raw["domains"]]
    sib_nodes = siblings[0]
    if any(str(s.get("name", "")).strip().casefold() == name.casefold() for s in sib_nodes):
        raise ValueError(f"同级已存在同名分类：{name}")

    if parent:
        prefix = parent + "."
        nums = [int(str(s["code"]).split(".")[-1]) for s in sib_nodes
                if str(s.get("code", "")).startswith(prefix)]
        seg = max(nums, default=0) + 1
        width = len(str(sib_nodes[0]["code"]).split(".")[-1]) if sib_nodes else 2
        code = f"{prefix}{seg:0{width}d}"
    else:
        nums = [int(str(n["code"])) for n in raw["domains"]]
        seg = max(nums, default=0) + 1
        width = len(str(raw["domains"][0]["code"])) if raw["domains"] else 2
        code = f"{seg:0{width}d}"

    lines = text.splitlines(keepends=True)
    newline = "\r\n" if "\r\n" in text else "\n"
    entry = "{code: " + json.dumps(code, ensure_ascii=False) + ", name: " + json.dumps(name, ensure_ascii=False)
    if description:
        entry += ", description: " + json.dumps(description, ensure_ascii=False)
    entry += "}"

    if parent:
        loc = _find_node_line(lines, parent)
        if not loc:
            raise ValueError(f"无法在 taxonomy.yaml 中定位父分类 {parent}")
        p_line, p_indent = loc
        rng = _children_range(lines, p_line, p_indent)
        if rng:
            _, end = rng
            lines.insert(end, " " * (p_indent + 4) + "- " + entry + newline)
        else:
            # append children block right after the parent's own lines
            parent_text = lines[p_line].lstrip()
            if parent_text.startswith("- {") and parent_text.rstrip().endswith("}"):
                data = yaml.safe_load("{" + parent_text[3:].rstrip().rstrip("}").strip() + "}")
                if isinstance(data, dict):
                    field_indent = " " * (p_indent + 2)
                    expanded = [" " * p_indent + "- code: " + json.dumps(str(data.get("code", "")), ensure_ascii=False) + newline]
                    for key in ("name", "description"):
                        if data.get(key):
                            expanded.append(field_indent + key + ": " + json.dumps(str(data[key]), ensure_ascii=False) + newline)
                    lines[p_line:p_line + 1] = expanded
                    insert_at = p_line + len(expanded)
                else:
                    insert_at = p_line + 1
            else:
                insert_at = p_line + 1
                while insert_at < len(lines) and not lines[insert_at].lstrip().startswith("- ") and lines[insert_at].strip():
                    insert_at += 1
            lines.insert(insert_at, " " * (p_indent + 2) + "children:" + newline)
            lines.insert(insert_at + 1, " " * (p_indent + 4) + "- " + entry + newline)
    else:
        # add a top-level domain at the end of the domains block
        start = None
        for i, line in enumerate(lines):
            if re.match(r"^domains:\s*$", line):
                start = i
                break
        if start is None:
            raise ValueError("taxonomy.yaml 缺少 domains: 段")
        # beta.11 fix: anchor at the END of the whole block, not the last
        # `- code:` line — anchoring on the code line inserted the new domain
        # between the previous domain's code and name, corrupting it.
        last = start + 1
        for i in range(start + 1, len(lines)):
            line = lines[i]
            if line.strip() and not line.startswith(" "):
                break
            last = i + 1
        lines.insert(last, "  - code: " + json.dumps(code, ensure_ascii=False) + newline)
        lines.insert(last + 1, "    name: " + json.dumps(name, ensure_ascii=False) + newline)
        if description:
            lines.insert(last + 2, "    description: " + json.dumps(description, ensure_ascii=False) + newline)

    return "".join(lines), code


def _render_taxonomy_doc() -> None:
    """Refresh docs/TAXONOMY.md once (best-effort subprocess)."""
    if os.environ.get("BIOLIT_SKIP_DOC_RENDER") == "1":
        return
    try:
        subprocess.run([sys.executable, str(PROJECT_DIR / "scripts" / "render_taxonomy_doc.py")],
                       cwd=str(PROJECT_DIR), env=os.environ.copy(), capture_output=True, timeout=60)
    except Exception:  # noqa: BLE001
        pass


def _finalize_taxonomy_change(old_text: str, new_text: str) -> None:
    atomic_write_text(taxonomy_path(), new_text)
    try:
        Taxonomy.load(taxonomy_path())
        get_service().tax()
    except Exception as exc:  # noqa: BLE001
        atomic_write_text(taxonomy_path(), old_text)
        raise ValueError("新增分类校验失败，已回滚：" + str(exc)) from exc
    get_service().init(materialize=True)
    _render_taxonomy_doc()


def add_category(args: dict[str, Any]) -> dict[str, Any]:
    parent = str(args.get("parent") or "").strip()
    name = str(args.get("name") or "").strip()
    description = str(args.get("description") or "").strip()
    _validate_category_name(name)
    old_text = taxonomy_path().read_text(encoding="utf-8")
    new_text, code = _insert_category_into_text(old_text, parent, name, description)
    _finalize_taxonomy_change(old_text, new_text)
    return {"code": code, "name": name, "parent": parent, "state": get_state()}


def add_categories(args: dict[str, Any]) -> dict[str, Any]:
    """Add a parent category and its children in one pass.

    All edits happen in memory; the taxonomy is written/validated/materialized
    and docs are rendered exactly once at the end.
    """
    parent = str(args.get("parent") or "").strip()
    name = str(args.get("name") or "").strip()
    description = str(args.get("description") or "").strip()
    children = args.get("children") or []
    _validate_category_name(name)
    old_text = taxonomy_path().read_text(encoding="utf-8")
    text, code = _insert_category_into_text(old_text, parent, name, description)
    created = [{"code": code, "name": name, "parent": parent}]
    errors: list[str] = []
    for raw_child in children[:12]:
        if isinstance(raw_child, dict):
            cname = str(raw_child.get("name") or "").strip()
            cdesc = str(raw_child.get("description") or "").strip()
        else:
            cname = str(raw_child or "").strip()
            cdesc = ""
        if not cname:
            continue
        try:
            text, ccode = _insert_category_into_text(text, code, cname, cdesc)
            created.append({"code": ccode, "name": cname, "parent": code})
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{cname}: {exc}")
    _finalize_taxonomy_change(old_text, text)
    return {"code": code, "name": name, "parent": parent, "created": created,
            "errors": errors, "state": get_state()}


def _optional_year(args: dict[str, Any]) -> int | None:
    raw = args.get("year")
    if raw is None:
        return None
    if isinstance(raw, str) and not raw.strip():
        return None
    return int(raw)


def classify(args: dict[str, Any]) -> dict[str, Any]:
    uid = str(args.get("uid") or "").strip()
    primary = str(args.get("primary") or "").strip()
    if not uid or not primary:
        raise ValueError("需要论文编号 uid 和主分区 primary")
    svc = get_service()
    res = svc.classify(
        uid,
        primary,
        tags=[str(t).strip() for t in (args.get("tags") or []) if str(t).strip()],
        title=args.get("title") or None,
        authors=args.get("authors") or None,
        year=_optional_year(args),
        venue=args.get("venue") or None,
        doi=args.get("doi") or None,
        paper_type=args.get("paper_type") or None,
        read_status=args.get("read_status") or None,
        importance=args.get("importance") or None,
    )
    # Deliberately no get_state() here: batch callers refresh once at the end.
    return {
        "paper_uid": res["paper_uid"],
        "primary": res["primary_category"],
        "tags_added": res["tags_added"],
        "folder": res["folder"],
    }


def update(args: dict[str, Any]) -> dict[str, Any]:
    uid = str(args.get("uid") or "").strip()
    if not uid:
        raise ValueError("缺少论文编号 uid")
    svc = get_service()
    res = svc.update(
        uid,
        title=args.get("title"),
        authors=args.get("authors"),
        abstract=args.get("abstract"),
        year=_optional_year(args),
        venue=args.get("venue"),
        doi=args.get("doi"),
        paper_type=args.get("paper_type"),
        read_status=args.get("read_status"),
        importance=args.get("importance"),
        add_tags=args.get("add_tags") or [],
        remove_tags=args.get("remove_tags") or [],
    )
    return {"result": res, "state": get_state()}


def delete_paper(args: dict[str, Any]) -> dict[str, Any]:
    uid = str(args.get("uid") or "").strip()
    if not uid:
        raise ValueError("缺少论文编号 uid")
    res = get_service().delete_paper(uid)
    return {"result": res, "state": get_state()}


def get_note(args: dict[str, Any]) -> dict[str, Any]:
    p = get_paper(args)["paper"]
    return {"uid": p["uid"], "note": p["note"], "title": p["title"]}


def save_note(args: dict[str, Any]) -> dict[str, Any]:
    p = get_paper(args)["paper"]
    note_path = Path(p["note_path"])
    atomic_write_text(note_path, str(args.get("text") or ""))
    res = get_service().reindex(p["uid"])
    return {"saved": True, "reindex": {"ok": True, **res}}


def get_ai_context(args: dict[str, Any]) -> dict[str, Any]:
    """Everything needed to suggest a primary category: metadata, first-page text, leaves."""
    p = get_paper(args)["paper"]
    conn = db_connect()
    try:
        row = conn.execute("SELECT paper_id, abstract FROM papers WHERE uid = ?", (p["uid"],)).fetchone()
        abstract = row["abstract"] if row else ""
        page1 = conn.execute(
            "SELECT text FROM paper_pages WHERE paper_id = ? AND page_no = 1", (row["paper_id"],)
        ).fetchone() if row else None
        first_page = (page1["text"] if page1 else "")[:6000]
    finally:
        conn.close()
    tax = get_service().tax()
    leaves = [
        {
            "code": cat.code,
            "path_label": " > ".join(cat.path_names),
            "description": cat.description or "",
        }
        for cat in tax.leaves()
    ]
    return {"paper": p, "abstract": abstract, "first_page": first_page, "leaves": leaves}


def init_data_dir(args: dict[str, Any]) -> dict[str, Any]:
    """Create/verify the chosen main folder, its taxonomy subfolders and SQLite DB."""
    target = str(args.get("path") or "").strip()
    if target:
        p = Path(target).expanduser().resolve()
        if not p.is_dir():
            raise ValueError(f"目标文件夹不存在：{p}")
    summary = get_service().init(materialize=True)
    res = {"ok": True, "summary": summary}
    count = 0
    lib = data_dir() / "10_library"
    if lib.is_dir():
        count = sum(1 for _ in lib.rglob("*") if _.is_dir())
    return {
        "data_dir": str(data_dir()),
        "library_dir": str(lib),
        "inbox_dir": str(data_dir() / "00_inbox"),
        "folder_count": count,
        "init": res,
        "state": get_state(),
    }


def open_paper(args: dict[str, Any]) -> dict[str, Any]:
    p = get_paper(args)["paper"]
    if not p["pdf_exists"]:
        raise ValueError("PDF 文件不存在")
    pdf_abs = p["pdf_abs"]
    errors: list[str] = []
    try:
        os.startfile(pdf_abs)  # type: ignore[attr-defined]
        return {"opened": p["uid"], "method": "startfile", "pdf_abs": pdf_abs}
    except Exception as exc:  # noqa: BLE001
        errors.append(f"startfile: {exc}")
    if os.name == "nt":
        # Explorer resolves the OS file association from a file URI.
        from urllib.parse import quote
        uri = "file:///" + quote(pdf_abs.replace("\\", "/"), safe="/:")
        try:
            proc = subprocess.run(["explorer.exe", uri], capture_output=True, text=True, timeout=15)
            if proc.returncode in (0, 1):  # 1 = Explorer delegated to running shell
                return {"opened": p["uid"], "method": "explorer", "pdf_abs": pdf_abs}
            errors.append(f"explorer exit {proc.returncode}: {proc.stderr.strip()}")
        except Exception as exc:  # noqa: BLE001
            errors.append(f"explorer: {exc}")
    raise ValueError("无法启动系统 PDF 程序：" + "; ".join(errors))


def get_reading_context(args: dict[str, Any]) -> dict[str, Any]:
    """Paper metadata, per-page text (for cited AI answers), and related papers.

    Optional args for lightweight callers:
      include_related (default True): false skips the O(N) related-paper scan
      max_pages: return at most this many pages (from the start / page_from)
      page_from / page_to: inclusive 1-based page range
    """
    p = get_paper(args)["paper"]
    include_related = args.get("include_related", True) is not False
    max_pages = None
    if args.get("max_pages") not in (None, ""):
        max_pages = max(1, int(args.get("max_pages")))
    page_from = None
    if args.get("page_from") not in (None, ""):
        page_from = max(1, int(args.get("page_from")))
    page_to = None
    if args.get("page_to") not in (None, ""):
        page_to = max(1, int(args.get("page_to")))
    conn = db_connect()
    try:
        row = conn.execute("SELECT paper_id, abstract FROM papers WHERE uid = ?", (p["uid"],)).fetchone()
        abstract = (row["abstract"] if row else "") or ""
        pages: list[dict[str, Any]] = []
        if row:
            sql = "SELECT page_no, text FROM paper_pages WHERE paper_id = ?"
            params: list[Any] = [row["paper_id"]]
            if page_from is not None:
                sql += " AND page_no >= ?"
                params.append(page_from)
            if page_to is not None:
                sql += " AND page_no <= ?"
                params.append(page_to)
            sql += " ORDER BY page_no"
            if max_pages:
                sql += " LIMIT ?"
                params.append(max_pages)
            for r in conn.execute(sql, params):
                pages.append({"page_no": int(r["page_no"]), "text": r["text"] or ""})
        candidates = []
        if include_related and row:
            # beta.11: load every paper's tags with ONE query instead of one
            # query per paper (was N+1 — with thousands of papers this ran
            # thousands of SQLite round-trips on every reader open).
            tags_by_paper: dict[int, set[str]] = {}
            for t in conn.execute("SELECT paper_id, tag FROM paper_tags"):
                tags_by_paper.setdefault(int(t["paper_id"]), set()).add(str(t["tag"]).lower())
            own_tags = tags_by_paper.get(int(row["paper_id"]), set())
            for other in conn.execute("SELECT * FROM papers WHERE uid <> ?", (p["uid"],)):
                otags = tags_by_paper.get(int(other["paper_id"]), set())
                score = 0.0
                shared = sorted(own_tags & otags)
                score += len(shared) * 1.5
                same_cat = bool(p["primary_category"] and other["primary_category"] == p["primary_category"])
                if same_cat:
                    score += 3.0
                elif p["primary_category"] and other["primary_category"] and \
                        other["primary_category"].startswith(p["primary_category"].split(".")[0] + "."):
                    score += 1.0
                if p["venue"] and other["venue"] == p["venue"]:
                    score += 0.4
                if p["year"] and other["year"] == p["year"]:
                    score += 0.2
                if score <= 0:
                    continue
                candidates.append({
                    "uid": other["uid"], "title": other["title"] or "", "authors": other["authors"] or "",
                    "year": other["year"], "primary_category": other["primary_category"] or "",
                    "read_status": other["read_status"] or "", "score": round(score, 2),
                    "shared": shared[:6],
                })
            candidates.sort(key=lambda x: (-x["score"], str(x["year"] or "")))
        return {
            "paper": p,
            "abstract": abstract,
            "pages": pages,
            "related": candidates[:8],
            "page_count": p["page_count"] or len(pages),
        }
    finally:
        conn.close()


def _fts_terms(query: str) -> list[str]:
    parts = re.findall(r"[\w\u4e00-\u9fff\-]+", query or "", flags=re.UNICODE)
    seen: set[str] = set()
    out: list[str] = []
    for p in parts:
        low = p.lower()
        if low not in seen:
            seen.add(low)
            out.append(p)
        if len(out) >= 12:
            break
    return out


def _search_alias_map(args: dict[str, Any], conn: sqlite3.Connection) -> dict[str, list[str]]:
    """Merge built-in aliases (from index.js) with glossary_notes and custom glossary."""
    merged: dict[str, set[str]] = {}

    def add(a: Any, b: Any) -> None:
        ka, kb = str(a or "").strip().lower(), str(b or "").strip().lower()
        if not ka or not kb or ka == kb or len(ka) < 2 or len(kb) < 3:
            return
        merged.setdefault(ka, set()).add(kb)
        merged.setdefault(kb, set()).add(ka)

    raw = args.get("aliases")
    if isinstance(raw, dict):
        for k, vals in raw.items():
            if isinstance(vals, (list, tuple, set)):
                for v in vals:
                    add(k, v)
    for item in load_custom_glossary():
        add(item.get("abbr"), item.get("full"))
    try:
        for row in conn.execute("SELECT abbr, full_override FROM glossary_notes"):
            if row["full_override"]:
                add(row["abbr"], row["full_override"])
    except sqlite3.Error:
        pass
    return {k: sorted(v)[:6] for k, v in merged.items()}


def _expand_search_terms(terms: list[str], alias_map: dict[str, list[str]]) -> tuple[list[list[str]], list[str]]:
    """Expand each term with up to 2 aliases to keep recall high without noise."""
    norm = {k.lower(): v for k, v in (alias_map or {}).items()}
    groups: list[list[str]] = []
    expanded: list[str] = []
    seen: set[str] = set()
    for term in terms:
        extras: list[str] = []
        for alias in norm.get(term.strip().lower(), ()):
            low = str(alias).strip().lower()
            if low and low != term.strip().lower() and low not in extras:
                extras.append(low)
            if len(extras) >= 2:
                break
        groups.append([term] + extras)
        for x in extras:
            if x not in seen:
                seen.add(x)
                expanded.append(x)
    return groups, expanded


def search_papers(args: dict[str, Any]) -> dict[str, Any]:
    """Full-text / keyword search across metadata, notes and extracted PDF pages."""
    query = str(args.get("query") or "").strip()
    scope = str(args.get("scope") or "all")
    limit = max(1, min(50, int(args.get("limit") or 30)))
    terms = _fts_terms(query)
    conn = db_connect()
    try:
        alias_map = _search_alias_map(args, conn)
        groups, expanded_terms = _expand_search_terms(terms, alias_map)
        has_fts = bool(conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='papers_fts'"
        ).fetchone())
        rows: list[sqlite3.Row] = []
        used_mode = "like"
        if terms and has_fts and scope != "metadata":
            group_exprs = [
                "(" + " OR ".join('"' + x.replace('"', '""') + '"' for x in g) + ")"
                for g in groups
            ]
            exprs = [" AND ".join(group_exprs)]
            if len(group_exprs) > 1:
                exprs.append(" OR ".join(group_exprs))
            for expr in exprs:
                rows = list(conn.execute(
                    "SELECT p.*, snippet(papers_fts, -1, '[[', ']]', '…', 20) AS snippet, "
                    "bm25(papers_fts, 10.0, 4.0, 1.5, 2.0, 3.0, 4.0, 1.0) AS score "
                    "FROM papers_fts JOIN papers p ON p.paper_id = papers_fts.rowid "
                    "WHERE papers_fts MATCH ? ORDER BY score ASC, COALESCE(p.year, 0) DESC LIMIT ?",
                    (expr, limit),
                ))
                if rows:
                    used_mode = "all" if expr == exprs[0] else "any"
                    break
        elif terms:
            clauses = []
            params: list[Any] = []
            for g in groups[:6]:
                group_sql = []
                for x in g:
                    like = "%" + x.replace("%", r"\%").replace("_", r"\_") + "%"
                    group_sql.append(
                        "(p.title LIKE ? ESCAPE '\\' OR p.authors LIKE ? ESCAPE '\\' "
                        "OR p.venue LIKE ? ESCAPE '\\' OR p.doi LIKE ? ESCAPE '\\' "
                        "OR p.abstract LIKE ? ESCAPE '\\' OR EXISTS ("
                        "SELECT 1 FROM paper_tags pt WHERE pt.paper_id = p.paper_id AND pt.tag LIKE ? ESCAPE '\\'))"
                    )
                    params.extend([like] * 6)
                clauses.append("(" + " OR ".join(group_sql) + ")")
            rows = list(conn.execute(
                "SELECT p.*, '' AS snippet, NULL AS score FROM papers p WHERE " +
                (" OR ".join(clauses) if scope == "metadata" else " AND ".join(clauses)) +
                " ORDER BY COALESCE(p.year, 0) DESC, p.updated_at DESC LIMIT ?",
                [*params, limit],
            ))
        else:
            rows = list(conn.execute(
                "SELECT p.*, '' AS snippet, NULL AS score FROM papers p "
                "ORDER BY COALESCE(p.year, 0) DESC, p.updated_at DESC LIMIT ?", (limit,)
            ))
        tag_map: dict[int, list[str]] = {}
        ids = [r["paper_id"] for r in rows]
        if ids:
            ph = ",".join("?" for _ in ids)
            for t in conn.execute(f"SELECT paper_id, tag_type, tag FROM paper_tags WHERE paper_id IN ({ph})", ids):
                tag_map.setdefault(t["paper_id"], []).append(f"{t['tag_type']}:{t['tag']}")
        page_hits: dict[int, list[int]] = {}
        low_terms = [t.lower() for g in groups for t in g] if terms else []
        if low_terms and ids:
            # beta.11: let SQLite filter the hit pages instead of shipping every
            # page of every matched paper to Python (was megabytes per search).
            like_terms: list[str] = []
            for t in low_terms:
                like = "%" + t.replace("%", r"\%").replace("_", r"\_") + "%"
                if like not in like_terms:
                    like_terms.append(like)
            ph = ",".join("?" for _ in ids)
            cond = " OR ".join(["lower(text) LIKE ? ESCAPE '\\'"] * len(like_terms))
            for pg in conn.execute(
                f"SELECT paper_id, page_no FROM paper_pages "
                f"WHERE paper_id IN ({ph}) AND ({cond}) ORDER BY paper_id, page_no",
                [*ids, *like_terms],
            ):
                if len(page_hits.get(pg["paper_id"], [])) < 6:
                    page_hits.setdefault(int(pg["paper_id"]), []).append(int(pg["page_no"]))
        results = []
        for r in rows:
            d = paper_row(r, tag_map.get(r["paper_id"], []))
            d["snippet"] = r["snippet"] or ""
            d["match_pages"] = page_hits.get(r["paper_id"], [])
            d["score"] = round(float(r["score"]), 4) if r["score"] is not None else None
            results.append(d)
        return {"query": query, "scope": scope, "match_mode": used_mode,
                "expanded_terms": expanded_terms,
                "total": len(results), "results": results}
    finally:
        conn.close()


def _split_authors(raw: str) -> list[str]:
    s = re.sub(r"\s+", " ", raw or "").strip()
    if not s:
        return []
    parts = re.split(r";|，|,|\s+and\s+|&", s, flags=re.IGNORECASE)
    return [p.strip(" .") for p in parts if p.strip(" .")]


def _bib_escape(s: str) -> str:
    return re.sub(r"([{}])", r"\\\1", str(s or ""))


def export_citations(args: dict[str, Any]) -> dict[str, Any]:
    """Export selected papers (or all papers) as BibTeX or RIS."""
    fmt = str(args.get("format") or "bibtex").lower()
    if fmt not in ("bibtex", "ris"):
        raise ValueError("引用格式仅支持 bibtex 或 ris")
    uids = args.get("uids")
    conn = db_connect()
    try:
        if isinstance(uids, list) and uids:
            ph = ",".join("?" for _ in uids)
            rows = list(conn.execute(f"SELECT * FROM papers WHERE uid IN ({ph})", [str(u) for u in uids]))
            order = {str(u): i for i, u in enumerate(uids)}
            rows.sort(key=lambda r: order.get(r["uid"], 9999))
        else:
            rows = list(conn.execute(
                "SELECT * FROM papers ORDER BY COALESCE(year, 0) DESC, added_at DESC"
            ))
        out: list[str] = []
        used_keys: set[str] = set()
        for r in rows:
            authors = _split_authors(r["authors"])
            title = (r["title"] or r["uid"] or "").strip()
            year = str(r["year"] or "")
            venue = (r["venue"] or "").strip()
            doi = (r["doi"] or "").strip()
            if fmt == "bibtex":
                surname = re.sub(r"[^A-Za-z0-9]", "", authors[0].split()[-1]).lower() if authors else "unknown"
                first_word = re.sub(r"[^A-Za-z0-9]", "", title.split()[0]).lower() if title else "paper"
                key = (surname + (year or "nd") + first_word) or "paper"
                base, n = key, 2
                while key in used_keys:
                    key = base + str(n)
                    n += 1
                used_keys.add(key)
                lines = ["@article{" + key + ","]
                lines.append("  title = {" + _bib_escape(title) + "},")
                if authors:
                    lines.append("  author = {" + " and ".join(_bib_escape(a) for a in authors) + "},")
                if year:
                    lines.append("  year = {" + _bib_escape(year) + "},")
                if venue:
                    lines.append("  journal = {" + _bib_escape(venue) + "},")
                if doi:
                    lines.append("  doi = {" + _bib_escape(doi) + "},")
                lines.append("  note = {BioLit UID: " + str(r["uid"]) + "}")
                lines.append("}")
                out.append("\n".join(lines))
            else:
                ptype = str(r["paper_type"] or "").lower()
                ty = "JOUR" if ("article" in ptype or not ptype) else ("CONF" if "conference" in ptype else "GEN")
                lines = ["TY  - " + ty, "TI  - " + title]
                for a in authors:
                    lines.append("AU  - " + a)
                if year:
                    lines.append("PY  - " + year)
                if venue:
                    lines.append("JO  - " + venue)
                if doi:
                    lines.append("DO  - " + doi)
                lines.append("ID  - " + str(r["uid"]))
                lines.append("ER  - ")
                out.append("\n".join(lines))
        return {"format": fmt, "count": len(out), "text": ("\n\n" if fmt == "bibtex" else "\n").join(out)}
    finally:
        conn.close()


def glossary_path() -> Path:
    return data_dir() / "_data" / "glossary.json"


def load_custom_glossary() -> list[dict[str, Any]]:
    try:
        raw = json.loads(glossary_path().read_text(encoding="utf-8"))
        items = raw.get("terms") if isinstance(raw, dict) else raw
        out = []
        for it in items or []:
            if isinstance(it, dict) and str(it.get("abbr") or "").strip():
                out.append({
                    "abbr": str(it.get("abbr") or "").strip()[:32],
                    "full": str(it.get("full") or "").strip()[:240],
                    "note": str(it.get("note") or "").strip()[:240],
                })
        return out
    except Exception:
        return []


def save_glossary(args: dict[str, Any]) -> dict[str, Any]:
    terms = load_custom_glossary()
    action = str(args.get("action") or "replace")
    if action == "add":
        abbr = str(args.get("abbr") or "").strip()[:32]
        full = str(args.get("full") or "").strip()[:240]
        note = str(args.get("note") or "").strip()[:240]
        if not abbr:
            raise ValueError("请填写缩写或术语")
        terms = [t for t in terms if t["abbr"].lower() != abbr.lower()]
        terms.append({"abbr": abbr, "full": full, "note": note})
    elif action == "remove":
        abbr = str(args.get("abbr") or "").strip().lower()
        terms = [t for t in terms if t["abbr"].lower() != abbr]
    else:
        incoming = args.get("terms")
        if not isinstance(incoming, list):
            raise ValueError("terms 必须是列表")
        terms = []
        for it in incoming:
            if isinstance(it, dict) and str(it.get("abbr") or "").strip():
                terms.append({
                    "abbr": str(it.get("abbr") or "").strip()[:32],
                    "full": str(it.get("full") or "").strip()[:240],
                    "note": str(it.get("note") or "").strip()[:240],
                })
    terms.sort(key=lambda x: x["abbr"].lower())
    path = glossary_path()
    atomic_write_text(path, json.dumps({"terms": terms}, ensure_ascii=False, indent=2))
    return {"terms": terms}


_ABBREV_DEF = re.compile(
    r"([A-Za-z][A-Za-z0-9\-/&+' ]{2,90}?)\s*[（(]\s*([A-Z]{2,10}(?:-[A-Z0-9]{1,6})?)\s*[)）]"
)


def ensure_glossary_notes(conn: sqlite3.Connection) -> None:
    conn.execute(
        """CREATE TABLE IF NOT EXISTS glossary_notes (
            abbr TEXT PRIMARY KEY,
            full_override TEXT NOT NULL DEFAULT '',
            explanation TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT 'auto',
            updated_at TEXT NOT NULL
        )"""
    )
    conn.commit()


def load_glossary_notes(conn: sqlite3.Connection) -> dict[str, dict[str, str]]:
    ensure_glossary_notes(conn)
    out: dict[str, dict[str, str]] = {}
    for r in conn.execute(
        "SELECT abbr, full_override, explanation, source FROM glossary_notes"
    ):
        out[str(r["abbr"]).lower()] = {
            "full_override": str(r["full_override"] or ""),
            "explanation": str(r["explanation"] or ""),
            "source": str(r["source"] or "auto"),
        }
    return out


def save_glossary_notes(args: dict[str, Any]) -> dict[str, Any]:
    """Persist short glossary explanations / manual full-form overrides."""
    items = args.get("items")
    if not isinstance(items, list):
        items = [args]
    conn = db_connect()
    try:
        existing = load_glossary_notes(conn)
        for it in items:
            if not isinstance(it, dict):
                continue
            abbr = str(it.get("abbr") or "").strip()[:32]
            if not abbr:
                continue
            low = abbr.lower()
            prev = existing.get(low, {"full_override": "", "explanation": "", "source": "auto"})
            full_override = prev["full_override"]
            if "full" in it:
                full_override = str(it.get("full") or "").strip()[:240]
            explanation = prev["explanation"]
            if "explanation" in it:
                explanation = str(it.get("explanation") or "").strip()[:240]
            source = str(it.get("source") or prev["source"] or "auto")
            if source not in ("auto", "manual"):
                source = "auto"
            # Never let an automatic batch overwrite a manual edit.
            if source == "auto" and prev["source"] == "manual":
                if not full_override and not explanation:
                    continue
                if "explanation" in it:
                    explanation = prev["explanation"]
            if not full_override and not explanation:
                conn.execute("DELETE FROM glossary_notes WHERE abbr = ?", (low,))
                existing.pop(low, None)
            else:
                conn.execute(
                    """INSERT INTO glossary_notes
                       (abbr, full_override, explanation, source, updated_at)
                       VALUES (?, ?, ?, ?, ?)
                       ON CONFLICT(abbr) DO UPDATE SET
                         full_override=excluded.full_override,
                         explanation=excluded.explanation,
                         source=excluded.source,
                         updated_at=excluded.updated_at""",
                    (low, full_override, explanation, source,
                     datetime.now(timezone.utc).isoformat()),
                )
                existing[low] = {
                    "full_override": full_override, "explanation": explanation, "source": source,
                }
        conn.commit()
        return {"ok": True, "count": len(existing)}
    finally:
        conn.close()


_GLOSSARY_CACHE: dict[str, Any] = {"key": None, "terms": None, "total": 0, "custom_count": 0}


def get_glossary(args: dict[str, Any]) -> dict[str, Any]:
    """Extract abbreviation definitions from extracted PDF text + custom terms."""
    query = str(args.get("query") or "").strip().lower()
    uid = str(args.get("uid") or "").strip()
    custom = load_custom_glossary()
    conn = db_connect()
    try:
        ensure_glossary_notes(conn)
        gp = glossary_path()
        try:
            gstat = gp.stat()
            gsig = (gstat.st_mtime_ns, gstat.st_size)
        except OSError:
            gsig = (0, 0)
        sig_row = conn.execute(
            "SELECT COUNT(*) AS c, COALESCE(MAX(rowid), 0) AS m FROM paper_pages"
            + (" WHERE paper_id IN (SELECT paper_id FROM papers WHERE uid = ?)" if uid else ""),
            (uid,) if uid else (),
        ).fetchone()
        note_sig = conn.execute(
            "SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS m FROM glossary_notes"
        ).fetchone()
        cache_key = (uid, sig_row["c"], sig_row["m"], gsig, note_sig["c"], note_sig["m"])
        if _GLOSSARY_CACHE["key"] == cache_key and _GLOSSARY_CACHE["terms"] is not None:
            terms = _GLOSSARY_CACHE["terms"]
            if query:
                terms = [t for t in terms if query in t["abbr"].lower() or query in t["full"].lower()
                         or query in t.get("note", "").lower() or query in t.get("explanation", "").lower()]
            return {"terms": terms[:400], "total": _GLOSSARY_CACHE["total"],
                    "custom_count": _GLOSSARY_CACHE["custom_count"]}
        merged: dict[str, dict[str, Any]] = {}
        for c in custom:
            merged[c["abbr"].lower()] = {
                "abbr": c["abbr"], "full": c["full"], "note": c.get("note", ""),
                "explanation": "", "note_source": "",
                "count": 0, "papers": [], "custom": True,
            }
        notes = load_glossary_notes(conn)
        rows = list(conn.execute(
            "SELECT p.uid, pg.page_no, pg.text FROM paper_pages pg "
            "JOIN papers p ON p.paper_id = pg.paper_id "
            + ("WHERE p.uid = ? " if uid else "")
            + "ORDER BY pg.page_no LIMIT 3000",
            (uid,) if uid else (),
        ))
        for r in rows:
            text = r["text"] or ""
            for m in _ABBREV_DEF.finditer(text):
                full = re.sub(r"\s+", " ", m.group(1)).strip(" -–—,:;")
                full = re.sub(r"^(?:and|or|with|in|for|from|by|to|using|as|at|of|the|a|an)\s+", "", full, flags=re.IGNORECASE)
                abbr = m.group(2).strip()
                if len(full) < 3 or len(full) > 90 or re.match(r"^(?:We|Our|This study|These results)\b", full):
                    continue
                low = abbr.lower()
                item = merged.get(low)
                if item is None:
                    item = {"abbr": abbr, "full": full, "note": "",
                            "explanation": "", "note_source": "",
                            "count": 0, "papers": [], "custom": False}
                    merged[low] = item
                elif not item["full"]:
                    item["full"] = full
                if r["uid"] not in item["papers"] and len(item["papers"]) < 4:
                    item["papers"].append(r["uid"])
        # 单次扫描统计缩写在正文中的真实出现频次
        keys = [k for k, v in merged.items() if not v["custom"] and re.fullmatch(r"[A-Za-z0-9\-]+", k)]
        if keys:
            freq_re = re.compile(r"\b(?:" + "|".join(re.escape(k.upper()) for k in keys) + r")\b", re.IGNORECASE)
            for r in rows:
                for m in freq_re.finditer(r["text"] or ""):
                    it = merged.get(m.group(0).lower())
                    if it and not it["custom"]:
                        it["count"] += 1
        for low, x in merged.items():
            n = notes.get(low)
            if not n:
                continue
            if n.get("full_override") and not x.get("custom"):
                x["full"] = n["full_override"]
            x["explanation"] = n.get("explanation", "")
            x["note_source"] = n.get("source", "auto")
        terms = sorted(merged.values(), key=lambda x: (not x["custom"], -x["count"], x["abbr"].lower()))
        _GLOSSARY_CACHE.update({
            "key": cache_key, "terms": terms, "total": len(terms), "custom_count": len(custom),
        })
        if query:
            terms = [t for t in terms if query in t["abbr"].lower() or query in t["full"].lower()
                     or query in t.get("note", "").lower() or query in t.get("explanation", "").lower()]
        return {"terms": terms[:400], "total": len(terms), "custom_count": len(custom)}
    finally:
        conn.close()


# —— 项目（跨分类论文集合：只引用 uid，不移动/复制 PDF 文件）——

def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def ensure_project_tables(conn: sqlite3.Connection) -> None:
    conn.execute("""
        CREATE TABLE IF NOT EXISTS projects (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            description TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        )
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS project_papers (
            project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            uid TEXT NOT NULL,
            note TEXT NOT NULL DEFAULT '',
            sort_order INTEGER NOT NULL DEFAULT 0,
            added_at TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (project_id, uid)
        )
    """)
    conn.commit()


def _project_payload(conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
    items = conn.execute(
        "SELECT uid, note, sort_order, added_at FROM project_papers WHERE project_id = ? ORDER BY sort_order, added_at, uid",
        (row["id"],),
    ).fetchall()
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"] or "",
        "created_at": row["created_at"] or "",
        "updated_at": row["updated_at"] or "",
        "paper_count": len(items),
        "uids": [it["uid"] for it in items],
        "items": [dict(it) for it in items],
    }


def _clean_project_name(raw: Any) -> str:
    name = str(raw or "").replace("\x00", "").strip()
    if not name:
        raise ValueError("请填写项目名称")
    if len(name) > 60:
        raise ValueError("项目名称不能超过 60 个字符")
    return name


def _get_project_row(conn: sqlite3.Connection, args: dict[str, Any]) -> sqlite3.Row:
    pid = args.get("id")
    name = str(args.get("name") or "").strip()
    row = None
    if pid not in (None, ""):
        try:
            row = conn.execute("SELECT * FROM projects WHERE id = ?", (int(pid),)).fetchone()
        except (TypeError, ValueError):
            row = None
    elif name:
        row = conn.execute("SELECT * FROM projects WHERE name = ?", (name,)).fetchone()
    if row is None:
        raise ValueError("找不到指定项目")
    return row


def list_projects(_args: dict[str, Any]) -> dict[str, Any]:
    conn = db_connect()
    try:
        ensure_project_tables(conn)
        rows = conn.execute("SELECT * FROM projects ORDER BY created_at ASC, id ASC").fetchall()
        return {"projects": [_project_payload(conn, r) for r in rows]}
    finally:
        conn.close()


def create_project(args: dict[str, Any]) -> dict[str, Any]:
    name = _clean_project_name(args.get("name"))
    desc = str(args.get("description") or "").strip()[:500]
    conn = db_connect()
    try:
        ensure_project_tables(conn)
        now = _now_iso()
        try:
            cur = conn.execute(
                "INSERT INTO projects (name, description, created_at, updated_at) VALUES (?, ?, ?, ?)",
                (name, desc, now, now),
            )
        except sqlite3.IntegrityError:
            raise ValueError(f"项目「{name}」已存在")
        conn.commit()
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (cur.lastrowid,)).fetchone()
        return {"project": _project_payload(conn, row)}
    finally:
        conn.close()


def update_project(args: dict[str, Any]) -> dict[str, Any]:
    conn = db_connect()
    try:
        ensure_project_tables(conn)
        row = _get_project_row(conn, args)
        name = _clean_project_name(args["name"]) if args.get("name") is not None else row["name"]
        desc = str(args["description"]).strip()[:500] if args.get("description") is not None else (row["description"] or "")
        try:
            conn.execute(
                "UPDATE projects SET name = ?, description = ?, updated_at = ? WHERE id = ?",
                (name, desc, _now_iso(), row["id"]),
            )
        except sqlite3.IntegrityError:
            raise ValueError(f"项目「{name}」已存在")
        conn.commit()
        updated = conn.execute("SELECT * FROM projects WHERE id = ?", (row["id"],)).fetchone()
        return {"project": _project_payload(conn, updated)}
    finally:
        conn.close()


def delete_project(args: dict[str, Any]) -> dict[str, Any]:
    conn = db_connect()
    try:
        ensure_project_tables(conn)
        row = _get_project_row(conn, args)
        conn.execute("DELETE FROM project_papers WHERE project_id = ?", (row["id"],))
        conn.execute("DELETE FROM projects WHERE id = ?", (row["id"],))
        conn.commit()
        return {"ok": True, "id": row["id"], "name": row["name"]}
    finally:
        conn.close()


def add_project_papers(args: dict[str, Any]) -> dict[str, Any]:
    conn = db_connect()
    try:
        ensure_project_tables(conn)
        row = _get_project_row(conn, args)
        raw_uids = args.get("uids") or ([args["uid"]] if args.get("uid") else [])
        uids: list[str] = []
        for u in raw_uids:
            s = str(u or "").strip()
            if s and s not in uids:
                uids.append(s)
        if not uids:
            raise ValueError("没有选择要加入的论文")
        existing = {r["uid"] for r in conn.execute(
            f"SELECT uid FROM papers WHERE uid IN ({','.join('?' for _ in uids)})", uids
        )}
        missing = [u for u in uids if u not in existing]
        valid = [u for u in uids if u in existing]
        last_order = conn.execute(
            "SELECT COALESCE(MAX(sort_order), 0) FROM project_papers WHERE project_id = ?", (row["id"],)
        ).fetchone()[0]
        now = _now_iso()
        added: list[str] = []
        for i, uid in enumerate(valid, 1):
            cur = conn.execute(
                "INSERT OR IGNORE INTO project_papers (project_id, uid, note, sort_order, added_at) VALUES (?, ?, '', ?, ?)",
                (row["id"], uid, last_order + i, now),
            )
            if cur.rowcount:
                added.append(uid)
        if added or valid:
            conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (now, row["id"]))
        conn.commit()
        updated = conn.execute("SELECT * FROM projects WHERE id = ?", (row["id"],)).fetchone()
        return {"ok": True, "added": added, "missing": missing, "project": _project_payload(conn, updated)}
    finally:
        conn.close()


def remove_project_paper(args: dict[str, Any]) -> dict[str, Any]:
    conn = db_connect()
    try:
        ensure_project_tables(conn)
        row = _get_project_row(conn, args)
        uid = str(args.get("uid") or "").strip()
        if not uid:
            raise ValueError("缺少论文编号 uid")
        conn.execute("DELETE FROM project_papers WHERE project_id = ? AND uid = ?", (row["id"], uid))
        conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (_now_iso(), row["id"]))
        conn.commit()
        updated = conn.execute("SELECT * FROM projects WHERE id = ?", (row["id"],)).fetchone()
        return {"ok": True, "uid": uid, "project": _project_payload(conn, updated)}
    finally:
        conn.close()


def get_taxonomy_info(_args: dict[str, Any] | None = None) -> dict[str, Any]:
    """Taxonomy content hash + leaf list for embedding-cache invalidation."""
    tax_file = taxonomy_path()
    content = tax_file.read_bytes()
    version = hashlib.sha256(content).hexdigest()
    tax = get_service().tax()
    leaves = [
        {
            "code": cat.code,
            "path_label": " > ".join(cat.path_names),
            "description": cat.description or "",
        }
        for cat in tax.leaves()
    ]
    return {"hash": version, "leaves": leaves, "count": len(leaves)}


def ensure_fulltext(args: dict[str, Any]) -> dict[str, Any]:
    uid = str(args.get("uid") or "").strip()
    if not uid:
        raise ValueError("缺少论文编号 uid")
    max_pages = int(args.get("max_pages") or 8)
    return get_service().ensure_fulltext(uid, max_pages=max_pages)


def _decode_vector(raw_b64: Any) -> tuple[bytes, int]:
    raw = base64.b64decode(str(raw_b64 or ""))
    if not raw or len(raw) % 4 != 0:
        raise ValueError("向量数据无效")
    return raw, len(raw) // 4


def embedding_cache_get(args: dict[str, Any]) -> dict[str, Any]:
    model_id = str(args.get("model_id") or "").strip()
    taxonomy_hash = str(args.get("taxonomy_hash") or "").strip()
    if not model_id or not taxonomy_hash:
        raise ValueError("缺少 model_id 或 taxonomy_hash")
    get_service().ensure_ready()
    conn = db_connect()
    try:
        rows = conn.execute(
            "SELECT code, dim, text_hash, vector FROM embedding_cache "
            "WHERE kind = 'leaf' AND model_id = ? AND taxonomy_hash = ?",
            (model_id, taxonomy_hash),
        ).fetchall()
        return {
            "items": [
                {
                    "code": r["code"],
                    "dim": int(r["dim"]),
                    "text_hash": r["text_hash"],
                    "vector": base64.b64encode(bytes(r["vector"])).decode("ascii"),
                }
                for r in rows
            ]
        }
    finally:
        conn.close()


def embedding_cache_put(args: dict[str, Any]) -> dict[str, Any]:
    model_id = str(args.get("model_id") or "").strip()
    taxonomy_hash = str(args.get("taxonomy_hash") or "").strip()
    if not model_id or not taxonomy_hash:
        raise ValueError("缺少 model_id 或 taxonomy_hash")
    items = args.get("items") or []
    if not isinstance(items, list) or not items:
        raise ValueError("items 必须是非空列表")
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows: list[tuple[Any, ...]] = []
    for item in items:
        code = str(item.get("code") or "").strip()
        if not code:
            raise ValueError("缺少分类 code")
        raw, dim = _decode_vector(item.get("vector"))
        rows.append((
            code, model_id, taxonomy_hash,
            str(item.get("text_hash") or ""), dim, sqlite3.Binary(raw), now,
        ))
    get_service().ensure_ready()
    conn = db_connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        # Replacing the whole leaf cache: a model/taxonomy switch invalidates it.
        conn.execute("DELETE FROM embedding_cache WHERE kind = 'leaf'")
        conn.executemany(
            "INSERT OR REPLACE INTO embedding_cache"
            "(kind, code, model_id, taxonomy_hash, text_hash, dim, vector, created_at) "
            "VALUES ('leaf', ?, ?, ?, ?, ?, ?, ?)",
            rows,
        )
        conn.commit()
        return {"count": len(rows)}
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def embedding_cache_clear(_args: dict[str, Any] | None = None) -> dict[str, Any]:
    get_service().ensure_ready()
    conn = db_connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("DELETE FROM embedding_cache")
        conn.commit()
        return {"cleared": True}
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


AI_CACHE_LIMIT = 2000


def ai_cache_get(args: dict[str, Any]) -> dict[str, Any]:
    scope = str(args.get("scope") or "").strip()
    text_hash = str(args.get("text_hash") or "").strip()
    mode = str(args.get("mode") or "")
    model_id = str(args.get("model_id") or "").strip()
    if not scope or not text_hash or not model_id:
        raise ValueError("缺少缓存键参数")
    get_service().ensure_ready()
    conn = db_connect()
    try:
        row = conn.execute(
            "SELECT value, meta_json, created_at FROM ai_cache "
            "WHERE scope = ? AND text_hash = ? AND mode = ? AND model_id = ?",
            (scope, text_hash, mode, model_id),
        ).fetchone()
        if not row:
            return {"hit": False, "item": None}
        return {
            "hit": True,
            "item": {
                "value": row["value"],
                "meta_json": row["meta_json"] or "",
                "created_at": row["created_at"],
            },
        }
    finally:
        conn.close()


def ai_cache_put(args: dict[str, Any]) -> dict[str, Any]:
    scope = str(args.get("scope") or "").strip()
    text_hash = str(args.get("text_hash") or "").strip()
    mode = str(args.get("mode") or "")
    model_id = str(args.get("model_id") or "").strip()
    value = str(args.get("value") or "")
    if not scope or not text_hash or not model_id:
        raise ValueError("缺少缓存键参数")
    if not value:
        raise ValueError("缓存内容为空")
    meta_json = str(args.get("meta_json") or "")
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    get_service().ensure_ready()
    conn = db_connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "INSERT OR REPLACE INTO ai_cache(scope, text_hash, mode, model_id, value, meta_json, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (scope, text_hash, mode, model_id, value, meta_json, now),
        )
        # Per-scope cap: keep the newest AI_CACHE_LIMIT rows.
        conn.execute(
            "DELETE FROM ai_cache WHERE scope = ? AND rowid NOT IN ("
            "SELECT rowid FROM ai_cache WHERE scope = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)",
            (scope, scope, AI_CACHE_LIMIT),
        )
        conn.commit()
        count = int(conn.execute("SELECT COUNT(*) FROM ai_cache WHERE scope = ?", (scope,)).fetchone()[0])
        return {"saved": True, "scope_rows": count}
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


METHODS = {
    "list_projects": list_projects,
    "create_project": create_project,
    "update_project": update_project,
    "delete_project": delete_project,
    "add_project_papers": add_project_papers,
    "remove_project_paper": remove_project_paper,
    "search_papers": search_papers,
    "export_citations": export_citations,
    "get_glossary": get_glossary,
    "save_glossary": save_glossary,
    "save_glossary_notes": save_glossary_notes,
    "get_reading_context": get_reading_context,
    "get_state": get_state,
    "list_papers": list_papers,
    "get_paper": get_paper,
    "get_ai_context": get_ai_context,
    "write_upload_files": write_upload_files,
    "scan_inbox": scan_inbox,
    "upload_pdfs": upload_pdfs,
    "add_category": add_category,
    "classify": classify,
    "update": update,
    "delete_paper": delete_paper,
    "get_note": get_note,
    "save_note": save_note,
    "open_paper": open_paper,
    "init_data_dir": init_data_dir,
    "get_taxonomy_info": get_taxonomy_info,
    "ensure_fulltext": ensure_fulltext,
    "embedding_cache_get": embedding_cache_get,
    "embedding_cache_put": embedding_cache_put,
    "embedding_cache_clear": embedding_cache_clear,
    "ai_cache_get": ai_cache_get,
    "ai_cache_put": ai_cache_put,
    "add_categories": add_categories,
}


def _dispatch(method: str, args: dict[str, Any]) -> Any:
    fn = METHODS.get(method)
    if fn is None:
        raise ValueError(f"未知方法：{method}")
    return fn(args)


def serve() -> None:
    """Long-lived JSON-lines loop. Protocol channel is isolated from stdout."""
    proto_fd = os.dup(1)
    os.dup2(2, 1)  # any print()/native write to fd 1 goes to stderr from now on
    proto = os.fdopen(proto_fd, "w", encoding="utf-8", buffering=1)
    sys.stdout = sys.stderr
    try:
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
    except Exception:  # noqa: BLE001
        pass
    try:
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
    except Exception:  # noqa: BLE001
        pass

    # Release the package directory lock after a few idle minutes (helps
    # in-place plugin upgrades on Windows, where the running interpreter would
    # otherwise keep the old package files open). Never exits mid-request.
    idle = {"last": time.monotonic(), "busy": False}
    def idle_watchdog() -> None:
        while True:
            time.sleep(15)
            if idle["busy"]:
                idle["last"] = time.monotonic()
                continue
            if time.monotonic() - idle["last"] > 300:
                try:
                    proto.flush()
                except Exception:  # noqa: BLE001
                    pass
                os._exit(0)
    threading.Thread(target=idle_watchdog, daemon=True).start()

    for line in sys.stdin:
        text = line.strip()
        if not text:
            continue
        idle["last"] = time.monotonic()
        idle["busy"] = True
        req_id = None
        try:
            req = json.loads(text)
            req_id = req.get("id")
            env_over = req.get("env")
            if isinstance(env_over, dict):
                for key in ("BIOLIT_DATA_DIR", "BIOLIT_TAXONOMY"):
                    val = env_over.get(key)
                    if isinstance(val, str) and val.strip():
                        os.environ[key] = val
            method = str(req.get("method") or "get_state")
            args = req.get("args") or {}
            if not isinstance(args, dict):
                raise ValueError("args 必须是对象")
            reply = {"id": req_id, "ok": True, "data": _dispatch(method, args)}
        except Exception as exc:  # noqa: BLE001
            reply = {"id": req_id, "ok": False, "error": str(exc)}
        try:
            proto.write(json.dumps(reply, ensure_ascii=False) + "\n")
            proto.flush()
        except BrokenPipeError:
            break
        idle["busy"] = False
        idle["last"] = time.monotonic()


def main() -> None:
    method = sys.argv[1] if len(sys.argv) > 1 else "get_state"
    try:
        if method == "serve":
            serve()
            return
        try:
            args = json.loads(sys.stdin.read() or "{}")
        except Exception:
            args = {}
        data = _dispatch(method, args)
        emit({"ok": True, "data": data})
    except Exception as exc:  # noqa: BLE001
        emit({"ok": False, "error": str(exc)})


if __name__ == "__main__":
    main()
