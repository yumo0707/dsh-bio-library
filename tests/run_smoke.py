"""BioLit offline smoke tests for the bundled runtime.

Run from the package root with the bundled interpreter:

    runtime\\python\\python.exe tests\\run_smoke.py        (Windows)
    ./runtime/python/bin/python3 tests/run_smoke.py       (macOS/Linux)

Covers the beta.11 hot paths: taxonomy edit + rollback, PDF ingest via
PyMuPDF, classify + file move, count-only get_state, FTS search with page
hits, related papers (no N+1), atomic writes and the SQLite caches.
Everything runs against a throwaway temp data dir; the packaged taxonomy is
copied, never edited.
"""

import base64
import importlib.util
import json
import os
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path

PKG = Path(__file__).resolve().parent.parent
FAILURES: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    if cond:
        print(f"  ok  {name}")
    else:
        FAILURES.append(name)
        print(f"FAIL  {name}" + (f"  ({detail})" if detail else ""))


def main() -> None:
    tmp = Path(tempfile.mkdtemp(prefix="biolit-smoke-"))
    tax_copy = tmp / "taxonomy.yaml"
    shutil.copyfile(PKG / "taxonomy.yaml", tax_copy)

    os.environ["BIOLIT_DATA_DIR"] = str(tmp)
    os.environ["BIOLIT_TAXONOMY"] = str(tax_copy)
    os.environ["BIOLIT_SKIP_DOC_RENDER"] = "1"
    os.environ["PYTHONUTF8"] = "1"

    spec = importlib.util.spec_from_file_location("worker", PKG / "worker.py")
    worker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker)  # type: ignore[union-attr]

    def call(method: str, args: dict | None = None):
        return worker._dispatch(method, args or {})

    print("== 1. init data dir ==")
    r = call("init_data_dir", {"path": str(tmp)})
    check("init ok", (r.get("init") or {}).get("ok") is True, str(r))
    check("db created", (tmp / "_data" / "library.db").exists())
    check("folder tree materialized", r.get("folder_count", 0) > 200)

    print("== 2. taxonomy add / rollback ==")
    r0 = call("add_category", {"parent": "", "name": "烟雾测试域", "description": "x"})
    check("add_category ok", bool(r0.get("code")), str(r0))
    top = call("add_categories", {"parent": "", "name": "烟雾测试域2",
                                  "children": [{"name": "子类甲"}, {"name": "子类乙"}]})
    check("add_categories ok", len(top.get("created") or []) == 3, str(top))
    try:
        call("add_category", {"parent": "", "name": "烟雾测试域"})
        check("duplicate rejected", False, "duplicate name was accepted")
    except ValueError:
        check("duplicate rejected", True)
    text = tax_copy.read_text(encoding="utf-8")
    check("taxonomy text still valid", "烟雾测试域2" in text and "子类乙" in text)
    check("no tmp leftovers", not list(tax_copy.parent.glob("taxonomy.yaml.tmp*")))

    print("== 3. upload + scan a real PDF ==")
    import pymupdf  # bundled in runtime
    pdf_path = tmp / "sample.pdf"
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), "Ferroptosis is a form of regulated cell death.")
    page.insert_text((72, 110), "GPX4 inhibition triggers lipid peroxidation.")
    page.insert_text((72, 150), "Methods: MDA assay, n = 12 mice, p < 0.05.")
    doc.save(str(pdf_path))
    doc.close()
    b64 = base64.b64encode(pdf_path.read_bytes()).decode()
    up = call("write_upload_files", {"files": [{"name": "sample.pdf", "data_base64": b64}]})
    check("write_upload_files", up.get("written") == ["sample.pdf"], str(up))
    empty = call("write_upload_files", {"files": []})
    check("empty write tolerated", empty == {"written": [], "errors": []}, str(empty))
    scan = call("scan_inbox", {})
    added = [e for e in scan.get("events", []) if e.get("action") == "added"]
    check("scan added paper", len(added) == 1, str(scan))
    uid = added[0]["paper_uid"]
    again = call("scan_inbox", {})
    check("duplicate skipped by sha256",
          any(e.get("action") == "skipped" and e.get("reason") == "duplicate_sha256"
              for e in again.get("events", [])), str(again))

    print("== 4. get_state: counts only, no paper arrays ==")
    st = call("get_state", {})
    check("stats total=1", st["stats"]["papers_total"] == 1, str(st["stats"]))

    def assert_no_papers(nodes, path=""):
        for n in nodes:
            assert "papers" not in n, f"tree node {n['code']} still carries papers"
            assert_no_papers(n.get("children") or [], path + "/" + n["code"])

    assert_no_papers(st["tree"])
    check("tree has no paper arrays", True)
    check("inbox listed", len(st["inbox"]) == 1 and st["inbox"][0]["uid"] == uid)

    print("== 5. classify (moves file) ==")
    c = call("classify", {"uid": uid, "primary": "01.01.01", "tags": ["method:铁死亡"]})
    check("classify ok", c["paper_uid"] == uid
          and Path(c["folder"]).name.startswith("01.01.01_"), str(c))
    check("pdf moved into library", (tmp / "10_library").rglob(f"{uid}.pdf").__next__().exists())
    st2 = call("get_state", {})
    check("counts aggregated to root",
          st2["tree"][0]["count"] == 1 and st2["stats"]["library"] == 1, str(st2["stats"]))

    print("== 6. search: FTS + page hits ==")
    s = call("search_papers", {"query": "ferroptosis", "scope": "all", "limit": 30})
    check("fts hit", s["total"] >= 1 and s["results"][0]["uid"] == uid, str(s))
    check("page hits via SQL", s["results"][0]["match_pages"] == [1],
          str(s["results"][0].get("match_pages")))

    print("== 7. reading context (related, one query) ==")
    ctx = call("get_reading_context", {"uid": uid, "include_related": True})
    check("pages returned", len(ctx.get("pages", [])) == 1 and ctx["pages"][0]["text"], str(ctx))
    check("related list present", isinstance(ctx.get("related"), list))
    ctx2 = call("get_reading_context", {"uid": uid, "include_related": False, "max_pages": 1})
    check("include_related=false honored", ctx2.get("related") == [])

    print("== 8. notes + atomic write ==")
    n = call("save_note", {"uid": uid, "text": "# 笔记\n铁死亡是调节性细胞死亡。"})
    check("note saved", n["saved"] is True, str(n))
    check("no note tmp leftovers", not list((tmp / "10_library").rglob("*.tmp*")))
    check("note reindexed (searchable)",
          call("search_papers", {"query": "铁死亡", "scope": "all"}).get("total", 0) >= 1)

    print("== 9. caches ==")
    vec = base64.b64encode(bytes(range(12))).decode()
    ep = call("embedding_cache_put", {"model_id": "m1", "taxonomy_hash": "h1",
                                      "items": [{"code": "01.01.01", "text_hash": "t1", "vector": vec}]})
    check("embedding cache put", ep.get("count") == 1, str(ep))
    eg = call("embedding_cache_get", {"model_id": "m1", "taxonomy_hash": "h1"})
    check("embedding cache roundtrip", len(eg.get("items", [])) == 1
          and eg["items"][0]["dim"] == 3, str(eg))
    ap = call("ai_cache_put", {"scope": "translate", "text_hash": "th1", "mode": "page",
                               "model_id": "p/m", "value": "译文"})
    check("ai cache put", ap.get("saved") is True)
    ag = call("ai_cache_get", {"scope": "translate", "text_hash": "th1", "mode": "page", "model_id": "p/m"})
    check("ai cache hit", ag.get("hit") is True and ag["item"]["value"] == "译文", str(ag))

    print("== 10. taxonomy info / projects ==")
    ti = call("get_taxonomy_info", {})
    check("taxonomy info", ti.get("count", 0) > 200 and len(ti.get("hash", "")) == 64)
    pr = call("create_project", {"name": "项目一"})
    check("project created", pr.get("project", {}).get("id") is not None, str(pr))
    addp = call("add_project_papers", {"id": pr["project"]["id"], "uids": [uid]})
    check("project paper added", addp.get("added") == [uid], str(addp))

    print("== 11. citations ==")
    bib = call("export_citations", {"format": "bibtex", "uids": [uid]})
    check("bibtex export", bib.get("count") == 1 and "@article{" in bib["text"], str(bib))
    ris = call("export_citations", {"format": "ris", "uids": [uid]})
    check("ris export", "TY  - JOUR" in ris["text"])

    print("== 12. delete paper: transaction + trash + cleanup ==")
    pdf_path = next((tmp / "10_library").rglob(f"{uid}.pdf"))
    note_path = next((tmp / "10_library").rglob(f"{uid}.md"))
    read_dir = tmp / "_data" / "reading"
    read_dir.mkdir(parents=True, exist_ok=True)
    read_file = read_dir / f"{uid}.json"
    read_file.write_text('{"status":"close_reading","note":"reading state"}', encoding="utf-8")
    dr = call("delete_paper", {"uid": uid})
    info = dr.get("result", {})
    check("delete returned ok", info.get("ok") is True and info.get("uid") == uid, str(info))
    check("delete state shows zero library papers", dr.get("state", {}).get("stats", {}).get("library") == 0,
          str(dr.get("state", {}).get("stats")))
    trash = tmp / info.get("trash_dir", "")
    check("trash dir created", trash.is_dir() and (trash / "manifest.json").is_file(), str(trash))
    check("pdf moved to trash", (trash / pdf_path.name).is_file() and not pdf_path.exists())
    check("note moved to trash", (trash / note_path.name).is_file() and not note_path.exists())
    check("reading json moved to trash", (trash / "reading.json").is_file() and not read_file.exists())
    manifest = json.loads((trash / "manifest.json").read_text(encoding="utf-8"))
    check("manifest has paper metadata", manifest.get("paper", {}).get("uid") == uid
          and bool(manifest.get("paper", {}).get("title")), str(manifest.get("paper", {}).get("uid")))
    check("manifest records all removals", manifest.get("removed", {}).get("tags", 0) >= 1
          and manifest.get("removed", {}).get("pages", 0) >= 1
          and manifest.get("removed", {}).get("fts") == 1
          and manifest.get("removed", {}).get("project_links") == 1
          and manifest.get("removed", {}).get("ai_cache", 0) >= 1, str(manifest.get("removed")))
    dbc = sqlite3.connect(str(tmp / "_data" / "library.db"))
    counts = {
        "papers": dbc.execute("SELECT COUNT(*) FROM papers").fetchone()[0],
        "tags": dbc.execute("SELECT COUNT(*) FROM paper_tags").fetchone()[0],
        "pages": dbc.execute("SELECT COUNT(*) FROM paper_pages").fetchone()[0],
        "fts": dbc.execute("SELECT COUNT(*) FROM papers_fts").fetchone()[0],
        "links": dbc.execute("SELECT COUNT(*) FROM project_papers").fetchone()[0],
        "ai_cache": dbc.execute("SELECT COUNT(*) FROM ai_cache").fetchone()[0],
        "embedding_cache": dbc.execute("SELECT COUNT(*) FROM embedding_cache").fetchone()[0],
    }
    dbc.close()
    check("DB rows removed with no leftovers",
          counts == {"papers": 0, "tags": 0, "pages": 0, "fts": 0, "links": 0, "ai_cache": 0, "embedding_cache": 1},
          str(counts))
    check("search no longer finds deleted paper",
          call("search_papers", {"query": "ferroptosis", "scope": "all"}).get("total", 0) == 0)
    try:
        call("get_paper", {"uid": uid})
        check("get_paper rejects deleted uid", False, "still found")
    except Exception:
        check("get_paper rejects deleted uid", True)
    try:
        call("delete_paper", {"uid": uid})
        check("second delete rejected", False, "second delete succeeded")
    except Exception:
        check("second delete rejected", True)

    shutil.rmtree(tmp, ignore_errors=True)
    if FAILURES:
        print(f"\n{len(FAILURES)} FAILURES: {FAILURES}")
        sys.exit(1)
    print("\nALL SMOKE TESTS PASSED")


if __name__ == "__main__":
    main()
