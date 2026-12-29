/**
 * Running a selection round (Sprint 22, docs/27, ADR 0026). Everything here is staff-only: none of it is
 * serialised to the applicant or included in their export.
 */
import type { Application, Criterion, Scorecard } from "./internships.types.js";

export const MAX_REVIEWERS = 5;
export const MAX_TAGS = 10;
export const MAX_CRITERIA = 8;

/** One spelling per tag, so filtering is not defeated by capitals or spaces. */
export const cleanTags = (tags: string[]): string[] =>
  [...new Set(tags.map((t) => t.trim().toLowerCase().replace(/\s+/g, " ")))].filter(
    (t) => t !== "",
  );

const round1 = (n: number) => Math.round(n * 10) / 10;

export function averageScore(cards: Scorecard[]): number | undefined {
  const all = cards.flatMap((c) => c.scores.map((s) => s.score));
  return all.length === 0 ? undefined : round1(all.reduce((a, b) => a + b, 0) / all.length);
}

/**
 * What one staff member sees of the scoring. Someone who can score and has not yet done so is not shown
 * colleagues' scores, so the first opinion they give is their own.
 */
export function scoringView(
  a: Application,
  criteria: Criterion[],
  viewer: { id: string; canReview: boolean },
) {
  const cards = a.scorecards ?? [];
  const mine = cards.find((c) => c.by === viewer.id);
  const hidden = viewer.canReview && criteria.length > 0 && mine === undefined && cards.length > 0;
  const shape = (c: Scorecard) => ({ by: c.by, at: c.at.toISOString(), scores: c.scores });
  return {
    criteria,
    mine: mine === undefined ? null : shape(mine),
    others: hidden ? [] : cards.filter((c) => c.by !== viewer.id).map(shape),
    hidden,
    count: cards.length,
    average: hidden ? undefined : averageScore(cards),
  };
}

export const FUNNEL_STAGES = [
  "submitted",
  "shortlisted",
  "interview",
  "offered",
  "accepted",
  "placed",
] as const;

/** Undecided stages, in which an application can be "waiting too long". */
export const OPEN_REVIEW_STATUSES = ["submitted", "shortlisted", "interview"] as const;

const median = (values: number[]): number | undefined => {
  if (values.length === 0) return undefined;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return round1(s.length % 2 === 1 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2);
};

/** How far applications got (from their history, so a later rejection still counts) and how long decisions took. */
export function funnel(applications: Application[]) {
  const reached = FUNNEL_STAGES.map((stage) => ({
    stage,
    count: applications.filter((a) => a.status === stage || a.events.some((e) => e.to === stage))
      .length,
  }));
  const days: number[] = [];
  for (const a of applications) {
    const decided = a.events.find((e) => e.to === "offered" || e.to === "rejected");
    if (decided) days.push((decided.at.getTime() - a.createdAt.getTime()) / 86_400_000);
  }
  return {
    total: applications.length,
    reached,
    rejected: applications.filter((a) => a.status === "rejected").length,
    withdrawn: applications.filter((a) => a.status === "withdrawn").length,
    decided: days.length,
    medianDaysToDecision: median(days),
  };
}
