// Line-by-line LCS diff for revised plans and step extraction from plan markdown,
// ported from Kettu for iOS PlanDiff.swift & RequestChoices.swift (PlanSteps).

export type PlanDiffKind = 'same' | 'added' | 'removed';

export interface PlanDiffLine {
  kind: PlanDiffKind;
  text: string;
}

const MAX_LCS_CELLS = 250000;

export function diffPlanLines(previous: string, current: string): PlanDiffLine[] {
  const oldLines = previous.split(/\r?\n/);
  const newLines = current.split(/\r?\n/);
  let prefix = 0;
  const maxPrefix = Math.min(oldLines.length, newLines.length);
  while (prefix < maxPrefix && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  const maxSuffix = Math.min(oldLines.length - prefix, newLines.length - prefix);
  while (suffix < maxSuffix && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) {
    suffix++;
  }

  const out: PlanDiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    out.push({ kind: 'same', text: oldLines[i] });
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix);
  const midNew = newLines.slice(prefix, newLines.length - suffix);

  if (midOld.length === 0) {
    for (let j = 0; j < midNew.length; j++) out.push({ kind: 'added', text: midNew[j] });
  } else if (midNew.length === 0) {
    for (let i = 0; i < midOld.length; i++) out.push({ kind: 'removed', text: midOld[i] });
  } else if (midOld.length * midNew.length <= MAX_LCS_CELLS) {
    const m = midOld.length;
    const n = midNew.length;
    const width = n + 1;
    const dp = new Int32Array((m + 1) * width);
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midOld[i] === midNew[j]) {
          dp[i * width + j] = dp[(i + 1) * width + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * width + j];
          const right = dp[i * width + (j + 1)];
          dp[i * width + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        out.push({ kind: 'same', text: midOld[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
        out.push({ kind: 'removed', text: midOld[i] });
        i++;
      } else {
        out.push({ kind: 'added', text: midNew[j] });
        j++;
      }
    }
    while (i < m) {
      out.push({ kind: 'removed', text: midOld[i] });
      i++;
    }
    while (j < n) {
      out.push({ kind: 'added', text: midNew[j] });
      j++;
    }
  } else {
    for (let i = 0; i < midOld.length; i++) out.push({ kind: 'removed', text: midOld[i] });
    for (let j = 0; j < midNew.length; j++) out.push({ kind: 'added', text: midNew[j] });
  }

  for (let i = oldLines.length - suffix; i < oldLines.length; i++) {
    out.push({ kind: 'same', text: oldLines[i] });
  }
  return out;
}

export interface PlanDiffStats {
  added: number;
  removed: number;
}

export function planDiffStats(lines: PlanDiffLine[]): PlanDiffStats {
  let added = 0;
  let removed = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].kind === 'added') added++;
    else if (lines[i].kind === 'removed') removed++;
  }
  return { added, removed };
}

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .trim();
}

export function extractPlanSteps(markdown: string): string[] {
  const numbered: string[] = [];
  const bullets: string[] = [];
  const lines = markdown.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const numMatch = /^ {0,3}\d{1,3}[.)]\s+(.+)$/.exec(line);
    if (numMatch !== null) {
      numbered.push(stripInlineMarkdown(numMatch[1]));
      continue;
    }
    const bulletMatch = /^ ?[-*+]\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(line);
    if (bulletMatch !== null) {
      bullets.push(stripInlineMarkdown(bulletMatch[1]));
    }
  }
  return numbered.length > 0 ? numbered : bullets;
}
