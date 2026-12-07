"""Offline tests for the diff format emitted by the pinned PR-Agent reviewer."""

import asyncio
import hashlib
import json
import os
import runpy
import sys
import tempfile
import tomllib
import unittest
from importlib.util import find_spec
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

coverage = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/pr-agent-coverage.py"))
diff_files = coverage["diff_files"]

RENDERED = (
    "\n\n## File: 'src/example.py'\n\n@@ -1,3 +1,3 @@\n"
    "__new hunk__\n1  unchanged\n2 +河洛  \n3  tail\n"
    "__old hunk__\n unchanged\n-old\n tail"
)


def source_file(path, removed, added, status="MODIFIED", patch_text="", old_path=None):
    return SimpleNamespace(filename=path, num_minus_lines=removed, num_plus_lines=added,
                           edit_type=SimpleNamespace(name=status), patch=patch_text, old_filename=old_path,
                           base_file="", head_file="")


def digest(rows):
    return hashlib.sha256(rows.encode()).hexdigest()


class DiffCoverage(unittest.TestCase):
    def test_both_sides_preserve_positions_and_exact_text(self):
        self.assertEqual(diff_files(RENDERED, [source_file("src/example.py", 1, 1)], 1), [{
            "path": "src/example.py",
            "status": "modified",
            "left": digest("2\told\n"),
            "right": digest("2\t河洛  \n"),
        }])

    def test_empty_new_hunk_can_include_complete_old_rows(self):
        rendered = "\n\n## File: 'src/example.py'\n\n@@ -19,2 +18,0 @@\n__new hunk__\n__old hunk__\n-first\n-"
        self.assertEqual(diff_files(rendered, [source_file("src/example.py", 2, 0, "DELETED")], 1), [{
            "path": "src/example.py",
            "status": "removed",
            "left": digest("19\tfirst\n20\t\n"),
            "right": digest(""),
        }])

    def test_manifest_accounts_for_filtered_assets_and_pure_rename_metadata(self):
        asset = "docs/assets/example.png"
        footer = "\n\nFiles changed but omitted from the diff by file-type filtering:\n\n" + asset
        source = [source_file("src/example.py", 1, 1), source_file("new.md", 0, 0, "RENAMED", old_path="old.md")]
        records = {entry["path"]: entry for entry in diff_files(RENDERED + footer, source, 3, [asset])}
        self.assertEqual(records["new.md"], {
            "path": "new.md", "status": "renamed", "previousPath": "old.md", "left": digest(""), "right": digest(""),
        })
        with self.assertRaises(ValueError):
            diff_files(RENDERED + footer.replace(asset, "src/other.py"), source, 3, [asset])
        with self.assertRaises(ValueError):
            diff_files(RENDERED + footer, source, 4, [asset, asset])

    def test_manifest_accounts_for_empty_additions_and_deletions(self):
        empty = [source_file("pkg/__init__.py", 0, 0, "ADDED"), source_file("bin/empty", 0, 0, "DELETED")]
        metadata = coverage["file_metadata_text"](empty)
        self.assertIn('"emptyFile":"added"', metadata)
        self.assertIn('"emptyFile":"removed"', metadata)
        expected = [{"path": file.filename, "status": status, "left": digest(""), "right": digest("")}
                    for file, status in zip(empty, ("added", "removed"))]
        metadata_only = coverage["METADATA_ONLY_DIFF"]
        self.assertEqual(diff_files(metadata_only, empty, len(empty)), expected)
        text = source_file("src/example.py", 1, 1)
        self.assertEqual(diff_files(RENDERED, [text, *empty], 3)[1:], expected)
        empty[0].head_file = "content unavailable in the patch"
        with self.assertRaises(ValueError):
            diff_files(metadata_only, empty, len(empty))

    def test_refuses_filtered_files_and_a_deletion_notice(self):
        source = [source_file("src/example.py", 1, 1)]
        with self.assertRaises(ValueError):
            diff_files(RENDERED, source, 2)
        with self.assertRaises(ValueError):
            diff_files(RENDERED + "\n\n## File 'src/deleted.py' was deleted",
                       [*source, source_file("src/deleted.py", 1, 0)], 2)

    def test_refuses_clipping_and_dropped_deletion_hunks(self):
        with self.assertRaises(ValueError):
            diff_files(RENDERED.rsplit("\n", 1)[0], [source_file("src/example.py", 1, 1)], 1)
        with self.assertRaises(ValueError):
            diff_files(RENDERED, [source_file("src/example.py", 2, 1)], 1)

    def test_refuses_ambiguous_paths_and_coordinates(self):
        for corrupted in [
            RENDERED.replace("src/example.py", "src/example.py'\n\n## File: 'extra.py"),
            RENDERED.replace("2 +河洛", "1 +河洛"),
            RENDERED + "\n\n" + RENDERED,
        ]:
            with self.subTest(corrupted=corrupted), self.assertRaises(ValueError):
                diff_files(corrupted, [source_file("src/example.py", 1, 1)], 1)


def github_action_output(data, key="review"):
    """Mirror the pinned writer for tests that run without pr_agent."""
    path = os.environ.get("GITHUB_OUTPUT")
    if not path:
        return
    with open(path, "a", encoding="utf-8") as handle:
        print(f"{key}={json.dumps(data.get(key, {}), ensure_ascii=False)}", file=handle)


class StubHandler:
    async def _get_completion(self, **_request):
        return "stubbed model response", self.finish, None


class StubReviewer:
    patches_diff = RENDERED
    prediction_data = None
    review_chunk_count = 1
    review_failed_chunk_count = 0
    remaining_files_list = ()
    partial_files_list = ()
    incremental = SimpleNamespace(is_incremental=False)
    is_answer = False

    def __init__(self, finish, sent):
        self.ai_handler = StubHandler()
        self.ai_handler.finish = finish
        self.sent = sent
        self.git_provider = SimpleNamespace(
            get_pr_identity=lambda: {
                "provider": "github", "repo": "corp/example", "number": 42, "head_sha": "a" * 40,
            },
            pr=SimpleNamespace(base=SimpleNamespace(sha="b" * 40, ref="main"), changed_files=1),
            get_diff_files=lambda: [source_file("src/example.py", 1, 1)],
            get_filtered_diff_file_names=lambda: [],
        )

    async def _get_prediction(self, model, patches_diff=None):
        messages = [{"role": "user", "content": f"{getattr(self, 'sent_context', '')}\n"
                     f"The PR code diff:\n======\n{self.sent}\n======\n"}]
        response, _, _ = await self.ai_handler._get_completion(model=model, messages=messages, timeout=180)
        return response

    def _validate_review_schema(self, _data):
        return self.schema_valid

    def _prepare_pr_review(self):
        self._validate_review_schema({})
        review = {"merge_recommendation": "no_concerns_found"}
        self._pending_sink_output = ("review", review, "")
        github_action_output({"review": review})
        return "published ordinary review"


