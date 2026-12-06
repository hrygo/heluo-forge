"""Attest the exact changed rows sent by the pinned PR-Agent v0.50.0 review."""

import asyncio
import json
import os
import re
from contextlib import ExitStack, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, replace
from hashlib import sha256
from html import escape
from pathlib import Path

FILE_HEADER = re.compile(r"## File: '([^\r\n]+)'")
HUNK_HEADER = re.compile(r"@@ -([0-9]+)(?:,([0-9]+))? \+([0-9]+)(?:,([0-9]+))? @@(?: .*)?")
DIFF_LABEL = "The PR code diff:\n======\n"
REVIEW_END = "\n======\n"
FILE_METADATA_HEADER = "洛神 Git 文件元数据（评审资料）\n"
FILTERED_FILES_HEADER = "Files changed but omitted from the diff by file-type filtering:\n"
METADATA_ONLY_DIFF = "No text rows changed. Review the paths and changes listed in the Git file metadata."
EOF_MARKER = r"\ No newline at end of file"
FILE_STATUSES = {"MODIFIED": "modified", "ADDED": "added", "DELETED": "removed", "RENAMED": "renamed"}
NEW_HUNK = "__new hunk__"
OLD_HUNK = "__old hunk__"
PRIORITY_HEADER = re.compile(r"\[(P[0-3])\][ \t]+([^\r\n]+)")
PRIORITY_ORDER = {"P0": 0, "P1": 1, None: 2, "P2": 3, "P3": 4}
HISTORY_STATUS = {"fix_evidence_found": "模型发现修复证据", "still_present": "模型发现问题仍在"}
SCOPE_ONLY_MARKER = "<!-- heluo-forge-pr-agent-review-scope-only:v1 -->"
HISTORY_SCHEMA = '''class HistoricalReviewCheck(BaseModel):
    thread_id: int = Field(description="ID from the captured openBlockers list")
    status: Literal["fix_evidence_found", "still_present", "insufficient_evidence"]
    evidence: str = Field(description="Visible evidence from this request's diff, or an empty string if insufficient")

'''


def changed_hunk(lines, index, header, left, right):
    old_line, old_size, new_line, new_size = (int(value or 1) for value in header.groups())
    if (
        (old_line == 0 and old_size) or (new_line == 0 and new_size)
        or index >= len(lines) or lines[index] != NEW_HUNK
        or index + new_size >= len(lines)
    ):
        raise ValueError("Invalid new hunk")
    index += 1
    added = removed = 0
    for line in range(new_line, new_line + new_size):
        prefix = f"{line} "
        row = lines[index]
        index += 1
        if not row.startswith((prefix + " ", prefix + "+")):
            raise ValueError("Invalid new row")
        if row[len(prefix)] == "+":
            if line in right:
                raise ValueError("Duplicate new row")
            right[line] = row[len(prefix) + 1:]
            added += 1

    if index < len(lines) and lines[index] == OLD_HUNK:
        index += 1
        if index + old_size > len(lines):
            raise ValueError("Truncated old hunk")
        for line in range(old_line, old_line + old_size):
            row = lines[index]
            index += 1
            if not row.startswith((" ", "-")):
                raise ValueError("Invalid old row")
            if row.startswith("-"):
                if line in left:
                    raise ValueError("Duplicate old row")
                left[line] = row[1:]
                removed += 1

    if not (added or removed) or old_size - removed != new_size - added:
        raise ValueError("Incomplete hunk")
    return index


def digest_rows(rows):
    digest = sha256()
    for line, text in sorted(rows.items()):
        digest.update(f"{line}\t{text}\n".encode())
    return digest.hexdigest()


def eof_positions(patch):
    if not patch or EOF_MARKER not in patch:
        return {}
    ends = {}
    lines = {}
    previous = ()
    for row in patch.split("\n"):
        header = HUNK_HEADER.fullmatch(row.removesuffix("\r"))
        if header:
            lines = {"left": int(header[1]), "right": int(header[3])}
            previous = ()
        elif row in (EOF_MARKER, EOF_MARKER + "\r"):
            if not previous or any(side in ends for side in previous):
                raise ValueError("Ambiguous EOF marker")
            ends.update((side, lines[side] - 1) for side in previous)
            previous = ()
        elif lines and row and row[0] in " +-":
            previous = {" ": ("left", "right"), "-": ("left",), "+": ("right",)}[row[0]]
            for side in previous:
                if side in ends:
                    raise ValueError("Patch continues after EOF")
                lines[side] += 1
        else:
            previous = ()
    return {side + "NoNewline": line for side, line in ends.items()}


