"""Controlled vocabularies used by the CLI and MCP tools."""

from __future__ import annotations

PAPER_TYPES = (
    "research",
    "review",
    "method",
    "protocol",
    "dataset",
    "software",
    "benchmark",
    "theory",
    "clinical_trial",
    "case_report",
    "perspective",
    "other",
)

READ_STATUS = (
    "unread",
    "skimming",
    "close_reading",
    "noted",
    "reproduced",
)

IMPORTANCE = ("core", "important", "reference", "archive")

# Tag namespaces. A tag is stored as (tag_type, tag), e.g. ("method", "cryo-EM").
TAG_TYPES = (
    "topic",
    "method",
    "model",
    "disease",
    "technique",
    "keyword",
    "project",
    "custom",
)

STATUSES = ("inbox", "library", "archived")

DEFAULT_TAG_TYPE = "keyword"

# Suggested values, documented in README; tags are intentionally open-vocabulary.
TAG_EXAMPLES = {
    "topic": ["铁死亡", "相分离", "肿瘤免疫逃逸", "神经环路", "适应辐射"],
    "method": ["单细胞测序", "空间组学", "CRISPR筛选", "冷冻电镜", "质谱", "深度学习"],
    "model": ["细胞系", "类器官", "小鼠", "斑马鱼", "果蝇", "线虫", "人队列", "计算模型"],
    "disease": ["白血病", "胶质瘤", "肺癌", "阿尔茨海默病", "败血症"],
    "technique": ["流式细胞术", "免疫组化", "电生理", "超分辨成像", "类器官培养"],
}