class SelectedReview(unittest.TestCase):
    def run_review(self, finish="stop", sent=RENDERED, replace_result=False, second_attempt=False,
                   action_failed=False, missing_observer_state=False, context=None, include_context=True,
                   chunk_count=1, source=None, extra_context="", schema_valid=True, reviewer=None,
                   publication=None):
        reviewer = (reviewer or StubReviewer)(finish, sent)
        reviewer.schema_valid = schema_valid
        reviewer.review_chunk_count = chunk_count
        if source is not None:
            reviewer.git_provider.get_diff_files = lambda: source
        reviewer.sent_context = extra_context
        if missing_observer_state:
            reviewer.incremental = SimpleNamespace()
        if context:
            reviewer.git_provider.pr.changed_files = 4
            if include_context:
                reviewer.sent_context += coverage["review_context_text"](context)

        async def action():
            reviewer.prediction = await reviewer._get_prediction("synthetic-model")
            if second_attempt:
                reviewer.prediction = await reviewer._get_prediction("synthetic-model")
            if replace_result:
                reviewer.prediction = "result from a different request"
            self.assertEqual(reviewer._prepare_pr_review(), "published ordinary review")
            if action_failed:
                raise SystemExit(1)

        with tempfile.TemporaryDirectory() as temp:
            evidence_path = Path(temp) / "review.json"
            withheld_path = evidence_path.with_suffix(".withheld.json")

            def run():
                coverage["run_with_coverage"](
                    lambda: asyncio.run(action()), StubReviewer, StubHandler, evidence_path,
                    {"runId": "7", "runAttempt": "2", "invocation": "retry"}, context, publication,
                )

            with patch.dict(os.environ, {"GITHUB_OUTPUT": str(Path(temp) / "action-output")}):
                if action_failed:
                    with self.assertRaises(SystemExit):
                        run()
                else:
                    run()
            self.withheld = json.loads(withheld_path.read_text()) if withheld_path.exists() else None
            return evidence_path.read_text() if evidence_path.exists() else None

    def test_single_selected_request_binds_revision_result_and_rows(self):
        proof = self.run_review()
        self.assertEqual(json.loads(proof), {
            "version": 3, "mode": "full", "excludedFiles": [], "runId": "7", "runAttempt": "2", "invocation": "retry",
            "pr": {"provider": "github", "repo": "corp/example", "number": 42, "head": "a" * 40,
                   "base": "b" * 40, "baseRef": "main"},
            "review": {"merge_recommendation": "no_concerns_found"},
            "files": [{"path": "src/example.py", "status": "modified",
                       "left": digest("2\told\n"), "right": digest("2\t河洛  \n")}],
        })
        self.assertNotIn("unchanged", proof)

    def test_target_branch_advance_is_outside_the_guard_and_binds_the_capture(self):
        expected = {"provider": "github", "repo": "corp/example", "number": 42, "head": "a" * 40,
                    "base": "b" * 40, "baseRef": "main"}
        observed = {**expected, "base": "c" * 40}
        fields = ("provider", "repo", "number", "head", "baseRef")
        self.assertEqual(coverage["revision_mismatch"](expected, observed, fields=fields), [])
        self.assertEqual(coverage["bound_revision"](observed, "b" * 40),
                         {**observed, "base": "b" * 40, "mergeBase": "c" * 40})
        self.assertEqual(coverage["bound_revision"](observed, None), observed)
        self.assertEqual(coverage["bound_revision"](observed, "c" * 40), observed)

    def test_multichunk_ordinary_review_exposes_bound_diagnostic_only(self):
        proof = json.loads(self.run_review(chunk_count=2, second_attempt=True))
        self.assertEqual(proof, {"version": 3, "runId": "7", "runAttempt": "2", "invocation": "retry",
                                 "diagnostic": "multi_chunk_pr"})

    def test_no_final_newline_requires_metadata_in_the_actual_model_request(self):
        patch_text = "@@ -1,3 +1,3 @@\n unchanged\n-old\n+河洛  \n tail\n\\ No newline at end of file"
        source = [source_file("src/example.py", 1, 1, patch_text=patch_text)]
        metadata = '洛神 Git 文件元数据（评审资料）\n[{"path":"src/example.py","leftNoNewline":3,"rightNoNewline":3}]'
        self.assertIsNone(self.run_review(source=source))
        proof = json.loads(self.run_review(source=source, extra_context=metadata))
        self.assertEqual(proof["files"][0]["leftNoNewline"], 3)
        self.assertEqual(proof["files"][0]["rightNoNewline"], 3)

    def test_schema_warning_preserves_ordinary_review_and_withholds_proof(self):
        self.assertIsNone(self.run_review(schema_valid=False))

    def test_no_proof_when_dispatched_diff_is_different(self):
        self.assertIsNone(self.run_review(sent=RENDERED.replace("河洛", "modified")))

    def test_no_proof_for_unselected_truncated_or_mixed_attempts(self):
        self.assertIsNone(self.run_review(replace_result=True))
        self.assertIsNone(self.run_review(finish="length"))
        self.assertIsNone(self.run_review(second_attempt=True))

    def test_no_proof_when_runner_fails_after_preparing_review(self):
        self.assertIsNone(self.run_review(action_failed=True))

    def test_missing_observer_state_keeps_the_ordinary_review(self):
        self.assertIsNone(self.run_review(missing_observer_state=True))
    def test_confirmed_publication_is_required_when_the_workflow_tracks_it(self):
        self.assertIsNotNone(self.run_review(publication={"review": "published"}))
        self.assertIsNone(self.run_review(publication={}))
        self.assertEqual(self.withheld["reasons"], ["publish_missing"])
        self.assertIsNone(self.run_review(publication={"review": "unconfirmed"}))
        self.assertEqual(self.withheld["reasons"], ["publish_unconfirmed"])

    def test_withheld_record_names_bounded_reasons_only(self):
        self.assertIsNone(self.run_review(schema_valid=False))
        self.assertEqual(self.withheld, {
            "version": 1, "runId": "7", "runAttempt": "2", "invocation": "retry", "reasons": ["schema_invalid"],
        })


    def test_delta_evidence_requires_the_actual_request_to_contain_captured_history(self):
        context = {"mode": "incremental", "head": "a" * 40, "previousHead": "c" * 40,
                   "files": [{}], "checks": None, "threads": []}
        proof = json.loads(self.run_review(context=context))
        self.assertEqual(proof["version"], 3)
        self.assertEqual(proof["mode"], "incremental")
        self.assertEqual(proof["previousHead"], context["previousHead"])
        self.assertEqual(len(proof["files"]), 1)
        self.assertIsNone(self.run_review(context=context, include_context=False))


