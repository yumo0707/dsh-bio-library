"""Render taxonomy.yaml to a readable Markdown reference (docs/TAXONOMY.md)."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "python-lib") not in sys.path:
    sys.path.insert(0, str(ROOT / "python-lib"))

from biolit.taxonomy import Taxonomy  # noqa: E402


def main() -> None:
    tax = Taxonomy.load(ROOT / "taxonomy.yaml")
    lines: list[str] = []
    lines.append("# BioLit 主题分类树（第一版）")
    lines.append("")
    lines.append(
        f"自动生成自 [`taxonomy.yaml`](../taxonomy.yaml)，共 **{len(tax.roots)}** 个顶级领域、"
        f"**{len(tax.nodes)}** 个分类节点，其中 **{len(tax.leaves())}** 个叶子可作主分区。"
    )
    lines.append("")
    lines.append("> 主分区必须是叶子节点；一篇论文只有一个主分区。交叉主题、方法、模型和疾病用标签补充。")
    lines.append("> 修改 YAML 后运行 `python scripts/render_taxonomy_doc.py` 重新生成本文件。")
    lines.append("")
    lines.append("## 归类规则")
    lines.append("")
    for i, rule in enumerate(tax.rules, start=1):
        lines.append(f"{i}. {rule}")
    lines.append("")
    for root_code in tax.roots:
        root = tax.nodes[root_code]
        lines.append(f"## {root.code} {root.name}")
        lines.append("")
        if root.description:
            lines.append(root.description)
            lines.append("")
        for mid_code in tax.children.get(root_code, []):
            mid = tax.nodes[mid_code]
            leaves = [tax.nodes[c] for c in tax.children.get(mid_code, [])]
            lines.append(f"### {mid.code} {mid.name}（{len(leaves)}）")
            lines.append("")
            if mid.description:
                lines.append(mid.description)
                lines.append("")
            for leaf in leaves:
                lines.append(f"- `{leaf.code}` {leaf.name}")
            lines.append("")
    out = ROOT / "docs" / "TAXONOMY.md"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")
    print(f"wrote {out} ({len(tax.nodes)} nodes, {len(tax.leaves())} leaves)")
    for root_code in tax.roots:
        root = tax.nodes[root_code]
        print(f"{root.code} {root.name}: {len(tax.children[root_code])} 个二级主题, {len(tax.subtree_codes(root_code)) - 1 - len(tax.children[root_code])} 个叶子")


if __name__ == "__main__":
    main()
