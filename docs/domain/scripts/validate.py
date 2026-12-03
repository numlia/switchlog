#!/usr/bin/env python3
"""domain-validate v3 validator.

Usage:
    python3 validate.py [PROJECT_ROOT]

PROJECT_ROOT defaults to the current working directory. The validator checks
frontmatter, deterministic index source_manifest, observation files, derived
JSONL, and path expansion. Legacy docs/domain/evidence-ledger.json is treated
as migration input, not as a required source.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any


def load_common(root: Path) -> Any:
    script_dir = Path(__file__).resolve().parent
    candidates = [script_dir]
    if script_dir.parts[-3:] == ("skills", "domain-validate", "references"):
        candidates.append(script_dir.parents[2] / "scripts/domain")
    candidates.append(root / "docs/domain/scripts")
    for scripts_domain in candidates:
        if (scripts_domain / "domain_common.py").exists():
            sys.path.insert(0, str(scripts_domain))
            break
    try:
        import domain_common  # type: ignore
    except ModuleNotFoundError as exc:
        print(
            json.dumps(
                {
                    "passed": False,
                    "errors": [
                        {
                            "kind": "domain-common-missing",
                            "path": " or ".join(str(path / "domain_common.py") for path in candidates),
                            "message": str(exc),
                        }
                    ],
                    "warnings": [],
                    "next_actions": [
                        "Ensure domain_common.py exists alongside this script in docs/domain/scripts/.",
                    ],
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        sys.exit(1)
    return domain_common


parser = argparse.ArgumentParser(description="domain-validate v3 validator")
parser.add_argument("project_root", nargs="?", default=".", help="Project root")
args = parser.parse_args()

ROOT = Path(args.project_root).resolve()
common = load_common(ROOT)
DOMAIN = ROOT / "docs/domain"
INDEX_JSON = ROOT / common.INDEX_REL
LEDGER_JSONL = ROOT / common.LEDGER_JSONL_REL
LEGACY_LEDGER_JSON = ROOT / common.LEGACY_LEDGER_JSON_REL

errors: list[dict[str, Any]] = []
warnings: list[dict[str, Any]] = []
next_actions: list[str] = []
VALID_DOCUMENT_TYPES = frozenset(common.SOURCE_DIRS)


def add_error(kind: str, **kw: Any) -> None:
    errors.append({"kind": kind, **kw})


def add_warning(kind: str, **kw: Any) -> None:
    warnings.append({"kind": kind, **kw})


def output_and_exit() -> None:
    passed = not errors
    result = {
        "passed": passed,
        "errors": errors,
        "warnings": warnings,
        "next_actions": sorted(set(next_actions)),
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    sys.exit(0 if passed else 1)


if not DOMAIN.exists():
    add_warning("no-domain-directory", path=str(DOMAIN))
    next_actions.append("Create docs/domain sources before running domain-validate.")
    output_and_exit()

if not INDEX_JSON.exists():
    add_error("index-json-missing", path=str(INDEX_JSON))
    next_actions.append("Run ~/.agents/scripts/domain/rebuild-index.py --write --json <PROJECT_ROOT>.")
    output_and_exit()

try:
    cache = common.read_json(INDEX_JSON)
except json.JSONDecodeError as exc:
    add_error("index-json-parse-error", path=str(INDEX_JSON), message=str(exc))
    output_and_exit()

if cache.get("version") != 3:
    add_error("unsupported-version", path=str(INDEX_JSON), version=cache.get("version"))
    next_actions.append("Run ~/.agents/scripts/domain/rebuild-index.py --write --json <PROJECT_ROOT> to regenerate v3 cache.")
    output_and_exit()

if "source_manifest" not in cache:
    add_error("source-manifest-missing", path=str(INDEX_JSON))
else:
    try:
        current_manifest = common.build_source_manifest(ROOT)
        if cache.get("source_manifest", {}).get("manifest_hash") != current_manifest.get("manifest_hash"):
            add_error(
                "source-manifest-stale",
                cached=cache.get("source_manifest", {}).get("manifest_hash"),
                current=current_manifest.get("manifest_hash"),
            )
            next_actions.append("Run ~/.agents/scripts/domain/rebuild-index.py --write --json <PROJECT_ROOT>.")
        if cache.get("updated_at") != cache.get("source_manifest", {}).get("logical_updated_at"):
            add_error(
                "updated-at-mismatch",
                updated_at=cache.get("updated_at"),
                logical_updated_at=cache.get("source_manifest", {}).get("logical_updated_at"),
            )
    except Exception as exc:
        add_error("source-manifest-build-failed", message=str(exc))

cache_entries = cache.get("entries", [])
cache_edges = cache.get("edges", [])
if not isinstance(cache_entries, list):
    add_error("entries-not-list")
    cache_entries = []
if not isinstance(cache_edges, list):
    add_error("edges-not-list")
    cache_edges = []

entries_by_node: dict[str, dict[str, Any]] = {}
for entry in cache_entries:
    if not isinstance(entry, dict):
        add_error("entry-not-object", value=str(entry))
        continue
    nid = entry.get("node_id")
    if not nid:
        add_error("entry-missing-node-id", path=entry.get("path"))
        continue
    if nid in entries_by_node:
        add_error("duplicate-node-id-in-cache", node_id=nid)
    entries_by_node[str(nid)] = entry

fm_map: dict[str, dict[str, Any]] = {}
fm_edge_set: set[tuple[str, str, str]] = set()

# --- ADR/RULE H1 sequential-number lint (deterministic, non-blocking) ---
# H1 headings use ADR-NNN / RULE-NNN (per-type serial, max+1). Parallel branches
# can pick the same number; duplicates are detected here as warnings.
HEADING_SEQ_RE = re.compile(r"^#\s+(ADR|RULE)-(\d{1,4}):", re.MULTILINE)
heading_seq_numbers: dict[tuple[str, int], list[str]] = {}

# --- glossary aliases lint (type check is blocking; cross-node collision is advisory) ---
# Collects normalize_term canonical forms of glossary term/aliases per node.
# Empty aliases / missing key are valid (no error, no warning); duplicates
# within a single node are out of scope by design.
glossary_normalized_nodes: dict[str, set[str]] = {}

for path in common.markdown_sources(ROOT):
    rel = common.rel_to_root(ROOT, path)
    parsed = common.read_frontmatter(path)
    if not parsed:
        add_error("missing-frontmatter", path=rel)
        continue
    fm, body = parsed
    inferred_type = common.infer_type_from_path(ROOT, path)
    declared_type = fm.get("type")
    doc_type = str(declared_type or inferred_type)
    nid = str(fm.get("node_id") or common.default_node_id(doc_type, path, fm))
    if nid in fm_map:
        add_error("duplicate-node-id", node_id=nid, path=rel)
    fm_map[nid] = fm
    for key in ("title", "type", "date"):
        if not fm.get(key):
            add_error("missing-required-field", node_id=nid, path=rel, field=key)
    if declared_type:
        if doc_type not in VALID_DOCUMENT_TYPES:
            add_error(
                "invalid-document-type",
                node_id=nid,
                path=rel,
                actual=doc_type,
                allowed=sorted(VALID_DOCUMENT_TYPES),
            )
        elif doc_type != inferred_type:
            add_error(
                "document-type-path-mismatch",
                node_id=nid,
                path=rel,
                actual=doc_type,
                expected=inferred_type,
            )
    if doc_type != "glossary" and not fm.get("status"):
        add_error("missing-required-field", node_id=nid, path=rel, field="status")
    if doc_type in ("adr", "rule", "postmortem") and not fm.get("context"):
        add_warning("missing-context-field", node_id=nid, path=rel)
    if doc_type == "glossary":
        aliases_val = fm.get("aliases")
        alias_items: list[str] = []
        if aliases_val is not None:
            if not isinstance(aliases_val, list) or any(not isinstance(item, str) for item in aliases_val):
                add_error("aliases-not-string-list", node_id=nid, path=rel, value=str(aliases_val))
            else:
                alias_items = aliases_val
        term_val = fm.get("term") or fm.get("title")  # same fallback as rebuild-index entry["term"]
        term_items = [str(term_val)] if term_val else []
        for normalized in {common.normalize_term(value) for value in (*term_items, *alias_items)}:
            if normalized:
                glossary_normalized_nodes.setdefault(normalized, set()).add(nid)
    seq_match = HEADING_SEQ_RE.search(body)
    if seq_match:
        seq_key = (seq_match.group(1), int(seq_match.group(2)))
        heading_seq_numbers.setdefault(seq_key, []).append(nid)
    paths_val = common.listify(fm.get("paths"))
    for p in paths_val:
        if not isinstance(p, str):
            add_error("invalid-path-type", node_id=nid, path=rel, value=str(p))
        elif not p:
            add_error("empty-path", node_id=nid, path=rel)
        elif p.startswith("/"):
            add_error("absolute-path", node_id=nid, value=p)
    for dep in common.listify(fm.get("depends_on")):
        if isinstance(dep, dict):
            dep_id = dep.get("id")
            relation = dep.get("relation", "references")
        else:
            dep_id = dep
            relation = "references"
        if not dep_id:
            add_error("malformed-depends-on", node_id=nid, value=str(dep))
            continue
        relation_str = str(relation)
        if relation_str not in common.VALID_RELATIONS:
            add_error(
                "invalid-depends-on-relation",
                node_id=nid,
                target=str(dep_id),
                actual=relation_str,
                allowed=list(common.VALID_RELATIONS),
            )
        parent_id = str(dep_id).split("#", 1)[0]
        if parent_id not in entries_by_node:
            add_error("unresolved-depends-on", node_id=nid, target=str(dep_id))
        fm_edge_set.add((nid, str(dep_id), relation_str))

for (seq_kind, seq_num), seq_nids in sorted(heading_seq_numbers.items()):
    if len(seq_nids) > 1:
        add_warning(
            "duplicate-heading-number",
            heading=f"{seq_kind}-{seq_num:03d}",
            node_ids=sorted(seq_nids),
        )
        next_actions.append(
            f"Renumber the duplicated H1 heading {seq_kind}-{seq_num:03d} (per-type serial, max + 1)."
        )

for collided_value in sorted(glossary_normalized_nodes):
    collided_node_ids = glossary_normalized_nodes[collided_value]
    if len(collided_node_ids) > 1:
        add_warning("alias-collision", value=collided_value, node_ids=sorted(collided_node_ids))

cache_edge_set: set[tuple[str, str, str]] = set()
for edge in cache_edges:
    if not isinstance(edge, dict):
        add_error("edge-not-object", value=str(edge))
        continue
    edge_tuple = (str(edge.get("from")), str(edge.get("to")), str(edge.get("relation", "")))
    cache_edge_set.add(edge_tuple)
    if edge_tuple[0] not in entries_by_node:
        add_error("edge-from-missing-node", edge=edge_tuple)
    if edge_tuple[1].split("#", 1)[0] not in entries_by_node:
        add_error("edge-to-missing-node", edge=edge_tuple)

for ce in sorted(cache_edge_set - fm_edge_set):
    add_error("cache-edge-without-frontmatter", edge=list(ce))
for fe in sorted(fm_edge_set - cache_edge_set):
    add_error("frontmatter-edge-without-cache", edge=list(fe))


def detect_cycles(graph: dict[str, list[str]]) -> None:
    white, gray, black = 0, 1, 2
    color = {node: white for node in graph}

    def dfs(node: str, stack: list[str]) -> None:
        color[node] = gray
        stack.append(node)
        for target in graph.get(node, []):
            if target not in color:
                continue
            if color[target] == gray:
                idx = stack.index(target) if target in stack else 0
                add_error("cycle", cycle=stack[idx:] + [target])
            elif color[target] == white:
                dfs(target, stack)
        stack.pop()
        color[node] = black

    for node in list(graph):
        if color[node] == white:
            dfs(node, [])


graph: dict[str, list[str]] = {}
for from_id, to_id, _relation in fm_edge_set:
    graph.setdefault(from_id, []).append(to_id.split("#", 1)[0])
detect_cycles(graph)

for entry in cache_entries:
    if not isinstance(entry, dict):
        continue
    nid = str(entry.get("node_id"))
    fm = fm_map.get(nid)
    if fm is None:
        add_error("cache-entry-without-frontmatter-source", node_id=nid, path=entry.get("path"))
        continue
    if fm.get("title") and fm.get("title") != entry.get("title"):
        add_warning("title-mismatch", node_id=nid, frontmatter=fm.get("title"), cache=entry.get("title"))

if LEGACY_LEDGER_JSON.exists():
    add_warning(
        "legacy-evidence-ledger-json-present",
        path=common.rel_to_root(ROOT, LEGACY_LEDGER_JSON),
        note="This file is migration input only and is not treated as source-of-truth.",
    )
    next_actions.append("Review the legacy ledger and migrate its evidence to observation files before removing it.")

observations: dict[str, dict[str, Any]] = {}
for path in common.observation_sources(ROOT):
    rel = common.rel_to_root(ROOT, path)
    try:
        payload = common.read_json(path)
    except json.JSONDecodeError as exc:
        add_error("observation-parse-error", path=rel, message=str(exc))
        continue
    if not isinstance(payload, dict):
        add_error("observation-not-object", path=rel)
        continue
    required = [
        "observation_id",
        "from",
        "to",
        "relation",
        "source_family",
        "refs",
        "observed_at",
        "freshness_basis",
        "raw_score",
        "counted_for_confidence",
        "conflicts_with",
    ]
    missing = [key for key in required if key not in payload]
    if missing:
        add_error("observation-missing-required-fields", path=rel, missing=missing)
        continue
    expected = common.observation_id(payload)
    if payload.get("observation_id") != expected:
        add_error("observation-id-mismatch", path=rel, expected=expected, actual=payload.get("observation_id"))
    if path.stem != payload.get("observation_id"):
        add_error("observation-file-stem-mismatch", path=rel, observation_id=payload.get("observation_id"))
    edge = (str(payload.get("from")), str(payload.get("to")), str(payload.get("relation")))
    if edge not in fm_edge_set and (edge[0], edge[1].split("#", 1)[0]) not in {(a, b.split("#", 1)[0]) for a, b, _ in fm_edge_set}:
        add_error("observation-edge-without-frontmatter", path=rel, edge=list(edge))
    obs_id = str(payload.get("observation_id"))
    canonical = common.canonical_observation_payload(payload)
    if obs_id in observations and common.canonical_observation_payload(observations[obs_id]) != canonical:
        add_error("observation-duplicate-conflict", observation_id=obs_id)
    observations[obs_id] = payload

if observations:
    if not LEDGER_JSONL.exists():
        add_error("derived-jsonl-missing", path=str(LEDGER_JSONL))
        next_actions.append("Run ~/.agents/scripts/domain/rebuild-index.py --write --json <PROJECT_ROOT>.")
    else:
        seen_jsonl: set[str] = set()
        try:
            with LEDGER_JSONL.open(encoding="utf-8") as fh:
                for lineno, line in enumerate(fh, 1):
                    if not line.strip():
                        continue
                    row = json.loads(line)
                    obs_id = str(row.get("observation_id"))
                    source_path = row.get("source_path")
                    if obs_id not in observations:
                        add_error("jsonl-observation-without-source", line=lineno, observation_id=obs_id)
                    expected_source = f"docs/domain/evidence/observations/{obs_id}.json"
                    if source_path != expected_source:
                        add_error("jsonl-source-path-mismatch", line=lineno, expected=expected_source, actual=source_path)
                    if obs_id in seen_jsonl:
                        add_error("jsonl-duplicate-observation", observation_id=obs_id)
                    seen_jsonl.add(obs_id)
        except json.JSONDecodeError as exc:
            add_error("jsonl-parse-error", path=str(LEDGER_JSONL), message=str(exc))

try:
    tracked = subprocess.check_output(["git", "-C", str(ROOT), "ls-files"], text=True).splitlines()
except subprocess.CalledProcessError as exc:
    tracked = []
    add_warning("git-ls-files-failed", message=str(exc))

tracked_set = set(tracked)


def expand_path(pattern: str) -> list[str]:
    if any(ch in pattern for ch in "*?["):
        return [path for path in tracked if common.match_path_glob(path, pattern)]
    return [pattern] if pattern in tracked_set or (ROOT / pattern).exists() else []


for entry in cache_entries:
    if not isinstance(entry, dict):
        continue
    nid = str(entry.get("node_id"))
    paths = entry.get("paths") or []
    if not isinstance(paths, list):
        add_error("cache-paths-not-list", node_id=nid)
        continue
    all_matched: set[str] = set()
    for pattern in paths:
        if not isinstance(pattern, str) or not pattern:
            continue
        matched = expand_path(pattern)
        all_matched.update(matched)
        if any(ch in pattern for ch in "*?["):
            if len(matched) > 30:
                add_warning("paths-expansion", node_id=nid, path=pattern, matched_count=len(matched), severity="red", scope="glob")
                next_actions.append(f"{nid}: narrow glob `{pattern}` or split the node.")
            elif len(matched) > 10:
                add_warning("paths-expansion", node_id=nid, path=pattern, matched_count=len(matched), severity="amber", scope="glob")
        elif not matched:
            add_warning("path-not-found", node_id=nid, path=pattern)
    if len(all_matched) > 100:
        add_warning("paths-expansion", node_id=nid, matched_count=len(all_matched), severity="red", scope="node-total")
        next_actions.append(f"{nid}: total path expansion is large; split the node or narrow paths.")
    elif len(all_matched) > 30:
        add_warning("paths-expansion", node_id=nid, matched_count=len(all_matched), severity="amber", scope="node-total")

# --- status lifecycle lint (deterministic, non-blocking warnings) ---
STATUS_ENUM_BY_TYPE: dict[str, set[str]] = {
    "adr": {"Proposed", "Accepted", "Deprecated"},
    "rule": {"Active", "Deprecated"},
    "postmortem": {"Draft", "Reviewed"},
    "spec": {"Active", "Superseded", "Deprecated"},
}
SUPERSEDED_STATUS_PREFIX = "Superseded"
DEPRECATED_STATUS = "Deprecated"
SUPERSEDES_RELATION = "supersedes"

for nid, fm in sorted(fm_map.items()):
    doc_type = str(fm.get("type") or "")
    allowed_statuses = STATUS_ENUM_BY_TYPE.get(doc_type)
    if allowed_statuses is None:
        continue  # glossary / unknown type: status enum not enforced here
    status_val = fm.get("status")
    if not status_val:
        continue  # absence is already reported as missing-required-field
    status_str = str(status_val)
    if status_str in allowed_statuses:
        continue
    if doc_type == "adr" and status_str.startswith(SUPERSEDED_STATUS_PREFIX):
        continue  # "Superseded by ADR-xxx" is a valid adr status
    add_warning(
        "status-not-in-enum",
        node_id=nid,
        doc_type=doc_type,
        status=status_str,
        allowed=sorted(allowed_statuses),
    )

for from_id, to_id, relation in sorted(fm_edge_set):
    if relation != SUPERSEDES_RELATION:
        continue
    target_id = to_id.split("#", 1)[0]
    target_fm = fm_map.get(target_id)
    if target_fm is None:
        continue  # unresolved target is already reported as unresolved-depends-on
    target_status = str(target_fm.get("status") or "")
    if target_status.startswith(SUPERSEDED_STATUS_PREFIX) or target_status == DEPRECATED_STATUS:
        continue
    add_warning(
        "supersede-target-not-superseded",
        node_id=from_id,
        target=target_id,
        target_status=target_status,
    )
    next_actions.append(f"{target_id}: set status to 'Superseded by {from_id}'.")

output_and_exit()
