#!/usr/bin/env python3
"""Deterministic domain-knowledge reader for docs/domain/index.json (v3 cache).

This is the single source of truth for the *read* path described in
``~/.agents/policies/domain-read-guide.md``. Consumer skills extract candidate
triggers / changed paths / citing text and delegate matching, traversal, cite
resolution, relevance ranking and the 3-section split to this script so that
the behaviour is identical everywhere and unit-testable.

Pipeline (all deterministic given index.json + inputs):

    freshness check -> primary match (when_changed / paths)
    -> cite resolution (Tier1 node_id / Tier2 slug / Tier3 legacy=warning)
    -> depends_on traversal (secondary) -> must_review expansion
    -> relevance ranking -> 3-section fill (context / overflow / glossary / postmortem)

The ranking encodes three fixes over a naive readout:

    (1) explicit cite is resolved (not just literal node_id equality) and pinned
        to the body unconditionally.
    (2) "trigger hit count" is replaced by a *specificity-weighted* relevance
        score, so a node that merely enumerates many triggers cannot outrank a
        node hit on more specific signals.
    (3) coarse ``module`` triggers (directory-like, namespace roots, or high
        document-frequency across the corpus) are down-weighted so they stop
        dragging tangential nodes into the body.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

from domain_common import (  # noqa: E402
    DomainError,
    INDEX_REL,
    LEDGER_JSONL_REL,
    VALID_RELATIONS,
    build_source_manifest,
    compute_edge_confidence,
    normalize_term,
    observation_sources,
    path_matches_declaration,
    project_root,
    read_json,
    resolve_now,
    stable_json_dumps,
)

# --- constants ---------------------------------------------------------------

EXPECTED_VERSION = 3
MAIN_TYPES = ("rule", "adr", "spec")
ADR_SPEC_TYPES = ("adr", "spec")

CAP_CONTEXT = 10
CAP_GLOSSARY = 10
CAP_POSTMORTEM = 3
TYPE_QUOTA = 3  # minimum hops:0 body slots reserved for adr/spec and for rule
MAX_HOP = 2
DEFAULT_HOP = 1

DEFAULT_STATUS = ("Active", "Accepted", "Proposed")
REFERENCE_TYPES = ("glossary", "postmortem")  # status-unconditional reference nodes
VALID_TRIGGER_PREFIXES = ("table", "module", "endpoint", "file", "concept")

# glossary term/alias matching plane (concept: triggers only, normalized exact match)
CONCEPT_PREFIX = "concept"
GLOSSARY_MATCH_ORIGIN_TERM = "term"
GLOSSARY_MATCH_ORIGIN_ALIAS = "alias"

# base specificity weight per trigger prefix (higher = more specific signal)
PREFIX_WEIGHT = {"file": 3, "table": 3, "endpoint": 3, "concept": 2, "module": 2}
PATH_WEIGHT = 3
COARSE_MODULE_WEIGHT = 1
# a module value seen on this many entries (or more) is treated as a broad tag
COARSE_MODULE_DF = 5

STATUS_RANK = {"Active": 2, "Accepted": 2, "Proposed": 1}

# zero-hit recall assist: advisory outputs when inputs were given but nothing
# matched directly (guessed wording vs the exact-match vocabulary is the usual cause).
# actions are cause-separated (trigger vocabulary alignment / path registration check),
# plus a status-filter notice when raw hits exist but the status filter dropped them all.
NO_DIRECT_MATCH_WARNING = "no-direct-match"
NO_DIRECT_MATCH_NEXT_ACTION = (
    "--list-triggers（入力 trigger と同じ prefix を --trigger-prefix=<prefix> で指定）で "
    "active_count > 0 の登録語彙を確認し、trigger の表記を合わせて再実行する"
)
NO_DIRECT_MATCH_PATH_NEXT_ACTION = (
    "paths を repo-relative（区切りは /）に正規化し、対象 node の paths[] に"
    "具体パスまたは glob が登録されているか確認して再実行する"
)
STATUS_FILTERED_MATCH_WARNING = "status-filtered-match"
STATUS_FILTERED_MATCH_NEXT_ACTION = (
    "登録は存在するが現在の --status で除外されている。履歴参照が必要な場合のみ"
    "明示的に --status を指定して再実行する（status は自動拡張しない）"
)

# PyYAML unavailable: fail closed (non-zero exit) instead of serving a stale
# index. rebuild-index / validate already require PyYAML, so a read-only mode
# without it has no operational value.
MISSING_DEPENDENCY_KIND = "missing-dependency"
MISSING_DEPENDENCY_EXIT_CODE = 1
MISSING_DEPENDENCY_GUIDANCE = (
    "PyYAML is required to verify index freshness. "
    "Install it with `pip install pyyaml` or run via `uv run --with pyyaml`."
)

# --cite-from read restriction (fix #7b): reads are confined to the project
# root, symmetric with the write-side guard (domain_common.resolve_mutation_path).
# a violating file is skipped with an advisory warning; processing continues.
CITE_FROM_OUTSIDE_ROOT_WARNING = "cite-from-outside-root"

# --- trigger / path matching (mirrors domain-read-guide.md + domain-query) ----


def split_trigger(trigger: str) -> tuple[str, str]:
    prefix, _, target = trigger.partition(":")
    return prefix, target


def trigger_matches(input_trigger: str, entry_trigger: str) -> bool:
    i_prefix, i_target = split_trigger(input_trigger)
    e_prefix, e_target = split_trigger(entry_trigger)
    if i_prefix != e_prefix:
        return False
    if i_prefix == "table":
        return i_target.lower() == e_target.lower()
    if i_prefix == "module":
        return (
            e_target == i_target
            or e_target.startswith(i_target + ".")
            or i_target.startswith(e_target + ".")
        )
    if i_prefix == "endpoint":
        return e_target.startswith(i_target)
    if i_prefix in ("file", "concept"):
        return i_target == e_target
    return False


def path_matches(changed_path: str, entry_paths: list[str]) -> bool:
    return any(path_matches_declaration(changed_path, declared) for declared in entry_paths)


# --- node_id / slug helpers --------------------------------------------------

_TYPED_STEM_RE = re.compile(
    r"^(?:ADR|RULE|INC)-\d{8}-\d{6}-[0-9a-f]{4}-(?P<slug>.+)$", re.IGNORECASE
)
_LEGACY_NUMERIC_RE = re.compile(r"^(?:ADR|RULE|INC)-(\d+)$", re.IGNORECASE)


def node_slug(node_id: str) -> str:
    """Return the human slug of a node_id, robust to the timestamp-hash scheme.

    ``adr:ADR-20260523-010226-c700-cancelled-at-column`` -> ``cancelled-at-column``
    ``glossary:active-grant`` -> ``active-grant``
    """
    _, _, stem = node_id.partition(":")
    m = _TYPED_STEM_RE.match(stem)
    if m:
        return m.group("slug").lower()
    return stem.lower()


# --- cite extraction + resolution (fix #1) -----------------------------------

# tokens that may appear in spec / design / diff text when authors cite knowledge
_CITE_TOKEN_RE = re.compile(
    r"""
    (?:(?P<typed>(?:adr|rule|postmortem|glossary|spec):[A-Za-z0-9_\-#]+))   # adr:ADR-... / glossary:foo
    | (?P<filestem>(?:ADR|RULE|INC)-\d{8}-\d{6}-[0-9a-f]{4}-[A-Za-z0-9-]+)  # bare filename stem
    | (?P<legacyslug>(?:ADR|RULE|INC)-\d+-[A-Za-z0-9-]+)                     # legacy numeric WITH slug
    | (?P<legacynum>(?:ADR|RULE|INC)-\d+)                                    # legacy numeric only
    """,
    re.IGNORECASE | re.VERBOSE,
)


def extract_cites(texts: list[str]) -> list[str]:
    found: list[str] = []
    seen: set[str] = set()
    for text in texts:
        for m in _CITE_TOKEN_RE.finditer(text):
            token = m.group(0).strip()
            key = token.lower()
            if key not in seen:
                seen.add(key)
                found.append(token)
    return found


def resolve_cite(token: str, entries_by_node: dict[str, dict], slug_index: dict[str, list[str]]) -> dict[str, Any]:
    """Resolve a raw citation token to a node_id.

    Tier 1: exact node_id / node_id stem.
    Tier 2: slug match (renamed legacy refs keep their slug).
    Tier 3: legacy numeric only (e.g. ``ADR-009``) -> needs legacy_id backfill,
            reported as unresolved (never silently dropped).
    """
    raw = token.strip()
    lowered = raw.lower()

    # Tier 1: typed node_id or node_id whose stem matches
    if lowered.startswith(("adr:", "rule:", "postmortem:", "glossary:", "spec:")):
        for node_id in entries_by_node:
            if node_id.lower() == lowered:
                return {"raw": raw, "resolved": node_id, "tier": 1}
        # typed but unknown -> still try slug of its tail
    else:
        # bare filename stem -> match node_id stem
        for node_id in entries_by_node:
            _, _, stem = node_id.partition(":")
            if stem.lower() == lowered:
                return {"raw": raw, "resolved": node_id, "tier": 1}

    # Tier 2: slug match
    slug = _cite_slug(raw)
    if slug and slug in slug_index:
        candidates = slug_index[slug]
        if len(candidates) == 1:
            return {"raw": raw, "resolved": candidates[0], "tier": 2}
        return {"raw": raw, "resolved": None, "tier": 2, "ambiguous": candidates}

    # Tier 3: legacy numeric only (no slug to match on)
    if _LEGACY_NUMERIC_RE.match(raw) or re.match(r"^(?:adr|rule|postmortem):\d+$", lowered):
        return {"raw": raw, "resolved": None, "tier": 3, "reason": "legacy-numeric-no-backfill"}

    return {"raw": raw, "resolved": None, "tier": None, "reason": "unrecognized"}


def _cite_slug(token: str) -> str | None:
    raw = token.strip()
    # typed node_id tail: adr:ADR-...-slug  OR  adr:my-slug
    if ":" in raw:
        _, _, tail = raw.partition(":")
        m = _TYPED_STEM_RE.match(tail)
        if m:
            return m.group("slug").lower()
        # glossary:active-grant / spec:book--ebook
        if not re.match(r"^(?:ADR|RULE|INC)-\d+$", tail, re.IGNORECASE):
            return tail.lower() or None
        return None
    m = _TYPED_STEM_RE.match(raw)
    if m:
        return m.group("slug").lower()
    # legacy numeric with slug: ADR-019-cancelled-at-column
    m2 = re.match(r"^(?:ADR|RULE|INC)-\d+-(?P<slug>[A-Za-z0-9-]+)$", raw, re.IGNORECASE)
    if m2:
        return m2.group("slug").lower()
    return None


# --- relevance weighting (fix #2 and #3) -------------------------------------


def build_module_df(entries: list[dict]) -> dict[str, int]:
    """Document frequency of each module trigger value across all entries."""
    df: dict[str, int] = defaultdict(int)
    for entry in entries:
        seen: set[str] = set()
        for trig in entry.get("when_changed") or []:
            prefix, value = split_trigger(trig)
            if prefix == "module" and value not in seen:
                seen.add(value)
                df[value] += 1
    return dict(df)


def build_module_roots(entries: list[dict]) -> set[str]:
    """Module values that are a namespace prefix of another module value."""
    values: set[str] = set()
    for entry in entries:
        for trig in entry.get("when_changed") or []:
            prefix, value = split_trigger(trig)
            if prefix == "module":
                values.add(value)
    roots: set[str] = set()
    for value in values:
        for other in values:
            if other != value and (
                other.startswith(value + ".") or other.startswith(value + "/")
            ):
                roots.add(value)
                break
    return roots


def is_coarse_module(value: str, module_df: dict[str, int], module_roots: set[str]) -> bool:
    if "/" in value:
        return True
    if value in module_roots:
        return True
    if module_df.get(value, 0) >= COARSE_MODULE_DF:
        return True
    return False


def trigger_weight(trigger: str, module_df: dict[str, int], module_roots: set[str]) -> int:
    prefix, value = split_trigger(trigger)
    if prefix == "module" and is_coarse_module(value, module_df, module_roots):
        return COARSE_MODULE_WEIGHT
    return PREFIX_WEIGHT.get(prefix, 1)


# --- trigger vocabulary (zero-hit recall assist) ------------------------------


def build_trigger_vocabulary(
    entries: list[dict], status_filter: tuple[str, ...] | None = None
) -> dict[str, list[dict[str, Any]]]:
    """Vocabulary of ``when_changed`` triggers across the corpus, per valid prefix.

    Triggers are aggregated per *logical* value — ``table:`` values are casefolded
    to a lowercase canonical form, other prefixes keep their registered string —
    and duplicates of the same logical trigger inside one entry count as 1 node.
    This lets a reader align guessed terms with the exact registered vocabulary —
    ``concept:`` / ``file:`` match by exact equality, so near-miss wording
    (e.g. ``concept:支払い`` vs registered ``concept:支払い方法``) never hits.

    Glossary ``term`` / ``aliases`` also join the ``concept`` vocabulary in
    ``normalize_term`` canonical form (the glossary matching plane matches on
    that form), deduplicated per entry against the same ``seen`` set.

    Each prefix maps to a value-sorted list. Without ``status_filter`` each item
    is the backward-compatible ``{"value", "count"}`` (count = declaring nodes,
    status/type unconditional). With ``status_filter`` each item also carries
    ``active_count`` (nodes passing the filter: main types by status, reference
    types unconditionally) and ``total_count`` (== count), so a reader can tell
    "registered but status-filtered" apart from "not registered". Items with
    ``active_count == 0`` are kept for history-oriented diagnosis.
    """
    totals: dict[str, dict[str, int]] = {
        prefix: defaultdict(int) for prefix in VALID_TRIGGER_PREFIXES
    }
    actives: dict[str, dict[str, int]] = {
        prefix: defaultdict(int) for prefix in VALID_TRIGGER_PREFIXES
    }
    for entry in entries:
        entry_is_active = entry.get("type") in REFERENCE_TYPES or (
            status_filter is not None and entry.get("status") in status_filter
        )
        seen: set[tuple[str, str]] = set()
        for trig in entry.get("when_changed") or []:
            prefix, value = split_trigger(trig)
            if prefix not in totals or not value:
                continue
            canonical = value.casefold() if prefix == "table" else value
            key = (prefix, canonical)
            if key in seen:
                continue
            seen.add(key)
            totals[prefix][canonical] += 1
            if entry_is_active:
                actives[prefix][canonical] += 1
        if entry.get("type") == "glossary":
            for raw_value in [entry.get("term"), *(entry.get("aliases") or [])]:
                canonical = normalize_term(str(raw_value or ""))
                if not canonical:
                    continue
                key = (CONCEPT_PREFIX, canonical)
                if key in seen:
                    continue
                seen.add(key)
                totals[CONCEPT_PREFIX][canonical] += 1
                if entry_is_active:
                    actives[CONCEPT_PREFIX][canonical] += 1
    if status_filter is None:
        return {
            prefix: [{"value": value, "count": count} for value, count in sorted(values.items())]
            for prefix, values in totals.items()
        }
    return {
        prefix: [
            {
                "value": value,
                "count": count,
                "active_count": actives[prefix].get(value, 0),
                "total_count": count,
            }
            for value, count in sorted(values.items())
        ]
        for prefix, values in totals.items()
    }


# --- core pipeline -----------------------------------------------------------


def load_index(root: Path) -> tuple[dict[str, Any], list[str]]:
    warnings: list[str] = []
    index_path = root / INDEX_REL
    if not (root / "docs" / "domain").exists():
        raise DomainError("no-domain", "docs/domain/ not found")
    if not index_path.exists():
        raise DomainError("no-index", "docs/domain/index.json not found")
    index = read_json(index_path)
    if index.get("version") != EXPECTED_VERSION:
        raise DomainError("unsupported-version", f"index.json version != {EXPECTED_VERSION}")
    manifest = index.get("source_manifest")
    if not manifest:
        raise DomainError("stale", "source_manifest missing")
    # missing-dependency (PyYAML unavailable) propagates as-is: the CLI exits
    # non-zero instead of degrading the freshness check to a warning.
    current = build_source_manifest(root)
    if manifest.get("manifest_hash") != current.get("manifest_hash"):
        raise DomainError("stale", "source_manifest mismatch")
    return index, warnings


def parse_list_arg(value: str | None) -> list[str]:
    if not value:
        return []
    return [item.strip() for item in value.split(",") if item.strip()]


def load_observations(root: Path) -> list[dict[str, Any]]:
    """Load Layer 2 observations: evidence/observations/*.json, falling back to evidence-ledger.jsonl.

    Returns an empty list when no evidence exists (caller treats empty as "Layer 1 only").
    """
    observations: list[dict[str, Any]] = []
    sources = observation_sources(root)
    if sources:
        for path in sources:
            data = read_json(path)
            if isinstance(data, dict):
                observations.append(data)
        return observations

    ledger = root / LEDGER_JSONL_REL
    if ledger.exists():
        for line in ledger.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if not stripped:
                continue
            try:
                data = json.loads(stripped)
            except ValueError:
                continue
            if isinstance(data, dict):
                observations.append(data)
    return observations


def _overlay_edge_confidence(
    edges: list[dict[str, Any]],
    result: dict[str, Any],
    observations: list[dict[str, Any]],
    now: Any,
) -> list[dict[str, Any]]:
    """Advisory edge confidence for declared edges whose both endpoints are surfaced in the output.

    Pure overlay: never changes the node set or ranking (Layer 1 determinism preserved).
    """
    surfaced: set[str] = set()
    for key in ("context_refs", "overflow_refs", "glossary_refs", "postmortem_refs"):
        for ref in result.get(key, []) or []:
            node_id = ref.get("node_id")
            if node_id:
                surfaced.add(node_id)
    if not surfaced:
        return []

    by_pair: dict[tuple[Any, Any], list[dict[str, Any]]] = defaultdict(list)
    for obs in observations:
        by_pair[(obs.get("from"), obs.get("to"))].append(obs)

    overlay: list[dict[str, Any]] = []
    seen: set[tuple[Any, Any, Any]] = set()
    for edge in edges:
        edge_from, edge_to, relation = edge.get("from"), edge.get("to"), edge.get("relation")
        if edge_from not in surfaced or edge_to not in surfaced:
            continue
        key = (edge_from, edge_to, relation)
        if key in seen:
            continue
        seen.add(key)
        conf = compute_edge_confidence(edge, by_pair.get((edge_from, edge_to), []), now)
        overlay.append(
            {
                "from": edge_from,
                "to": edge_to,
                "relation": relation,
                "confidence_state": conf["state"],
                "score": conf["score"],
                "counted": conf["counted"],
                "unresolved_conflicts": conf["unresolved_conflicts"],
            }
        )
    overlay.sort(key=lambda item: (str(item["from"]), str(item["to"]), str(item["relation"])))
    return overlay


def run(
    triggers: list[str],
    paths: list[str],
    cites: list[str],
    *,
    root: Path,
    hop: int = DEFAULT_HOP,
    status_filter: tuple[str, ...] = DEFAULT_STATUS,
    no_evidence: bool = False,
    now: Any = None,
) -> dict[str, Any]:
    index, warnings = load_index(root)
    # graceful degradation: evidence があれば confidence を重ね、無ければ純 Layer 1 出力。
    observations: list[dict[str, Any]] | None = None
    if not no_evidence:
        loaded = load_observations(root)
        if loaded:
            observations = loaded
    return evaluate(
        index,
        triggers,
        paths,
        cites,
        hop=hop,
        status_filter=status_filter,
        base_warnings=warnings,
        observations=observations,
        now=now,
    )


def evaluate(
    index: dict[str, Any],
    triggers: list[str],
    paths: list[str],
    cites: list[str] | None = None,
    *,
    hop: int = DEFAULT_HOP,
    status_filter: tuple[str, ...] = DEFAULT_STATUS,
    base_warnings: list[str] | None = None,
    observations: list[dict[str, Any]] | None = None,
    now: Any = None,
) -> dict[str, Any]:
    """Pure ranking pipeline over an already-loaded v3 index dict (no file IO).

    When ``observations`` is provided, an advisory ``edge_confidence`` overlay is attached
    without affecting the node set or ranking. When it is None, the output is byte-identical
    to the Layer 1-only behavior (no confidence field).
    """
    warnings: list[str] = list(base_warnings or [])
    cites = cites or []
    entries: list[dict] = index.get("entries") or []
    edges: list[dict] = index.get("edges") or []
    entries_by_node = {e["node_id"]: e for e in entries if e.get("node_id")}

    if hop > MAX_HOP:
        warnings.append("hop-clamped-to-2")
        hop = MAX_HOP

    for trig in triggers:
        prefix, _ = split_trigger(trig)
        if prefix not in VALID_TRIGGER_PREFIXES:
            warnings.append(f"invalid-trigger-prefix:{trig}")

    module_df = build_module_df(entries)
    module_roots = build_module_roots(entries)

    slug_index: dict[str, list[str]] = defaultdict(list)
    for node_id in entries_by_node:
        slug_index[node_slug(node_id)].append(node_id)

    valid_triggers = [t for t in triggers if split_trigger(t)[0] in VALID_TRIGGER_PREFIXES]

    # --- Step: primary (hops:0) ---
    # raw (pre status/type filter) per-cause match sets are collected alongside
    # primary for match_diagnostics without changing the primary node set
    primary: dict[str, dict] = {}
    raw_trigger_nodes: set[str] = set()
    raw_path_nodes: set[str] = set()
    matched_input_triggers: set[str] = set()
    for entry in entries:
        node_id = entry.get("node_id")
        if not node_id:
            continue
        matched_triggers: list[str] = []
        for in_trig in valid_triggers:
            for e_trig in entry.get("when_changed") or []:
                if trigger_matches(in_trig, e_trig):
                    matched_triggers.append(e_trig)
                    matched_input_triggers.add(in_trig)
        matched_triggers = sorted(set(matched_triggers))
        matched_paths: list[str] = []
        entry_paths = entry.get("paths") or []
        for changed in paths:
            if path_matches(changed, entry_paths):
                matched_paths.append(changed)
        matched_paths = sorted(set(matched_paths))
        if matched_triggers:
            raw_trigger_nodes.add(node_id)
        if matched_paths:
            raw_path_nodes.add(node_id)
        if matched_triggers or matched_paths:
            primary[node_id] = {
                "node_id": node_id,
                "type": entry.get("type"),
                "title": entry.get("title"),
                "status": entry.get("status"),
                "date": entry.get("date") or "",
                "hops": 0,
                "matched_trigger": matched_triggers,
                "matched_path": matched_paths,
            }

    # --- Step: glossary term/alias matching plane (concept: triggers only) ---
    # Additive plane: normalized exact match against glossary term / aliases.
    # Hits surface only in glossary_refs and match_diagnostics — primary,
    # ranking, traversal and context_refs stay untouched.
    glossary_hits: dict[str, dict[str, Any]] = {}
    concept_inputs = {
        trig: normalize_term(split_trigger(trig)[1])
        for trig in valid_triggers
        if split_trigger(trig)[0] == CONCEPT_PREFIX
    }
    if concept_inputs:
        for entry in entries:
            if entry.get("type") != "glossary":
                continue
            node_id = entry.get("node_id")
            if not node_id:
                continue
            term_norm = normalize_term(str(entry.get("term") or ""))
            alias_norms = {
                normalize_term(str(alias)) for alias in entry.get("aliases") or []
            }
            for in_trig, in_norm in concept_inputs.items():
                if not in_norm:
                    continue
                if term_norm and in_norm == term_norm:
                    origin = GLOSSARY_MATCH_ORIGIN_TERM
                elif in_norm in alias_norms:
                    origin = GLOSSARY_MATCH_ORIGIN_ALIAS
                else:
                    continue
                hit = glossary_hits.setdefault(
                    node_id, {"triggers": set(), "origin": origin}
                )
                hit["triggers"].add(in_trig)
                # term wins when both term and alias match for the same node
                if origin == GLOSSARY_MATCH_ORIGIN_TERM:
                    hit["origin"] = GLOSSARY_MATCH_ORIGIN_TERM
                matched_input_triggers.add(in_trig)

    # --- Step: cite resolution (fix #1) ---
    cite_resolution: list[dict] = []
    cited_nodes: set[str] = set()
    for token in cites:
        res = resolve_cite(token, entries_by_node, slug_index)
        cite_resolution.append(res)
        if res.get("resolved"):
            cited_nodes.add(res["resolved"])
        else:
            warnings.append(f"unresolved-cite:{res['raw']}")

    # --- Step: traversal (secondary) ---
    adjacency: dict[str, list[tuple[str, str]]] = defaultdict(list)
    for edge in edges:
        if edge.get("relation") not in VALID_RELATIONS:
            continue
        adjacency[edge["from"]].append((edge["to"], edge["relation"]))

    secondary: dict[str, dict] = {}
    traversal_roots = set(primary) | cited_nodes
    visited = set(traversal_roots)
    frontier = sorted(traversal_roots)
    via_path: dict[str, list] = {node_id: [] for node_id in traversal_roots}
    for _ in range(hop):
        next_frontier: list[str] = []
        for node in frontier:
            for neighbor, rel in adjacency.get(node, []):
                if neighbor == node or neighbor not in entries_by_node:
                    if neighbor not in entries_by_node:
                        warnings.append(f"broken-edge:{node}->{neighbor}")
                    continue
                if neighbor not in visited:
                    visited.add(neighbor)
                    via_path[neighbor] = via_path.get(node, []) + [
                        {"from": node, "relation": rel, "to": neighbor}
                    ]
                    next_frontier.append(neighbor)
                    e = entries_by_node[neighbor]
                    secondary[neighbor] = {
                        "node_id": neighbor,
                        "type": e.get("type"),
                        "title": e.get("title"),
                        "status": e.get("status"),
                        "date": e.get("date") or "",
                        "hops": len(via_path[neighbor]),
                        "via_path": via_path[neighbor],
                    }
        frontier = next_frontier

    # --- Step: must_review expansion ---
    must_review: dict[str, dict] = {}
    must_review_sources = set(primary) | set(secondary) | cited_nodes
    for node_id in sorted(must_review_sources):
        entry = entries_by_node.get(node_id, {})
        for mr_id in entry.get("must_review") or []:
            parent_id = mr_id.split("#", 1)[0]
            if parent_id in entries_by_node and parent_id not in must_review:
                e = entries_by_node[parent_id]
                must_review[parent_id] = {
                    "node_id": parent_id,
                    "type": e.get("type"),
                    "title": e.get("title"),
                    "status": e.get("status"),
                    "date": e.get("date") or "",
                    "via_must_review_from": node_id,
                }
            elif parent_id not in entries_by_node:
                warnings.append(f"unresolved-must-review:{mr_id}")

    # --- Step: assemble candidates with relevance score ---
    def relevance_weight(info: dict) -> int:
        total = PATH_WEIGHT * len(info.get("matched_path", []))
        for trig in info.get("matched_trigger", []):
            total += trigger_weight(trig, module_df, module_roots)
        return total

    def status_ok(status: str | None, node_type: str | None) -> bool:
        if node_type in REFERENCE_TYPES:
            return True
        return status in status_filter

    # union of primary + secondary + cited, restricted later by section type
    candidates: dict[str, dict] = {}
    for node_id, info in primary.items():
        candidates[node_id] = dict(info)
    for node_id, info in secondary.items():
        if node_id not in candidates:
            candidates[node_id] = dict(info)
    for node_id in cited_nodes:
        if node_id not in candidates and node_id in entries_by_node:
            e = entries_by_node[node_id]
            candidates[node_id] = {
                "node_id": node_id,
                "type": e.get("type"),
                "title": e.get("title"),
                "status": e.get("status"),
                "date": e.get("date") or "",
                "hops": 0,
                "matched_trigger": [],
                "matched_path": [],
            }
    # main-type nodes reached only via must_review enter the body candidate pool
    # (hops:1). glossary / postmortem reached via must_review are handled in their
    # own reference sections below.
    for node_id, info in must_review.items():
        if node_id not in candidates and info.get("type") in MAIN_TYPES:
            candidates[node_id] = {
                "node_id": node_id,
                "type": info.get("type"),
                "title": info.get("title"),
                "status": info.get("status"),
                "date": info.get("date") or "",
                "hops": 1,
                "matched_trigger": [],
                "matched_path": [],
                "via_must_review_from": info.get("via_must_review_from"),
            }

    for node_id, info in candidates.items():
        info["cited"] = node_id in cited_nodes
        info["strength"] = 2 if (info.get("matched_trigger") and info.get("matched_path")) else 1
        info["relevance"] = relevance_weight(info)
        info["status_rank"] = STATUS_RANK.get(info.get("status"), 0)

    # --- Step: rank + 3-section fill ---
    main_pool = [
        info
        for info in candidates.values()
        if info.get("type") in MAIN_TYPES
        and (info.get("cited") or status_ok(info.get("status"), info.get("type")))
    ]

    # deterministic sort: node_id asc first (stable tie-break), then desc by keys
    main_pool.sort(key=lambda i: i["node_id"])
    main_pool.sort(
        key=lambda i: (
            1 if i["cited"] else 0,
            1 if i["hops"] == 0 else 0,
            i["strength"],
            i["relevance"],
            i["status_rank"],
            i["date"],
        ),
        reverse=True,
    )

    direct_matches = [i for i in main_pool if i["hops"] == 0 and not i["cited"]]

    selected: list[dict] = []
    selected_ids: set[str] = set()

    def add(info: dict) -> bool:
        if info["node_id"] in selected_ids or len(selected) >= CAP_CONTEXT:
            return False
        selected.append(info)
        selected_ids.add(info["node_id"])
        return True

    # (1) cited unconditionally
    for info in main_pool:
        if info["cited"]:
            add(info)

    # (2) type quota for hops:0 (adr/spec >=3, rule >=3); unused slots flow to the other
    def kind_count(types: tuple[str, ...]) -> int:
        return sum(1 for i in selected if i["type"] in types)

    adr_spec_h0 = [i for i in main_pool if i["hops"] == 0 and i["type"] in ADR_SPEC_TYPES and i["node_id"] not in selected_ids]
    rule_h0 = [i for i in main_pool if i["hops"] == 0 and i["type"] == "rule" and i["node_id"] not in selected_ids]
    for info in adr_spec_h0[: max(0, TYPE_QUOTA - kind_count(ADR_SPEC_TYPES))]:
        add(info)
    for info in rule_h0[: max(0, TYPE_QUOTA - kind_count(("rule",)))]:
        add(info)

    # (3) fill remaining by rank
    for info in main_pool:
        if len(selected) >= CAP_CONTEXT:
            break
        add(info)

    overflow = [i for i in main_pool if i["node_id"] not in selected_ids]
    demoted_direct = sum(1 for i in overflow if i["hops"] == 0 and not i["cited"])

    # selection (cite/quota/fill) decides membership; display order stays by rank
    body_in_rank_order = [i for i in main_pool if i["node_id"] in selected_ids]
    context_refs = [_context_view(i) for i in body_in_rank_order]
    overflow_refs = [_overflow_view(i) for i in overflow]

    # --- glossary (reference) ---
    # pool = link-derived nodes (primary / secondary / must_review) UNION direct
    # term/alias hits; direct hits sort first and survive the cap preferentially.
    glossary_pool: dict[str, dict] = {}
    for src in (primary, secondary, must_review):
        for node_id, info in src.items():
            if entries_by_node.get(node_id, {}).get("type") == "glossary":
                glossary_pool.setdefault(node_id, info)
    for node_id in sorted(cited_nodes):
        cited_entry = entries_by_node.get(node_id, {})
        if cited_entry.get("type") == "glossary":
            glossary_pool.setdefault(
                node_id,
                {"node_id": node_id, "title": cited_entry.get("title")},
            )
    for node_id in glossary_hits:
        if node_id not in glossary_pool:
            hit_entry = entries_by_node.get(node_id, {})
            glossary_pool[node_id] = {"node_id": node_id, "title": hit_entry.get("title")}
    glossary_sorted = sorted(
        glossary_pool.values(),
        key=lambda i: (
            0 if i["node_id"] in cited_nodes else 1,
            0 if i["node_id"] in glossary_hits else 1,
            i["node_id"],
        ),
    )
    glossary_refs = []
    for info in glossary_sorted[:CAP_GLOSSARY]:
        ref: dict[str, Any] = {"node_id": info["node_id"], "title": info.get("title")}
        hit = glossary_hits.get(info["node_id"])
        if hit:
            ref["matched_trigger"] = sorted(hit["triggers"])
            ref["matched_origin"] = hit["origin"]
        glossary_refs.append(ref)

    # --- postmortem (reference, via 1-hop depends_on BFS or must_review) ---
    postmortem_refs: list[dict] = []
    pm_seen: set[str] = set()
    for node_id in sorted(cited_nodes):
        cited_entry = entries_by_node.get(node_id, {})
        if cited_entry.get("type") == "postmortem":
            pm_seen.add(node_id)
            postmortem_refs.append(
                {
                    "node_id": node_id,
                    "title": cited_entry.get("title"),
                    "via": {"from": None, "relation": "cite"},
                }
            )
    postmortem_roots = [
        *sorted(cited_nodes),
        *sorted(set(primary) - cited_nodes),
    ]
    for node_id in postmortem_roots:
        for neighbor, rel in adjacency.get(node_id, []):
            e = entries_by_node.get(neighbor)
            if e and e.get("type") == "postmortem" and neighbor not in pm_seen:
                pm_seen.add(neighbor)
                postmortem_refs.append(
                    {
                        "node_id": neighbor,
                        "title": e.get("title"),
                        "via": {"from": node_id, "relation": rel},
                    }
                )
    for node_id, info in must_review.items():
        if info.get("type") == "postmortem" and node_id not in pm_seen:
            pm_seen.add(node_id)
            postmortem_refs.append(
                {
                    "node_id": node_id,
                    "title": info.get("title"),
                    "via": {"from": info.get("via_must_review_from"), "relation": "must_review"},
                }
            )
    postmortem_refs = postmortem_refs[:CAP_POSTMORTEM]

    # --- Step: cause-separated match diagnostics (additive; never feeds ranking) ---
    raw_direct_nodes = raw_trigger_nodes | raw_path_nodes
    eligible_main_direct_total = 0
    status_filtered_main_direct_total = 0
    for raw_node_id in raw_direct_nodes:
        raw_entry = entries_by_node.get(raw_node_id, {})
        if raw_entry.get("type") not in MAIN_TYPES:
            continue
        if raw_entry.get("status") in status_filter:
            eligible_main_direct_total += 1
        else:
            status_filtered_main_direct_total += 1
    unmatched_triggers: list[str] = []
    for trig in valid_triggers:
        if trig not in matched_input_triggers and trig not in unmatched_triggers:
            unmatched_triggers.append(trig)
    glossary_term_match_total = sum(
        1
        for hit in glossary_hits.values()
        if hit["origin"] == GLOSSARY_MATCH_ORIGIN_TERM
    )
    match_diagnostics = {
        "valid_trigger_input_count": len(valid_triggers),
        "path_input_count": len(paths),
        "resolved_cite_count": len(cited_nodes),
        "raw_trigger_match_total": len(raw_trigger_nodes),
        "raw_path_match_total": len(raw_path_nodes),
        "raw_direct_match_total": len(raw_direct_nodes),
        "eligible_main_direct_match_total": eligible_main_direct_total,
        "status_filtered_main_direct_match_total": status_filtered_main_direct_total,
        "unmatched_triggers": unmatched_triggers,
        "glossary_term_match_total": glossary_term_match_total,
        "glossary_alias_match_total": len(glossary_hits) - glossary_term_match_total,
        "glossary_direct_match_total": len(glossary_hits),
    }

    # zero-hit recall assist: inputs were given but nothing matched directly,
    # no cite resolved and no glossary term/alias hit -> advise per-cause input
    # fixes before concluding "no knowledge".
    # based on raw matches so a status-filtered hit does not fire the hint
    no_direct_match = (
        bool(valid_triggers or paths)
        and match_diagnostics["raw_direct_match_total"] == 0
        and match_diagnostics["resolved_cite_count"] == 0
        and match_diagnostics["glossary_direct_match_total"] == 0
    )
    if no_direct_match:
        warnings.append(NO_DIRECT_MATCH_WARNING)
    # raw main-type hits exist but the status filter dropped them all -> this is
    # NOT "unregistered knowledge"; advise an explicit --status (never auto-widened)
    status_filtered_only = (
        match_diagnostics["status_filtered_main_direct_match_total"] > 0
        and match_diagnostics["eligible_main_direct_match_total"] == 0
    )
    if status_filtered_only:
        warnings.append(STATUS_FILTERED_MATCH_WARNING)

    # stable action order: trigger vocabulary alignment first, then path check
    next_actions: list[str] = []
    if no_direct_match:
        if valid_triggers:
            next_actions.append(NO_DIRECT_MATCH_NEXT_ACTION)
        if paths:
            next_actions.append(NO_DIRECT_MATCH_PATH_NEXT_ACTION)
    if status_filtered_only:
        next_actions.append(STATUS_FILTERED_MATCH_NEXT_ACTION)

    result = {
        "version": EXPECTED_VERSION,
        "context_refs": context_refs,
        "overflow_refs": overflow_refs,
        "glossary_refs": glossary_refs,
        "postmortem_refs": postmortem_refs,
        "direct_match_total": len(direct_matches),
        "demoted_count": demoted_direct,
        "cite_resolution": cite_resolution,
        "warnings": sorted(set(warnings)),
        "match_diagnostics": match_diagnostics,
    }
    if next_actions:
        result["next_actions"] = next_actions
    if observations is not None:
        result["edge_confidence"] = _overlay_edge_confidence(
            index.get("edges", []) or [],
            result,
            observations,
            resolve_now(now),
        )
    return result


def _context_view(info: dict) -> dict:
    return {
        "node_id": info["node_id"],
        "type": info["type"],
        "title": info.get("title"),
        "status": info.get("status"),
        "hops": info["hops"],
        "cited": info["cited"],
        "strength": info["strength"],
        "relevance": info["relevance"],
        "matched_trigger": info.get("matched_trigger", []),
        "matched_path": info.get("matched_path", []),
    }


def _overflow_view(info: dict) -> dict:
    return {"node_id": info["node_id"], "title": info.get("title"), "type": info["type"]}


# --- CLI ---------------------------------------------------------------------


def fail_missing_dependency(exc: DomainError) -> int:
    print(f"{MISSING_DEPENDENCY_KIND}: {exc} {MISSING_DEPENDENCY_GUIDANCE}", file=sys.stderr)
    return MISSING_DEPENDENCY_EXIT_CODE


def resolve_cite_from_path(root: Path, raw: str) -> Path | None:
    """Resolve a --cite-from argument to a readable path inside the project root.

    Returns None (skip the file) when the argument contains ``..`` or the
    resolved path falls outside ``root`` — the read-side counterpart of
    ``domain_common.resolve_mutation_path``. Absolute paths inside the root
    stay allowed.
    """
    raw_path = Path(raw)
    if ".." in raw_path.parts:
        return None
    resolved = raw_path.resolve() if raw_path.is_absolute() else (root / raw_path).resolve()
    try:
        resolved.relative_to(root.resolve())
    except ValueError:
        return None
    return resolved


def merge_extra_warnings(result: dict[str, Any], extra: list[str]) -> dict[str, Any]:
    """Return a copy of ``result`` with ``extra`` merged into its warnings (sorted, deduped)."""
    if not extra:
        return result
    return {**result, "warnings": sorted(set(result["warnings"]) | set(extra))}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Deterministic docs/domain v3 reader")
    parser.add_argument("project_root", nargs="?", default=".")
    parser.add_argument("--triggers", default="", help="comma list of prefix:value")
    parser.add_argument("--paths", default="", help="comma list of repo-relative paths")
    parser.add_argument("--cites", default="", help="comma list of raw citation tokens")
    parser.add_argument("--cite-from", default="", help="comma list of files to scan for citations")
    parser.add_argument("--hop", type=int, default=DEFAULT_HOP)
    parser.add_argument("--status", default=",".join(DEFAULT_STATUS))
    parser.add_argument(
        "--now",
        default="",
        help="YYYY-MM-DD override for evidence decay (default: run date). Use for reproducible output.",
    )
    parser.add_argument(
        "--no-evidence",
        action="store_true",
        help="ignore evidence even if present and emit pure Layer 1 output (debug escape hatch)",
    )
    parser.add_argument(
        "--list-triggers",
        action="store_true",
        help="dump the registered when_changed trigger vocabulary (per prefix, with entry counts) and exit",
    )
    parser.add_argument(
        "--trigger-prefix",
        default="",
        help="with --list-triggers: restrict output to one prefix (table|module|endpoint|file|concept)",
    )
    parser.add_argument("--json", action="store_true", default=True)
    args = parser.parse_args(argv)

    root = project_root(args.project_root)

    if args.list_triggers:
        if args.trigger_prefix and args.trigger_prefix not in VALID_TRIGGER_PREFIXES:
            result = {
                "version": EXPECTED_VERSION,
                "trigger_vocabulary": {},
                "warnings": [f"invalid-trigger-prefix:{args.trigger_prefix}"],
            }
            print(stable_json_dumps(result), end="")
            return 0
        try:
            index, base_warnings = load_index(root)
            vocabulary = build_trigger_vocabulary(
                index.get("entries") or [],
                status_filter=tuple(parse_list_arg(args.status)),
            )
            if args.trigger_prefix:
                vocabulary = {args.trigger_prefix: vocabulary.get(args.trigger_prefix, [])}
            warnings = sorted(set(base_warnings))
        except DomainError as exc:
            if exc.kind == MISSING_DEPENDENCY_KIND:
                return fail_missing_dependency(exc)
            vocabulary = {}
            warnings = [exc.kind]
        result = {
            "version": EXPECTED_VERSION,
            "trigger_vocabulary": vocabulary,
            "warnings": warnings,
        }
        print(stable_json_dumps(result), end="")
        return 0
    cites = parse_list_arg(args.cites)
    cite_from_warnings: list[str] = []
    for fpath in parse_list_arg(args.cite_from):
        p = resolve_cite_from_path(root, fpath)
        if p is None:
            cite_from_warnings.append(f"{CITE_FROM_OUTSIDE_ROOT_WARNING}:{fpath}")
            continue
        try:
            cites.extend(extract_cites([p.read_text(encoding="utf-8")]))
        except OSError:
            pass
    # dedupe cites preserving order
    seen: set[str] = set()
    cites = [c for c in cites if not (c.lower() in seen or seen.add(c.lower()))]

    try:
        result = run(
            parse_list_arg(args.triggers),
            parse_list_arg(args.paths),
            cites,
            root=root,
            hop=args.hop,
            status_filter=tuple(parse_list_arg(args.status)),
            no_evidence=args.no_evidence,
            now=args.now,
        )
    except DomainError as exc:
        if exc.kind == MISSING_DEPENDENCY_KIND:
            return fail_missing_dependency(exc)
        result = {
            "version": EXPECTED_VERSION,
            "context_refs": [],
            "overflow_refs": [],
            "glossary_refs": [],
            "postmortem_refs": [],
            "direct_match_total": 0,
            "demoted_count": 0,
            "cite_resolution": [],
            "warnings": [exc.kind],
            "next_actions": ["/domain-status rebuild"] if exc.kind in ("stale", "unsupported-version") else [],
        }
        print(stable_json_dumps(merge_extra_warnings(result, cite_from_warnings)), end="")
        return 0

    print(stable_json_dumps(merge_extra_warnings(result, cite_from_warnings)), end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