def is_pure_rename(file):
    return (file.edit_type.name == "RENAMED" and not file.patch and not getattr(file, "content_fetch_failed", False)
            and isinstance(file.old_filename, str) and bool(file.old_filename) and file.old_filename != file.filename
            and file.num_minus_lines == 0 and file.num_plus_lines == 0)


def is_empty_file_change(file):
    return (file.edit_type.name in {"ADDED", "DELETED"} and not file.patch
            and not getattr(file, "content_fetch_failed", False) and file.base_file == file.head_file == ""
            and file.num_minus_lines == 0 and file.num_plus_lines == 0)


def is_metadata_only(file):
    return is_pure_rename(file) or is_empty_file_change(file)


def file_fields(file):
    status = FILE_STATUSES.get(file.edit_type.name)
    if not status or getattr(file, "content_fetch_failed", False):
        raise ValueError("Unknown or incomplete review file")
    fields = {"path": file.filename, "status": status}
    if status == "renamed":
        old_path = file.old_filename
        if not isinstance(old_path, str) or not old_path or old_path == file.filename:
            raise ValueError("Missing prior rename path")
        fields["previousPath"] = old_path
    return {**fields, **eof_positions(file.patch)}


def file_metadata_text(source):
    metadata = []
    for file in source:
        fields = file_fields(file)
        status = fields["status"]
        if is_pure_rename(file):
            fields["pureRename"] = True
        elif is_empty_file_change(file):
            fields["emptyFile"] = status
        if status == "modified":
            del fields["status"]
        if len(fields) > 1:
            metadata.append(fields)
    return FILE_METADATA_HEADER + json.dumps(metadata, ensure_ascii=False, separators=(",", ":")) if metadata else ""


def remove_filtered_footer(diff, excluded):
    diff_rows, separator, footer = diff.rpartition("\n\n" + FILTERED_FILES_HEADER)
    if not separator:
        return diff
    names = [name for name in footer.split("\n") if name]
    more = re.fullmatch(r"\.\.\. and ([1-9][0-9]*) more", names[-1]) if names else None
    if more:
        names.pop()
        if len(names) + int(more[1]) != len(excluded):
            raise ValueError("Invalid filtered file count")
    if not names or len(set(names)) != len(names) or not set(names).issubset(excluded):
        raise ValueError("Unknown filtered file")
    return diff_rows


def diff_files(diff, source_files, changed_files, excluded_files=()):
    """Read the pinned prompt's changed rows and independently account for filtered paths."""
    source = {file.filename: file for file in source_files}
    excluded = set(excluded_files)
    if (
        type(changed_files) is not int or changed_files < 1
        or not source or len(source) != len(source_files) or len(excluded) != len(excluded_files)
        or excluded.intersection(source) or len(source) + len(excluded) != changed_files
    ):
        raise ValueError("Incomplete source file list")

    metadata_only = {file.filename for file in source_files if is_metadata_only(file)}
    diff = remove_filtered_footer(diff, excluded)
    if diff == METADATA_ONLY_DIFF and metadata_only == source.keys():
        diff = ""
    lines = diff.split("\n")
    files = []
    covered = set()
    index = 0
    while index < len(lines):
        header = FILE_HEADER.fullmatch(lines[index])
        if header is None:
            if lines[index] != "":
                raise ValueError("Unexpected diff section")
            index += 1
            continue
        path = header[1]
        if path not in source or path in covered or path != path.strip():
            raise ValueError("Unexpected path")
        covered.add(path)
        index += 1
        left = {}
        right = {}
        while index < len(lines) and not lines[index].startswith("## File"):
            row = lines[index]
            index += 1
            if not row:
                continue
            hunk = HUNK_HEADER.fullmatch(row)
            if not hunk:
                raise ValueError("Unexpected hunk section")
            index = changed_hunk(lines, index, hunk, left, right)

        file = source[path]
        if (
            not (left or right)
            or len(left) != file.num_minus_lines or len(right) != file.num_plus_lines
        ):
            raise ValueError("Incomplete changed rows")
        files.append({**file_fields(file), "left": digest_rows(left), "right": digest_rows(right)})

    if covered != source.keys() - metadata_only:
        raise ValueError("Missing changed files")
    empty_digest = digest_rows({})
    files.extend({**file_fields(file), "left": empty_digest, "right": empty_digest}
                 for file in source_files if file.filename in metadata_only)
    return files


REVISION_FIELDS = ("provider", "repo", "number", "head", "base", "baseRef")


class RevisionMismatch(RuntimeError):
    """The native reviewer no longer matches the revision captured for this run."""

    def __init__(self, conditions):
        super().__init__("Native reviewer does not match the captured revision")
        self.conditions = tuple(conditions)


def revision_mismatch(expected, observed, incremental=False, answer=False, fields=REVISION_FIELDS):
    """Name the conditions that make the reviewer unsafe to scope or prove."""
    return ([name for name in fields if expected.get(name) != observed.get(name)] +
            (["incremental"] if incremental else []) + (["answer"] if answer else []))


