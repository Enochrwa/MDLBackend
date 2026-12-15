import { describe, expect, it, vi } from "vitest";
import { createIndexNow, INDEXNOW_ENDPOINT } from "./indexNow.js";

// Built from repeats so no secret scanner mistakes a test value for a real key.
const KEY = "test-".repeat(8);
const ok = () => vi.fn().mockResolvedValue({ ok: true, status: 200 });

describe("IndexNow", () => {
  it("sends each changed address once, with the key file's location", () => {
    const fetcher = ok();
    createIndexNow({ key: KEY, webBaseUrl: "https://example.rw", fetcher }).notify([
      "/courses/a",
      "/courses/a",
    ]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as [string, { body: string }];
    expect(url).toBe(INDEXNOW_ENDPOINT);
    expect(JSON.parse(init.body)).toEqual({
      host: "example.rw",
      key: KEY,
      keyLocation: "https://example.rw/indexnow-key.txt",
      urlList: ["https://example.rw/courses/a"],
    });
  });

  it.each([
    ["no key", undefined, "https://example.rw"],
    ["a development address", KEY, "http://localhost:3000"],
  ])("sends nothing with %s", (_name, key, webBaseUrl) => {
    const fetcher = ok();
    createIndexNow({ key, webBaseUrl, fetcher }).notify(["/courses/a"]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reports a failure without throwing", async () => {
    const onProblem = vi.fn();
    const fetcher = vi.fn().mockRejectedValue(new Error("offline"));
    createIndexNow({ key: KEY, webBaseUrl: "https://example.rw", fetcher, onProblem }).notify([
      "/x",
    ]);
    await vi.waitFor(() => expect(onProblem).toHaveBeenCalled());
  });
});