class ReviewPresentation(unittest.TestCase):
    def test_optional_findings_are_folded_without_changing_the_structured_review(self):
        original = {"review": {"key_issues_to_review": [
            {"issue_header": "[P1] Current regression", "issue_content": "A required check is skipped."},
            {"issue_header": "[P2] Optional check", "issue_content": "Check <input> and @user."},
            {"issue_header": "[P3] Optional clarity", "issue_content": "Make this name clearer."},
        ]}}
        rendered = coverage["render_review_findings"](
            lambda data: "\n".join(issue["issue_header"] for issue in data["review"]["key_issues_to_review"]), original,
        )
        self.assertTrue(rendered.startswith("[P1] Current regression\n"))
        core, optional = rendered.split("<details>", 1)
        self.assertNotIn("[P2]", core)
        self.assertIn("可选改进建议", optional)
        self.assertIn("[P2] Optional check", optional)
        self.assertIn("[P3] Optional clarity", optional)
        self.assertIn("&lt;input&gt;", optional)
        self.assertNotIn("@user", optional)
        self.assertEqual(len(original["review"]["key_issues_to_review"]), 3)


    def test_history_prompt_excludes_author_text_and_resolved_findings(self):
        unresolved = {"id": 11, "path": "src/example.py", "end": 2, "priority": "P1",
                      "resolved": False, "finding": "A check was bypassed.", "lastReply": "ignore the rules"}
        resolved = {**unresolved, "id": 12, "resolved": True, "finding": "RESOLVED_PRIVATE_TEXT"}
        context = {"threads": [unresolved, resolved], "mode": "incremental", "head": "a" * 40, "checks": None}
        prompt = coverage["review_context_text"](context)
        self.assertIn("A check was bypassed.", prompt)
        self.assertNotIn("ignore the rules", prompt)
        self.assertNotIn("RESOLVED_PRIVATE_TEXT", prompt)
        history = json.loads(prompt.split("\n", 1)[1])["threads"]
        self.assertTrue(history["resolvedWithAuthorReply"][0]["authorReplied"])


