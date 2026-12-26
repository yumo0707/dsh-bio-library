"""Regression tests for PDF title extraction.

Run from the package root with the bundled runtime:

    runtime\\python\\python.exe tests\\extract_title_test.py
"""

from __future__ import annotations

import sys
import tempfile
from pathlib import Path

PKG = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PKG / "python-lib"))

try:
    import pymupdf
except Exception:  # pragma: no cover
    import fitz as pymupdf  # type: ignore

from biolit.extract import _title_from_first_page, extract_pdf

FAILURES: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    print(("  ok  " if cond else "FAIL  ") + name + ((" (" + str(detail) + ")") if not cond and detail else ""))
    if not cond:
        FAILURES.append(name)


def make_pdf(path: Path, lines: list[tuple[str, float, float]], metadata: dict | None = None) -> None:
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    for text, size, y in lines:
        page.insert_text((72, y), text, fontname="helv", fontsize=size)
    if metadata:
        doc.set_metadata(metadata)
    doc.save(str(path))
    doc.close()


def main() -> None:
    tmp = Path(tempfile.mkdtemp(prefix="biolit-title-test-"))
    notice = [
        ("Provided proper attribution is provided, Google hereby grants permission to", 12, 72),
        ("reproduce the tables and figures in this paper solely for use in journalistic or", 12, 86),
        ("scholarly works.", 12, 100),
    ]

    # 1. arXiv-style license block above a larger-font title (no metadata title).
    p1 = tmp / "arxiv-style.pdf"
    make_pdf(p1, notice + [
        ("Attention Is All You Need", 17.2, 150),
        ("Ashish Vaswani", 10, 235),
        ("Google Brain", 10, 248),
        ("Abstract", 12, 300),
        ("The dominant sequence transduction models are based on complex networks.", 10, 320),
    ])
    x1 = extract_pdf(p1)
    check("boilerplate PDF title", x1.title == "Attention Is All You Need", x1.title)
    check("boilerplate PDF abstract intact", "dominant sequence transduction" in x1.abstract, x1.abstract)

    # 2. Multi-line title at the same large size is joined, not truncated to line 1.
    p2 = tmp / "multiline.pdf"
    make_pdf(p2, [
        ("A Very Long Title That Spans", 18, 100),
        ("Two Large Lines Without a Break", 18, 123),
        ("Jane Doe", 11, 165),
        ("Abstract", 11, 220),
        ("Body text that is deliberately long enough to look like the dominant text size.", 10, 240),
    ])
    x2 = extract_pdf(p2)
    check("multi-line title merged", x2.title == "A Very Long Title That Spans Two Large Lines Without a Break", x2.title)

    # 3. No layout helpers / same-size layout: plain fallback must skip the whole notice.
    plain = "\n".join(t for t, _, _ in notice) + "\nAttention Is All You Need\nAshish Vaswani\nAbstract\nBody"
    got = _title_from_first_page(plain, "fallback")
    check("plain fallback skips notice block", got == "Attention Is All You Need", got)

    p3 = tmp / "same-size.pdf"
    make_pdf(p3, [
        ("Provided proper attribution is provided, Google hereby grants permission to", 12, 72),
        ("reproduce the tables and figures in this paper solely for use in journalistic or", 12, 86),
        ("scholarly works.", 12, 100),
        ("A Same-Size Paper Title", 12, 140),
        ("Jane Doe", 12, 170),
        ("Abstract", 12, 230),
        ("A long abstract line with enough characters to dominate the font histogram.", 12, 250),
    ])
    x3 = extract_pdf(p3)
    check("same-size fallback title", x3.title == "A Same-Size Paper Title", x3.title)

    # 4. Embedded metadata title still wins.
    p4 = tmp / "embedded-meta.pdf"
    make_pdf(p4, [("Some unrelated cover sentence in the PDF", 18, 100)], {"title": "Metadata Title Wins"})
    x4 = extract_pdf(p4)
    check("metadata title wins", x4.title == "Metadata Title Wins", x4.title)

    if FAILURES:
        print(f"\n{len(FAILURES)} FAILURES: {FAILURES}")
        sys.exit(1)
    print("\nALL TITLE TESTS PASSED")


if __name__ == "__main__":
    main()
