"""Focused structural regression checks for Resource Library UX 3.0."""

from __future__ import annotations

import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def read_json(path: str):
    return json.loads((ROOT / path).read_text(encoding="utf-8"))


def main() -> int:
    failures: list[str] = []

    ai_resources = read_json("docs/ai-edtech-library-data/dist/aiEdtechResources.json")
    ai_collections = read_json("docs/ai-edtech-library-data/dist/featuredCollections.json")
    steels_resources = read_json("docs/steels-library-data/data/steelsResources.json")
    steels_collections = read_json("docs/steels-library-data/data/featuredCollections.json")

    expected_counts = [
        ("AI & EdTech resources", ai_resources, 82),
        ("AI & EdTech collections", ai_collections, 17),
        ("STEELS resources", steels_resources, 56),
        ("STEELS collections", steels_collections, 20),
    ]
    for label, records, expected in expected_counts:
        if len(records) != expected:
            failures.append(f"{label}: expected {expected}, found {len(records)}")

    ai_rated = sum(record.get("usefulnessRating") is not None for record in ai_resources)
    steels_rated = sum(record.get("usefulnessRating") is not None for record in steels_resources)
    if ai_rated != 73:
        failures.append(f"AI & EdTech ratings: expected 73, found {ai_rated}")
    if steels_rated != 55:
        failures.append(f"STEELS ratings: expected 55, found {steels_rated}")

    required_html = [
        'id="filterPanel"',
        'id="activeFilterCount"',
        'id="activeFilters"',
        'id="moreCollectionsPanel"',
        'id="featuredCollections"',
        'id="moreCollections"',
        'id="resourceGrid"',
        'id="resultsPagination"',
        'id="showMore"',
    ]
    required_js = [
        "PAGE_SIZE = 12",
        "visibleCount: PAGE_SIZE",
        "expandedResource: null",
        "function resetResultView()",
        "slice(0, state.visibleCount)",
        "resource-expand-toggle",
        "activeFilterCount",
    ]
    for html_name, js_name in [
        ("ai-edtech-resource-library.html", "js/ai-edtech-library/ai-edtech-resource-library.js"),
        ("steels-resource-library.html", "js/steels-library/steels-resource-library.js"),
    ]:
        html = (ROOT / html_name).read_text(encoding="utf-8")
        script = (ROOT / js_name).read_text(encoding="utf-8")
        for marker in required_html:
            if marker not in html:
                failures.append(f"{html_name}: missing {marker}")
        for marker in required_js:
            if marker not in script:
                failures.append(f"{js_name}: missing {marker}")

    if failures:
        for failure in failures:
            print(f"ERROR: {failure}")
        return 1

    print(
        "Resource Library UX checks passed: 82 AI & EdTech resources / 73 rated, "
        "56 STEELS resources / 55 rated, pagination, expansion, filters, and collection controls present."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
