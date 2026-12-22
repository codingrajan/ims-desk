// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * S11b: `vercel.json`'s `crons` — the deemed sweep is scheduled at the time
 * 04 §5 names (daily 15:00 IST = 09:30 UTC), every entry carries only the
 * two keys Vercel's schema allows, and every path has a route behind it.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = dirname(fileURLToPath(import.meta.url));
const vercel = JSON.parse(readFileSync(join(APP, "../../vercel.json"), "utf8")) as {
  crons: Array<Record<string, string>>;
};

describe("vercel.json crons", () => {
  it("schedules /api/cron/deemed daily at 15:00 IST (09:30 UTC)", () => {
    const deemed = vercel.crons.filter((c) => c.path === "/api/cron/deemed");
    expect(deemed).toEqual([{ path: "/api/cron/deemed", schedule: "30 9 * * *" }]);
  });

  it("every entry has exactly path + schedule, and a route file behind the path", () => {
    for (const c of vercel.crons) {
      expect(Object.keys(c).sort()).toEqual(["path", "schedule"]);
      expect(existsSync(join(APP, c.path, "route.ts")), c.path).toBe(true);
    }
  });
});
