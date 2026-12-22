// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * GSTIN structural + checksum validation (D-028: "the import validator
 * computes the checksum and the Nandivara-class demo row is diagnosed as
 * 'fails the GSTIN check digit', not 'different taxpayer'").
 *
 * The only engine/ module implemented in the scaffold phase — every fixture
 * GSTIN in fixtures/ims-desk is generated with `withCheckDigit` below so the
 * fixtures are law-correct by construction rather than hand-typed.
 *
 * Format (15 chars): 2-digit state code · 10-char PAN · 1 entity code ·
 * literal 'Z' · 1 check digit. Checksum is the standard GSTN mod-36
 * algorithm over the first 14 characters.
 */

const CODE_POINTS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const MOD = 36;

const GSTIN_STRUCTURE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const PAN_STRUCTURE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

export class GstinFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GstinFormatError";
  }
}

/** Trim/uppercase a raw string before any structural check. */
export function normalizeGstin(input: string): string {
  return input.trim().toUpperCase();
}

/**
 * Compute the check-digit character for the first 14 characters of a GSTIN.
 * `first14` must already be uppercase and exactly 14 characters long.
 */
export function computeCheckDigit(first14: string): string {
  if (first14.length !== 14) {
    throw new GstinFormatError(
      `computeCheckDigit expects exactly 14 characters, got ${first14.length}`,
    );
  }

  let factor = 2;
  let sum = 0;

  for (let i = first14.length - 1; i >= 0; i--) {
    const codePoint = CODE_POINTS.indexOf(first14[i]);
    if (codePoint === -1) {
      throw new GstinFormatError(`invalid character '${first14[i]}' at position ${i + 1}`);
    }
    let digit = factor * codePoint;
    digit = Math.floor(digit / MOD) + (digit % MOD);
    sum += digit;
    factor = factor === 2 ? 1 : 2;
  }

  const checkCodePoint = (MOD - (sum % MOD)) % MOD;
  return CODE_POINTS[checkCodePoint];
}

/**
 * Structural check only (regex shape) — does not verify the check digit.
 * Useful for giving a distinct "malformed" error separate from "fails the
 * check digit" (D-028's diagnosis requirement).
 */
export function hasValidStructure(gstin: string): boolean {
  return GSTIN_STRUCTURE.test(gstin);
}

export interface GstinValidationResult {
  valid: boolean;
  /** Present when invalid: why. */
  reason?: "malformed" | "checksum_mismatch";
}

/**
 * Full validation: structure, then checksum. Returns a reason so callers
 * (the import validator) can render "fails the GSTIN check digit" rather
 * than a generic rejection — the distinction D-028 requires.
 */
export function validateGstin(input: string): GstinValidationResult {
  const gstin = normalizeGstin(input);

  if (!hasValidStructure(gstin)) {
    return { valid: false, reason: "malformed" };
  }

  const expected = computeCheckDigit(gstin.slice(0, 14));
  if (expected !== gstin[14]) {
    return { valid: false, reason: "checksum_mismatch" };
  }

  return { valid: true };
}

/** Convenience boolean wrapper over `validateGstin`. */
export function isValidGstin(input: string): boolean {
  return validateGstin(input).valid;
}

/**
 * Build a checksum-valid GSTIN from its parts. This is the fixture-generation
 * path referenced in 01-prd.md's round-2 amendments ("all fixture GSTINs
 * carry valid check digits") — every GSTIN in fixtures/ims-desk is produced
 * by this function, never hand-typed.
 *
 * @param stateCode two digits, e.g. "27" (Maharashtra), "07" (Delhi)
 * @param pan a structurally valid 10-character PAN (AAAAA9999A)
 * @param entityNumber registration count for this PAN in the state, "1"-"9" or A-Z, default "1"
 */
export function withCheckDigit(stateCode: string, pan: string, entityNumber = "1"): string {
  if (!/^[0-9]{2}$/.test(stateCode)) {
    throw new GstinFormatError(`state code must be 2 digits, got '${stateCode}'`);
  }
  const panUpper = pan.trim().toUpperCase();
  if (!PAN_STRUCTURE.test(panUpper)) {
    throw new GstinFormatError(`'${pan}' is not a structurally valid PAN`);
  }
  if (!/^[1-9A-Z]$/.test(entityNumber)) {
    throw new GstinFormatError(`entity number must be 1-9 or A-Z, got '${entityNumber}'`);
  }

  const first14 = `${stateCode}${panUpper}${entityNumber}Z`;
  const check = computeCheckDigit(first14);
  return `${first14}${check}`;
}

/** The 4th character of a PAN encodes taxpayer type (P/C/F/H/A/T/...). */
export function panHolderType(pan: string): string {
  const panUpper = pan.trim().toUpperCase();
  if (!PAN_STRUCTURE.test(panUpper)) {
    throw new GstinFormatError(`'${pan}' is not a structurally valid PAN`);
  }
  return panUpper[3];
}