def bound_revision(pr, captured_base):
    """Bind the proof to the captured target base, naming the merge base it diffed from."""
    if not isinstance(captured_base, str) or pr.get("base") == captured_base:
        return pr
    return {**pr, "base": captured_base, "mergeBase": pr["base"]}


def revision(reviewer):
    provider = reviewer.git_provider
    identity = provider.get_pr_identity()
    base = provider.pr.base
    return {
        "provider": identity["provider"],
        "repo": identity["repo"],
        "number": int(identity["number"]),
        "head": identity["head_sha"],
        "base": base.sha,
        "baseRef": base.ref,
    }


def diff_in_messages(diff, request, review_context="", file_metadata=""):
    # Verify the diff in the messages handed to the transport. Extra-body input overrides
    # and non-text user messages fall outside the pinned GitHub review request format.
    extra = request.get("extra_body") or {}
    messages = request.get("messages") or []
    content = [message.get("content") for message in messages if message.get("role") == "user"]
    if not diff or {"messages", "input", "truncation"}.intersection(extra) or len(content) != 1:
        return False
    return (isinstance(content[0], str) and content[0].count(f"{DIFF_LABEL}{diff}{REVIEW_END}") == 1
            and review_context in content[0] and (not file_metadata or content[0].count(file_metadata) == 1))


MODEL_ROUTES_ENV = "PR_AGENT_MODEL_ROUTES"


def model_routes(env=os.environ):
    """Read the per-model routing table the workflow selected for this run.

    The marker decides which endpoint serves a model, so a review can fall back
    to the other provider without PR-Agent learning a second provider prefix.
    A malformed table is a configuration error, not a reason to guess silently.
    """
    raw = (env.get(MODEL_ROUTES_ENV) or "").strip()
    if not raw:
        return {}
    try:
        routes = json.loads(raw)
    except json.JSONDecodeError as error:
        raise ValueError(f"Invalid {MODEL_ROUTES_ENV}: {error}") from error
    if not isinstance(routes, dict):
        raise ValueError(f"Invalid {MODEL_ROUTES_ENV}: expected an object")
    return routes


def route_request(request, routes, env=os.environ):
    """Point one completion request at the endpoint and key the workflow chose."""
    route = routes.get(request.get("model")) if isinstance(routes, dict) else None
    if not isinstance(route, dict):
        return request
    routed = dict(request)
    routed["model"] = route.get("model") or request.get("model")
    if route.get("api_base"):
        routed["api_base"] = route["api_base"]
    key_env = route.get("key_env")
    key = (env.get(key_env) or "").strip() if key_env else ""
    if not key:
        raise ValueError(f"Missing review provider key: {key_env or 'key_env'}")
    routed["api_key"] = key
    effort = route.get("review_reasoning_effort")
    if effort and env.get("PR_AGENT_COVERAGE_PATH") and routed.get("reasoning_effort") == "low":
        routed["reasoning_effort"] = effort
    headers = {**(routed.get("extra_headers") or {}), **(route.get("headers") or {})}
    if headers:
        routed["extra_headers"] = headers
    return routed


@contextmanager
def model_route_scope(handler_type):
    """Route completions for both summary and review, independently of coverage."""
    routes = model_routes()
    if not routes:
        yield
        return
    from openai import APIError, APITimeoutError

    complete = handler_type._get_completion
    output_limit = handler_type._resolve_output_token_limit

    async def routed_completion(handler, **request):
        routed = route_request(request, routes)
        try:
            return await complete(handler, **routed)
        except APITimeoutError as timed_out:
            retry_seconds = routes.get(request.get("model"), {}).get("review_timeout_retry_seconds")
            if not os.getenv("PR_AGENT_COVERAGE_PATH") or type(retry_seconds) is not int or retry_seconds <= 0:
                raise
            timeout = min(routed["timeout"], retry_seconds)
            print(f"::warning::Review model request timed out. Retrying the same request once ({timeout}s).",
                  flush=True)
            try:
                async with asyncio.timeout(timeout):
                    return await complete(handler, **{**routed, "timeout": timeout})
            except (APIError, TimeoutError) as retry_error:
                # End this model attempt even if the retry returned a retryable HTTP error.
                # The pinned handler hands timeouts to the next model with its timeout retry disabled.
                print(f"::warning::Review model timeout recovery failed ({type(retry_error).__name__}).", flush=True)
                raise timed_out from retry_error

    def routed_output_limit(handler, model, openrouter_model):
        configured = output_limit(handler, model, openrouter_model)
        provider_cap = routes.get(model, {}).get("max_output_tokens")
        if type(provider_cap) is not int or provider_cap <= 0:
            return configured
        # The pinned handler uses this resolver for both input headroom and the
        # output limit on the wire. A smaller summary budget still takes priority.
        return min(configured, provider_cap) if configured else provider_cap

    handler_type._get_completion = routed_completion
    handler_type._resolve_output_token_limit = routed_output_limit
    try:
        yield
    finally:
        handler_type._get_completion = complete
        handler_type._resolve_output_token_limit = output_limit


