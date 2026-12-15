/**
 * Tells IndexNow search engines (Bing, Yandex and others) that a public address changed (docs/25, Sprint 14, L4).
 * Google has no such interface and relies on the sitemap.
 *
 * Off unless INDEXNOW_KEY is set and the web address is https, so a laptop or a test never reports anything.
 * It never blocks or fails the action that caused it: publishing a course must not depend on a search engine.
 */
export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
/** The website serves the key here (frontend/src/routes/indexnow-key[.]txt.tsx). */
export const INDEXNOW_KEY_PATH = "/indexnow-key.txt";

export interface SearchNotifier {
  /** Site paths such as `/courses/internet-and-email`. Returns at once; sending happens behind. */
  notify(paths: readonly string[]): void;
}

export const silentNotifier: SearchNotifier = { notify: () => undefined };

type Fetcher = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number }>;

export function createIndexNow(options: {
  key: string | undefined;
  webBaseUrl: string;
  fetcher?: Fetcher;
  onProblem?: (problem: string) => void;
}): SearchNotifier {
  const { key, webBaseUrl } = options;
  if (key === undefined || !webBaseUrl.startsWith("https://")) return silentNotifier;
  const send = options.fetcher ?? fetch;
  const report = options.onProblem ?? (() => undefined);
  return {
    notify(paths) {
      if (paths.length === 0) return;
      const body = JSON.stringify({
        host: new URL(webBaseUrl).host,
        key,
        keyLocation: `${webBaseUrl}${INDEXNOW_KEY_PATH}`,
        urlList: [...new Set(paths)].map((path) => `${webBaseUrl}${path}`),
      });
      void (async () => {
        try {
          const res = await send(INDEXNOW_ENDPOINT, {
            method: "POST",
            headers: { "content-type": "application/json; charset=utf-8" },
            body,
            signal: AbortSignal.timeout(5_000),
          });
          if (!res.ok) report(`IndexNow answered ${String(res.status)}`);
        } catch {
          report("IndexNow could not be reached");
        }
      })();
    },
  };
}
