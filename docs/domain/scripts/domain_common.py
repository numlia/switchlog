#!/usr/bin/env python3
"""Shared helpers for docs/domain maintenance scripts."""

from __future__ import annotations

import datetime as _dt
import hashlib
import json
import os
import re
import secrets
import shutil
import stat
import tempfile
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any


DOMAIN_REL = Path("docs/domain")
SOURCE_DIRS = {
    "adr": "adr",
    "rule": "rules",
    "postmortem": "postmortems",
    "glossary": "glossary",
    "spec": "specs",
}
SOURCE_MARKDOWN_DIRS = tuple(Path("docs/domain") / d for d in SOURCE_DIRS.values())
VALID_RELATIONS = ("supersedes", "refines", "implements", "references", "derives_from")
PATH_GLOB_CHARS = "*?["
OBSERVATIONS_REL = Path("docs/domain/evidence/observations")
INDEX_REL = Path("docs/domain/index.json")
LEDGER_JSONL_REL = Path("docs/domain/evidence-ledger.jsonl")
LEGACY_LEDGER_JSON_REL = Path("docs/domain/evidence-ledger.json")
LEGACY_REL = Path("docs/domain/_legacy")
MUTATION_ALLOWLIST = (
    Path("docs/domain/adr"),
    Path("docs/domain/rules"),
    Path("docs/domain/postmortems"),
    Path("docs/domain/glossary"),
    Path("docs/domain/specs"),
    OBSERVATIONS_REL,
    LEGACY_REL,
    INDEX_REL,
    LEDGER_JSONL_REL,
)
RESULT_FIELDS = (
    "status",
    "exit_code",
    "summary",
    "errors",
    "warnings",
    "next_actions",
    "changed_paths",
    "details",
)


class DomainError(RuntimeError):
    """Expected domain script failure."""

    def __init__(self, kind: str, message: str, **details: Any) -> None:
        super().__init__(message)
        self.kind = kind
        self.details = details


@dataclass(frozen=True)
class SourceFile:
    rel_path: str
    abs_path: Path
    size: int
    sha256: str
    logical_time: str | None


def project_root(path: str | Path | None = None) -> Path:
    start = Path(path or ".").expanduser().resolve()
    if start.is_file():
        start = start.parent
    cur = start
    while True:
        if (cur / ".git").exists() or (cur / "CLAUDE.md").exists() or (cur / ".claude").exists():
            return cur
        if cur.parent == cur:
            return start
        cur = cur.parent


def domain_root(root: Path) -> Path:
    return root / DOMAIN_REL


def rel_to_root(root: Path, path: Path) -> str:
    return path.resolve().relative_to(root.resolve()).as_posix()


def match_path_glob(path: str, pattern: str) -> bool:
    """Match repository-relative paths without allowing ``*`` to cross ``/``."""
    index = 0
    fragments: list[str] = []
    while index < len(pattern):
        char = pattern[index]
        if char == "*":
            if index + 1 < len(pattern) and pattern[index + 1] == "*":
                if index + 2 < len(pattern) and pattern[index + 2] == "/":
                    fragments.append("(?:.*/)?")
                    index += 3
                else:
                    fragments.append(".*")
                    index += 2
            else:
                fragments.append("[^/]*")
                index += 1
        elif char == "?":
            fragments.append("[^/]")
            index += 1
        elif char == "[":
            end = pattern.find("]", index)
            if end == -1:
                fragments.append(re.escape(char))
                index += 1
            else:
                fragments.append(pattern[index : end + 1])
                index = end + 1
        else:
            fragments.append(re.escape(char))
            index += 1
    return re.fullmatch("".join(fragments), path) is not None


def path_matches_declaration(changed_path: str, declared_path: str) -> bool:
    """Match a repository file against a declared file, directory, or glob path."""
    if not declared_path:
        return False
    if any(char in declared_path for char in PATH_GLOB_CHARS):
        return match_path_glob(changed_path, declared_path)
    normalized_declared_path = declared_path.rstrip("/")
    if changed_path == normalized_declared_path:
        return True
    return changed_path.startswith(normalized_declared_path + "/")