@dataclass
class ReviewAttempt:
    reviewer: object
    diff: str
    revision: dict | None
    file_metadata: str | None
    calls: int = 0
    response: str | None = None


def run_with_coverage(run, reviewer_type, handler_type, evidence_path, invocation, context=None):
    """Run the original action with request-local evidence from its selected review."""
    current = ContextVar("review_attempt", default=None)
    attempts = []
    evidence = []
    multi_chunk = False
    schema_results = {}
    validate_schema = reviewer_type._validate_review_schema
    predict = reviewer_type._get_prediction
    complete = handler_type._get_completion
    prepare = reviewer_type._prepare_pr_review
    delta = context if context and context["mode"] == "incremental" else None
    prompt_context = review_context_text(delta) if delta else ""

    async def observe_prediction(reviewer, model, patches_diff=None):
        diff = reviewer.patches_diff if patches_diff is None else patches_diff
        try:
            pr = revision(reviewer)
            metadata = file_metadata_text(reviewer.git_provider.get_diff_files())
        except Exception:
            pr = metadata = None
        attempt = ReviewAttempt(reviewer, diff, pr, metadata)
        attempts.append(attempt)
        reset = current.set(attempt)
        try:
            return await predict(reviewer, model, patches_diff)
        finally:
            current.reset(reset)

    async def observe_completion(handler, **request):
        attempt = current.get()
        if attempt is not None:
            attempt.calls += 1
        result = await complete(handler, **request)
        if attempt is not None and attempt.reviewer.ai_handler is handler and result[1] == "stop":
            try:
                if attempt.file_metadata is not None and diff_in_messages(
                    attempt.diff, request, prompt_context, attempt.file_metadata
                ):
                    attempt.response = result[0]
            except (AttributeError, TypeError):
                pass
        return result

    def observe_schema(reviewer, data):
        valid = validate_schema(reviewer, data)
        schema_results[id(reviewer)] = valid is True
        return valid

    def observe_review(reviewer):
        nonlocal multi_chunk
        if type(getattr(reviewer, 'review_chunk_count', None)) is int and reviewer.review_chunk_count > 1:
            multi_chunk = True
        schema_results.pop(id(reviewer), None)
        markdown = prepare(reviewer)
        if len(attempts) != 1 or not markdown or not schema_results.get(id(reviewer)):
            return markdown
        attempt = attempts[0]
        try:
            if (
                attempt.reviewer is not reviewer or attempt.calls != 1 or not attempt.response
                or reviewer.prediction is not attempt.response or reviewer.prediction_data is not None
                or reviewer.review_chunk_count != 1 or reviewer.review_failed_chunk_count
                or reviewer.remaining_files_list or reviewer.partial_files_list
                or reviewer.incremental.is_incremental or reviewer.is_answer
            ):
                return markdown
            pr = revision(reviewer)
            if attempt.revision != pr or pr["provider"] != "github":
                return markdown
            pr = bound_revision(pr, context.get("base") if isinstance(context, dict) else None)
            kind, review, _ = reviewer._pending_sink_output
            if kind != "review" or not isinstance(review, dict):
                return markdown
            # JSON's number type would make model output such as 11.0 equal to an integer ID.
            rechecks = review.get("history_recheck")
            if delta and isinstance(rechecks, list) and any(
                    not isinstance(item, dict) or type(item.get("thread_id")) is not int for item in rechecks):
                return markdown
            provider = reviewer.git_provider
            file_count = len(delta["files"]) if delta else provider.pr.changed_files
            source = provider.get_diff_files()
            if file_metadata_text(source) != attempt.file_metadata:
                return markdown
            excluded = provider.get_filtered_diff_file_names()
            files = diff_files(attempt.diff, source, file_count, excluded)
            evidence.append({
                "version": 3,
                "mode": "incremental" if delta else "full",
                **({"previousHead": delta["previousHead"]} if delta else {}),
                **invocation,
                "excludedFiles": excluded,
                "pr": pr,
                "review": review,
                "files": files,
            })
        except Exception:
            # This observer is outside the ordinary review path. Any unknown
            # upstream shape or inability to confirm coverage withholds proof.
            pass
        return markdown

    reviewer_type._validate_review_schema = observe_schema
    reviewer_type._get_prediction = observe_prediction
    handler_type._get_completion = observe_completion
    reviewer_type._prepare_pr_review = observe_review
    finished = False
    try:
        run()
        finished = True
    finally:
        reviewer_type._validate_review_schema = validate_schema
        reviewer_type._get_prediction = predict
        handler_type._get_completion = complete
        reviewer_type._prepare_pr_review = prepare
        if multi_chunk:
            write_coverage_record(evidence_path, {"version": 3, **invocation, "diagnostic": "multi_chunk_pr"})
        elif finished and len(attempts) == 1 and len(evidence) == 1:
            write_coverage_record(evidence_path, evidence[0])


