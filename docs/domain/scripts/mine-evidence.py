#!/usr/bin/env python3
"""Deterministic git co-change miner for Layer 2 evidence (history family).

Enumerates declared edges from docs/domain/index.json, measures how often the
two endpoints' paths[] co-change in git history, and emits one history
observation per edge under docs/domain/evidence/observations/.

The scoring rules (式・期間・merge・path 一致・rename・raw_score) are defined by
policies/domain-evidence-ledger.md "history co-change の raw_score". This script
implements that policy; the policy is the single source of truth.

Determinism: output depends only on (declared edges, paths[], git history). No
LLM judgement, no human ack. Re-running converges (one history observation per
edge, latest co-change only) via prune-before-write on the prune-key
(from, to, relation, source_family).
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

script_dir = Path(__file__).resolve().parent
if (script_dir.parts[-3:] == ("skills", "domain-evidence-mine", "references")
        and not (script_dir / "domain_common.py").is_file()):
    # Home sync keeps the shared module under the same installation's scripts/domain.
    script_dir = script_dir.parents[2] / "scripts/domain"
sys.path.insert(0, str(script_dir))

from domain_common import (  # noqa: E402
    INDEX_REL,
    OBSERVATIONS_REL,
    DomainError,
    batch_result,
    domain_root,
    observation_id,
    parse_iso_datetime,
    path_matches_declaration,
    print_result,
    project_root,
    read_json,
    rel_to_root,
    resolve_mutation_path,
    safe_write_json,
)

# Constants mirror policies/domain-evidence-ledger.md. Change the policy first.
SOURCE_FAMILY = "history"
FRESHNESS_BASIS = "git-commit-time"
DEFAULT_MAX_COMMITS = 2000
RAW_SCORE_PRECISION = 6

_RECORD_SEP = "\x1e"
_UNIT_SEP = "\x1f"


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Deterministic git co-change miner for docs/domain Layer 2 evidence"
    )
    parser.add_argument("project_root", nargs="?", default=".")
    parser.add_argument(
        "--max-commits",
        type=int,
        default=DEFAULT_MAX_COMMITS,
        help=f"limit git history scan to the most recent N commits (default {DEFAULT_MAX_COMMITS})",
    )
    parser.add_argument("--json", action="store_true", default=True)
    return parser.parse_args(argv)


def path_matches(changed_file: str, declared_path: str) -> bool:
    """True if a changed file matches a declared path (file / directory prefix / glob)."""
    return path_matches_declaration(changed_file, declared_path)


def commit_touches(files: set[str], declared_paths: list[str]) -> bool:
    for changed in files:
        for declared in declared_paths:
            if path_matches(changed, declared):
                return True
    return False


def run_git_log(root: Path, max_commits: int) -> list[dict[str, Any]]:
    """Return [{hash, date, files:set}] for non-merge commits, newest first."""
    pretty = f"{_RECORD_SEP}%H{_UNIT_SEP}%aI"
    cmd = [
        "git",
        "-C",
        str(root),
        "log",
        "--no-merges",
        "--name-only",
        f"--max-count={max_commits}",
        f"--pretty=format:{pretty}",
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    except FileNotFoundError as exc:  # git not installed
        raise DomainError("git-missing", "git executable not found") from exc
    if proc.returncode != 0:
        raise DomainError("git-failed", proc.stderr.strip() or "git log failed")
    return _parse_git_log(proc.stdout)


def _parse_git_log(text: str) -> list[dict[str, Any]]:
    commits: list[dict[str, Any]] = []
    for chunk in text.split(_RECORD_SEP):
        if not chunk.strip():
            continue
        lines = chunk.split("\n")
        header = lines[0]
        if _UNIT_SEP not in header:
            continue
        commit_hash, date = header.split(_UNIT_SEP, 1)
        files = {line for line in lines[1:] if line.strip()}
        commits.append({"hash": commit_hash, "date": date.strip(), "files": files})
    return commits


def _node_paths(index: dict[str, Any]) -> dict[str, list[str]]:
    return {
        entry.get("node_id"): list(entry.get("paths") or [])
        for entry in index.get("entries") or []
        if entry.get("node_id")
    }


def _existing_history_by_key(obs_dir: Path) -> dict[tuple[Any, Any, Any, Any], list[Path]]:
    by_key: dict[tuple[Any, Any, Any, Any], list[Path]] = defaultdict(list)
    if not obs_dir.exists():
        return by_key
    for path in sorted(obs_dir.glob("*.json")):
        data = read_json(path)
        if isinstance(data, dict) and data.get("source_family") == SOURCE_FAMILY:
            key = (data.get("from"), data.get("to"), data.get("relation"), SOURCE_FAMILY)
            by_key[key].append(path)
    return by_key


def _delete(root: Path, path: Path) -> None:
    target = resolve_mutation_path(root, path)
    if target.exists():
        target.unlink()


def _score_edge(
    edge: dict[str, Any],
    node_paths: dict[str, list[str]],
    commits: list[dict[str, Any]],
) -> dict[str, Any] | None:
    """Return scoring data for an edge, or None if it cannot be scored (missing paths)."""
    from_paths = node_paths.get(edge.get("from")) or []
    to_paths = node_paths.get(edge.get("to")) or []
    if not from_paths or not to_paths:
        return None

    from_commits = to_commits = co_change = 0
    latest_dt = None
    latest_raw: str | None = None
    for commit in commits:
        touches_from = commit_touches(commit["files"], from_paths)
        touches_to = commit_touches(commit["files"], to_paths)
        if touches_from:
            from_commits += 1
        if touches_to:
            to_commits += 1
        if touches_from and touches_to:
            co_change += 1
            commit_dt = parse_iso_datetime(commit["date"])
            if commit_dt is not None and (latest_dt is None or commit_dt > latest_dt):
                latest_dt = commit_dt
                latest_raw = commit["date"]

    raw_score = round(co_change / max(1, min(from_commits, to_commits)), RAW_SCORE_PRECISION)
    return {
        "co_change": co_change,
        "from_commits": from_commits,
        "to_commits": to_commits,
        "raw_score": raw_score,
        "observed_at": latest_raw,
    }


def _build_observation(edge: dict[str, Any], scored: dict[str, Any]) -> dict[str, Any]:
    observation = {
        "from": edge.get("from"),
        "to": edge.get("to"),
        "relation": edge.get("relation"),
        "source_family": SOURCE_FAMILY,
        "refs": [],
        "observed_at": scored["observed_at"],
        "freshness_basis": FRESHNESS_BASIS,
        "raw_score": scored["raw_score"],
        "counted_for_confidence": scored["raw_score"] > 0,
        "conflicts_with": [],
    }
    return {"observation_id": observation_id(observation), **observation}


def mine(root: Path, max_commits: int) -> dict[str, Any]:
    index_path = root / INDEX_REL
    if not index_path.exists():
        raise DomainError(
            "no-index",
            "docs/domain/index.json is missing; run rebuild-index.py --write first.",
        )
    index = read_json(index_path)
    if not isinstance(index, dict):
        raise DomainError("bad-index", "docs/domain/index.json is not an object.")

    edges = index.get("edges") or []
    node_paths = _node_paths(index)
    commits = run_git_log(root, max_commits)

    obs_dir = root / OBSERVATIONS_REL
    existing_by_key = _existing_history_by_key(obs_dir)

    written: list[str] = []
    deleted: list[str] = []
    unscoreable: list[dict[str, Any]] = []
    no_cochange: list[dict[str, Any]] = []

    declared_keys = {
        (edge.get("from"), edge.get("to"), edge.get("relation"), SOURCE_FAMILY)
        for edge in edges
    }
    for stale_key, stale_paths in existing_by_key.items():
        if stale_key in declared_keys:
            continue
        for stale in stale_paths:
            _delete(root, stale)
            deleted.append(rel_to_root(root, stale))

    for edge in edges:
        prune_key = (edge.get("from"), edge.get("to"), edge.get("relation"), SOURCE_FAMILY)
        scored = _score_edge(edge, node_paths, commits)
        if scored is None:
            for stale in existing_by_key.get(prune_key, []):
                _delete(root, stale)
                deleted.append(rel_to_root(root, stale))
            unscoreable.append(
                {"from": edge.get("from"), "to": edge.get("to"), "relation": edge.get("relation")}
            )
            continue

        if scored["co_change"] == 0:
            # No supporting signal: prune any stale history observation, write nothing.
            for stale in existing_by_key.get(prune_key, []):
                _delete(root, stale)
                deleted.append(rel_to_root(root, stale))
            no_cochange.append(
                {"from": edge.get("from"), "to": edge.get("to"), "relation": edge.get("relation")}
            )
            continue

        observation = _build_observation(edge, scored)
        desired = obs_dir / f"{observation['observation_id']}.json"

        # Prune every existing history observation for this key except the desired file.
        for stale in existing_by_key.get(prune_key, []):
            if stale.name != desired.name:
                _delete(root, stale)
                deleted.append(rel_to_root(root, stale))

        if desired.exists() and read_json(desired) == observation:
            continue  # idempotent: unchanged score, no churn
        safe_write_json(root, desired, observation)
        written.append(rel_to_root(root, desired))

    changed_paths = sorted(set(written) | set(deleted))
    summary = (
        f"Mined {len(edges)} declared edge(s): "
        f"{len(written)} written, {len(deleted)} pruned, "
        f"{len(no_cochange)} without co-change, {len(unscoreable)} unscoreable."
    )
    return batch_result(
        "ok",
        summary=summary,
        changed_paths=changed_paths,
        details={
            "scanned_commits": len(commits),
            "max_commits": max_commits,
            "written": sorted(written),
            "deleted": sorted(deleted),
            "no_cochange": no_cochange,
            "unscoreable": unscoreable,
        },
    )


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    root = project_root(args.project_root)
    if not domain_root(root).exists():
        result = batch_result(
            "skip",
            summary="docs/domain is not present; nothing to mine.",
            next_actions=["Create docs/domain sources before mining evidence."],
        )
        print_result(result, args.json)
        return result["exit_code"]

    try:
        result = mine(root, args.max_commits)
    except DomainError as exc:
        result = batch_result(
            "blocked",
            exit_code=2,
            summary="Failed to mine co-change evidence.",
            errors=[{"kind": exc.kind, "message": str(exc)}],
        )
    except Exception as exc:  # pragma: no cover - defensive
        result = batch_result(
            "blocked",
            exit_code=2,
            summary="Failed to mine co-change evidence.",
            errors=[{"kind": type(exc).__name__, "message": str(exc)}],
        )

    print_result(result, args.json)
    return result["exit_code"]


if __name__ == "__main__":
    raise SystemExit(main())
