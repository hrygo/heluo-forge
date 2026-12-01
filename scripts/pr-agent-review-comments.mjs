import { createHash } from 'node:crypto';
import { isSha, validId } from './pr-agent-github.mjs';

const markerPattern = /(?:^|\n)(<!-- heluo-forge-pr-agent-comment:v1 [a-f0-9]{64} -->)$/u;

export function getReviewCommentMarker(body) {
  return typeof body === 'string' ? markerPattern.exec(body.trimEnd())?.[1] : undefined;
}

export function getReviewCommentBase(body) {
  if (!getReviewCommentMarker(body)) return;
  return /^<!-- heluo-forge-pr-agent-comment-base:v1 ([a-f0-9]{40}) -->$/u.exec(body.trimEnd().split('\n\n').at(-2))?.[1];
}

export function getReviewCommentKey({ body, side }) {
  const marker = getReviewCommentMarker(body);
  if (!marker || side === 'RIGHT') return marker;
  // Published LEFT comments already carry the target commit in their body.
  const base = getReviewCommentBase(body);
  return base ? `${marker} ${base}` : marker;
}

export function reviewPriority(issue) {
  const heading = typeof issue?.issue_header === 'string' ? issue.issue_header.trim() : '';
  const match = /^\[(P[0-3])\][ \t]+([^\r\n]+)$/u.exec(heading);
  if (match && !/\[P[0-9]+\]/iu.test(match[2])) return match[1];
}

export function parseReviewPatch(patch) {
  const hunks = [];
  if (typeof patch !== 'string') return { hunks, complete: false };
  let complete = true;
  let leftNoNewline;
  let rightNoNewline;
  for (const hunk of patch.split(/(?<=\n)(?=@@ )/u)) {
    const [header, ...rows] = hunk.split('\n');
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?\r?$/u.exec(header);
    if (!match) {
      complete = false;
      continue;
    }
    const [, oldStart, oldCount = '1', newStart, newCount = '1'] = match;
    const left = { start: Number(oldStart), end: Number(oldStart) + Number(oldCount), lines: [] };
    const right = { start: Number(newStart), end: Number(newStart) + Number(newCount), lines: [] };
    const sides = [left, right];
    if (sides.some(({ start, end }) => !Number.isSafeInteger(end) || (start === 0 && end > start))) {
      complete = false;
      continue;
    }

    if (rows.at(-1) === '') rows.pop();
    let oldLine = left.start;
    let newLine = right.start;
    let valid = true;
    let previousSide;
    for (const row of rows) {
      switch (row[0]) {
        case ' ':
          valid = leftNoNewline === undefined && rightNoNewline === undefined;
          oldLine++;
          newLine++;
          previousSide = 'both';
          break;
        case '-':
          valid = leftNoNewline === undefined;
          left.lines.push({ number: oldLine++, text: row.slice(1) });
          previousSide = 'left';
          break;
        case '+':
          valid = rightNoNewline === undefined;
          right.lines.push({ number: newLine++, text: row.slice(1) });
          previousSide = 'right';
          break;
        case '\\':
          valid = Boolean(previousSide) && (row === '\\ No newline at end of file' || row === '\\ No newline at end of file\r');
          if (valid && previousSide !== 'right') leftNoNewline = oldLine - 1;
          if (valid && previousSide !== 'left') rightNoNewline = newLine - 1;
          previousSide = undefined;
          break;
        default:
          valid = false;
      }
      if (!valid || oldLine > left.end || newLine > right.end) break;
    }
    // The GitHub patch can be truncated. Require a complete hunk before using its coordinates.
    if (valid && oldLine === left.end && newLine === right.end) hunks.push({ LEFT: left, RIGHT: right });
    else complete = false;
  }
  return { hunks, complete, leftNoNewline, rightNoNewline };
}

function indexChangedPaths(files) {
  const paths = new Map();
  function add(path, file, onlySide) {
    if (!paths.has(path)) paths.set(path, []);
    paths.get(path).push({ file, onlySide });
  }
  for (const file of files) {
    if (typeof file?.filename !== 'string' || !file.filename) continue;
    let onlySide;
    if (file.status === 'added') onlySide = 'RIGHT';
    if (file.status === 'removed') onlySide = 'LEFT';
    add(file.filename, file, onlySide);
    if (file.status === 'renamed' && typeof file.previous_filename === 'string' &&
        file.previous_filename && file.previous_filename !== file.filename) {
      add(file.previous_filename, file, 'LEFT');
    }
  }
  return paths;
}