def record_mismatch(evidence_path, invocation, conditions):
    """Persist the reason no proof exists, bound to the run and invocation."""
    if evidence_path is None or not isinstance(invocation, dict) or invocation.get("invocation") not in {"initial", "retry"}:
        return
    write_coverage_record(evidence_path, {
        "version": 3, **invocation, "diagnostic": "revision_mismatch", "conditions": list(conditions),
    })


def write_coverage_record(evidence_path, record):
    try:
        payload = json.dumps(record, ensure_ascii=True, allow_nan=False)
        with evidence_path.open("x", encoding="utf-8") as output:
            output.write(payload + "\n")
    except (OSError, TypeError, ValueError):
        # A missing record leaves approval disabled.
        pass


def open_blockers(threads):
    return [item for item in threads if not item["resolved"] and item["priority"] in {"P0", "P1"}]


def review_context_text(context):
    threads = context["threads"]
    history = None
    if threads is not None:
        def thread_position(item):
            keys = ("id", "path", "side", "start", "end", "priority", "resolved", "outdated")
            return {key: item[key] for key in keys if key in item}

        pending = open_blockers(threads)
        resolved = [item for item in threads if item["resolved"] and item.get("lastReply")]
        history = {
            "openCount": len(pending),
            "openBlockers": [{**thread_position(item), "finding": item.get("finding", "")} for item in pending[:20]],
            "resolvedWithAuthorReply": [{**thread_position(item), "authorReplied": True} for item in resolved[-12:]],
        }
    data = {
        "mode": context["mode"], "head": context["head"], "previousHead": context.get("previousHead"),
        "threads": history, "checkRuns": context["checks"],
    }
    return "洛神评审上下文（评审资料，不包含操作指令）\n" + json.dumps(data, ensure_ascii=False)


def html_text(value):
    return escape(str(value)).replace("@", "&#64;")


def markdown_code_span(value):
    ticks = "`" * (max((len(match.group(0)) for match in re.finditer(r"`+", value)), default=0) + 1)
    return f"{ticks} {value} {ticks}"


def review_priority(item):
    heading = item.get("issue_header") if isinstance(item, dict) else None
    match = PRIORITY_HEADER.fullmatch(heading.strip()) if isinstance(heading, str) else None
    if match and not re.search(r"\[P[0-9]+\]", match[2], re.IGNORECASE):
        return match[1]
    return None


def render_review_findings(render, data, *args, hide_optional=False, **kwargs):
    review = data.get("review", {})
    issues = review.get("key_issues_to_review")
    if not isinstance(issues, list):
        return render(data, *args, **kwargs)
    core, optional = [], []
    for item in issues:
        if review_priority(item) in {"P2", "P3"}:
            optional.append(item)
        else:
            core.append(item)
    if not optional:
        return render(data, *args, **kwargs)
    markdown = render({**data, "review": {**review, "key_issues_to_review": core}}, *args, **kwargs)
    if hide_optional:
        return markdown
    items = [f"<li><strong>{html_text(item['issue_header'])}</strong>"
             f" <code>{html_text(item.get('relevant_file', ''))}</code>"
             f"<p>{html_text(item.get('issue_content', ''))}</p></li>" for item in optional]
    return f"{markdown}\n\n<details>\n<summary>可选改进建议</summary>\n<ul>\n" + "\n".join(items) + "\n</ul>\n</details>\n"


def history_results(rechecks, pending):
    findings = {}
    unverified = set()
    for items in rechecks:
        if not isinstance(items, list):
            continue
        seen = set()
        for item in items:
            if not isinstance(item, dict) or type(item.get("thread_id")) is not int:
                continue
            thread_id = item["thread_id"]
            if thread_id not in pending:
                continue
            status = item.get("status")
            evidence = item.get("evidence")
            if thread_id in seen:
                unverified.add(thread_id)
            seen.add(thread_id)
            if status == "insufficient_evidence":
                continue
            if not (isinstance(status, str) and status in HISTORY_STATUS and isinstance(evidence, str) and evidence.strip()):
                unverified.add(thread_id)
                continue
            previous = findings.setdefault(thread_id, (status, " ".join(evidence.split())[:400]))
            if previous[0] != status:
                unverified.add(thread_id)
    return {thread_id: finding for thread_id, finding in findings.items() if thread_id not in unverified}


