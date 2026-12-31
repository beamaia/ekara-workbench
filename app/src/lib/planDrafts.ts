/**
 * DA-r5 minor 8: the user's choices on a plan that is not accepted yet (edited cells, sections and cells left
 * out) are kept in localStorage per plan, so a reload does not lose them. Cleared once the plan is accepted or
 * rejected.
 */
export interface PlanDraft { drafts: Record<string, string[]>; skipped: string[]; deselected: Record<string, number[]> }

const key = (planId: string) => `ekara.planDraft.${planId}`;

export function loadPlanDraft(planId: string): PlanDraft | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(key(planId));
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<PlanDraft>;
    return { drafts: v.drafts ?? {}, skipped: v.skipped ?? [], deselected: v.deselected ?? {} };
  } catch { return null; }
}

export function savePlanDraft(planId: string, d: PlanDraft): void {
  try {
    if (typeof localStorage === "undefined") return;
    const empty = !Object.keys(d.drafts).length && !d.skipped.length && !Object.keys(d.deselected).length;
    if (empty) localStorage.removeItem(key(planId));
    else localStorage.setItem(key(planId), JSON.stringify(d));
  } catch { /* storage full or blocked: drafts stay in memory */ }
}

export function clearPlanDraft(planId: string): void {
  try { if (typeof localStorage !== "undefined") localStorage.removeItem(key(planId)); } catch { /* ignore */ }
}
