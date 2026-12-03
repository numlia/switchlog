#!/usr/bin/env python3
"""Rebuild docs/domain/index.json and derived evidence-ledger.jsonl."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from domain_common import (
    DOMAIN_REL,
    INDEX_REL,
    LEDGER_JSONL_REL,
    batch_result,
    build_source_manifest,
    canonical_observation_payload,
    collect_source_files,
    default_node_id,
    domain_root,
    first_heading,
    h2_terms,
    infer_type_from_path,
    listify,
    markdown_sources,
    observation_id,
    observation_sources,
    print_result,
    project_root,
    read_frontmatter,
    read_json,
    rel_to_root,
    safe_write_json,
    safe_write_text,
    stable_json_dumps,
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Rebuild deterministic docs/domain cache")
    parser.add_argument("project_root", nargs="?", default=".", help="Project root")
    parser.add_argument("mode", nargs="?", choices=["rebuild"], help="Compatibility alias for --write")
    parser.add_argument("--check", action="store_true", help="Do not write; report freshness")
    parser.add_argument("--write", action="store_true", help="Write index.json and evidence-ledger.jsonl")
    parser.add_argument("--json", action="store_true", help="Emit batch result JSON")
    args = parser.parse_args()
    if args.mode == "rebuild":
        args.write = True
    if not args.check and not args.write:
        args.check = True
    return args


def build_entry(root: Path, path: Path) -> dict[str, Any]:
    parsed = read_frontmatter(path)
    fm: dict[str, Any] = {}
    body = ""
    if parsed:
        fm, body = parsed
    doc_type = str(fm.get("type") or infer_type_from_path(root, path))
    title = str(fm.get("title") or first_heading(body) or path.stem)
    node_id = str(fm.get("node_id") or default_node_id(doc_type, path, fm))
    entry: dict[str, Any] = {
        "id": path.stem,
        "type": doc_type,
        "title": title,
        "status": fm.get("status", ""),
        "path": rel_to_root(root, path),
        "date": str(fm.get("date", "")),
        "context": fm.get("context", ""),
        "node_id": node_id,
        "depends_on": listify(fm.get("depends_on")),
        "when_changed": [str(x) for x in listify(fm.get("when_changed"))],
        "must_review": [str(x) for x in listify(fm.get("must_review"))],
        "paths": [str(x) for x in listify(fm.get("paths"))],
    }
    if doc_type == "glossary":
        term = fm.get("term") or title
        entry["term"] = str(term)
        entry["terms"] = sorted(set([str(term), *h2_terms(body)]))
        entry["aliases"] = [str(x) for x in listify(fm.get("aliases"))]
    if doc_type == "spec" and fm.get("feature_key"):
        entry["feature_key"] = str(fm["feature_key"])
    return entry


def build_edges(entries: list[dict[str, Any]]) -> list[dict[str, str]]:
    edge_set: set[tuple[str, str, str]] = set()
    for entry in entries:
        from_id = str(entry.get("node_id"))
        for dep in listify(entry.get("depends_on")):
            if isinstance(dep, dict):
                to = dep.get("id")
                relation = dep.get("relation", "references")
            else:
                to = dep
                relation = "references"
            if not to:
                continue
            edge_set.add((from_id, str(to), str(relation)))
    return [
        {"from": from_id, "to": to, "relation": relation}
        for from_id, to, relation in sorted(edge_set)
    ]


def build_index(root: Path) -> dict[str, Any]:
    entries = [build_entry(root, path) for path in markdown_sources(root)]
    entries.sort(key=lambda item: (str(item.get("type")), str(item.get("node_id")), str(item.get("path"))))
    manifest = build_source_manifest(root)
    return {
        "version": 3,
        "updated_at": manifest["logical_updated_at"],
        "source_manifest": manifest,
        "entries": entries,
        "edges": build_edges(entries),
    }


def load_observation(path: Path) -> dict[str, Any]:
    data = read_json(path)
    if not isinstance(data, dict):
        raise ValueError(f"Observation must be an object: {path}")
    expected = observation_id(data)
    if data.get("observation_id") in (None, ""):
        data["observation_id"] = expected
    data["canonical_payload"] = canonical_observation_payload(data)
    return data


def build_jsonl(root: Path) -> str:
    records: list[dict[str, Any]] = []
    for path in observation_sources(root):
        data = load_observation(path)
        data["source_path"] = rel_to_root(root, path)
        records.append(data)
    records.sort(key=lambda item: (str(item.get("observation_id")), str(item.get("source_path"))))
    if not records:
        return ""
    return "".join(json.dumps(item, ensure_ascii=False, sort_keys=True) + "\n" for item in records)


def main() -> int:
    args = parse_args()
    root = project_root(args.project_root)
    if not domain_root(root).exists():
        result = batch_result(
            "skip",
            summary="docs/domain is not present; domain cache rebuild is not applicable.",
            next_actions=["Create docs/domain sources before rebuilding the domain cache."],
        )
        print_result(result, args.json)
        return result["exit_code"]

    try:
        index = build_index(root)
        jsonl = build_jsonl(root)
    except Exception as exc:
        result = batch_result(
            "blocked",
            exit_code=2,
            summary="Failed to build deterministic domain cache.",
            errors=[{"kind": type(exc).__name__, "message": str(exc)}],
        )
        print_result(result, args.json)
        return result["exit_code"]

    index_path = root / INDEX_REL
    jsonl_path = root / LEDGER_JSONL_REL
    index_text = stable_json_dumps(index)
    existing_index_text = index_path.read_text(encoding="utf-8") if index_path.exists() else None
    existing_jsonl_text = jsonl_path.read_text(encoding="utf-8") if jsonl_path.exists() else None

    warnings: list[Any] = []
    if index_path.exists():
        try:
            existing = read_json(index_path)
            if existing.get("version") != 3:
                result = batch_result(
                    "unsupported-version",
                    exit_code=1 if args.check else 0,
                    summary="Existing docs/domain/index.json is not version 3.",
                    warnings=[{"kind": "unsupported-version", "version": existing.get("version")}],
                    next_actions=["Run rebuild-index.py --write --json <PROJECT_ROOT> to regenerate v3 cache."],
                    details={"generated_index": index if args.check else {}},
                )
                if args.write:
                    safe_write_text(root, index_path, index_text)
                    if jsonl or existing_jsonl_text is not None:
                        safe_write_text(root, jsonl_path, jsonl)
                    result["status"] = "rebuilt"
                    result["exit_code"] = 0
                    result["changed_paths"] = [
                        INDEX_REL.as_posix(),
                        *([LEDGER_JSONL_REL.as_posix()] if jsonl or existing_jsonl_text is not None else []),
                    ]
                print_result(result, args.json)
                return result["exit_code"]
        except json.JSONDecodeError as exc:
            warnings.append({"kind": "index-parse-error", "message": str(exc)})

    desired_jsonl_text = jsonl
    is_fresh = existing_index_text == index_text and (existing_jsonl_text or "") == desired_jsonl_text

    if args.check:
        if not index_path.exists():
            status = "no-index"
            exit_code = 1
            summary = "docs/domain/index.json is missing."
        elif is_fresh:
            status = "fresh"
            exit_code = 0
            summary = "docs/domain/index.json and derived JSONL are fresh."
        else:
            status = "stale"
            exit_code = 1
            summary = "docs/domain/index.json or derived JSONL differs from deterministic output."
        result = batch_result(
            status,
            exit_code=exit_code,
            summary=summary,
            warnings=warnings,
            next_actions=[] if status == "fresh" else ["Run ~/.agents/scripts/domain/rebuild-index.py --write --json <PROJECT_ROOT>."],
            details={
                "source_files": len(index["source_manifest"]["files"]),
                "entry_count": len(index["entries"]),
                "edge_count": len(index["edges"]),
                "observation_count": len(observation_sources(root)),
            },
        )
        print_result(result, args.json)
        return result["exit_code"]

    changed_paths: list[str] = []
    if existing_index_text != index_text:
        safe_write_text(root, index_path, index_text)
        changed_paths.append(INDEX_REL.as_posix())
    if jsonl or existing_jsonl_text is not None:
        if existing_jsonl_text != desired_jsonl_text:
            safe_write_text(root, jsonl_path, desired_jsonl_text)
            changed_paths.append(LEDGER_JSONL_REL.as_posix())
    result = batch_result(
        "rebuilt",
        summary="Domain cache rebuild completed.",
        changed_paths=changed_paths,
        warnings=warnings,
        next_actions=["Run domain-validate."],
        details={
            "source_files": len(index["source_manifest"]["files"]),
            "entry_count": len(index["entries"]),
            "edge_count": len(index["edges"]),
            "observation_count": len(observation_sources(root)),
        },
    )
    print_result(result, args.json)
    return result["exit_code"]


if __name__ == "__main__":
    sys.exit(main())