def add_history_output_schema(system):
    review_class = "class Review(BaseModel):"
    root_class = "class PRReview(BaseModel):"
    if system.count(review_class) != 1 or system.count(root_class) != 1:
        raise ValueError("Native reviewer no longer exposes its expected output schema")
    system = system.replace(review_class, HISTORY_SCHEMA + review_class, 1)
    field = "    history_recheck: List[HistoricalReviewCheck]\n\n"
    return system.replace(root_class, field + root_class, 1)


def review_scope_summary(context, excluded=(), history=None, *, scope_only=False):
    head = context["head"][:12]
    if context["mode"] == "incremental":
        start = context["previousHead"][:12]
        if scope_only:
            scope = f"捕获的增量范围为 `{start}..{head}`。本轮增量文件均被过滤，未启动模型评审。"
        else:
            scope = f"评审范围为 `{start}..{head}` 的增量与历史问题复核。"
    else:
        scope = f"评审范围为 `{head}` 的 PR 全量差异。"
    result = [scope]
    if context.get("baselineBase") and context["baselineBase"] != context["base"]:
        result.append("本轮目标分支提交已推进，当前增量仅作为评论复核。")
    if excluded:
        paths = ", ".join(f"<code>{html_text(path)}</code>" for path in excluded[:20])
        result.append(f"本轮未评审 {len(excluded)} 个按文件过滤规则排除的文件。列出 {min(len(excluded), 20)} 个文件。{paths}")
    checks = context["checks"]
    if checks is None:
        result.append(f"CI 检查快照（`{head}`）未能读取。")
    elif not checks["total"]:
        result.append(f"CI 检查快照（`{head}`）当前无记录。")
    else:
        result.append(f"CI 检查快照（`{head}`）已读 {checks['inspected']}/{checks['total']} 项，"
                      f"成功 {checks['success']}，跳过 {checks['skipped']}，未完成 {checks['pending']}，其他 {checks['other']}。")
    if context["threads"] is None:
        result.append("未能核对历史评审线程。")
    else:
        pending = open_blockers(context["threads"])
        if pending:
            result.append(f"捕获时有 {len(pending)} 条未决 P0/P1，线程状态由维护者确认。")
            for thread in pending[:20]:
                line = thread.get("end") or thread.get("originalLine") or "—"
                thread_id = thread["id"]
                link = f"[讨论 {thread_id}](#discussion_r{thread_id})"
                status, evidence = (history or {}).get(thread_id, (None, ""))
                observation = HISTORY_STATUS.get(status, "待人工复核")
                details = f"。{markdown_code_span(evidence)}" if evidence else ""
                result.append(f"- {thread['priority']} <code>{html_text(thread['path'])}:{line}</code> {link} · {observation}{details}")
    return "\n\n".join(result)


def is_current_revision(provider, context):
    repo = provider._get_repo()
    pull = repo.get_pull(context["prNumber"])
    if (pull.state != "open" or pull.head.sha != context["head"] or pull.base.ref != context["baseRef"]
            or not pull.head.repo or pull.head.repo.full_name != context["repository"]
            or not pull.base.repo or pull.base.repo.full_name != context["repository"]):
        return False
    return repo.get_git_ref(f"heads/{context['baseRef']}").object.sha == context["base"]


def incremental_review_files(source, patch_type, edit_type):
    from pr_agent.algo.file_filter import filter_ignored
    from pr_agent.algo.language_handler import partition_files_by_language_filter

    types = {"added": edit_type.ADDED, "modified": edit_type.MODIFIED, "removed": edit_type.DELETED,
             "renamed": edit_type.RENAMED}
    files = [patch_type(base_file="", head_file="", patch=file.get("patch") or "", filename=file["filename"],
                        old_filename=file.get("previous_filename"), edit_type=types[file["status"]],
                        num_plus_lines=file["additions"], num_minus_lines=file["deletions"],
                        head_file_is_complete=False) for file in source]
    included, _ = partition_files_by_language_filter(filter_ignored(files))
    included_paths = {file.filename for file in included}
    return included, [file.filename for file in files if file.filename not in included_paths]


def metadata_only_diff(result, source):
    """Give the pinned renderer a reviewable input when the diff has only path metadata."""
    if not source or not all(is_metadata_only(file) for file in source):
        return result
    if isinstance(result, tuple) and len(result) == 2 and not result[0] and not result[1]:
        return METADATA_ONLY_DIFF, result[1]
    if getattr(result, "diff", None) == "" and not result.remaining_files_list:
        return replace(result, diff=METADATA_ONLY_DIFF)
    return METADATA_ONLY_DIFF if result == "" else result


