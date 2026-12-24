"""Load, validate and query the hierarchical topic taxonomy."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator

import yaml

_ILLEGAL_NAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_CODE_RE = re.compile(r"^\d+(?:\.\d+)*$")


class TaxonomyError(ValueError):
    """Raised when taxonomy.yaml is malformed."""


@dataclass(frozen=True)
class Category:
    code: str
    name: str
    description: str
    level: int
    parent_code: str | None
    path_codes: tuple[str, ...]
    path_names: tuple[str, ...]

    @property
    def path_label(self) -> str:
        return " > ".join(self.path_names)

    def as_path_dict(self) -> dict[str, Any]:
        return {
            "code": self.code,
            "name": self.name,
            "description": self.description,
            "level": self.level,
            "path": list(self.path_codes),
            "path_label": self.path_label,
        }


@dataclass
class Taxonomy:
    path: Path
    version: Any
    title: str
    rules: list[str]
    nodes: dict[str, Category] = field(default_factory=dict)
    roots: list[str] = field(default_factory=list)
    children: dict[str, list[str]] = field(default_factory=dict)

    @classmethod
    def load(cls, path: str | Path) -> "Taxonomy":
        path = Path(path)
        try:
            raw = yaml.safe_load(path.read_text(encoding="utf-8"))
        except FileNotFoundError as exc:
            raise TaxonomyError(f"找不到分类树文件：{path}") from exc
        except yaml.YAMLError as exc:
            raise TaxonomyError(f"taxonomy.yaml 不是合法的 YAML：{exc}") from exc
        if not isinstance(raw, dict) or not isinstance(raw.get("domains"), list):
            raise TaxonomyError("taxonomy.yaml 需要包含 domains 列表。")

        tax = cls(
            path=path,
            version=raw.get("version"),
            title=str(raw.get("title") or "论文库主题分类树"),
            rules=[str(x) for x in (raw.get("rules") or [])],
        )
        seen_names: set[tuple[str | None, str]] = set()

        def walk(items: list[Any], parent: Category | None, depth: int) -> None:
            if not isinstance(items, list):
                raise TaxonomyError(f"{parent.code if parent else '根'} 下的 children 必须是列表。")
            for item in items:
                if not isinstance(item, dict):
                    raise TaxonomyError("每个分类节点必须是映射（包含 code/name）。")
                code = str(item.get("code") or "").strip()
                name = str(item.get("name") or "").strip()
                if not _CODE_RE.match(code):
                    raise TaxonomyError(f"分类代码不合法：{code!r}（应为数字和点，如 01.02.03）")
                if code in tax.nodes:
                    raise TaxonomyError(f"分类代码重复：{code}")
                if not name:
                    raise TaxonomyError(f"分类 {code} 缺少名称。")
                if _ILLEGAL_NAME_CHARS.search(name) or name.endswith((".", " ")):
                    raise TaxonomyError(f"分类 {code} 的名称含有不能用于文件夹的字符：{name!r}")
                if parent is not None and not code.startswith(parent.code + "."):
                    raise TaxonomyError(f"分类 {code} 应是父分类 {parent.code} 的子代码。")
                if len(code.split(".")) != depth:
                    raise TaxonomyError(f"分类 {code} 的层级与代码点段数不一致（应为 {depth} 段）。")
                name_key = (parent.code if parent else None, name.casefold())
                if name_key in seen_names:
                    raise TaxonomyError(f"同一父分类下出现重名：{name}")
                seen_names.add(name_key)

                path_codes = (parent.path_codes if parent else ()) + (code,)
                path_names = (parent.path_names if parent else ()) + (name,)
                cat = Category(
                    code=code,
                    name=name,
                    description=str(item.get("description") or "").strip(),
                    level=depth,
                    parent_code=parent.code if parent else None,
                    path_codes=path_codes,
                    path_names=path_names,
                )
                tax.nodes[code] = cat
                tax.children[code] = []
                if parent is None:
                    tax.roots.append(code)
                else:
                    tax.children[parent.code].append(code)

                kids = item.get("children")
                if kids is not None:
                    if not isinstance(kids, list):
                        raise TaxonomyError(f"分类 {code} 的 children 必须是列表。")
                    if kids:
                        walk(kids, cat, depth + 1)

        walk(raw["domains"], None, 1)
        if not tax.nodes:
            raise TaxonomyError("分类树是空的。")
        return tax

    # ------------------------------------------------------------------ queries
    def get(self, code: str) -> Category:
        try:
            return self.nodes[code.strip()]
        except KeyError as exc:
            raise ValueError(f"未知分类代码：{code!r}。可运行 `biolit tree` 查看全部代码。") from exc

    def is_leaf(self, code: str) -> bool:
        return code in self.nodes and not self.children.get(code)

    def require_leaf(self, code: str) -> Category:
        cat = self.get(code)
        if not self.is_leaf(code):
            raise ValueError(
                f"分类 {cat.code}（{cat.name}）不是叶子节点，不能直接作为主分区；"
                "请选择它下面的叶子分类，或先在 taxonomy.yaml 中细化。"
            )
        return cat

    def leaves(self) -> list[Category]:
        return [self.nodes[c] for c in self.nodes if self.is_leaf(c)]

    def subtree_codes(self, code: str) -> list[str]:
        cat = self.get(code)
        out: list[str] = []

        def visit(c: str) -> None:
            out.append(c)
            for kid in self.children.get(c, []):
                visit(kid)

        visit(cat.code)
        return out

    def iter_nodes(self) -> Iterator[Category]:
        for code in self.nodes:
            yield self.nodes[code]

    def counts_by_leaf(self) -> dict[str, int]:
        return {c: 0 for c in self.nodes if self.is_leaf(c)}
