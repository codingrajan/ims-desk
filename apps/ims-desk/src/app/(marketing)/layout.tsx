// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { MarketingShell } from "@/ui/marketing/MarketingShell";

export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return <MarketingShell>{children}</MarketingShell>;
}