def stable_json_dumps(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, sort_keys=True, indent=2) + "\n"


def stable_json_bytes(data: Any) -> bytes:
    return stable_json_dumps(data).encode("utf-8")


def write_stable_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(stable_json_dumps(data), encoding="utf-8")


def read_json(path: Path) -> Any:
    with path.open(encoding="utf-8") as fh:
        return json.load(fh)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def load_yaml() -> Any:
    try:
        import yaml  # type: ignore
    except ModuleNotFoundError as exc:
        raise DomainError(
            "missing-dependency",
            "PyYAML is required. Install it or run in an environment that provides yaml.",
            package="PyYAML",
        ) from exc
    return yaml


def split_frontmatter(text: str) -> tuple[dict[str, Any], str] | None:
    if not text.startswith("---\n"):
        return None
    end = text.find("\n---", 4)
    if end == -1:
        return None
    raw = text[4:end]
    body = text[text.find("\n", end + 4) + 1 :]
    yaml = load_yaml()
    parsed = yaml.safe_load(raw) or {}
    if not isinstance(parsed, dict):
        parsed = {}
    return parsed, body


def read_frontmatter(path: Path) -> tuple[dict[str, Any], str] | None:
    try:
        return split_frontmatter(path.read_text(encoding="utf-8"))
    except UnicodeDecodeError as exc:
        raise DomainError("decode-error", f"Cannot decode {path}", path=str(path)) from exc


def render_frontmatter(frontmatter: dict[str, Any], body: str) -> str:
    yaml = load_yaml()
    raw = yaml.safe_dump(frontmatter, allow_unicode=True, sort_keys=False).strip()
    return f"---\n{raw}\n---\n\n{body.lstrip()}"


def markdown_sources(root: Path) -> list[Path]:
    base = domain_root(root)
    if not base.exists():
        return []
    paths: list[Path] = []
    for rel_dir in SOURCE_MARKDOWN_DIRS:
        src_dir = root / rel_dir
        if src_dir.exists():
            paths.extend(p for p in src_dir.rglob("*.md") if is_manifest_source(root, p))
    return sorted(paths, key=lambda p: rel_to_root(root, p))


def observation_sources(root: Path) -> list[Path]:
    obs_dir = root / OBSERVATIONS_REL
    if not obs_dir.exists():
        return []
    return sorted(
        (p for p in obs_dir.rglob("*.json") if is_manifest_source(root, p)),
        key=lambda p: rel_to_root(root, p),
    )


def is_manifest_source(root: Path, path: Path) -> bool:
    rel = Path(rel_to_root(root, path))
    parts = rel.parts
    if len(parts) < 3 or parts[:2] != ("docs", "domain"):
        return False
    if "_legacy" in parts:
        return False
    if rel in (INDEX_REL, LEDGER_JSONL_REL, LEGACY_LEDGER_JSON_REL):
        return False
    if path.name.startswith("."):
        return False
    if path.suffix.lower() == ".md":
        return any(rel.is_relative_to(src) for src in SOURCE_MARKDOWN_DIRS)
    if path.suffix.lower() == ".json":
        return rel.is_relative_to(OBSERVATIONS_REL)
    return False


def normalize_logical_time(value: Any) -> str | None:
    if value is None:
        return None
    raw = str(value).strip()
    if not raw:
        return None
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw):
        return raw + "T00:00:00Z"
    if raw.endswith("Z") and "T" in raw:
        return raw
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[+-]\d{2}:\d{2})", raw):
        return raw
    if re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}.*", raw):
        return raw.replace(" ", "T", 1)
    return None


def source_logical_time(path: Path) -> str | None:
    if path.suffix.lower() == ".md":
        parsed = read_frontmatter(path)
        fm = parsed[0] if parsed else {}
        return normalize_logical_time(fm.get("date") or fm.get("updated_at"))
    if path.suffix.lower() == ".json":
        try:
            data = read_json(path)
        except json.JSONDecodeError:
            return None
        if isinstance(data, dict):
            return normalize_logical_time(data.get("observed_at") or data.get("date"))
    return None


