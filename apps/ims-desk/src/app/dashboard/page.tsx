// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { TrialBanner } from "@/ui/billing/TrialBanner";
/**
 * Dashboard — the firm-level home screen (S10 packet, F6;
 * design/ims-desk/mockups/01-dashboard.html; 02-ux.md §2's IA: "Dashboard
 * (all clients x current period) <- home"). The view model reads each
 * client's stored worklist in the browser (`StoreDashboard`, S8b/D-055) —
 * the same rows the import screen wrote and the worklist shows.
 *
 * Moved from `/` to `/dashboard` in S21 (D-054): `/` now belongs to the
 * marketing landing page (`src/app/(marketing)/page.tsx`).
 *
 * S16 packet point 2: the trial banner rendered above the screen rather than
 * inside `StoreDashboard`/`AppShell` (`ui/dashboard`, `ui/AppShell.tsx`) —
 * both out of this session's touch list and owned by S9/S14 in parallel.
 * `TrialBanner` reads the signed-in session itself and renders nothing when
 * there is none (this fixture demo currently has no session wired to it),
 * so it is inert until S14's accounts rewire lands.
 */
import { StoreDashboard } from "@/ui/dashboard/StoreDashboard";

export default function Home() {
  return (
    <>
      <TrialBanner />
      <StoreDashboard />
    </>
  );
}