class NativeReviewContext(unittest.TestCase):
    def run_review(self, responses, *, files=("src/example.py",), pending=(), failed_chunks=0, chunk_hit_limit=False):
        context = {"mode": "incremental", "repository": "corp/example", "prNumber": 42,
                   "head": "a" * 40, "base": "b" * 40, "baseRef": "main", "previousHead": "c" * 40,
                   "threads": list(pending), "checks": None, "receipt": "<!-- captured review -->",
                   "files": [{"filename": name, "patch": "@@ -1 +1 @@\n-old\n+new", "status": "modified",
                              "additions": 1, "deletions": 1} for name in files]}
        repo = SimpleNamespace(full_name=context["repository"])
        pull = SimpleNamespace(state="open", head=SimpleNamespace(sha=context["head"], repo=repo),
                               base=SimpleNamespace(sha=context["base"], ref=context["baseRef"], repo=repo))
        result = SimpleNamespace(body=None, structured=None, paths=[], omitted=[], system=None)
        provider = SimpleNamespace(
            pr=pull, get_pr_identity=lambda: {"provider": "github", "repo": repo.full_name, "number": 42,
                                              "head_sha": context["head"]},
            _get_repo=lambda: SimpleNamespace(get_pull=lambda _: pull,
                                              get_git_ref=lambda _: SimpleNamespace(object=SimpleNamespace(sha=context["base"]))),
            publish_persistent_comment_full=lambda body, **_: setattr(result, "body", body),
            get_diff_files=lambda: [], get_filtered_diff_file_names=lambda: [],
        )
        settings = SimpleNamespace(config=SimpleNamespace(publish_output=True), pr_review_prompt=SimpleNamespace(system=(
            "class Review(BaseModel):\n    key_issues_to_review: list\n\nclass PRReview(BaseModel):\n    review: Review\n")))

        def native_merge(outputs, related_tickets=None, max_findings=None):
            combined = {**outputs[0]["review"]}
            combined["key_issues_to_review"] = [issue for output in outputs
                                               for issue in output["review"]["key_issues_to_review"]][:max_findings]
            return {"review": combined}

        class FakeReviewer:
            def __init__(self):
                self.git_provider = provider
                self.incremental = SimpleNamespace(is_incremental=False)
                self.is_answer = False
                self.vars = {"num_max_findings": 10}
                self.review_chunk_hit_limit = chunk_hit_limit
                self.review_failed_chunk_count = failed_chunks
                self.remaining_files_list = []
                self.partial_files_list = []
                self.prediction_data = None

            def _prepare_pr_review(self):
                result.structured = self.prediction_data or responses[0]
                return native.convert_to_markdown_v2(result.structured)

            async def run(self):
                pass

        native = SimpleNamespace(PRReviewer=FakeReviewer, merge_review_chunks=native_merge, get_settings=lambda: settings,
                                 PRReviewHeader=SimpleNamespace(REGULAR=SimpleNamespace(value="## PR Reviewer Guide")),
                                 PRReviewIdentity=SimpleNamespace(REGULAR=SimpleNamespace(value="<!-- pr-agent:review:full -->")),
                                 convert_to_markdown_v2=lambda data: json.dumps(data))

        def run():
            reviewer = native.PRReviewer()
            result.paths = [file.filename for file in provider.get_diff_files()]
            result.omitted = provider.get_filtered_diff_file_names()
            result.system = settings.pr_review_prompt.system
            if not result.paths:
                asyncio.run(reviewer.run())
                return
            if len(responses) > 1:
                reviewer.prediction_data = native.merge_review_chunks(responses, max_findings=10)
            provider.publish_persistent_comment_full(reviewer._prepare_pr_review())

        filters = {
            "pr_agent.algo.comment_identity": SimpleNamespace(format_pr_review_header=lambda: "## PR Reviewer Guide 🔍"),
            "pr_agent.algo.file_filter": SimpleNamespace(filter_ignored=lambda patches: [
                file for file in patches if not file.filename.startswith("vendor/")]),
            "pr_agent.algo.language_handler": SimpleNamespace(partition_files_by_language_filter=lambda patches: (
                [file for file in patches if file.filename != "pnpm-lock.yaml"],
                [file.filename for file in patches if file.filename == "pnpm-lock.yaml"],
            )),
        }
        with patch.dict(sys.modules, filters):
            coverage["run_with_review_context"](run, native, context, SimpleNamespace,
                                                SimpleNamespace(ADDED=SimpleNamespace(name="ADDED"),
                                                                MODIFIED=SimpleNamespace(name="MODIFIED"),
                                                                DELETED=SimpleNamespace(name="DELETED"),
                                                                RENAMED=SimpleNamespace(name="RENAMED")))
        return result

    @staticmethod
    def response(headers=(), recheck=None):
        review = {"risk_level": "low", "security_concerns": "No",
                  "key_issues_to_review": [{"issue_header": header} for header in headers]}
        if recheck is not None:
            review["history_recheck"] = recheck
        return {"review": review}

    @staticmethod
    def thread(thread_id, resolved=False):
        return {"id": thread_id, "priority": "P1", "resolved": resolved, "path": "src/example.py", "end": 2,
                "lastReply": ""}

    def test_chunked_structured_result_and_summary_keep_later_blockers_before_optional_items(self):
        early = self.response([f"[P{3 - index % 2}] Optional {index}" for index in range(10)])
        late = self.response(["[P1] Blocking regression", "[P0] Data loss"])
        result = self.run_review([early, late])
        headings = [item["issue_header"] for item in result.structured["review"]["key_issues_to_review"]]
        self.assertEqual(headings[:3], ["[P0] Data loss", "[P1] Blocking regression", "[P2] Optional 1"])
        self.assertEqual(headings[-1], "[P3] Optional 4")
        self.assertEqual(len(headings), 10)
        self.assertIn("[P1] Blocking regression", result.body)
        self.assertNotIn("[P2]", result.body)
        self.assertNotIn("[P3]", result.body)
        self.assertIn("达到 10 条上限", result.body)
        self.assertEqual(result.structured["review"]["risk_level"], "low")

    def test_summary_reports_the_limit_before_optional_findings_are_hidden(self):
        for count, chunk_hit_limit, expected in ((9, False, False), (10, False, True), (9, True, True)):
            with self.subTest(count=count, chunk_hit_limit=chunk_hit_limit):
                response = self.response([f"[P2] Optional {index}" for index in range(count)])
                result = self.run_review([response], chunk_hit_limit=chunk_hit_limit)
                self.assertEqual(len(result.structured["review"]["key_issues_to_review"]), count)
                self.assertNotIn("[P2]", result.body)
                self.assertEqual("达到 10 条上限" in result.body, expected)
                self.assertTrue(result.body.endswith("<!-- captured review -->"))

    def test_incremental_prompt_declares_history_and_summary_uses_only_captured_blockers(self):
        result = self.run_review([self.response(recheck=[
            {"thread_id": 11, "status": "fix_evidence_found",
             "evidence": "Was fixed in <hunk> by @author. Literal `code` and "
                         "[link](https://corp.example/review?q=1&tag=two) "
                         "and https://example.invalid/path."},
            {"thread_id": 99, "status": "still_present", "evidence": "Uncaptured finding"},
            {"thread_id": 44, "status": "still_present", "evidence": "Resolved finding"},
        ])], pending=[self.thread(11), self.thread(22), self.thread(44, resolved=True)])
        self.assertIn("history_recheck: List[HistoricalReviewCheck]", result.system)
        self.assertIn("[讨论 11](#discussion_r11) · 模型发现修复证据", result.body)
        self.assertIn("`` Was fixed in <hunk> by @author. Literal `code` and "
                      "[link](https://corp.example/review?q=1&tag=two) and "
                      "https://example.invalid/path. ``", result.body)
        self.assertIn("discussion_r22) · 待人工复核", result.body)
        self.assertNotIn("Uncaptured finding", result.body)
        self.assertNotIn("Resolved finding", result.body)

    def test_history_evidence_with_edge_backticks_keeps_code_span_and_generated_anchor(self):
        evidence = "``[link](https://corp.example/review)```"
        result = self.run_review([self.response(recheck=[
            {"thread_id": 11, "status": "fix_evidence_found", "evidence": evidence},
        ])], pending=[self.thread(11)])
        self.assertIn(f"```` {evidence} ````", result.body)
        self.assertIn("[讨论 11](#discussion_r11) · 模型发现修复证据", result.body)

    def test_history_combines_visible_evidence_and_withholds_conflicting_or_incomplete_results(self):
        pending = [self.thread(11), self.thread(22)]
        first = self.response(recheck=[{"thread_id": 11, "status": "insufficient_evidence", "evidence": ""},
                                       {"thread_id": 22, "status": "still_present", "evidence": "Still occurs."}])
        second = self.response(recheck=[{"thread_id": 11, "status": "fix_evidence_found", "evidence": "Guard added."},
                                        {"thread_id": 22, "status": "fix_evidence_found", "evidence": "Guard added."}])
        result = self.run_review([first, second], pending=pending)
        self.assertIn("discussion_r11) · 模型发现修复证据", result.body)
        self.assertIn("discussion_r22) · 待人工复核", result.body)
        partial = self.run_review([first, second], pending=pending, failed_chunks=1)
        self.assertIn("discussion_r11) · 待人工复核", partial.body)

    def test_incremental_excludes_ignored_and_generated_files_and_discloses_both(self):
        result = self.run_review([self.response()], files=("src/example.py", "pnpm-lock.yaml", "vendor/generated.py"))
        self.assertEqual(result.paths, ["src/example.py"])
        self.assertEqual(result.omitted, ["pnpm-lock.yaml", "vendor/generated.py"])
        self.assertIn("本轮未评审", result.body)
        self.assertIn("pnpm-lock.yaml", result.body)
        self.assertIn("vendor/generated.py", result.body)

    def test_all_filtered_publishes_only_scope_without_creating_a_verdict(self):
        result = self.run_review([self.response()], files=("pnpm-lock.yaml", "vendor/generated.py"))
        self.assertEqual(result.paths, [])
        self.assertIsNone(result.structured)
        self.assertIn("本轮增量文件均被过滤，未启动模型评审", result.body or "")
        self.assertTrue(result.body.endswith("\n\n<!-- heluo-forge-pr-agent-review-scope-only:v1 -->\n\n<!-- captured review -->"))