def collect_source_files(root: Path) -> list[SourceFile]:
    sources = markdown_sources(root) + observation_sources(root)
    result: list[SourceFile] = []
    for path in sorted(sources, key=lambda p: rel_to_root(root, p)):
        result.append(
            SourceFile(
                rel_path=rel_to_root(root, path),
                abs_path=path,
                size=path.stat().st_size,
                sha256=file_sha256(path),
                logical_time=source_logical_time(path),
            )
        )
    return result


def build_source_manifest(root: Path) -> dict[str, Any]:
    source_files = collect_source_files(root)
    files = [
        {"path": src.rel_path, "size": src.size, "sha256": src.sha256}
        for src in source_files
    ]
    logical_times = [
        t for t in (src.logical_time for src in source_files) if t is not None
    ]
    logical_updated_at = max(logical_times) if logical_times else "1970-01-01T00:00:00Z"
    manifest_payload = {"files": files, "logical_updated_at": logical_updated_at}
    return {
        "manifest_hash": sha256_bytes(stable_json_bytes(manifest_payload)),
        "logical_updated_at": logical_updated_at,
        "files": files,
    }


def batch_result(
    status: str,
    *,
    exit_code: int = 0,
    summary: str = "",
    errors: list[Any] | None = None,
    warnings: list[Any] | None = None,
    next_actions: list[Any] | None = None,
    changed_paths: list[Any] | None = None,
    details: dict[str, Any] | None = None,
) -> dict[str, Any]:
    result = {
        "status": status,
        "exit_code": exit_code,
        "summary": summary,
        "errors": errors or [],
        "warnings": warnings or [],
        "next_actions": next_actions or [],
        "changed_paths": changed_paths or [],
        "details": details or {},
    }
    return {key: result[key] for key in RESULT_FIELDS}


def print_result(result: dict[str, Any], as_json: bool) -> None:
    if as_json:
        print(stable_json_dumps(result), end="")
        return
    print(f"{result['status']}: {result.get('summary', '')}")
    if result.get("errors"):
        print("errors:")
        for item in result["errors"]:
            print(f"- {item}")
    if result.get("warnings"):
        print("warnings:")
        for item in result["warnings"]:
            print(f"- {item}")
    if result.get("next_actions"):
        print("next actions:")
        for item in result["next_actions"]:
            print(f"- {item}")


def slugify(value: str, fallback: str = "item") -> str:
    text = unicodedata.normalize("NFKD", value)
    text = text.encode("ascii", "ignore").decode("ascii")
    text = re.sub(r"[^A-Za-z0-9]+", "-", text).strip("-").lower()
    return text or fallback


_TERM_WHITESPACE_RE = re.compile(r"\s+")


def normalize_term(value: str) -> str:
    """Normalize a glossary term/alias for the concept matching plane.

    NFKC -> casefold -> strip -> collapse whitespace runs to one space.
    Punctuation such as the middle dot is kept as-is (no tokenization).
    """
    normalized = unicodedata.normalize("NFKC", str(value)).casefold().strip()
    return _TERM_WHITESPACE_RE.sub(" ", normalized)


def infer_type_from_path(root: Path, path: Path) -> str:
    rel = Path(rel_to_root(root, path))
    if rel.parts[:3] == ("docs", "domain", "adr"):
        return "adr"
    if rel.parts[:3] == ("docs", "domain", "rules"):
        return "rule"
    if rel.parts[:3] == ("docs", "domain", "postmortems"):
        return "postmortem"
    if rel.parts[:3] == ("docs", "domain", "glossary"):
        return "glossary"
    if rel.parts[:3] == ("docs", "domain", "specs"):
        return "spec"
    return "unknown"


