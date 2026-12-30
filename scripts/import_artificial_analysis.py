#!/usr/bin/env python3
"""Import an Artificial Analysis leaderboard XLSX export into aindex.

The export has two header rows.  Columns B:AU are intelligence results;
AV:BD are model pricing/speed/latency metadata, BE is context, BF is license,
and BG contains the model detail-page hyperlink.  The benchmark names and
raw headers are kept explicitly below because the XLSX export concatenates
the benchmark name and its description without a separator.

The importer is append-only by default. Existing models and benchmarks are
reused by normalized name or by an explicit alias, with model detail URLs used
to disambiguate punctuation-colliding names. Existing scores with the same
model/benchmark/source tuple are accepted only when their values agree;
conflicts abort the import before any file is changed. Pass --update-existing
to refresh AA-owned model metadata and AA-sourced scores from a newer export.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
import tempfile
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import urlparse

from openpyxl import load_workbook


LEADERBOARD_URL = "https://artificialanalysis.ai/leaderboards/models"
MISSING_VALUES = {"", "--", "—", "–", "N/A", "n/a"}


@dataclass(frozen=True)
class BenchmarkColumn:
    column: int
    header: str
    name: str
    benchmark_id: str
    existing_id: str | None = None


# Keep the raw export header as well as the clean display name.  Validating
# both prevents a changed export layout from silently shifting every score.
BENCHMARK_COLUMNS = [
    BenchmarkColumn(2, "Artificial Analysis Intelligence Index", "Artificial Analysis Intelligence Index", "artificial-analysis-intelligence-index"),
    BenchmarkColumn(3, "AA-Omniscience Net Score", "AA-Omniscience Net Score", "aa-omniscience-net-score"),
    BenchmarkColumn(4, "AA-Briefcase v1.1Agentic knowledge work, Elo", "AA-Briefcase v1.1", "aa-briefcase-v1-1"),
    BenchmarkColumn(5, "AA-Omniscience v1.1 AccuracyKnowledge", "AA-Omniscience v1.1 Accuracy", "aa-omniscience-v1-1-accuracy"),
    BenchmarkColumn(6, "AA-Omniscience v1.1 Non-Hallucination Rate1 - hallucination rate", "AA-Omniscience v1.1 Non-Hallucination Rate", "aa-omniscience-v1-1-non-hallucination-rate"),
    BenchmarkColumn(7, "AutomationBench-AA v1.5Agentic SaaS workflows", "AutomationBench-AA v1.5", "automationbench-aa-v1-5"),
    BenchmarkColumn(8, "Terminal-Bench-Science 0.1Agentic scientific research workflows in a terminal", "Terminal-Bench-Science 0.1", "terminal-bench-science-0-1"),
    BenchmarkColumn(9, "FrontierCode-AA 2.0Agentic software engineering in open-source repositories", "FrontierCode-AA 2.0", "frontiercode-aa-2-0"),
    BenchmarkColumn(10, "FrontierPhysicsAgentic physics research, Score", "FrontierPhysics", "frontierphysics"),
    BenchmarkColumn(11, "HLE-DiamondReasoning & knowledge", "HLE-Diamond", "hle-diamond"),
    BenchmarkColumn(12, "GDP.pdf v1.1Professional document reasoning, All-pass", "GDP.pdf v1.1", "gdp-pdf-v1-1"),
    BenchmarkColumn(13, "Terminal-Bench 4.1Agentic coding & terminal use", "Terminal-Bench 4.1", "terminal-bench-4-1"),
    BenchmarkColumn(14, "AA-AnalystAgentQuantitative analysis on spreadsheets & documents", "AA-AnalystAgent", "aa-analystagent"),
    BenchmarkColumn(15, "Harvey LAB-AA v1.1Legal agentic work, Hallucination-Gated All-Pass Rate", "Harvey LAB-AA v1.1", "harvey-lab-aa-v1-1"),
    BenchmarkColumn(16, "VIALS-AA v2Scientific image reasoning, pass^3", "VIALS-AA v2", "vials-aa-v2"),
    BenchmarkColumn(17, "MKAMultimodal agentic knowledge work, Climb WSR", "MKA", "mka"),
    BenchmarkColumn(18, "ATLAS-Finance-AAAgentic financial modeling, Pass Rate", "ATLAS-Finance-AA", "atlas-finance-aa"),
    BenchmarkColumn(19, "GDPval-AA v2.1Agentic real-world work tasks, Elo", "GDPval-AA v2.1", "gdpval-aa-v2-1"),
    BenchmarkColumn(20, "AA-3D v2Agentic interactive 3D experiences, Elo", "AA-3D v2", "aa-3d-v2"),
    BenchmarkColumn(21, "Code2Video-AAProduct and brand videos designed in code, Elo", "Code2Video-AA", "code2video-aa"),
    BenchmarkColumn(22, "CritPt v2 (Hard Subset)Physics reasoning", "CritPt v2 (Hard Subset)", "critpt-v2-hard-subset"),
    BenchmarkColumn(23, "MLCR-AAMedical long context reasoning", "MLCR-AA", "mlcr-aa"),
    BenchmarkColumn(24, "MMMU-ProVisual reasoning", "MMMU-Pro", "mmmu-pro", "mmmu-pro"),
    BenchmarkColumn(25, "FrontierCode 1.1Agentic software engineering in open-source repositories", "FrontierCode 1.1", "frontiercode-1-1"),
    BenchmarkColumn(26, "HealthBenchHealth conversations, length-adjusted", "HealthBench", "healthbench"),
    BenchmarkColumn(27, "HealthBench ProfessionalClinician conversations, length-adjusted", "HealthBench Professional", "healthbench-professional"),
    BenchmarkColumn(28, "AA-CalendarBenchAgentic calendar assistant, pass^5", "AA-CalendarBench", "aa-calendarbench"),
    BenchmarkColumn(29, "TinkerBench-AAAgentic model fine-tuning, Pareto Lift Score", "TinkerBench-AA", "tinkerbench-aa"),
    BenchmarkColumn(30, "DeepRSI v1.1Agentic machine learning research, Elo", "DeepRSI v1.1", "deeprsi-v1-1"),
    BenchmarkColumn(31, "AA-InboxBenchAgentic inbox assistant, pass^3", "AA-InboxBench", "aa-inboxbench"),
    BenchmarkColumn(32, "EnterpriseOps-Gym-AAAgentic business operations", "EnterpriseOps-Gym-AA", "enterpriseops-gym-aa"),
    BenchmarkColumn(33, "Humanity's Last ExamReasoning & knowledge", "Humanity's Last Exam", "humanitys-last-exam"),
    BenchmarkColumn(34, "AA-LCR v1.1Long context reasoning", "AA-LCR v1.1", "aa-lcr-v-1-1", "aa-lcr-v-1-1"),
    BenchmarkColumn(35, "SciCodeCoding", "SciCode", "scicode", "scicode"),
    BenchmarkColumn(36, "CritPtPhysics reasoning", "CritPt", "critpt"),
    BenchmarkColumn(37, "ITBench-AAKubernetes incident root-cause analysis", "ITBench-AA", "itbench-aa"),
    BenchmarkColumn(38, "Terminal-Bench HardAgentic coding & terminal use", "Terminal-Bench Hard", "terminal-bench-hard"),
    BenchmarkColumn(39, "Terminal-Bench 2.1Agentic coding & terminal use", "Terminal-Bench 2.1", "terminal-bench-2-1", "terminal-bench-2-1"),
    BenchmarkColumn(40, "Terminal-Bench 4.0Agentic coding & terminal use", "Terminal-Bench 4.0", "terminal-bench-4-0"),
    BenchmarkColumn(41, "𝜏²-Bench TelecomAgentic tool use", "𝜏²-Bench Telecom", "tau-2-bench-telecom"),
    BenchmarkColumn(42, "GPQA DiamondScientific reasoning", "GPQA Diamond", "gpqa-diamond", "gpqa-diamond"),
    BenchmarkColumn(43, "IFBenchInstruction following", "IFBench", "ifbench", "ifbench"),
    BenchmarkColumn(44, "𝜏³-BankingAgentic tool use", "𝜏³-Banking", "tau-3-bench-banking", "tau-3-bench-banking"),
    BenchmarkColumn(45, "APEX-Agents-AALong-horizon agentic tasks", "APEX-Agents-AA", "apex-agents-aa"),
    BenchmarkColumn(46, "LiveCodeBenchCoding", "LiveCodeBench", "livecodebench"),
    BenchmarkColumn(47, "AIME 2025Competition math", "AIME 2025", "aime-2025", "aime-2025"),
]

# AV:BD are metadata, not benchmarks.  Keep their units in the field names so
# the JSONL remains self-describing and the values are not lost on import.
MODEL_METADATA_COLUMNS = {
    48: ("cost_per_task_usd", "number"),
    49: ("input_price_usd_per_million_tokens", "number"),
    50: ("output_price_usd_per_million_tokens", "number"),
    51: ("cache_hit_price_usd_per_million_tokens", "number"),
    52: ("cache_write_price_usd_per_million_tokens", "number"),
    53: ("time_per_task_minutes", "number"),
    54: ("average_tokens_per_second", "number"),
    55: ("first_answer_latency_seconds", "number"),
    56: ("first_token_latency_seconds", "number"),
    57: ("context", "context"),
    58: ("license", "license"),
}
MODEL_METADATA_FIELDS = tuple(field for field, _ in MODEL_METADATA_COLUMNS.values())


class ImportErrorWithDetails(ValueError):
    """An import error with optional row/column context."""


def _is_letter(character: str) -> bool:
    return unicodedata.category(character).startswith("L")


def _is_number(character: str) -> bool:
    return unicodedata.category(character).startswith("N")


def normalize_name(value: Any) -> str:
    """Match the browser/server name normalization used by aindex."""

    text = unicodedata.normalize("NFKD", "" if value is None else str(value))
    text = "".join(character for character in text if not unicodedata.combining(character))
    text = text.lower().replace("&", " and ")
    characters = list(text)
    spaced: list[str] = []
    for index, character in enumerate(characters):
        if index > 0:
            previous = characters[index - 1]
            if (_is_letter(previous) and _is_number(character)) or (_is_number(previous) and _is_letter(character)):
                spaced.append(" ")
        spaced.append(character)
    text = "".join(spaced)
    text = "".join(character if _is_letter(character) or _is_number(character) else " " for character in text)
    return " ".join(text.split())


def compact_name(value: Any) -> str:
    return normalize_name(value).replace(" ", "")


def slugify_name(value: Any) -> str:
    return normalize_name(value).replace(" ", "-")


def _clean_number(number: float) -> int | float:
    if not math.isfinite(number):
        raise ImportErrorWithDetails("numeric value must be finite")
    number = round(number, 12)
    if abs(number) < 1e-12:
        number = 0.0
    if number.is_integer():
        return int(number)
    return number


def parse_number(value: Any, *, percentage: bool = False) -> int | float | None:
    """Parse numeric cells, including currency and Unicode-minus strings.

    Excel percentage cells contain fractions (0.762), while aindex stores the
    displayed percentage scale (76.2).  `percentage` performs that conversion.
    """

    if value is None:
        return None
    if isinstance(value, bool):
        raise ImportErrorWithDetails(f"expected a number, got {value!r}")
    if isinstance(value, (int, float)):
        number = float(value)
    elif isinstance(value, str):
        text = value.strip()
        if text in MISSING_VALUES:
            return None
        has_percent_sign = text.endswith("%")
        if has_percent_sign:
            text = text[:-1].strip()
        text = text.replace("−", "-").replace("$", "").replace(",", "").strip()
        if not text:
            return None
        try:
            number = float(text)
        except ValueError as error:
            raise ImportErrorWithDetails(f"could not parse numeric value {value!r}") from error
        if has_percent_sign:
            number /= 100
    else:
        raise ImportErrorWithDetails(f"expected a number, got {value!r}")
    if percentage:
        number *= 100
    return _clean_number(number)


def parse_context(value: Any) -> int | None:
    """Convert export values such as 128k, 262k, and 1M to token counts."""

    if value is None:
        return None
    if isinstance(value, str) and value.strip() in MISSING_VALUES:
        return None
    if isinstance(value, str):
        match = re.fullmatch(r"([0-9]+(?:\.[0-9]+)?)\s*([kKmM])?", value.strip())
        if not match:
            raise ImportErrorWithDetails(f"could not parse context window {value!r}")
        number = float(match.group(1))
        suffix = (match.group(2) or "").lower()
        number *= {"": 1, "k": 1_000, "m": 1_000_000}[suffix]
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        number = float(value)
    else:
        raise ImportErrorWithDetails(f"could not parse context window {value!r}")
    if not math.isfinite(number) or number < 0 or not number.is_integer():
        raise ImportErrorWithDetails(f"context window must be a non-negative whole number: {value!r}")
    return int(number)


def _validate_http_url(value: Any, field: str) -> str | None:
    if value is None or value == "":
        return None
    text = str(value).strip()
    parsed = urlparse(text)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ImportErrorWithDetails(f"{field} must be an http(s) URL, got {value!r}")
    return text


def _read_jsonl(filename: Path) -> list[dict[str, Any]]:
    if not filename.exists():
        return []
    records: list[dict[str, Any]] = []
    with filename.open(encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, 1):
            if not line.strip():
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError as error:
                raise ImportErrorWithDetails(f"invalid JSON in {filename} at line {line_number}") from error
            if not isinstance(record, dict):
                raise ImportErrorWithDetails(f"expected an object in {filename} at line {line_number}")
            records.append(record)
    return records


def _jsonl_contents(records: Iterable[dict[str, Any]]) -> bytes:
    return "".join(
        json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n" for record in records
    ).encode("utf-8")


def _write_jsonl_atomic(filename: Path, contents: bytes) -> None:
    filename.parent.mkdir(parents=True, exist_ok=True)
    temporary_name: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=filename.parent, prefix=f".{filename.name}.", suffix=".tmp", delete=False
        ) as temporary:
            temporary_name = temporary.name
            temporary.write(contents)
            temporary.flush()
            os.fsync(temporary.fileno())
        os.replace(temporary_name, filename)
        temporary_name = None
    finally:
        if temporary_name is not None:
            try:
                os.unlink(temporary_name)
            except FileNotFoundError:
                pass


def _append_jsonl_atomic(filename: Path, records: Iterable[dict[str, Any]]) -> None:
    """Append records without reformatting or rewriting existing JSONL lines."""

    records = list(records)
    if not records:
        return
    original = filename.read_bytes() if filename.exists() else b""
    separator = b"\n" if original and not original.endswith(b"\n") else b""
    _write_jsonl_atomic(filename, original + separator + _jsonl_contents(records))


def _rewrite_jsonl_atomic(filename: Path, records: Iterable[dict[str, Any]]) -> None:
    """Atomically replace a JSONL file after an explicit refresh operation."""

    _write_jsonl_atomic(filename, _jsonl_contents(records))


def _model_record(row: int, worksheet: Any) -> dict[str, Any]:
    name_cell = worksheet.cell(row, 1)
    name = str(name_cell.value).strip() if name_cell.value is not None else ""
    if not name:
        raise ImportErrorWithDetails(f"row {row} has no model name")
    link_cell = worksheet.cell(row, 59)
    url = link_cell.hyperlink.target if link_cell.hyperlink else None
    url = _validate_http_url(url, f"model URL at row {row}")

    metadata: dict[str, Any] = {field: None for field in MODEL_METADATA_FIELDS}
    for column, (field, kind) in MODEL_METADATA_COLUMNS.items():
        value = worksheet.cell(row, column).value
        if kind == "context":
            metadata[field] = parse_context(value)
        elif kind == "license":
            license_name = str(value).strip() if value is not None else ""
            if license_name.lower() not in {"open", "proprietary"}:
                raise ImportErrorWithDetails(f"row {row} has unknown license {value!r}")
            metadata[field] = license_name
        else:
            parsed = parse_number(value)
            if parsed is not None and parsed < 0:
                raise ImportErrorWithDetails(f"row {row} field {field} must not be negative")
            metadata[field] = parsed

    license_name = metadata["license"]
    return {
        "model_id": slugify_name(name),
        "name": name,
        "date": None,
        "url": url,
        "open_weight": license_name.lower() == "open",
        "total_parameters": None,
        "active_parameters": None,
        "memory_gb": None,
        "context": metadata["context"],
        "modalities": [],
        **{field: metadata[field] for field in MODEL_METADATA_FIELDS if field != "context"},
    }


def _validate_layout(worksheet: Any) -> None:
    if worksheet.cell(2, 1).value != "Model":
        raise ImportErrorWithDetails("expected 'Model' in A2; is this the leaderboard export?")
    if worksheet.cell(1, 2).value != "Intelligence":
        raise ImportErrorWithDetails("expected the Intelligence group to start in B1")
    for specification in BENCHMARK_COLUMNS:
        actual = worksheet.cell(2, specification.column).value
        if actual != specification.header:
            raise ImportErrorWithDetails(
                f"unexpected header in {worksheet.cell(2, specification.column).coordinate}: "
                f"expected {specification.header!r}, got {actual!r}"
            )


def _timestamp(value: str | None) -> str:
    if value:
        return value
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _score_key(model: str, benchmark: str, source: str) -> tuple[str, str, str]:
    return model, benchmark, source


def _same_score(left: Any, right: Any) -> bool:
    try:
        return math.isclose(float(left), float(right), rel_tol=0, abs_tol=1e-9)
    except (TypeError, ValueError):
        return False


def _model_url_key(value: Any) -> str:
    return str(value).strip().rstrip("/") if value else ""


def _is_artificial_analysis_url(value: Any) -> bool:
    hostname = (urlparse(str(value or "")).hostname or "").lower()
    return hostname.removeprefix("www.") == "artificialanalysis.ai"


def _refresh_model_metadata(existing: dict[str, Any], candidate: dict[str, Any]) -> dict[str, Any]:
    """Refresh only AA-owned fields, preserving manually curated model data."""

    refreshed = dict(existing)
    refreshed["url"] = candidate["url"]
    refreshed["open_weight"] = candidate["open_weight"]
    for field in MODEL_METADATA_FIELDS:
        refreshed[field] = candidate.get(field)
    return refreshed


def _available_model_id(base: str, models_by_id: dict[str, dict[str, Any]]) -> str:
    if base not in models_by_id:
        return base
    suffix = 2
    while f"{base}-{suffix}" in models_by_id:
        suffix += 1
    return f"{base}-{suffix}"


def import_workbook(
    workbook_path: str | Path,
    data_dir: str | Path,
    *,
    dry_run: bool = False,
    source_url: str = LEADERBOARD_URL,
    created_at: str | None = None,
    update_existing: bool = False,
) -> dict[str, Any]:
    """Plan and optionally apply an import, returning a summary dictionary."""

    source_url = _validate_http_url(source_url, "score source") or LEADERBOARD_URL
    workbook_path = Path(workbook_path)
    data_dir = Path(data_dir)
    workbook = load_workbook(workbook_path, data_only=True)
    worksheet = workbook.active
    _validate_layout(worksheet)

    models_path = data_dir / "models.jsonl"
    benchmarks_path = data_dir / "benchmarks.jsonl"
    scores_path = data_dir / "scores.jsonl"
    existing_models = _read_jsonl(models_path)
    existing_benchmarks = _read_jsonl(benchmarks_path)
    existing_scores = _read_jsonl(scores_path)

    models_by_id = {record["model_id"]: record for record in existing_models}
    models_by_url: dict[str, list[dict[str, Any]]] = {}
    models_by_name: dict[str, list[dict[str, Any]]] = {}
    for record in existing_models:
        url_key = _model_url_key(record.get("url"))
        if url_key:
            models_by_url.setdefault(url_key, []).append(record)
        models_by_name.setdefault(compact_name(record.get("name", record.get("model_id", ""))), []).append(record)
    benchmarks_by_id = {record["benchmark_id"]: record for record in existing_benchmarks}
    benchmarks_by_name = {
        compact_name(record.get("name", record.get("benchmark_id", ""))): record for record in existing_benchmarks
    }

    new_models: list[dict[str, Any]] = []
    new_benchmarks: list[dict[str, Any]] = []
    new_scores: list[dict[str, Any]] = []
    updated_models: dict[str, dict[str, Any]] = {}
    updated_scores: dict[str, dict[str, Any]] = {}
    model_rows: list[int] = []
    model_ids_by_row: dict[int, str] = {}
    benchmark_ids_by_column: dict[int, str] = {}
    reused_models = 0
    reused_benchmarks = 0
    skipped_scores = 0
    conflicts: list[dict[str, Any]] = []

    # First create/reuse every model so all score references are known. Model
    # detail URLs are the primary identity when punctuation-insensitive names
    # collide (for example, "Command A+" and "Command A").
    for row in range(3, worksheet.max_row + 1):
        if worksheet.cell(row, 1).value is None or not str(worksheet.cell(row, 1).value).strip():
            continue
        model_rows.append(row)
        candidate = _model_record(row, worksheet)
        base_id = candidate["model_id"]
        if not base_id:
            raise ImportErrorWithDetails(f"row {row} model name does not produce an ID")
        url_key = _model_url_key(candidate["url"])
        url_matches = models_by_url.get(url_key, []) if url_key else []
        if len(url_matches) > 1:
            conflicts.append({"type": "duplicate_model_url", "row": row, "url": candidate["url"]})
            continue
        existing = url_matches[0] if url_matches else None

        if existing is None:
            by_id = models_by_id.get(base_id)
            name_matches = models_by_name.get(compact_name(candidate["name"]), [])
            candidates: list[dict[str, Any]] = []
            for match in ([by_id] if by_id is not None else []) + name_matches:
                if all(match["model_id"] != item["model_id"] for item in candidates):
                    candidates.append(match)
            compatible: list[dict[str, Any]] = []
            for match in candidates:
                if compact_name(match.get("name", "")) != compact_name(candidate["name"]):
                    continue
                existing_url = _model_url_key(match.get("url"))
                if existing_url and url_key and existing_url != url_key:
                    # Two different AA detail pages are distinct models even if
                    # their names normalize to the same punctuation-free ID.
                    if _is_artificial_analysis_url(existing_url) and _is_artificial_analysis_url(candidate["url"]):
                        continue
                compatible.append(match)
            if len(compatible) > 1:
                conflicts.append({"type": "ambiguous_model", "row": row, "name": candidate["name"]})
                continue
            if compatible:
                existing = compatible[0]

        if existing is not None:
            existing_id = existing["model_id"]
            model_ids_by_row[row] = existing_id
            reused_models += 1
            if (
                update_existing
                and url_key
                and _model_url_key(existing.get("url")) == url_key
                and _is_artificial_analysis_url(candidate["url"])
            ):
                refreshed = _refresh_model_metadata(existing, candidate)
                if refreshed != existing:
                    updated_models[existing_id] = refreshed
                    models_by_id[existing_id] = refreshed
                    models_by_url[url_key] = [
                        refreshed if match["model_id"] == existing_id else match
                        for match in models_by_url.get(url_key, [])
                    ]
                    name_key = compact_name(existing.get("name", ""))
                    models_by_name[name_key] = [
                        refreshed if match["model_id"] == existing_id else match
                        for match in models_by_name.get(name_key, [])
                    ]
            continue

        model_id = _available_model_id(base_id, models_by_id)
        candidate["model_id"] = model_id
        new_models.append(candidate)
        models_by_id[model_id] = candidate
        models_by_name.setdefault(compact_name(candidate["name"]), []).append(candidate)
        if url_key:
            models_by_url.setdefault(url_key, []).append(candidate)
        model_ids_by_row[row] = model_id

    # Then create/reuse benchmarks, honoring explicit aliases for names that
    # differ between the export and records imported from other sources.
    for specification in BENCHMARK_COLUMNS:
        by_id = benchmarks_by_id.get(specification.existing_id or specification.benchmark_id)
        by_name = benchmarks_by_name.get(compact_name(specification.name))
        existing = by_id or by_name
        if existing is not None:
            benchmark_ids_by_column[specification.column] = existing["benchmark_id"]
            reused_benchmarks += 1
            continue
        record = {
            "benchmark_id": specification.benchmark_id,
            "name": specification.name,
            "date": None,
            "url": None,
        }
        new_benchmarks.append(record)
        benchmarks_by_id[record["benchmark_id"]] = record
        benchmarks_by_name[compact_name(record["name"])] = record
        benchmark_ids_by_column[specification.column] = record["benchmark_id"]

    if conflicts:
        raise ImportErrorWithDetails(f"import conflicts: {json.dumps(conflicts, ensure_ascii=False)}")

    # Score tuples are unique per source in the store.  Use the leaderboard as
    # the source so imported results remain distinguishable from HF results.
    score_by_key = {
        _score_key(record["model"], record["benchmark"], str(record.get("source") or "")): record
        for record in existing_scores
    }
    seen_new_scores: set[tuple[str, str, str]] = set()
    timestamp = _timestamp(created_at)
    for row in model_rows:
        model_id = model_ids_by_row[row]
        for specification in BENCHMARK_COLUMNS:
            cell = worksheet.cell(row, specification.column)
            score = parse_number(cell.value, percentage="%" in (cell.number_format or ""))
            if score is None:
                continue
            benchmark_id = benchmark_ids_by_column[specification.column]
            key = _score_key(model_id, benchmark_id, source_url)
            if key in seen_new_scores:
                conflicts.append({"type": "duplicate_score", "row": row, "column": specification.column})
                continue
            seen_new_scores.add(key)
            existing = score_by_key.get(key)
            if existing is not None:
                if _same_score(existing.get("score"), score):
                    skipped_scores += 1
                elif update_existing and str(existing.get("source") or "") == source_url:
                    refreshed = dict(existing)
                    refreshed["score"] = score
                    updated_scores[existing["id"]] = refreshed
                    score_by_key[key] = refreshed
                else:
                    conflicts.append({
                        "type": "score_conflict",
                        "row": row,
                        "column": specification.column,
                        "model": model_id,
                        "benchmark": benchmark_id,
                        "existing": existing.get("score"),
                        "imported": score,
                    })
                continue
            record = {
                "id": str(uuid.uuid5(uuid.NAMESPACE_URL, f"aindex:aa:{key[0]}:{key[1]}:{key[2]}")),
                "model": model_id,
                "benchmark": benchmark_id,
                "source": source_url,
                "score": score,
                "created_at": timestamp,
            }
            new_scores.append(record)
            score_by_key[key] = record

    if conflicts:
        raise ImportErrorWithDetails(f"import conflicts: {json.dumps(conflicts, ensure_ascii=False)}")

    models = [updated_models.get(record["model_id"], record) for record in existing_models] + new_models
    scores = [updated_scores.get(record["id"], record) for record in existing_scores] + new_scores
    summary = {
        "models_added": len(new_models),
        "models_reused": reused_models,
        "models_updated": len(updated_models),
        "models_total": len(models),
        "benchmarks_added": len(new_benchmarks),
        "benchmarks_reused": reused_benchmarks,
        "benchmarks_total": len(existing_benchmarks) + len(new_benchmarks),
        "scores_added": len(new_scores),
        "scores_updated": len(updated_scores),
        "scores_skipped": skipped_scores,
        "scores_total": len(scores),
        "update_existing": update_existing,
        "dry_run": dry_run,
    }
    if not dry_run:
        if updated_models:
            _rewrite_jsonl_atomic(models_path, models)
        else:
            _append_jsonl_atomic(models_path, new_models)
        _append_jsonl_atomic(benchmarks_path, new_benchmarks)
        if updated_scores:
            _rewrite_jsonl_atomic(scores_path, scores)
        else:
            _append_jsonl_atomic(scores_path, new_scores)
    return summary


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workbook", help="Path to the Artificial Analysis XLSX export")
    parser.add_argument("--data-dir", default="data", help="Directory containing aindex JSONL files (default: data)")
    parser.add_argument("--dry-run", action="store_true", help="Validate and report without changing files")
    parser.add_argument("--source-url", default=LEADERBOARD_URL, help="URL stored on imported scores")
    parser.add_argument("--created-at", help="ISO timestamp for new score records (defaults to now)")
    parser.add_argument(
        "--update-existing",
        action="store_true",
        help="Refresh AA-owned model metadata and AA-sourced scores from this workbook",
    )
    arguments = parser.parse_args(argv)
    try:
        summary = import_workbook(
            arguments.workbook,
            arguments.data_dir,
            dry_run=arguments.dry_run,
            source_url=arguments.source_url,
            created_at=arguments.created_at,
            update_existing=arguments.update_existing,
        )
    except (ImportErrorWithDetails, OSError, ValueError) as error:
        print(f"Import failed: {error}", file=sys.stderr)
        return 1
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    if arguments.dry_run:
        print("Dry run: no files were changed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