function indexRightRows(hunks) {
  return new Map(hunks.flatMap(({ RIGHT }) => RIGHT.lines.map(({ number, text }) => [number, text])));
}

function reviewCommentMarker({ head, path, side, line, heading, content }) {
  const hash = createHash('sha256').update(JSON.stringify([head, path, side, line, heading, content])).digest('hex');
  return `<!-- heluo-forge-pr-agent-comment:v1 ${hash} -->`;
}

function parseFinding(issue) {
  if (typeof issue?.issue_header !== 'string' || typeof issue.issue_content !== 'string' ||
      typeof issue.relevant_file !== 'string' || !issue.relevant_file.trim()) return undefined;
  const content = issue.issue_content.trim();
  const heading = /^(?:(\[P[0-3]\])[ \t]+)?(?:\[(LEFT|RIGHT)(?: (\d+)-(\d+))?\][ \t]+)?(.+)$/u.exec(issue.issue_header.trim());
  if (!content || !heading) return undefined;
  const [, priority, side, leftStart, leftEnd, title] = heading;
  if (/^\[(?:P[0-3]|LEFT|RIGHT)(?:\s|\])/iu.test(title)) return undefined;
  // PR-Agent's summary only knows RIGHT. LEFT uses the issue title for coordinates.
  if (leftStart && (side !== 'LEFT' || issue.start_line !== 0 || issue.end_line !== 0)) return undefined;
  const start = leftStart ? Number(leftStart) : issue.start_line;
  const end = leftEnd ? Number(leftEnd) : issue.end_line;
  if (!Number.isSafeInteger(start) || start <= 0 || !Number.isSafeInteger(end) || end < start) return undefined;
  const headingText = priority ? `${priority} ${title}` : title;
  return { heading: headingText, title, priority: priority?.slice(1, -1), content, side, start, end };
}

