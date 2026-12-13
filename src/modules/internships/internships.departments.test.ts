import { describe, expect, it } from "vitest";
import { DEPARTMENT_LABELS } from "./internships.labels.js";
import { DEPARTMENTS } from "./internships.types.js";

/** Sprint 10, M4: the ten departments of proposal section 4, in the proposal's own words (docs/22 section 4, left column). Do not edit this list to make a test pass. */
const PROPOSAL = [
  "Software and web development",
  "Mobile application development",
  "IT support and networking",
  "Cybersecurity awareness and defensive IT",
  "Data analysis and business intelligence",
  "UI/UX and graphic design",
  "Digital marketing and content creation",
  "Business administration and customer relations",
  "Project management and operations",
  "Research, innovation and digital education",
];

describe("M4: internship departments match the proposal", () => {
  it("has exactly the ten proposal departments, each with its proposal name", () => {
    expect(DEPARTMENTS).toHaveLength(10);
    expect(DEPARTMENTS.map((d) => DEPARTMENT_LABELS[d])).toEqual(PROPOSAL);
  });
  it("has no label without a department and no duplicate names", () => {
    expect(Object.keys(DEPARTMENT_LABELS).sort()).toEqual([...DEPARTMENTS].sort());
    expect(new Set(Object.values(DEPARTMENT_LABELS)).size).toBe(10);
  });
});
