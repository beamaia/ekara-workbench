export interface DiffLine {
  op: " " | "+" | "-";
  text: string;
}

/** Line diff via LCS; fine for cell-sized inputs. */
export function diffLines(a: string, b: string): DiffLine[] {
  const x = a === "" ? [] : a.split("\n");
  const y = b === "" ? [] : b.split("\n");
  const n = x.length, m = y.length;
  if (n * m > 4_000_000) return [...x.map((t) => ({ op: "-" as const, text: t })), ...y.map((t) => ({ op: "+" as const, text: t }))];
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push({ op: " ", text: x[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ op: "-", text: x[i++] });
    else out.push({ op: "+", text: y[j++] });
  }
  while (i < n) out.push({ op: "-", text: x[i++] });
  while (j < m) out.push({ op: "+", text: y[j++] });
  return out;
}

/** Parses a unified diff (as sent in FileEvent.diff) into display lines. */
export function parseUnified(diff: string): (DiffLine | { op: "@"; text: string })[] {
  return diff.split("\n").filter((l, i, arr) => !(i === arr.length - 1 && l === "")).filter((l) => !l.startsWith("---") && !l.startsWith("+++")).map((l) => {
    if (l.startsWith("@@")) return { op: "@" as const, text: l };
    if (l.startsWith("+")) return { op: "+" as const, text: l.slice(1) };
    if (l.startsWith("-")) return { op: "-" as const, text: l.slice(1) };
    return { op: " " as const, text: l.slice(1) };
  });
}