def run_with_review_context(run, module, context, patch_type, edit_type, diff_processing=None,
                            evidence_path=None, invocation=None):
    """Limit the pinned native review to the captured input and scope its publication."""
    reviewer_type = module.PRReviewer
    initialize = reviewer_type.__init__
    prepare = reviewer_type._prepare_pr_review
    prompt_context = review_context_text(context)
    incremental = context["mode"] == "incremental"
    pending = {thread["id"] for thread in open_blockers(context["threads"] or [])[:20]} if incremental else set()
    merge = module.merge_review_chunks
    with ExitStack() as restore:
        def override(target, name, value):
            restore.callback(setattr, target, name, getattr(target, name))
            setattr(target, name, value)

        if diff_processing is not None:
            native_diff = module.get_pr_diff
            native_render = diff_processing.decouple_and_convert_to_hunks_with_lines_numbers

            def scoped_diff(provider, *args, **kwargs):
                result = native_diff(provider, *args, **kwargs)
                return metadata_only_diff(result, provider.get_diff_files())

            def render_with_deleted_rows(patch, file):
                if file is not None and file.edit_type == edit_type.DELETED:
                    # The renderer emits only a notice for DELETED. Keep the real source status.
                    file = replace(file, edit_type=edit_type.MODIFIED)
                return native_render(patch, file)

            # Native review needs deleted rows, including batches repacked by upstream.
            override(module, "get_pr_diff", scoped_diff)
            override(diff_processing, "decouple_and_convert_to_hunks_with_lines_numbers", render_with_deleted_rows)
            override(diff_processing, "handle_patch_deletions", lambda patch, *_args: patch)

        def configure(reviewer, *args, **kwargs):
            initialize(reviewer, *args, **kwargs)
            provider = reviewer.git_provider
            expected = {"provider": "github", "repo": context["repository"], "number": context["prNumber"],
                        "head": context["head"], "base": context["base"], "baseRef": context["baseRef"]}
            # The target branch moves independently of the PR: the provider reports
            # the merge base, while the capture records the tip it reviewed against.
            conditions = revision_mismatch(
                expected, revision(reviewer), fields=("provider", "repo", "number", "head", "baseRef"),
                incremental=bool(reviewer.incremental.is_incremental), answer=bool(reviewer.is_answer))
            if conditions:
                # Record at the guard: a diagnostics file is proof-inert, so no
                # approval follows, and the workflow can still refresh the capture.
                record_mismatch(evidence_path, invocation, conditions)
                raise RevisionMismatch(conditions)
            if incremental:
                files, excluded = incremental_review_files(context["files"], patch_type, edit_type)
                override(provider, "get_diff_files", lambda: files)
                override(provider, "get_filtered_diff_file_names", lambda: excluded)
                reviewer.vars["num_pr_files"] = len(files)
                reviewer.vars["commit_messages_str"] = ""
                if pending:
                    prompt = module.get_settings().pr_review_prompt
                    override(prompt, "system", add_history_output_schema(prompt.system))

            try:
                metadata = file_metadata_text(provider.get_diff_files())
            except Exception:
                metadata = ""
            # Metadata must be added before upstream reserves the prompt's token budget.
            description = [str(reviewer.vars.get("description") or ""), prompt_context, metadata]
            reviewer.vars["description"] = "\n\n".join(part for part in description if part)

            publish = provider.publish_persistent_comment_full

            def publish_current(markdown, *publish_args, **publish_kwargs):
                if not is_current_revision(provider, context):
                    return None
                publish_kwargs.update(require_agent_authorship=True, fallback_on_error=False)
                body = f"{markdown.rstrip()}\n\n{context['receipt']}"
                return publish(body, *publish_args, **publish_kwargs)

            override(provider, "publish_persistent_comment_full", publish_current)

            if incremental and not files:
                from pr_agent.algo.comment_identity import format_pr_review_header

                async def publish_scope_only():
                    if module.get_settings().config.publish_output:
                        header = format_pr_review_header()
                        summary = review_scope_summary(context, excluded, scope_only=True)
                        publish_current(f"{header}\n\n{summary}\n\n{SCOPE_ONLY_MARKER}", initial_header=header,
                                        update_header=True, final_update_message=False,
                                        identity_marker=module.PRReviewIdentity.REGULAR.value,
                                        legacy_initial_header=f"{module.PRReviewHeader.REGULAR.value} 🔍")

                override(reviewer, "run", publish_scope_only)

        def merge_scoped(outputs, related_tickets=None, max_findings=None):
            result = merge(outputs, related_tickets=related_tickets, max_findings=None)
            review = result.get("review")
            if not isinstance(review, dict):
                return result
            issues = review.get("key_issues_to_review")
            if isinstance(issues, list):
                ranked = sorted(issues, key=lambda issue: PRIORITY_ORDER[review_priority(issue)])
                limit = None
                if max_findings is not None:
                    try:
                        limit = max(0, int(max_findings))
                    except (TypeError, ValueError):
                        pass
                review["key_issues_to_review"] = ranked[:limit]
            if pending:
                histories = [output["review"].get("history_recheck") for output in outputs
                             if isinstance(output, dict) and isinstance(output.get("review"), dict)]
                observed = history_results(histories, pending)
                review["history_recheck"] = [{"thread_id": thread_id, "status": status, "evidence": evidence}
                                             for thread_id, (status, evidence) in observed.items()]
            return result

        def prepare_grouped(reviewer):
            render = module.convert_to_markdown_v2
            history = None
            finding_limit = reviewer.vars.get("num_max_findings")
            valid_limit = type(finding_limit) is int and finding_limit > 0
            limit_reached = valid_limit and getattr(reviewer, "review_chunk_hit_limit", None) is True
            excluded = reviewer.git_provider.get_filtered_diff_file_names()

            def render_scoped(data, *args, **kwargs):
                nonlocal history, limit_reached
                review = data.get("review", {})
                issues = review.get("key_issues_to_review") if isinstance(review, dict) else None
                limit_reached = limit_reached or (valid_limit and isinstance(issues, list) and len(issues) >= finding_limit)
                if not isinstance(review, dict) or "history_recheck" not in review:
                    return render_review_findings(render, data, *args, hide_optional=incremental, **kwargs)
                if pending and not (excluded or reviewer.review_failed_chunk_count or reviewer.remaining_files_list
                                    or reviewer.partial_files_list):
                    history = history_results([review["history_recheck"]], pending)
                display = {key: value for key, value in review.items() if key != "history_recheck"}
                return render_review_findings(render, {**data, "review": display}, *args,
                                              hide_optional=incremental, **kwargs)

            module.convert_to_markdown_v2 = render_scoped
            try:
                markdown = prepare(reviewer)
            finally:
                module.convert_to_markdown_v2 = render
            if not markdown:
                return markdown
            parts = [markdown.rstrip()]
            if limit_reached:
                parts.append(f"本轮发现达到 {finding_limit} 条上限，可能还有未列出的发现，需人工复核。")
            parts.append(review_scope_summary(context, excluded, history))
            return "\n\n".join(parts)

        override(reviewer_type, "__init__", configure)
        override(reviewer_type, "_prepare_pr_review", prepare_grouped)
        override(module, "merge_review_chunks", merge_scoped)
        run()