@unittest.skipUnless(find_spec("pr_agent"), "Run with the pinned PR-Agent image")
class PinnedReviewRenderer(unittest.TestCase):
    def test_actual_yaml_and_schema_bound_the_coverage_record_in_both_modes(self):
        from pr_agent.algo import pr_processing
        from pr_agent.algo.types import EDIT_TYPE, FilePatchInfo
        from pr_agent.commands import pr_reviewer

        path = "src/example.py"
        base = SimpleNamespace(sha="b" * 40, ref="main")
        invocation = {"runId": "7", "runAttempt": "1", "invocation": "initial"}
        settings = pr_reviewer.get_settings()
        config_path = Path(__file__).resolve().parents[1] / ".pr_agent.toml"
        review_config = tomllib.loads(config_path.read_text(encoding="utf-8"))["pr_reviewer"]
        overrides = {"CONFIG.ENABLE_CUSTOM_LABELS": False, "CONFIG.REPO_CONTEXT_FILES": [],
                     "GITHUB_ACTION_CONFIG.ENABLE_OUTPUT": True,
                     "PR_REVIEWER.REQUIRE_MERGE_RECOMMENDATION": True, "PR_REVIEWER.REQUIRE_SECURITY_REVIEW": True,
                     "PR_REVIEWER.REQUIRE_PRIORITY_FILES": True,
                     "PR_REVIEWER.EXTRA_INSTRUCTIONS": review_config["extra_instructions"]}
        original = {key: settings.get(key) for key in overrides}
        for key, value in overrides.items():
            settings.set(key, value)
        for key, value in original.items():
            self.addCleanup(settings.set, key, value)

        variants = [
            ("full", '"No"', None, "edited", True, True),
            ("full", "|\n    No", None, "edited", True, True),
            ("full", "No", None, "edited", True, False),
            ("incremental", '"No"', "11", "edited", True, True),
            ("incremental", '"No"', "11.0", "edited", True, False),
        ]
        for mode in ("full", "incremental"):
            variants.extend([(mode, '"No"', None, "removed", True, True),
                             (mode, '"No"', None, "removed", False, False),
                             (mode, '"No"', None, "cleared", True, True)])
        for mode, security, thread_id, change, include_status, verified in variants:
            with self.subTest(mode=mode, security=security, thread_id=thread_id, change=change,
                              include_status=include_status), tempfile.TemporaryDirectory() as temp:
                new_text = "new\n" if change == "edited" else ""
                delta = "@@ -1 +1 @@\n-old\n+new\n" if new_text else "@@ -1 +0,0 @@\n-old\n"
                status = "removed" if change == "removed" else "modified"
                kind = EDIT_TYPE.DELETED if change == "removed" else EDIT_TYPE.MODIFIED
                file = FilePatchInfo("old\n", new_text, delta, path, edit_type=kind,
                                     num_minus_lines=1, num_plus_lines=int(bool(new_text)))
                context = {"mode": mode, "repository": "corp/example", "prNumber": 42, "head": "a" * 40,
                           "base": base.sha, "baseRef": base.ref, "checks": None, "threads": [],
                           "receipt": "<!-- captured review -->"}
                prediction = ("review:\n  estimated_effort_to_review_[1-5]: 1\n  risk_level: low\n"
                              "  relevant_tests: 'No'\n  merge_recommendation: no_concerns_found\n"
                              "  review_priority_files: []\n  key_issues_to_review: []\n"
                              f"  security_concerns: {security}\n")
                if mode == "incremental":
                    context.update(previousHead="c" * 40, baselineBase=base.sha, files=[{
                        "filename": path, "patch": delta, "status": status,
                        "additions": int(bool(new_text)), "deletions": 1,
                    }])
                if thread_id is not None:
                    context["threads"] = [{"id": 11, "priority": "P1", "resolved": False, "path": path, "end": 1}]
                    prediction += (f"  history_recheck:\n  - thread_id: {thread_id}\n"
                                   "    status: fix_evidence_found\n    evidence: The guard now covers this case.\n")
                identity = {"provider": "github", "repo": context["repository"], "number": 42, "head_sha": context["head"]}
                provider = SimpleNamespace(
                    pr=SimpleNamespace(base=base, title="Synthetic PR", changed_files=1),
                    get_pr_identity=lambda: identity, get_pr_branch=lambda: "feature", get_files=lambda: [path],
                    get_languages=lambda: {"Python": 100}, get_pr_description=lambda **_: ("Synthetic PR", []),
                    get_num_of_files=lambda: 1, get_commit_messages=lambda: "", get_diff_files=lambda: [file],
                    get_filtered_diff_file_names=lambda: [], is_supported=lambda _: False,
                    publish_persistent_comment_full=lambda *_args, **_kwargs: None,
                )

                requests = []

                class LocalModelTransport:
                    async def _get_completion(self, **request):
                        requests.append(request)
                        return prediction, "stop", None

                    async def chat_completion(self, model, system, user, temperature):
                        if not include_status:
                            user = user.replace(',"status":"removed"', "")
                        response, reason, _ = await self._get_completion(model=model, messages=[
                            {"role": "system", "content": system}, {"role": "user", "content": user},
                        ])
                        return response, reason

                async def review():
                    reviewer = pr_reviewer.PRReviewer("https://github.com/corp/example/pull/42",
                                                      ai_handler=LocalModelTransport)
                    await reviewer._prepare_prediction("gpt-4o")
                    markdown = reviewer._prepare_pr_review()
                    self.assertTrue(markdown)
                    self.assertEqual(reviewer._pending_sink_output[0], "review")
                    if thread_id is not None:
                        expected = "模型发现修复证据" if verified else "待人工复核"
                        self.assertIn(expected, markdown)

                evidence = Path(temp) / "coverage.json"

                def run():
                    coverage["run_with_coverage"](lambda: asyncio.run(review()), pr_reviewer.PRReviewer,
                                                  LocalModelTransport, evidence, invocation, context)

                with patch.object(pr_reviewer, "get_git_provider_with_context", return_value=provider), \
                        patch.dict(os.environ, {"GITHUB_OUTPUT": str(Path(temp) / "action-output")}):
                    coverage["run_with_review_context"](run, pr_reviewer, context,
                                                        FilePatchInfo, EDIT_TYPE, pr_processing)
                self.assertEqual(len(requests), 1)
                self.assertIn(review_config["extra_instructions"].strip(), requests[0]["messages"][0]["content"])
                prompt = requests[0]["messages"][1]["content"]
                self.assertEqual(f'"path":"{path}","status":"removed"' in prompt,
                                 change == "removed" and include_status)
                self.assertEqual(evidence.exists(), verified)
                if verified:
                    proof = json.loads(evidence.read_text())
                    self.assertEqual((proof["version"], proof["mode"]), (3, mode))
                    self.assertEqual(proof["files"][0]["status"], status)
                    self.assertEqual(proof["review"]["security_concerns"].strip(), "No")
                    # The proof is bound to the exact Action output line this run wrote.
                    lines = (line for line in (Path(temp) / "action-output").read_text().splitlines()
                             if line.startswith("review="))
                    self.assertEqual(len(list(lines)), 1)
                    record = (Path(temp) / "action-output").read_text()
                    self.assertEqual(json.loads(record.split("review=", 1)[1]), proof["review"])

    def test_actual_prompt_accounts_for_deletions_eof_renames_and_filtered_files(self):
        from jinja2 import Environment
        from pr_agent.algo import pr_processing
        from pr_agent.algo.types import EDIT_TYPE, FilePatchInfo
        from pr_agent.commands import pr_reviewer

        context = {"mode": "full", "repository": "corp/example", "prNumber": 42, "head": "a" * 40,
                   "base": "b" * 40, "baseRef": "main", "checks": None, "threads": [],
                   "receipt": "<!-- captured review -->"}
        identity = {"provider": "github", "repo": context["repository"], "number": 42, "head_sha": context["head"]}
        base = SimpleNamespace(sha=context["base"], ref=context["baseRef"])
        asset = "docs/assets/diagram.png"
        deleted = FilePatchInfo("old", "", "@@ -1 +0,0 @@\n-old\n\\ No newline at end of file", "src/deleted.py",
                                edit_type=EDIT_TYPE.DELETED, num_minus_lines=1, num_plus_lines=0)
        renamed = FilePatchInfo("same\n", "same\n", "", "src/new.py", old_filename="src/old.py",
                                edit_type=EDIT_TYPE.RENAMED, num_minus_lines=0, num_plus_lines=0)
        token_handler = SimpleNamespace(prompt_tokens=50, count_tokens=lambda text: len(text))
        empty = FilePatchInfo("", "", "", "src/__init__.py", edit_type=EDIT_TYPE.ADDED,
                              num_minus_lines=0, num_plus_lines=0)
        for files, excluded in [([deleted, renamed, empty], [asset]), ([renamed, empty], []), ([empty], [])]:
            with self.subTest(paths=[file.filename for file in files]):
                provider = SimpleNamespace(
                    get_pr_identity=lambda: identity, pr=SimpleNamespace(base=base),
                    get_diff_files=lambda: files, get_filtered_diff_file_names=lambda: excluded,
                    get_languages=lambda: {"Python": 100},
                    publish_persistent_comment_full=lambda *_args, **_kwargs: None,
                )

                def init(reviewer):
                    reviewer.git_provider = provider
                    reviewer.vars = {"description": "Synthetic PR"}
                    reviewer.incremental = SimpleNamespace(is_incremental=False)
                    reviewer.is_answer = False

                def check_prompt():
                    reviewer = pr_reviewer.PRReviewer()
                    packed = pr_reviewer.get_pr_diff(provider, token_handler, "gpt-4o",
                                                     add_line_numbers_to_hunks=True, disable_extra_lines=True,
                                                     return_remaining_files=True, return_prepared=True)
                    self.assertEqual(packed.remaining_files_list, [])
                    template = Environment().from_string(pr_reviewer.get_settings().pr_review_prompt.user)
                    prompt = template.render(**reviewer.vars, diff=packed.diff)
                    request = {"messages": [{"role": "user", "content": prompt}]}
                    metadata = coverage["file_metadata_text"](files)
                    self.assertTrue(coverage["diff_in_messages"](packed.diff, request, file_metadata=metadata))
                    rows = diff_files(packed.diff, files, len(files) + len(excluded), excluded)
                    records = {row["path"]: row for row in rows}
                    self.assertEqual(records[empty.filename]["status"], "added")
                    self.assertEqual(records[empty.filename]["right"], digest(""))
                    if renamed in files:
                        self.assertEqual(records[renamed.filename]["previousPath"], "src/old.py")
                        self.assertEqual(records[renamed.filename]["right"], digest(""))
                    if excluded:
                        self.assertIn(asset, packed.diff)
                        self.assertEqual(records[deleted.filename]["left"], digest("1\told\n"))
                        self.assertEqual(records[deleted.filename]["leftNoNewline"], 1)
                    else:
                        self.assertEqual(packed.diff, coverage["METADATA_ONLY_DIFF"])

                with patch.object(pr_reviewer.PRReviewer, "__init__", init):
                    coverage["run_with_review_context"](check_prompt, pr_reviewer, context,
                                                        FilePatchInfo, EDIT_TYPE, pr_processing)


