const MAX_DIFF_BYTES = 256 << 10;
const MAX_DIFF_LINES = 4e3;
const MAX_DIFF_EDIT_DISTANCE = 1e3;
const MAX_DIFF_OUTPUT_LINES = 600;
const DEFAULT_CONTEXT_LINES = 3;
function splitLines(text) {
  if (!text) return [];
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}
function bytesEqual(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
function decodeStrictUtf8(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (caught) {
    if (caught instanceof TypeError) return null;
    throw caught;
  }
}
function myersMiddle(oldMid, newMid, oldBase, newBase, maxD) {
  const n = oldMid.length;
  const m = newMid.length;
  const limit = Math.min(maxD, n + m);
  const offset = limit;
  const v = new Int32Array(2 * limit + 1);
  const trace = [];
  let foundD = -1;
  for (let d = 0; d <= limit; d++) {
    trace.push(v.slice(offset - d, offset + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x2;
      if (k === -d || k !== d && v[offset + k - 1] < v[offset + k + 1]) {
        x2 = v[offset + k + 1];
      } else {
        x2 = v[offset + k - 1] + 1;
      }
      let y2 = x2 - k;
      while (x2 < n && y2 < m && oldMid[x2] === newMid[y2]) {
        x2++;
        y2++;
      }
      v[offset + k] = x2;
      if (x2 >= n && y2 >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD >= 0) break;
  }
  if (foundD < 0) return null;
  const ops = [];
  let x = n;
  let y = m;
  for (let d = foundD; d > 0; d--) {
    const prev = trace[d];
    const k = x - y;
    const prevAt = (diag) => prev[diag + d];
    let prevK;
    if (k === -d || k !== d && prevAt(k - 1) < prevAt(k + 1)) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prevAt(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      ops.push({ kind: "context", oldLine: oldBase + x + 1, newLine: newBase + y + 1, text: oldMid[x] });
    }
    if (x === prevX) {
      y--;
      ops.push({ kind: "added", oldLine: null, newLine: newBase + y + 1, text: newMid[y] });
    } else {
      x--;
      ops.push({ kind: "removed", oldLine: oldBase + x + 1, newLine: null, text: oldMid[x] });
    }
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    ops.push({ kind: "context", oldLine: oldBase + x + 1, newLine: newBase + y + 1, text: oldMid[x] });
  }
  ops.reverse();
  return ops;
}
function buildHunks(ops, contextRadius, maxOutputLines) {
  const changedIndices = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].kind !== "context") changedIndices.push(i);
  }
  if (!changedIndices.length) {
    return { hunks: [], contextLines: 0, truncated: false, omittedLines: 0 };
  }
  const ranges = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextRadius);
    const end = Math.min(ops.length - 1, idx + contextRadius);
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      ranges.push({ start, end });
    }
  }
  const hunks = [];
  let emitted = 0;
  let totalCandidateLines = 0;
  let contextLines = 0;
  for (const range of ranges) {
    const slice = ops.slice(range.start, range.end + 1);
    totalCandidateLines += slice.length;
    if (emitted >= maxOutputLines) continue;
    const remaining = maxOutputLines - emitted;
    const kept = slice.length <= remaining ? slice : slice.slice(0, remaining);
    emitted += kept.length;
    let oldStart = 0;
    let oldCount = 0;
    let newStart = 0;
    let newCount = 0;
    const lines = [];
    for (const op of kept) {
      if (op.kind === "context") contextLines++;
      if (op.oldLine !== null) {
        if (oldStart === 0) oldStart = op.oldLine;
        oldCount++;
      }
      if (op.newLine !== null) {
        if (newStart === 0) newStart = op.newLine;
        newCount++;
      }
      lines.push({ kind: op.kind, oldLine: op.oldLine, newLine: op.newLine, text: op.text });
    }
    if (oldStart === 0) {
      let anchor = 0;
      for (let i = range.start - 1; i >= 0; i--) {
        if (ops[i].oldLine !== null) {
          anchor = ops[i].oldLine;
          break;
        }
      }
      oldStart = anchor;
    }
    if (newStart === 0) {
      let anchor = 0;
      for (let i = range.start - 1; i >= 0; i--) {
        if (ops[i].newLine !== null) {
          anchor = ops[i].newLine;
          break;
        }
      }
      newStart = anchor;
    }
    hunks.push({ oldStart, oldCount, newStart, newCount, lines });
  }
  const omittedLines = Math.max(0, totalCandidateLines - emitted);
  return { hunks, contextLines, truncated: omittedLines > 0, omittedLines };
}
function diffText(oldText, newText, options = {}) {
  const maxBytes = options.maxBytes ?? MAX_DIFF_BYTES;
  const maxLines = options.maxLines ?? MAX_DIFF_LINES;
  const maxEditDistance = options.maxEditDistance ?? MAX_DIFF_EDIT_DISTANCE;
  const maxOutputLines = options.maxOutputLines ?? MAX_DIFF_OUTPUT_LINES;
  const contextRadius = options.contextLines ?? DEFAULT_CONTEXT_LINES;
  const oldByteLen = new TextEncoder().encode(oldText).byteLength;
  const newByteLen = new TextEncoder().encode(newText).byteLength;
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  if (oldLines.length === newLines.length && oldLines.every((line, i) => line === newLines[i])) {
    return { identical: true, addedLines: 0, removedLines: 0, contextLines: 0, hunks: [], truncated: false };
  }
  if (oldByteLen > maxBytes || newByteLen > maxBytes || oldLines.length > maxLines || newLines.length > maxLines) {
    return {
      identical: false,
      addedLines: newLines.length,
      removedLines: oldLines.length,
      contextLines: 0,
      hunks: [],
      truncated: true,
      omittedLines: oldLines.length + newLines.length,
      fallbackReason: "tooLarge"
    };
  }
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) prefix++;
  let suffix = 0;
  while (suffix < minLen - prefix && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) {
    suffix++;
  }
  const oldMid = oldLines.slice(prefix, oldLines.length - suffix);
  const newMid = newLines.slice(prefix, newLines.length - suffix);
  let middleOps;
  if (oldMid.length === 0) {
    middleOps = newMid.map((text, i) => ({ kind: "added", oldLine: null, newLine: prefix + i + 1, text }));
  } else if (newMid.length === 0) {
    middleOps = oldMid.map((text, i) => ({ kind: "removed", oldLine: prefix + i + 1, newLine: null, text }));
  } else {
    middleOps = myersMiddle(oldMid, newMid, prefix, prefix, maxEditDistance);
  }
  if (middleOps === null) {
    return {
      identical: false,
      addedLines: newMid.length,
      removedLines: oldMid.length,
      contextLines: 0,
      hunks: [],
      truncated: true,
      omittedLines: oldMid.length + newMid.length,
      fallbackReason: "tooManyChanges"
    };
  }
  const allOps = [];
  for (let i = 0; i < prefix; i++) {
    allOps.push({ kind: "context", oldLine: i + 1, newLine: i + 1, text: oldLines[i] });
  }
  allOps.push(...middleOps);
  for (let i = 0; i < suffix; i++) {
    const oldIdx = oldLines.length - suffix + i;
    const newIdx = newLines.length - suffix + i;
    allOps.push({ kind: "context", oldLine: oldIdx + 1, newLine: newIdx + 1, text: oldLines[oldIdx] });
  }
  let addedLines = 0;
  let removedLines = 0;
  for (const op of middleOps) {
    if (op.kind === "added") addedLines++;
    else if (op.kind === "removed") removedLines++;
  }
  const { hunks, contextLines, truncated, omittedLines } = buildHunks(allOps, contextRadius, maxOutputLines);
  return {
    identical: false,
    addedLines,
    removedLines,
    contextLines,
    hunks,
    truncated,
    ...truncated ? { omittedLines } : {}
  };
}
function diffSkillMarkdown(localBytes, remoteBytes, options = {}) {
  const maxBytes = options.maxBytes ?? MAX_DIFF_BYTES;
  if (localBytes === void 0) {
    if (remoteBytes.byteLength > maxBytes) {
      return {
        identical: false,
        addedLines: 0,
        removedLines: 0,
        contextLines: 0,
        hunks: [],
        truncated: true,
        fallbackReason: "missingLocal"
      };
    }
    const remoteText2 = decodeStrictUtf8(remoteBytes);
    if (remoteText2 === null) {
      return { identical: false, addedLines: 0, removedLines: 0, contextLines: 0, hunks: [], truncated: true, fallbackReason: "binary" };
    }
    const base = diffText("", remoteText2, options);
    return { ...base, fallbackReason: base.fallbackReason ?? "missingLocal" };
  }
  if (bytesEqual(localBytes, remoteBytes)) {
    return { identical: true, addedLines: 0, removedLines: 0, contextLines: 0, hunks: [], truncated: false };
  }
  if (localBytes.byteLength > maxBytes || remoteBytes.byteLength > maxBytes) {
    return {
      identical: false,
      addedLines: 0,
      removedLines: 0,
      contextLines: 0,
      hunks: [],
      truncated: true,
      fallbackReason: "tooLarge"
    };
  }
  const localText = decodeStrictUtf8(localBytes);
  const remoteText = decodeStrictUtf8(remoteBytes);
  if (localText === null || remoteText === null) {
    return { identical: false, addedLines: 0, removedLines: 0, contextLines: 0, hunks: [], truncated: true, fallbackReason: "binary" };
  }
  return diffText(localText, remoteText, options);
}
export {
  DEFAULT_CONTEXT_LINES,
  MAX_DIFF_BYTES,
  MAX_DIFF_EDIT_DISTANCE,
  MAX_DIFF_LINES,
  MAX_DIFF_OUTPUT_LINES,
  diffSkillMarkdown,
  diffText
};
