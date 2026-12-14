import { randomBytes } from "node:crypto";

const UPPER_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const LOWER_CHARS = "abcdefghijkmnopqrstuvwxyz";
const DIGIT_CHARS = "23456789";
const SYMBOL_CHARS = "!@#$%^&*-_";
const ALL_CHARS = UPPER_CHARS + LOWER_CHARS + DIGIT_CHARS + SYMBOL_CHARS;

export const DEFAULT_INITIAL_PASSWORD_LENGTH = 18;
export const MIN_INITIAL_PASSWORD_LENGTH = 14;

function pickUniformChar(alphabet: string): string {
  const limit = Math.floor(256 / alphabet.length) * alphabet.length;
  while (true) {
    const byte = randomBytes(1)[0];
    if (byte < limit) {
      return alphabet[byte % alphabet.length];
    }
  }
}

function randomIndex(maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  const limit = Math.floor(256 / maxExclusive) * maxExclusive;
  while (true) {
    const byte = randomBytes(1)[0];
    if (byte < limit) {
      return byte % maxExclusive;
    }
  }
}

/**
 * Generates a cryptographically random initial account password (>= 14 chars,
 * default 18 chars) using `crypto.randomBytes` with guaranteed uppercase,
 * lowercase, digit, and symbol classes.
 *
 * Server-only: NEVER log, audit, or persist plaintext passwords.
 */
export function generateInitialAccountPassword(
  length = DEFAULT_INITIAL_PASSWORD_LENGTH,
): string {
  const targetLength = Math.max(
    MIN_INITIAL_PASSWORD_LENGTH,
    Math.min(64, Math.floor(length)),
  );
  const chars: string[] = [
    pickUniformChar(UPPER_CHARS),
    pickUniformChar(LOWER_CHARS),
    pickUniformChar(DIGIT_CHARS),
    pickUniformChar(SYMBOL_CHARS),
  ];
  while (chars.length < targetLength) {
    chars.push(pickUniformChar(ALL_CHARS));
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join("");
}
