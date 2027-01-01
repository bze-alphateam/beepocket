import { validateMnemonic } from '@beepocket/core';
import { fail, type Result } from '../../protocol';
import { SendErrorCodes } from '../../protocol/send';

/** The chain's `max_memo_characters`. It counts the bytes of the UTF-8 text, not characters. */
export const MAX_MEMO_BYTES = 256;

/**
 * What a memo never holds: control characters and line breaks, invisible formatting (zero-width
 * characters, direction marks), private-use and unassigned code points, lone surrogates, the code
 * points Unicode lets draw as nothing (variation selectors, fillers, the grapheme joiner), the
 * blank Braille pattern and any space but the plain one. Review then shows exactly what is signed.
 */
const REFUSED = /[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\u2800]|(?! )\p{Zs}/u;

const encoder = new TextEncoder();

export type MemoErrorCode =
  | typeof SendErrorCodes.memoCharacters
  | typeof SendErrorCodes.memoTooLong
  | typeof SendErrorCodes.memoPhrase;

/** The memo to sign: what was typed, without leading and trailing whitespace. Empty is none. */
export const memoOf = (typed: string): string => typed.trim();

/** Why a memo cannot be signed, or null. The form and the worker both ask. */
export function memoProblem(memo: string): MemoErrorCode | null {
  if (REFUSED.test(memo)) return SendErrorCodes.memoCharacters;
  if (encoder.encode(memo).length > MAX_MEMO_BYTES) return SendErrorCodes.memoTooLong;
  // Memos are public for ever: a recovery phrase there gives the funds away.
  if (validateMnemonic(memo).ok) return SendErrorCodes.memoPhrase;
  return null;
}

/** The worker's words for each refusal; the popup shows its own. */
const MESSAGES: Record<MemoErrorCode, string> = {
  [SendErrorCodes.memoCharacters]: 'Use one line of plain text, with no hidden characters.',
  [SendErrorCodes.memoTooLong]: `The memo can be at most ${String(MAX_MEMO_BYTES)} bytes long.`,
  [SendErrorCodes.memoPhrase]: 'This is a recovery phrase. Never put it in a memo.',
};

/** The worker's refusal of a memo it will not sign, or null. */
export function memoRefusal(memo: string): Result<never> | null {
  const code = memoProblem(memo);
  return code === null ? null : fail(code, MESSAGES[code]);
}
