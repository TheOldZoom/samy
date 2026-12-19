import { describe, expect, it } from "bun:test";

import { dateInTimeZone, parseBirthdayDate } from "./birthday";

describe("parseBirthdayDate", () => {
  it("accepts month-day and full dates", () => {
    expect(parseBirthdayDate("12-25")).toEqual({ month: 12, day: 25 });
    expect(parseBirthdayDate("12/25")).toEqual({ month: 12, day: 25 });
    expect(parseBirthdayDate("1995-12-25")).toEqual({ month: 12, day: 25 });
    expect(parseBirthdayDate("2026/1/5")).toEqual({ month: 1, day: 5 });
  });

  it("accepts leap days", () => {
    expect(parseBirthdayDate("02-29")).toEqual({ month: 2, day: 29 });
  });

  it("rejects invalid dates", () => {
    expect(parseBirthdayDate("02-30")).toBeNull();
    expect(parseBirthdayDate("13-01")).toBeNull();
    expect(parseBirthdayDate("00-10")).toBeNull();
    expect(parseBirthdayDate("abc")).toBeNull();
    expect(parseBirthdayDate("12")).toBeNull();
    expect(parseBirthdayDate("")).toBeNull();
  });
});

describe("dateInTimeZone", () => {
  const instant = new Date("2026-12-18T01:11:00Z");

  it("uses the requested timezone", () => {
    expect(dateInTimeZone("UTC", instant)).toEqual({
      month: 12,
      day: 18,
      dateKey: "2026-12-18",
    });
    expect(dateInTimeZone("America/New_York", instant)).toEqual({
      month: 12,
      day: 17,
      dateKey: "2026-12-17",
    });
    expect(dateInTimeZone("Pacific/Kiritimati", instant)).toEqual({
      month: 12,
      day: 18,
      dateKey: "2026-12-18",
    });
  });
});
