// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // D-003: Biome is the repo's sole linter/formatter — ESLint is not used
  // (create-next-app scaffolds it by default; `next build` would otherwise
  // block on an eslint config we deliberately don't maintain).
  eslint: {
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;
