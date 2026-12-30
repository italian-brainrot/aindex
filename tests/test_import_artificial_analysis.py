import json
import tempfile
import unittest
from pathlib import Path

from openpyxl import Workbook

from scripts.import_artificial_analysis import (
    BENCHMARK_COLUMNS,
    ImportErrorWithDetails,
    import_workbook,
    normalize_name,
    parse_context,
    parse_number,
    slugify_name,
)


CREATED_AT = "2026-01-01T00:00:00.000Z"
SOURCE = "https://artificialanalysis.ai/leaderboards/models"


def read_jsonl(path):
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


class ArtificialAnalysisImportTest(unittest.TestCase):
    def setUp(self):
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary_directory.name)
        self.data_dir = self.root / "data"
        self.workbook_path = self.root / "leaderboard.xlsx"
        self._make_workbook()

    def tearDown(self):
        self.temporary_directory.cleanup()

    def _make_workbook(self):
        workbook = Workbook()
        worksheet = workbook.active
        worksheet["B1"] = "Intelligence"
        worksheet["A2"] = "Model"
        for specification in BENCHMARK_COLUMNS:
            worksheet.cell(2, specification.column).value = specification.header
        for row, name, license_name in [
            (3, "Test Model 4B", "Open"),
            (4, "Other Model", "Proprietary"),
        ]:
            worksheet.cell(row, 1).value = name
            worksheet.cell(row, 59).value = "Model\nProviders"
            worksheet.cell(row, 59).hyperlink = f"https://artificialanalysis.ai/models/{row}"
            for specification in BENCHMARK_COLUMNS:
                worksheet.cell(row, specification.column).value = "--"
            for column in range(48, 59):
                worksheet.cell(row, column).value = "--"
            worksheet.cell(row, 58).value = license_name

        worksheet["B3"] = 65.0
        worksheet["C3"] = "−11"
        worksheet["E3"] = 0.762
        worksheet["E3"].number_format = "0.00%"
        worksheet["X3"] = 0.5
        worksheet["X3"].number_format = "0%"
        worksheet["AC3"] = 29.3
        worksheet["AV3"] = "$0.0932"
        worksheet["AW3"] = "$0.30"
        worksheet["BA3"] = 27.2
        worksheet["BB3"] = 122
        worksheet["BC3"] = 167.91
        worksheet["BD3"] = 167.91
        worksheet["BE3"] = "1M"
        worksheet["B4"] = 0
        worksheet["E4"] = 0.0
        worksheet["E4"].number_format = "0.00%"
        worksheet["BE4"] = "128k"
        workbook.save(self.workbook_path)

    def run_import(self, **kwargs):
        return import_workbook(
            self.workbook_path,
            self.data_dir,
            created_at=CREATED_AT,
            **kwargs,
        )

    def test_imports_models_metadata_benchmarks_and_native_scale_scores(self):
        summary = self.run_import()
        self.assertEqual(summary["models_added"], 2)
        self.assertEqual(summary["benchmarks_added"], 46)
        self.assertEqual(summary["scores_added"], 7)

        models = read_jsonl(self.data_dir / "models.jsonl")
        self.assertEqual(models[0]["model_id"], "test-model-4-b")
        self.assertEqual(models[0]["context"], 1_000_000)
        self.assertEqual(models[0]["cost_per_task_usd"], 0.0932)
        self.assertEqual(models[0]["input_price_usd_per_million_tokens"], 0.3)
        self.assertEqual(models[0]["average_tokens_per_second"], 122)
        self.assertEqual(models[0]["license"], "Open")
        self.assertTrue(models[0]["open_weight"])
        self.assertEqual(models[1]["context"], 128_000)
        self.assertFalse(models[1]["open_weight"])

        benchmarks = read_jsonl(self.data_dir / "benchmarks.jsonl")
        self.assertEqual(len(benchmarks), 46)
        self.assertEqual(benchmarks[0]["name"], "Artificial Analysis Intelligence Index")
        scores = read_jsonl(self.data_dir / "scores.jsonl")
        by_benchmark = {record["benchmark"]: record["score"] for record in scores if record["model"] == "test-model-4-b"}
        self.assertEqual(by_benchmark["artificial-analysis-intelligence-index"], 65)
        self.assertEqual(by_benchmark["aa-omniscience-net-score"], -11)
        self.assertEqual(by_benchmark["aa-omniscience-v1-1-accuracy"], 76.2)
        self.assertEqual(by_benchmark["mmmu-pro"], 50)
        self.assertEqual(by_benchmark["tinkerbench-aa"], 29.3)
        self.assertTrue(all(record["created_at"] == CREATED_AT for record in scores))
        self.assertTrue(all(record["source"] == SOURCE for record in scores))

    def test_rerun_is_idempotent_and_does_not_rewrite_files(self):
        self.run_import()
        paths = [self.data_dir / f"{name}.jsonl" for name in ("models", "benchmarks", "scores")]
        before = [path.read_bytes() for path in paths]
        summary = self.run_import()
        self.assertEqual(summary["models_added"], 0)
        self.assertEqual(summary["models_reused"], 2)
        self.assertEqual(summary["benchmarks_added"], 0)
        self.assertEqual(summary["benchmarks_reused"], 46)
        self.assertEqual(summary["scores_added"], 0)
        self.assertEqual(summary["scores_skipped"], 7)
        self.assertEqual([path.read_bytes() for path in paths], before)

    def test_existing_benchmark_aliases_are_reused_for_scores(self):
        self.data_dir.mkdir()
        existing = [
            {"benchmark_id": "mmmu-pro", "name": "MMMU-Pro", "date": None, "url": None},
            {"benchmark_id": "enterpriseops-gym", "name": "EnterpriseOps-Gym", "date": None, "url": None},
            {"benchmark_id": "tau-3-bench-banking", "name": "τ³-Bench Banking", "date": None, "url": None},
        ]
        (self.data_dir / "benchmarks.jsonl").write_text(
            "".join(json.dumps(record) + "\n" for record in existing), encoding="utf-8"
        )
        from openpyxl import load_workbook

        workbook = load_workbook(self.workbook_path)
        worksheet = workbook.active
        worksheet["AF3"] = 0.4
        worksheet["AF3"].number_format = "0.00%"
        worksheet["AR3"] = 0.2
        worksheet["AR3"].number_format = "0.00%"
        workbook.save(self.workbook_path)

        summary = self.run_import()
        self.assertEqual(summary["benchmarks_reused"], 2)
        self.assertEqual(summary["benchmarks_added"], 44)
        self.assertEqual(summary["scores_added"], 9)
        scores = read_jsonl(self.data_dir / "scores.jsonl")
        scores_by_benchmark = {
            record["benchmark"]: record["score"]
            for record in scores if record["model"] == "test-model-4-b"
        }
        self.assertEqual(scores_by_benchmark["mmmu-pro"], 50)
        self.assertEqual(scores_by_benchmark["enterpriseops-gym-aa"], 40)
        self.assertEqual(scores_by_benchmark["tau-3-bench-banking"], 20)
        self.assertNotIn("enterpriseops-gym", scores_by_benchmark)
        benchmark_names = {record["benchmark_id"]: record["name"] for record in read_jsonl(self.data_dir / "benchmarks.jsonl")}
        self.assertEqual(benchmark_names["enterpriseops-gym"], "EnterpriseOps-Gym")
        self.assertEqual(benchmark_names["tau-3-bench-banking"], "τ³-Bench Banking")

    def test_punctuation_colliding_names_use_urls_and_unique_stable_ids(self):
        from openpyxl import load_workbook

        workbook = load_workbook(self.workbook_path)
        worksheet = workbook.active
        worksheet["A3"] = "Command A+"
        worksheet["A4"] = "Command A"
        worksheet["BG3"].hyperlink = "https://artificialanalysis.ai/models/command-a-plus"
        worksheet["BG4"].hyperlink = "https://artificialanalysis.ai/models/command-a"
        worksheet["B3"] = 6
        worksheet["B4"] = 4
        workbook.save(self.workbook_path)

        summary = self.run_import()
        self.assertEqual(summary["models_added"], 2)
        models = read_jsonl(self.data_dir / "models.jsonl")
        self.assertEqual([record["model_id"] for record in models], ["command-a", "command-a-2"])
        scores = read_jsonl(self.data_dir / "scores.jsonl")
        intelligence_scores = {
            record["model"]: record["score"]
            for record in scores if record["benchmark"] == "artificial-analysis-intelligence-index"
        }
        self.assertEqual(intelligence_scores, {"command-a": 6, "command-a-2": 4})

        before = [path.read_bytes() for path in (self.data_dir / "models.jsonl", self.data_dir / "scores.jsonl")]
        rerun = self.run_import()
        self.assertEqual(rerun["models_added"], 0)
        self.assertEqual(rerun["models_reused"], 2)
        self.assertEqual(rerun["scores_added"], 0)
        self.assertEqual(rerun["scores_skipped"], 7)
        self.assertEqual(
            before,
            [(self.data_dir / "models.jsonl").read_bytes(), (self.data_dir / "scores.jsonl").read_bytes()],
        )

    def test_update_existing_refreshes_aa_fields_and_preserves_curated_fields(self):
        self.run_import()
        models_path = self.data_dir / "models.jsonl"
        models = read_jsonl(models_path)
        models[0]["total_parameters"] = 123
        models[0]["date"] = 456
        models_path.write_text("".join(json.dumps(record) + "\n" for record in models), encoding="utf-8")
        scores_path = self.data_dir / "scores.jsonl"
        original_scores = read_jsonl(scores_path)
        original_score = next(record for record in original_scores if record["benchmark"] == "artificial-analysis-intelligence-index")

        from openpyxl import load_workbook

        workbook = load_workbook(self.workbook_path)
        worksheet = workbook.active
        worksheet["AV3"] = "$0.10"
        worksheet["BB3"] = 123
        worksheet["B3"] = 66
        workbook.save(self.workbook_path)

        summary = self.run_import(update_existing=True)
        self.assertEqual(summary["models_updated"], 1)
        self.assertEqual(summary["scores_updated"], 1)
        self.assertEqual(summary["scores_added"], 0)
        self.assertEqual(summary["scores_skipped"], 6)
        updated_model = read_jsonl(models_path)[0]
        self.assertEqual(updated_model["cost_per_task_usd"], 0.1)
        self.assertEqual(updated_model["average_tokens_per_second"], 123)
        self.assertEqual(updated_model["total_parameters"], 123)
        self.assertEqual(updated_model["date"], 456)
        updated_score = next(
            record for record in read_jsonl(scores_path)
            if record["benchmark"] == "artificial-analysis-intelligence-index"
        )
        self.assertEqual(updated_score["score"], 66)
        self.assertEqual(updated_score["id"], original_score["id"])
        self.assertEqual(updated_score["created_at"], original_score["created_at"])

        rerun = self.run_import(update_existing=True)
        self.assertEqual(rerun["models_updated"], 0)
        self.assertEqual(rerun["scores_updated"], 0)
        self.assertEqual(rerun["scores_skipped"], 7)

    def test_conflicting_existing_score_aborts_without_changes(self):
        self.run_import()
        scores_path = self.data_dir / "scores.jsonl"
        scores = read_jsonl(scores_path)
        scores[0]["score"] = 999
        scores_path.write_text("".join(json.dumps(record) + "\n" for record in scores), encoding="utf-8")
        before = scores_path.read_bytes()
        with self.assertRaises(ImportErrorWithDetails):
            self.run_import()
        self.assertEqual(scores_path.read_bytes(), before)

    def test_changed_layout_is_rejected(self):
        from openpyxl import load_workbook

        workbook = load_workbook(self.workbook_path)
        workbook.active["B2"] = "Wrong header"
        workbook.save(self.workbook_path)
        with self.assertRaises(ImportErrorWithDetails):
            self.run_import(dry_run=True)
        self.assertFalse((self.data_dir / "models.jsonl").exists())

    def test_negative_model_metadata_is_rejected_before_writing(self):
        from openpyxl import load_workbook

        workbook = load_workbook(self.workbook_path)
        workbook.active["AV3"] = -1
        workbook.save(self.workbook_path)
        with self.assertRaises(ImportErrorWithDetails):
            self.run_import(dry_run=True)
        self.assertFalse((self.data_dir / "models.jsonl").exists())

    def test_parsing_helpers_cover_export_edge_cases(self):
        self.assertEqual(parse_number("−11"), -11)
        self.assertEqual(parse_number("$0.0932"), 0.0932)
        self.assertEqual(parse_number(0.762, percentage=True), 76.2)
        self.assertEqual(parse_number("75%", percentage=True), 75)
        self.assertIsNone(parse_number("--"))
        self.assertEqual(parse_context("262k"), 262_000)
        self.assertEqual(parse_context("1M"), 1_000_000)
        self.assertEqual(slugify_name("Test Model 4B"), "test-model-4-b")
        self.assertEqual(normalize_name("  GPT-4 & Co "), "gpt 4 and co")


if __name__ == "__main__":
    unittest.main()