function normalizeFindingText(value) {
  const prose = (text) => text.normalize('NFC').replace(/\*\*([^*\n]+)\*\*/gu, '$1').replace(/\s+/gu, ' ').trim();
  const parts = [];
  let offset = 0;
  let text = '';
  for (const match of value.matchAll(/(?<!`)(`+)([\s\S]*?)\1(?!`)/gu)) {
    text += value.slice(offset, match.index);
    offset = match.index + match[0].length;
    const literal = match[2];
    if (/^[\p{L}\p{N}_.-]+$/u.test(literal)) {
      text += literal;
    } else {
      parts.push(prose(text), { literal });
      text = '';
    }
  }
  parts.push(prose(text + value.slice(offset)));
  return parts;
}

function findingFingerprint(title, content) {
  return createHash('sha256').update(JSON.stringify([normalizeFindingText(title), normalizeFindingText(content)])).digest('hex');
}

export function readFindingFingerprint(body, { head, path, side, line, originalBase }) {
  if (!isSha(head) || !validId(line) || !side) return;
  const parts = body.trimEnd().split('\n\n');
  const heading = /^\*\*(\[P[0-3]\] (.+))\*\*$/u.exec(parts[0]);
  const content = parts.slice(1, originalBase ? -2 : -1).join('\n\n');
  if (heading && content && getReviewCommentMarker(body) === reviewCommentMarker({
    head, path, side, line, heading: heading[1], content,
  })) return findingFingerprint(heading[2], content);
}

function previousUnchangedLine(hunks, line) {
  let offset = 0;
  for (const { LEFT: previous, RIGHT: current } of hunks) {
    const first = current.start + Number(current.start === current.end);
    if (line < first) break;
    if (line >= current.end) {
      offset = previous.end + Number(previous.start === previous.end) - current.end - Number(current.start === current.end);
      continue;
    }
    if (current.lines.some(({ number }) => number === line)) return;
    let translated = previous.start + line - current.start - current.lines.filter(({ number }) => number < line).length;
    for (const { number } of previous.lines) {
      if (number > translated) break;
      translated++;
    }
    return translated;
  }
  return line + offset;
}

function hasContinuousAnchor(thread, deltaPatch, previousHead) {
  if (!isSha(previousHead) || deltaPatch?.status !== 'modified' || !deltaPatch.complete) return false;
  const oldEnd = thread.originalLine;
  const oldStart = thread.originalStartLine ?? oldEnd;
  if (!validId(oldStart) || oldStart > oldEnd || oldEnd - oldStart !== thread.end - thread.start) return false;
  // GitHub still locates this thread at the current head. Map that anchor back
  // through this delta, including when it was created before the last baseline.
  const previousStart = previousUnchangedLine(deltaPatch.hunks, thread.start);
  const previousEnd = previousUnchangedLine(deltaPatch.hunks, thread.end);
  if (!validId(previousStart) || !validId(previousEnd) || previousEnd - previousStart !== thread.end - thread.start ||
      (thread.originalHead === previousHead && (previousStart !== oldStart || previousEnd !== oldEnd))) return false;
  const inRange = (lines, start, end) => lines.some(({ number }) => start <= number && number <= end);
  return !deltaPatch.hunks.some(({ LEFT, RIGHT }) =>
    inRange(LEFT.lines, previousStart, previousEnd) || inRange(RIGHT.lines, thread.start, thread.end));
}

function isResolvedDuplicate(threads, finding, { path, side, head, base, previousHead, deltaPatch }) {
  const { priority, start, end, title, content } = finding;
  if (!priority) return false;
  return threads.some((thread) => {
    if (!thread.resolved || thread.outdated || !thread.lastReply ||
        !thread.priority || thread.priority > priority || thread.path !== path || thread.side !== side ||
        !thread.marker || !isSha(thread.originalHead) ||
        !validId(thread.originalLine) || !validId(thread.start) || !validId(thread.end) || thread.end < thread.start) return false;

    if (start > thread.end || end < thread.start) return false;
    const unchanged = thread.originalHead === head
      ? side === 'RIGHT' || (isSha(base) && thread.originalBase === base)
      : side === 'RIGHT' && hasContinuousAnchor(thread, deltaPatch, previousHead);
    if (!unchanged) return false;

    return thread.fingerprint === findingFingerprint(title, content) || thread.marker === reviewCommentMarker({
      head: thread.originalHead, path, side, line: thread.originalLine,
      heading: `[${thread.priority}] ${title}`, content,
    });
  });
}

export function planReviewComments({ issues, files, head, base, previousHead, deltaFiles, threads = [] }) {
  const result = { comments: [], duplicates: 0, unanchored: Array.isArray(issues) ? issues.length : 0 };
  if (!Array.isArray(issues) || !Array.isArray(files) || typeof head !== 'string' || !head) return result;
  const paths = indexChangedPaths(files);
  const delta = deltaFiles && new Map(deltaFiles.map(({ filename, patch, status }) => {
    const { hunks, complete } = parseReviewPatch(patch);
    return [filename, { hunks, complete, status, rightRows: indexRightRows(hunks) }];
  }));
  const parsedPatches = new Map();
  const comments = new Map();
  for (const issue of issues) {
    const finding = parseFinding(issue);
    if (!finding) continue;
    const { heading, content, side: requestedSide, start, end } = finding;
    const matches = paths.get(issue.relevant_file) ?? paths.get(issue.relevant_file.trim()) ?? [];
    const candidates = matches.filter(({ onlySide }) => !requestedSide || !onlySide || onlySide === requestedSide);
    if (candidates.length !== 1) continue;
    const [{ file, onlySide }] = candidates;
    const path = file.filename;
    const side = requestedSide ?? onlySide;
    const deltaPatch = delta?.get(path);
    if (!side || (delta && (side !== 'RIGHT' || !deltaPatch))) continue;

    if (!parsedPatches.has(file)) {
      const { hunks } = parseReviewPatch(file.patch);
      parsedPatches.set(file, { hunks, rightRows: deltaPatch && indexRightRows(hunks) });
    }
    const fullPatch = parsedPatches.get(file);
    const hunk = (deltaPatch ?? fullPatch).hunks.find(({ [side]: range }) =>
      start >= range.start && end < range.end);
    const line = hunk?.[side].lines.find(({ number, text }) => number >= start && number <= end &&
      (!deltaPatch || fullPatch.rightRows.get(number) === text))?.number;
    if (line === undefined) continue;
    if (isResolvedDuplicate(threads, finding, { path, side, head, base, previousHead, deltaPatch })) {
      result.duplicates++;
      continue;
    }

    const marker = reviewCommentMarker({ head, path, side, line, heading, content });
    if (comments.has(marker)) {
      result.duplicates++;
      continue;
    }
    const baseMarker = side === 'LEFT' && isSha(base) ? `<!-- heluo-forge-pr-agent-comment-base:v1 ${base} -->\n\n` : '';
    const body = `**${heading}**\n\n${content}\n\n${baseMarker}${marker}`;
    comments.set(marker, { path, line, side, body });
  }
  result.comments = [...comments.values()];
  result.unanchored -= result.comments.length + result.duplicates;
  return result;
}

export function buildReviewComments(options) {
  return planReviewComments(options).comments;
}
