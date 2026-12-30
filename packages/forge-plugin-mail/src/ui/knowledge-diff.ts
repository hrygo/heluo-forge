export type KnowledgeChangeAction = 'create' | 'update' | 'confirm' | 'archive' | 'restore' | 'backfill';

export const KNOWLEDGE_ACTION_LABEL: Record<KnowledgeChangeAction, string> = {
  create: '新建',
  update: '编辑',
  confirm: '确认',
  archive: '归档',
  restore: '恢复',
  backfill: '初始基线',
};

export interface KnowledgeDiffLine {
  kind: 'same' | 'add' | 'del';
  text: string;
}

const MAX_LCS_CELLS = 40_000;

export function diffTextLines(olderText: string, newerText: string): KnowledgeDiffLine[] {
  const oldLines = olderText.length === 0 ? [] : olderText.split(/\r?\n/u);
  const newLines = newerText.length === 0 ? [] : newerText.split(/\r?\n/u);
  if (oldLines.length === 0 && newLines.length === 0) return [];
  if (oldLines.length === 0) return newLines.map((text) => ({ kind: 'add', text }));
  if (newLines.length === 0) return oldLines.map((text) => ({ kind: 'del', text }));

  // Fast trim of common prefix and suffix before falling back to LCS or linear diff.
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix
    && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const out: KnowledgeDiffLine[] = [];
  for (let i = 0; i < prefix; i += 1) {
    out.push({ kind: 'same', text: oldLines[i] });
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix);
  const midNew = newLines.slice(prefix, newLines.length - suffix);

  if (midOld.length * midNew.length <= MAX_LCS_CELLS) {
    const m = midOld.length;
    const n = midNew.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i][j] = midOld[i] === midNew[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        out.push({ kind: 'same', text: midOld[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ kind: 'del', text: midOld[i] });
        i += 1;
      } else {
        out.push({ kind: 'add', text: midNew[j] });
        j += 1;
      }
    }
    while (i < m) {
      out.push({ kind: 'del', text: midOld[i] });
      i += 1;
    }
    while (j < n) {
      out.push({ kind: 'add', text: midNew[j] });
      j += 1;
    }
  } else {
    for (const text of midOld) out.push({ kind: 'del', text });
    for (const text of midNew) out.push({ kind: 'add', text });
  }

  for (let i = oldLines.length - suffix; i < oldLines.length; i += 1) {
    out.push({ kind: 'same', text: oldLines[i] });
  }
  return out;
}