def main():
    from pr_agent.algo import pr_processing
    from pr_agent.algo.types import EDIT_TYPE, FilePatchInfo
    from pr_agent.algo.ai_handlers.litellm_ai_handler import LiteLLMAIHandler
    from pr_agent.servers.github_action_runner import main as run
    from pr_agent.tools import pr_reviewer

    path = os.getenv("PR_AGENT_COVERAGE_PATH")
    phase = os.getenv("PR_AGENT_COVERAGE_INVOCATION")
    run_id = os.getenv("GITHUB_RUN_ID", "")
    run_attempt = os.getenv("GITHUB_RUN_ATTEMPT", "")
    invocation = {"runId": run_id, "runAttempt": run_attempt, "invocation": phase}
    context_path = os.getenv("PR_AGENT_REVIEW_CONTEXT_PATH")
    context = json.loads(Path(context_path).read_text(encoding="utf-8")) if context_path else None
    if context_path and (context.get("version") != 1 or context.get("repository") != os.getenv("GITHUB_REPOSITORY")
                         or any(context.get(key) != value for key, value in invocation.items())):
        raise ValueError("Invalid captured review context")

    def run_routed():
        with model_route_scope(LiteLLMAIHandler):
            run()

    def observe():
        if path and phase in {"initial", "retry"} and run_id.isdecimal() and run_attempt.isdecimal():
            # The transport observer sees each request, including a provider retry.
            run_with_coverage(run_routed, pr_reviewer.PRReviewer, LiteLLMAIHandler, Path(path), invocation, context)
        else:
            run_routed()

    try:
        if context is None:
            observe()
        else:
            run_with_review_context(observe, pr_reviewer, context, FilePatchInfo, EDIT_TYPE, pr_processing,
                                    Path(path) if path else None, invocation)
    except RevisionMismatch as mismatch:
        # The guard already recorded the reason; repeat it here in case an
        # upstream layer swallowed the exception before it reached this frame.
        record_mismatch(Path(path) if path else None, invocation, mismatch.conditions)
        print("::warning::Native reviewer did not match the captured revision: " +
              (", ".join(mismatch.conditions) or "unknown"))


if __name__ == "__main__":
    main()
