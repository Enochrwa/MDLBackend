/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- supertest types response bodies as any */
import { describe, expect, it } from "vitest";
import { CSRF } from "../../testing/harness.js";
import { harness } from "../../testing/harness.js";
import { weakestLessons } from "../lessonFeedback/lessonFeedback.rules.js";
import { fold, rank } from "./search.js";

describe("site search matching (R1)", () => {
  const items = [
    { slug: "a", title: "Digital skills", summary: "Email and documents." },
    { slug: "b", title: "Web basics", summary: "Digital pages.", keywords: ["html"] },
    { slug: "c", title: "Réseaux", summary: "Networks." },
  ];
  it("needs every word, puts title matches first and ignores accents and case", () => {
    expect(rank(items, "DIGITAL").map((i) => i.slug)).toEqual(["a", "b"]);
    expect(rank(items, "digital html").map((i) => i.slug)).toEqual(["b"]);
    expect(rank(items, "reseaux").map((i) => i.slug)).toEqual(["c"]);
    expect(fold("Été")).toBe("ete");
  });
  it("treats regular expression characters as text", () => {
    expect(rank(items, ".*")).toEqual([]);
    expect(rank(items, "(a+)+$")).toEqual([]);
  });
});

describe("GET /search", () => {
  it("returns published courses only, with nothing but slug, title and summary", async () => {
    const t = harness();
    const course = t.catalogueData.courses.find((c) => c.status === "published");
    if (course === undefined) throw new Error("no seeded course");
    const find = () => t.api.get("/api/v1/search").query({ q: course.title });
    const before = await find();
    expect(before.status).toBe(200);
    const hit = before.body.courses.find((c: { slug: string }) => c.slug === course.slug);
    expect(Object.keys(hit).sort()).toEqual(["slug", "summary", "title"]);

    for (const status of ["draft", "archived"] as const) {
      course.status = status;
      const hidden = await find();
      expect(hidden.body.courses.map((c: { slug: string }) => c.slug)).not.toContain(course.slug);
    }
  });

  it("refuses short, long, repeated and unknown parameters", async () => {
    const t = harness();
    for (const query of ["q=a", `q=${"a".repeat(61)}`, "q=ab&q=cd", "q=ab&page=1", ""]) {
      expect((await t.api.get(`/api/v1/search?${query}`)).status).toBe(400);
    }
  });
});

describe("lesson feedback (R3)", () => {
  async function setup() {
    const t = harness();
    const course = t.catalogueData.courses.find(
      (c) => c.status === "published" && c.unlockPolicy.type === "open",
    );
    if (course === undefined) throw new Error("no open course");
    const lesson = t.catalogueData.lessons.find(
      (l) => l.courseId === course.id && l.status === "published",
    );
    if (lesson === undefined) throw new Error("no lesson");
    const path = `/api/v1/courses/${course.slug}/lessons/${lesson.slug}/feedback`;
    const learner = await t.learner("learner@example.rw");
    const put = (body: object, cookie = learner.cookie) =>
      t.api.put(path).set(CSRF).set("Cookie", cookie).send(body);
    const enrol = () =>
      t.api.post(`/api/v1/courses/${course.slug}/enrol`).set(CSRF).set("Cookie", learner.cookie);
    return { t, course, lesson, path, learner, put, enrol };
  }

  it("needs a signed-in learner who is taking the course, even for a free preview", async () => {
    const { t, lesson, path, put, enrol } = await setup();
    lesson.isPreview = true;
    expect((await t.api.put(path).set(CSRF).send({ answer: "yes" })).status).toBe(401);
    expect((await put({ answer: "yes" })).status).toBe(403);
    await enrol();
    expect((await put({ answer: "yes" })).status).toBe(200);
  });

  it("keeps one answer per learner, drops the note on yes, and refuses bad input", async () => {
    const { t, path, learner, put, enrol } = await setup();
    await enrol();
    await put({ answer: "stuck", note: "  Step two is unclear.  " });
    const read = () => t.api.get(path).set("Cookie", learner.cookie);
    expect((await read()).body.feedback).toEqual({
      answer: "stuck",
      note: "Step two is unclear.",
    });
    await put({ answer: "yes", note: "ignored" });
    expect((await read()).body.feedback).toEqual({ answer: "yes" });
    expect(t.lessonFeedback.all.size).toBe(1);
    for (const bad of [
      { answer: "maybe" },
      { answer: "no", note: "x".repeat(301) },
      { answer: "no", userId: "someone" },
    ]) {
      expect((await put(bad)).status).toBe(400);
    }
  });

  it("shows staff counts and notes without names, and refuses other instructors", async () => {
    const { t, course, put, enrol } = await setup();
    await enrol();
    await put({ answer: "stuck", note: "Too fast." });
    const path = `/courses/${course.id}/lesson-feedback`;

    const admin = await t.staff("admin@example.rw", ["admin"]);
    const seen = await admin.get(path);
    expect(seen.status).toBe(200);
    expect(seen.body.lessons[0]).toMatchObject({ yes: 0, no: 0, stuck: 1 });
    expect(JSON.stringify(seen.body)).not.toContain("learner@example.rw");
    expect(JSON.stringify(seen.body)).not.toContain(t.idOf("learner@example.rw"));

    const other = await t.staff("guest@example.rw", ["instructor"]);
    expect((await other.get(path)).status).toBe(404);
    course.ownerId = other.id;
    expect((await other.get(path)).status).toBe(200);

    const support = await t.staff("support@example.rw", ["support"]);
    expect((await support.get(path)).status).toBe(403);

    const readout = await admin.get("/pilot/readout");
    expect(readout.body.weakLessons).toEqual([
      expect.objectContaining({ course: course.title, stuck: 1 }),
    ]);
  });

  it("puts the learner's answers in their data export", async () => {
    const { t, course, learner, put, enrol } = await setup();
    await enrol();
    await put({ answer: "no", note: "Audio is quiet." });
    const res = await t.api.get("/api/v1/users/me/export").set("Cookie", learner.cookie);
    expect(res.status).toBe(200);
    expect(res.body.learning.lessonFeedback).toEqual([
      expect.objectContaining({ course: course.slug, answer: "no", note: "Audio is quiet." }),
    ]);
  });
});

describe("weakest lessons", () => {
  it("orders by trouble, then by share, and leaves out lessons nobody struggled with", () => {
    const row = (lessonId: string, yes: number, no: number, stuck: number) => ({
      courseId: "c",
      lessonId,
      yes,
      no,
      stuck,
    });
    const out = weakestLessons([
      row("a", 9, 1, 0),
      row("b", 0, 1, 1),
      row("c", 5, 0, 0),
      row("d", 0, 1, 0),
    ]);
    expect(out.map((t) => t.lessonId)).toEqual(["b", "d", "a"]);
  });
});
