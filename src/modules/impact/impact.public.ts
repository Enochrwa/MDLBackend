/**
 * What the public Impact page may show (docs/25, Sprint 14, L6): measured figures only, copied field by field.
 * Staff-typed claims (time and money saved) are never published, and neither is the source wording that
 * describes internal records beyond what is needed to understand a number.
 */
import type { Figure, ImpactReport } from "./impact.types.js";

/** Below this many answers, an average could give away what one client said in a private form. */
export const MIN_SURVEY_ANSWERS = 5;

export interface PublicFigure {
  key: string;
  label: string;
  value: number | null;
  unit: Figure["unit"];
  source: string;
}

export interface PublicImpact {
  asOf: string;
  sections: { key: string; title: string; figures: PublicFigure[] }[];
}

const SURVEY_KEYS = new Set(["satisfaction_avg", "would_recommend", "low_ratings"]);

export function publicImpact(report: ImpactReport, surveyAnswers: number): PublicImpact {
  return {
    asOf: report.generatedAt,
    sections: report.sections.flatMap((section) => {
      const figures = section.figures
        .filter((f) => f.basis === "measured")
        .map((f) => ({
          key: f.key,
          label: f.label,
          value: SURVEY_KEYS.has(f.key) && surveyAnswers < MIN_SURVEY_ANSWERS ? null : f.value,
          unit: f.unit,
          source: f.source,
        }));
      return figures.length === 0 ? [] : [{ key: section.key, title: section.title, figures }];
    }),
  };
}
