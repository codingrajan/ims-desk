// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

// S7 packet point 1: "IBM Plex Sans/Mono via next/font" — the design
// system's UI+data face (03-design-system.md §2), replacing the scaffold's
// Geist placeholder. Self-hosted from ./fonts (latin 400/500/600, from
// @fontsource 5.3.0, OFL): next/font/google fetched them at build time and
// that fetch failed CI intermittently.
const ibmPlexSans = localFont({
  variable: "--font-ibm-plex-sans",
  src: [
    { path: "./fonts/ibm-plex-sans-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/ibm-plex-sans-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "./fonts/ibm-plex-sans-latin-600-normal.woff2", weight: "600", style: "normal" },
  ],
});

const ibmPlexMono = localFont({
  variable: "--font-ibm-plex-mono",
  src: [
    { path: "./fonts/ibm-plex-mono-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/ibm-plex-mono-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "./fonts/ibm-plex-mono-latin-600-normal.woff2", weight: "600", style: "normal" },
  ],
});

export const metadata: Metadata = {
  title: "IMS Desk",
  description: "GST IMS monthly invoice-matching worklist for small CA firms.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className={`${ibmPlexSans.variable} ${ibmPlexMono.variable}`}>{children}</body>
    </html>
  );
}