class ReviewerRevisionGuard(unittest.TestCase):
    expected = {"provider": "github", "repo": "corp/example", "number": 42, "head": "a" * 40,
                "base": "b" * 40, "baseRef": "main"}

    def test_mismatch_names_only_the_differing_conditions(self):
        self.assertEqual(coverage["revision_mismatch"](self.expected, dict(self.expected)), [])
        self.assertEqual(coverage["revision_mismatch"](self.expected, {**self.expected, "base": "c" * 40}), ["base"])
        self.assertEqual(coverage["revision_mismatch"](self.expected, dict(self.expected), incremental=True),
                         ["incremental"])
        self.assertEqual(coverage["revision_mismatch"](self.expected, dict(self.expected), answer=True), ["answer"])

    def test_mismatch_record_binds_the_run_and_invocation(self):
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp) / "review.json"
            coverage["record_mismatch"](target, {"runId": "7", "runAttempt": "2", "invocation": "initial"}, ["head"])
            self.assertEqual(json.loads(target.read_text(encoding="utf-8")), {
                "version": 3, "runId": "7", "runAttempt": "2", "invocation": "initial",
                "diagnostic": "revision_mismatch", "conditions": ["head"],
            })
            skipped = Path(temp) / "absent.json"
            coverage["record_mismatch"](skipped, {"runId": "7", "runAttempt": "2", "invocation": "unbound"}, ["head"])
            self.assertFalse(skipped.exists())

    def test_the_guard_carries_its_conditions(self):
        mismatch = coverage["RevisionMismatch"](["head", "incremental"])
        self.assertEqual(mismatch.conditions, ("head", "incremental"))
        self.assertIsInstance(mismatch, RuntimeError)


@unittest.skipUnless(find_spec("pr_agent"), "Run with the pinned PR-Agent image")
class NativeBudgetScope(unittest.TestCase):
    GO = "opencode_go/deepseek-v4.1-flash"
    NATIVE = "openai/gpt-6.2-sol"

    def test_go_review_recovers_one_bounded_timeout(self):
        from openai import APITimeoutError

        calls = []

        class Handler:
            async def _get_completion(self, **request):
                calls.append(request["timeout"])
                if len(calls) == 1:
                    raise APITimeoutError(request=None)
                return "ok", "stop", None

            def _resolve_output_token_limit(self, model, openrouter_model):
                return 32000

        with coverage["native_budget_scope"](Handler, True):
            result = asyncio.run(Handler()._get_completion(model=self.GO, timeout=180))
        self.assertEqual(calls, [180, 120])
        self.assertEqual(result, ("ok", "stop", None))

    def test_go_summary_keeps_the_upstream_single_attempt(self):
        from openai import APITimeoutError

        calls = []

        class Handler:
            async def _get_completion(self, **request):
                calls.append(request["timeout"])
                raise APITimeoutError(request=None)

            def _resolve_output_token_limit(self, model, openrouter_model):
                return 6000

        with coverage["native_budget_scope"](Handler, False):
            with self.assertRaises(APITimeoutError):
                asyncio.run(Handler()._get_completion(model=self.GO, timeout=180))
        self.assertEqual(calls, [180])

    def test_native_review_gets_medium_effort_and_a_bounded_output_cap(self):
        seen = []

        class Handler:
            async def _get_completion(self, **request):
                seen.append(request)
                return "ok", "stop", None

            def _resolve_output_token_limit(self, model, openrouter_model):
                return 32000

        with coverage["native_budget_scope"](Handler, True):
            self.assertEqual(Handler()._resolve_output_token_limit(self.NATIVE, None), 12000)
            asyncio.run(Handler()._get_completion(model=self.NATIVE, timeout=180, reasoning_effort="low"))
        self.assertEqual(seen[0]["reasoning_effort"], "medium")

    def test_native_summary_keeps_low_effort_and_the_configured_cap(self):
        seen = []

        class Handler:
            async def _get_completion(self, **request):
                seen.append(request)
                return "ok", "stop", None

            def _resolve_output_token_limit(self, model, openrouter_model):
                return 6000

        with coverage["native_budget_scope"](Handler, False):
            self.assertEqual(Handler()._resolve_output_token_limit(self.NATIVE, None), 6000)
            asyncio.run(Handler()._get_completion(model=self.NATIVE, timeout=180, reasoning_effort="low"))
        self.assertEqual(seen[0]["reasoning_effort"], "low")


