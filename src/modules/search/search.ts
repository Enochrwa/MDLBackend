/**
 * Public site search (Sprint 23, R1). Only published courses and internships open for applications, matched in
 * memory: the catalogue is small, and nothing a visitor types ever reaches a database query or a regular
 * expression.
 */
import { Router } from "express";
import type { RequestHandler } from "express";
import { z } from "zod";

export const MAX_RESULTS = 10;

export const searchQuerySchema = z.strictObject({ q: z.string().trim().min(2).max(60) });

/** Lower case without accents, so "Kinyarwanda" and "réseau" are found however they are typed. */
export const fold = (text: string): string =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

export interface Searchable {
  slug: string;
  title: string;
  summary: string;
  /** Extra words that may match but are not shown (tags, category, department). */
  keywords?: string[];
}

/** Every word typed must appear somewhere; matches in the title come first. */
export function rank<T extends Searchable>(items: T[], q: string): T[] {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return items
    .flatMap((item) => {
      const title = fold(item.title);
      const all = `${title} ${fold(item.summary)} ${fold((item.keywords ?? []).join(" "))}`;
      if (!words.every((w) => all.includes(w))) return [];
      return [{ item, inTitle: words.filter((w) => title.includes(w)).length }];
    })
    .sort((a, b) => b.inTitle - a.inTitle || a.item.title.localeCompare(b.item.title))
    .slice(0, MAX_RESULTS)
    .map((r) => r.item);
}

export function createSearchRouter(deps: {
  courses: () => Promise<Searchable[]>;
  internships: () => Promise<Searchable[]>;
  limiter: RequestHandler;
}): Router {
  const router = Router();
  const shown = ({ slug, title, summary }: Searchable) => ({ slug, title, summary });
  router.get("/", deps.limiter, async (req, res) => {
    const { q } = searchQuerySchema.parse(req.query);
    const [courses, internships] = await Promise.all([deps.courses(), deps.internships()]);
    res.json({
      courses: rank(courses, q).map(shown),
      internships: rank(internships, q).map(shown),
    });
  });
  return router;
}
