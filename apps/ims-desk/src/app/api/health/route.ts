// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import { NextResponse } from "next/server";
import { checkHealth } from "./check";
import { healthDeps } from "./deps";

export async function GET() {
  const { status, body } = await checkHealth(healthDeps);
  return NextResponse.json(body, { status });
}