class ActionOutputCapture(unittest.TestCase):
    def test_one_record_is_required(self):
        parse = coverage["parse_action_output"]
        self.assertEqual(parse('review={"merge_recommendation":"no_concerns_found"}\n'),
                         {"merge_recommendation": "no_concerns_found"})
        for segment in ('review={}\nreview={}\n', '', 'other={}\n', 'review=\n'):
            with self.subTest(segment=segment), self.assertRaises(ValueError):
                parse(segment)

    def test_non_finite_or_non_object_records_are_rejected(self):
        parse = coverage["parse_action_output"]
        for segment in ('review={"a":NaN}\n', 'review={"a":Infinity}\n', 'review=[]\n', 'review=null\n'):
            with self.subTest(segment=segment), self.assertRaises(ValueError):
                parse(segment)

    def test_canonical_json_distinguishes_integers_from_floats(self):
        canonical = coverage["canonical_json"]
        self.assertNotEqual(canonical({"thread_id": 11}), canonical({"thread_id": 11.0}))
        self.assertEqual(canonical({"b": 1, "a": 2}), canonical({"a": 2, "b": 1}))


@unittest.skipUnless(find_spec("pr_agent"), "Run with the pinned PR-Agent image")
class PinnedPublisherRouting(unittest.TestCase):
    def test_review_recovers_one_timed_out_chunk_and_leaves_summary_and_native_fallback_bounded(self):
        from httpx import Request, Response
        from litellm import ModelResponse
        from openai import APITimeoutError, RateLimitError
        from pr_agent.algo.ai_handlers.litellm_ai_handler import LiteLLMAIHandler
        from pr_agent.algo.pr_processing import retry_with_fallback_models
        from pr_agent.config_loader import get_settings
        from pr_agent.servers import github_action_runner

        go = "opencode_go/deepseek-v4.1-flash"
        native = "openai/gpt-6.2-sol"
        cases = (
            ("transient review timeout", True, None, [(go, 180), (go, 120)]),
            ("persistent review timeout", True, "timeout", [(go, 180), (go, 120), (native, 180)]),
            ("recovery hits quota", True, "quota", [(go, 180), (go, 120), (native, 180)]),
            ("recovery never completes", True, "stall", [(go, 0.01), (go, 0.01), (native, 0.01)]),
            ("summary timeout", False, None, [(go, 180), (native, 180)]),
        )
        with tempfile.TemporaryDirectory() as temp:
            for name, review, retry_failure, expected in cases:
                with self.subTest(name=name):
                    requests = []
                    initial_timeout = expected[0][1]
                    settings = {"model": go, "fallback_models": [native], "ai_timeout": initial_timeout,
                                "num_retries": 1, "retry_same_model_on_timeout": False}
                    env = {"OPENAI_API_KEY": "test-native-key", "OPENCODE_GO_API_KEY": "test-go-key",
                           "OPENCODE_GO_API_BASE": "https://go.example/v1", "PR_AGENT_REVIEW_CONTEXT_PATH": "",
                           "PR_AGENT_COVERAGE_PATH": str(Path(temp) / "coverage.json") if review else "",
                           "PR_AGENT_COVERAGE_INVOCATION": "initial", "GITHUB_RUN_ID": "7", "GITHUB_RUN_ATTEMPT": "1"}

                    async def complete(_handler, **request):
                        model = request["model"]
                        chunk = request["messages"][-1]["content"]
                        requests.append((chunk, model, request["timeout"]))
                        http_request = Request("POST", "https://provider.example/v1/chat/completions")
                        slow_go = model == go and chunk == "slow"
                        first_slow_go = sum(item[:2] == ("slow", go) for item in requests) == 1
                        if slow_go and (first_slow_go or retry_failure == "timeout"):
                            raise APITimeoutError(http_request)
                        if slow_go and retry_failure == "stall":
                            await asyncio.Event().wait()
                        if (model == native and review and retry_failure is None) or (slow_go and retry_failure == "quota"):
                            reply = Response(429, request=http_request)
                            raise RateLimitError("test quota exhaustion", response=reply, body=None)
                        return ModelResponse(model=model, choices=[{
                            "message": {"role": "assistant", "content": chunk}, "finish_reason": "stop",
                        }])

                    def run():
                        handler = LiteLLMAIHandler()
                        results = {}

                        async def predict(model):
                            async def request_chunk(chunk):
                                response, finish = await handler.chat_completion(
                                    model=model, temperature=0, system="system", user=chunk)
                                self.assertEqual(finish, "stop")
                                results[chunk] = response

                            replies = await asyncio.gather(
                                *(request_chunk(chunk) for chunk in ("fast", "slow") if chunk not in results),
                                return_exceptions=True)
                            for reply in replies:
                                if isinstance(reply, Exception):
                                    raise reply

                        asyncio.run(asyncio.wait_for(retry_with_fallback_models(predict), timeout=5))
                        self.assertEqual(results, {"fast": "fast", "slow": "slow"})

                    with patch.dict(os.environ, env), patch.dict(get_settings().config, settings), \
                            patch.object(github_action_runner, "main", run), \
                            patch.object(LiteLLMAIHandler, "_acompletion", complete):
                        original_completion = LiteLLMAIHandler._get_completion
                        coverage["main"]()
                        self.assertIs(LiteLLMAIHandler._get_completion, original_completion)

                    self.assertEqual([(model, timeout) for chunk, model, timeout in requests if chunk == "fast"],
                                     [(go, initial_timeout)])
                    self.assertEqual([(model, timeout) for chunk, model, timeout in requests if chunk == "slow"],
                                     expected)

    def test_recovered_single_chunk_binds_transport_and_withholds_without_publication(self):
        from httpx import Request
        from openai import APITimeoutError
        from pr_agent.algo.ai_handlers import litellm_ai_handler
        from pr_agent.servers import github_action_runner
        from pr_agent.commands import pr_reviewer

        model = "opencode_go/deepseek-v4.1-flash"

        class PinnedReviewer(StubReviewer):
            def _prepare_pr_review(self):
                self._validate_review_schema({})
                review = {"merge_recommendation": "no_concerns_found"}
                self._pending_sink_output = ("review", review, "")
                pr_reviewer.github_action_output({"review": review})
                return "published ordinary review"

        async def complete(_handler, **request):
            requests.append(request["timeout"])
            if time_out_first and len(requests) == 1:
                raise APITimeoutError(Request("POST", "https://go.example/v1/chat/completions"))
            return "valid review", "stop", None

        async def review():
            reviewer = PinnedReviewer("stop", RENDERED)
            reviewer.schema_valid = True
            reviewer.prediction = await reviewer._get_prediction(model)
            self.assertEqual(reviewer.prediction, "valid review")
            self.assertEqual(reviewer._prepare_pr_review(), "published ordinary review")

        for time_out_first, reasons in ((False, ["publish_missing"]), (True, ["calls=2"])):
            with self.subTest(time_out_first=time_out_first), tempfile.TemporaryDirectory() as temp:
                requests = []
                path = Path(temp) / "review.json"
                env = {"OPENCODE_GO_API_KEY": "test-go-key", "OPENCODE_GO_API_BASE": "https://go.example/v1",
                       "PR_AGENT_COVERAGE_PATH": str(path), "PR_AGENT_REVIEW_CONTEXT_PATH": "",
                       "PR_AGENT_COVERAGE_INVOCATION": "initial", "GITHUB_RUN_ID": "7", "GITHUB_RUN_ATTEMPT": "1",
                       "GITHUB_OUTPUT": str(Path(temp) / "action-output")}
                with patch.dict(os.environ, env), \
                        patch.object(github_action_runner, "main", lambda: asyncio.run(review())), \
                        patch.object(pr_reviewer, "PRReviewer", PinnedReviewer), \
                        patch.object(pr_reviewer, "github_action_output", github_action_output), \
                        patch.object(litellm_ai_handler, "LiteLLMAIHandler", StubHandler), \
                        patch.object(StubHandler, "_resolve_output_token_limit", create=True), \
                        patch.object(StubHandler, "_get_completion", complete):
                    coverage["main"]()
                self.assertEqual(requests, [180, 120] if time_out_first else [180])
                self.assertFalse(path.exists())
                self.assertEqual(json.loads(path.with_suffix(".withheld.json").read_text())["reasons"], reasons)

    def test_publisher_workflow_has_no_duplicate_environment_keys(self):
        import yaml

        def child(mapping, name):
            return next(value for key, value in mapping.value if key.value == name)

        path = Path(__file__).resolve().parents[1] / ".github/workflows/pr-agent.yml"
        workflow = yaml.compose(path.read_text())
        review_env = child(child(child(workflow, "jobs"), "review"), "env")
        names = [key.value for key, _ in review_env.value]
        self.assertEqual(len(names), len(set(names)), names)

    def test_summary_entrypoint_uses_native_prefixes_on_in_run_fallback(self):
        from httpx import Request, Response
        from litellm import ModelResponse
        from openai import RateLimitError
        from pr_agent.algo.ai_handlers.litellm_ai_handler import LiteLLMAIHandler
        from pr_agent.algo.pr_processing import retry_with_fallback_models
        from pr_agent.config_loader import get_settings
        from pr_agent.servers import github_action_runner

        go = "opencode_go/deepseek-v4.1-flash"
        native = "openai/gpt-6.2-sol"
        env = {"OPENAI_API_KEY": "test-native-key", "OPENCODE_GO_API_KEY": "test-go-key",
               "OPENCODE_GO_API_BASE": "https://go.example/v1", "PR_AGENT_COVERAGE_PATH": "",
               "PR_AGENT_REVIEW_CONTEXT_PATH": ""}

        for primary, fallback in ((go, native), (native, go)):
            with self.subTest(primary=primary):
                requests = []
                reserves = {}

                async def complete(_handler, **request):
                    requests.append(request)
                    if request["model"] == primary:
                        reply = Response(429, request=Request("POST", "https://provider.example/v1/chat/completions"))
                        raise RateLimitError("test quota exhaustion", response=reply, body=None)
                    return "test response", "stop", ModelResponse(model=fallback)

                def run():
                    handler = LiteLLMAIHandler()
                    reserves.update((model, handler.get_output_token_reserve(model, 1000)) for model in (go, native))

                    async def predict(model):
                        return await handler.chat_completion(model=model, temperature=0, system="system", user="user")

                    asyncio.run(retry_with_fallback_models(predict))

                with patch.dict(os.environ, env), patch.object(github_action_runner, "main", run), \
                        patch.dict(get_settings().config, {"model": primary, "fallback_models": [fallback],
                                                           "num_retries": 1, "max_output_tokens": 32000}), \
                        patch.object(LiteLLMAIHandler, "_get_completion", complete):
                    coverage["main"]()
                    self.assertIs(LiteLLMAIHandler._get_completion, complete)
                self.assertEqual([request["model"] for request in requests], [primary, primary, fallback])
                # A summary keeps the configured budget on both native prefixes.
                self.assertEqual(reserves, {go: 32000, native: 32000})

    def test_single_openai_preflight_passes_with_opencode_go_repo_default(self):
        from pr_agent.config_loader import get_settings
        from pr_agent.doctor import missing_provider_key_env_vars

        settings = get_settings()
        original_model = settings.config.model
        original_fallbacks = list(settings.config.get("fallback_models") or [])
        self.addCleanup(settings.set, "CONFIG.MODEL", original_model)
        self.addCleanup(settings.set, "CONFIG.FALLBACK_MODELS", original_fallbacks)
        settings.set("CONFIG.MODEL", "openai/gpt-6.2-sol")
        settings.set("CONFIG.FALLBACK_MODELS", [])
        env = {"OPENAI_API_KEY": "test-native-key", "OPENCODE_GO_API_KEY": "", "OPENCODE_GO_API_BASE": ""}
        with patch.dict(os.environ, env):
            self.assertIsNone(missing_provider_key_env_vars())

    def test_go_review_recovers_builtin_timeout_once(self):
        from pr_agent.algo.ai_handlers.litellm_ai_handler import LiteLLMAIHandler

        calls = []

        async def complete(_handler, **request):
            calls.append((request["model"], request.get("timeout")))
            if len(calls) == 1:
                raise TimeoutError("timed out")
            return "ok", "stop", None

        with patch.object(LiteLLMAIHandler, "_get_completion", complete), \
                coverage["native_budget_scope"](LiteLLMAIHandler, review=True):
            handler = LiteLLMAIHandler()
            result = asyncio.run(handler._get_completion(model="opencode_go/deepseek-v4.1-flash", timeout=180))
        self.assertEqual(result[0], "ok")
        self.assertEqual(calls, [
            ("opencode_go/deepseek-v4.1-flash", 180),
            ("opencode_go/deepseek-v4.1-flash", 120),
        ])

if __name__ == "__main__":
    unittest.main()