def default_node_id(doc_type: str, path: Path, fm: dict[str, Any] | None = None) -> str:
    stem = path.stem
    if doc_type == "adr":
        return f"adr:{stem}"
    if doc_type == "rule":
        return f"rule:{stem}"
    if doc_type == "postmortem":
        return f"postmortem:{stem}"
    if doc_type == "glossary":
        term = (fm or {}).get("term") or stem
        return f"glossary:{slugify(str(term), fallback=stem)}"
    if doc_type == "spec":
        feature_key = (fm or {}).get("feature_key") or stem
        return f"spec:{slugify(str(feature_key), fallback=stem)}"
    return stem


def first_heading(body: str) -> str | None:
    for line in body.splitlines():
        if line.startswith("# "):
            return line[2:].strip()
    return None


def h2_terms(body: str) -> list[str]:
    terms: list[str] = []
    for line in body.splitlines():
        if line.startswith("## "):
            term = line[3:].strip()
            if term:
                terms.append(term)
    return terms


def listify(value: Any) -> list[Any]:
    if value is None:
        return []
    if isinstance(value, list):
        return value
    return [value]


def canonical_json(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def canonical_observation_payload(payload: dict[str, Any]) -> dict[str, Any]:
    keys = [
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
    normalized = {key: payload.get(key) for key in keys}
    normalized["refs"] = sorted(str(x) for x in listify(normalized.get("refs")))
    normalized["conflicts_with"] = sorted(str(x) for x in listify(normalized.get("conflicts_with")))
    normalized["raw_score"] = float(normalized.get("raw_score") or 0)
    normalized["counted_for_confidence"] = bool(normalized.get("counted_for_confidence"))
    return normalized


def observation_id(payload: dict[str, Any]) -> str:
    return "obs-" + sha256_bytes(canonical_json(canonical_observation_payload(payload)).encode("utf-8"))


# --- Layer 2 evidence confidence (deterministic) ----------------------------
# 数式・定数は policies/domain-evidence-ledger.md「confidence の量的定義」を単一の正とする。
# ここはその実装であり、値を変えるときは policy を先に更新すること。

HALF_LIFE_DAYS = {
    "git-commit-time": 180.0,
    "reviewed-at": 365.0,
    "observed-runtime": 90.0,
}
DEFAULT_HALF_LIFE_DAYS = 180.0

FAMILY_WEIGHT = {
    "static": 1.0,
    "human": 1.0,
    "review": 1.0,
    "history": 0.5,
    "runtime": 0.5,
    "test": 0.5,
    "llm": 0.0,
}
DEFAULT_FAMILY_WEIGHT = 0.5

CONFIDENCE_GREEN_THRESHOLD = 1.0
_EPOCH = _dt.datetime.min.replace(tzinfo=_dt.timezone.utc)


def parse_iso_datetime(value: Any) -> _dt.datetime | None:
    """Parse an ISO-8601 timestamp (accepting a trailing 'Z' or a date-only form) into aware UTC."""
    if value in (None, ""):
        return None
    text = str(value).strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    parsed: _dt.datetime | None = None
    try:
        parsed = _dt.datetime.fromisoformat(text)
    except ValueError:
        try:
            parsed = _dt.datetime.fromisoformat(text + "T00:00:00")
        except ValueError:
            return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=_dt.timezone.utc)
    return parsed.astimezone(_dt.timezone.utc)


def resolve_now(now_arg: Any = None) -> _dt.datetime:
    """Resolve the --now override (datetime / YYYY-MM-DD / ISO / empty) to aware UTC. 既定は実行日。"""
    if isinstance(now_arg, _dt.datetime):
        return now_arg if now_arg.tzinfo else now_arg.replace(tzinfo=_dt.timezone.utc)
    if now_arg in (None, ""):
        return _dt.datetime.now(_dt.timezone.utc)
    parsed = parse_iso_datetime(now_arg)
    if parsed is None:
        raise DomainError("invalid-now", f"Invalid --now value: {now_arg}")
    return parsed


def family_weight(source_family: Any) -> float:
    """Deterministic family weight (policy: family 重み)。"""
    return FAMILY_WEIGHT.get(str(source_family or ""), DEFAULT_FAMILY_WEIGHT)


def _half_life(freshness_basis: Any) -> float:
    return HALF_LIFE_DAYS.get(str(freshness_basis or ""), DEFAULT_HALF_LIFE_DAYS)


def decay(raw_score: Any, freshness_basis: Any, observed_at: Any, now: _dt.datetime) -> float:
    """Freshness decay (policy: 減衰)。now は aware UTC datetime。"""
    base = float(raw_score or 0)
    observed = parse_iso_datetime(observed_at)
    if observed is None:
        # 観測時刻が無ければ減衰させない（raw のまま）。
        return base
    age_days = (now - observed).total_seconds() / 86400.0
    if age_days < 0:
        age_days = 0.0
    return base * (0.5 ** (age_days / _half_life(freshness_basis)))


def _prune_key(obs: dict[str, Any]) -> tuple[Any, Any, Any, Any]:
    return (obs.get("from"), obs.get("to"), obs.get("relation"), obs.get("source_family"))


def _dedupe_history_latest(observations: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """同一 prune-key の history observation は observed_at 最新の1件のみ採用（read 側 dedupe・多層防御）。
    history 以外の family はそのまま残す。"""
    kept: list[dict[str, Any]] = []
    latest: dict[tuple[Any, Any, Any, Any], tuple[_dt.datetime, str, dict[str, Any]]] = {}
    for obs in observations:
        if obs.get("source_family") != "history":
            kept.append(obs)
            continue
        key = _prune_key(obs)
        observed = parse_iso_datetime(obs.get("observed_at")) or _EPOCH
        tiebreak = observation_id(obs)
        current = latest.get(key)
        if current is None or (observed, tiebreak) > (current[0], current[1]):
            latest[key] = (observed, tiebreak, obs)
    kept.extend(item[2] for item in latest.values())
    return kept


def classify_observation(edge: dict[str, Any], obs: dict[str, Any]) -> str | None:
    """エッジ {from,to,relation} に対し observation を positive / competing / None に分類する。
    counted_for_confidence==false は None（無視）。別 (from,to) も None。"""
    if not obs.get("counted_for_confidence"):
        return None
    if obs.get("from") != edge.get("from") or obs.get("to") != edge.get("to"):
        return None
    if obs.get("relation") == edge.get("relation"):
        return "positive"
    # 同じ (from,to) で relation が矛盾 → 競合
    return "competing"


def _weighted_sum(observations: list[dict[str, Any]], now: _dt.datetime) -> float:
    return sum(
        family_weight(obs.get("source_family"))
        * decay(obs.get("raw_score") or 0, obs.get("freshness_basis"), obs.get("observed_at"), now)
        for obs in observations
    )


def compute_edge_confidence(
    edge: dict[str, Any],
    observations: list[dict[str, Any]],
    now: _dt.datetime,
) -> dict[str, Any]:
    """エッジ {from,to,relation} の決定的 confidence を算出する。
    observations は当該エッジに関係しうる observation 群（無関係分が混じってよい）。
    返り値: {state, score, counted, positive_sum, competing_sum, unresolved_conflicts}。"""
    positives: list[dict[str, Any]] = []
    competings: list[dict[str, Any]] = []
    for obs in observations:
        kind = classify_observation(edge, obs)
        if kind == "positive":
            positives.append(obs)
        elif kind == "competing":
            competings.append(obs)

    positives = _dedupe_history_latest(positives)
    competings = _dedupe_history_latest(competings)

    counted = len(positives) + len(competings)
    if counted == 0:
        return {
            "state": "unknown",
            "score": 0.0,
            "counted": 0,
            "positive_sum": 0.0,
            "competing_sum": 0.0,
            "unresolved_conflicts": 0,
        }

    positive_sum = _weighted_sum(positives, now)
    competing_sum = _weighted_sum(competings, now)
    score = positive_sum - competing_sum
    # 有効な競合（両端 counted は分類時に保証）のうち last_reconciled_at が無いものを未解決とする。
    unresolved = sum(1 for obs in competings if not obs.get("last_reconciled_at"))

    if score < 0 or (unresolved > 0 and competing_sum >= positive_sum):
        state = "red"
    elif score >= CONFIDENCE_GREEN_THRESHOLD and unresolved == 0:
        state = "green"
    else:
        state = "amber"

    return {
        "state": state,
        "score": round(score, 6),
        "counted": counted,
        "positive_sum": round(positive_sum, 6),
        "competing_sum": round(competing_sum, 6),
        "unresolved_conflicts": unresolved,
    }


def resolve_mutation_path(root: Path, rel_or_abs: str | Path) -> Path:
    raw = Path(rel_or_abs)
    if raw.is_absolute():
        path = raw.resolve()
    else:
        if ".." in raw.parts:
            raise DomainError("unsafe-path", "Parent traversal is not allowed", path=str(rel_or_abs))
        path = (root / raw).resolve()
    try:
        path.relative_to(root.resolve())
    except ValueError as exc:
        raise DomainError("outside-project-root", "Mutation target is outside project root", path=str(path)) from exc
    rel = path.relative_to(root.resolve())
    if rel.parts and rel.parts[0] == ".git":
        raise DomainError("protected-path", ".git is not a mutation target", path=rel.as_posix())
    if any(part in (".env", "secrets", "credentials") for part in rel.parts):
        raise DomainError("protected-path", "Credential-like path is not a mutation target", path=rel.as_posix())
    if not any(rel == allow or rel.is_relative_to(allow) for allow in MUTATION_ALLOWLIST):
        raise DomainError("mutation-not-allowed", "Path is not in the domain mutation allow-list", path=rel.as_posix())
    if path.exists():
        st = path.lstat()
        if stat.S_ISLNK(st.st_mode):
            raise DomainError("unsafe-path", "Symlink mutation target is not allowed", path=rel.as_posix())
        try:
            if st.st_nlink > 1 and path.is_file():
                raise DomainError("unsafe-path", "Hardlinked mutation target is not allowed", path=rel.as_posix())
        except AttributeError:
            pass
    return path


def ensure_safe_parent(root: Path, path: Path) -> None:
    resolve_mutation_path(root, path)
    path.parent.mkdir(parents=True, exist_ok=True)


def safe_write_text(root: Path, path: Path, text: str) -> None:
    """Atomically write text: same-directory temp file then ``os.replace``.

    Readers never observe a partially written target even if the process is
    interrupted mid-write. Output bytes are identical to the previous
    ``write_text(text, encoding="utf-8")`` behaviour.
    """
    target = resolve_mutation_path(root, path)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.", suffix=".tmp")
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.replace(tmp_path, target)
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise


def safe_write_json(root: Path, path: Path, data: Any) -> None:
    safe_write_text(root, path, stable_json_dumps(data))


def safe_move(root: Path, src: Path, dst: Path) -> None:
    src_p = resolve_mutation_path(root, src)
    dst_p = resolve_mutation_path(root, dst)
    dst_p.parent.mkdir(parents=True, exist_ok=True)
    if dst_p.exists():
        raise DomainError("target-exists", "Refusing to overwrite existing target", path=rel_to_root(root, dst_p))
    shutil.move(str(src_p), str(dst_p))


def redact(value: str) -> str:
    patterns = [
        (re.compile(r"(?i)(token|secret|password|api[_-]?key)=([^&\s]+)"), r"\1=<redacted>"),
        (re.compile(r"gh[pousr]_[A-Za-z0-9_]{20,}"), "<redacted-token>"),
    ]
    text = value
    for regex, replacement in patterns:
        text = regex.sub(replacement, text)
    return text


def tokyo_now_compact() -> str:
    tz = _dt.timezone(_dt.timedelta(hours=9))
    return _dt.datetime.now(tz).strftime("%Y%m%d-%H%M%S")


def random_hex4() -> str:
    return secrets.token_hex(2)


def require_confirmation(args: argparse.Namespace, summary: str) -> bool:
    if getattr(args, "yes", False):
        return True
    if getattr(args, "json", False):
        return False
    print(summary)
    answer = input("Apply these changes? Type 'yes' to continue: ").strip().lower()
    return answer == "yes"
