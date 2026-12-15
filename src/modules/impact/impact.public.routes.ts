import { Router } from "express";
import type { PublicImpact } from "./impact.public.js";
import type { ImpactService } from "./impact.service.js";

/** The report reads many records, so one copy serves everyone for this long. */
export const IMPACT_CACHE_MS = 5 * 60_000;

export function createImpactRouter(service: ImpactService, now: () => Date): Router {
  const router = Router();
  let cached: { at: number; value: Promise<PublicImpact> } | undefined;

  router.get("/", async (_req, res) => {
    const at = now().getTime();
    if (cached === undefined || at - cached.at >= IMPACT_CACHE_MS) {
      const value = service.publicReport();
      cached = { at, value };
      // A failed read is not kept: the next visitor tries again.
      value.catch(() => (cached = undefined));
    }
    const impact = await cached.value;
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json({ impact });
  });
  return router;
}
