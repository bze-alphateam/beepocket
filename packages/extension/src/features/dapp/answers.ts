import { t } from '../../i18n';
import type { AnswerResult } from '../../protocol';
import type { FeeChoice } from '../../protocol/send';

/** What the site was told when the wallet refused an approval at its last check. */
export type Refusal = NonNullable<AnswerResult['refused']>;

/**
 * How an answer ended: the user's own Approve or Reject, or an approval the wallet refused at
 * its last check, so nothing was signed or connected.
 */
export type Ending =
  { status: 'approved' } | { status: 'rejected' } | { status: 'refused'; refusal: Refusal };

/** What the user answered, for the screen shown while the next request loads. */
export type Answer = Ending &
  (
    | { kind: 'connect'; origin: string; label: string }
    | { kind: 'sign'; origin: string; label: string; fee: FeeChoice }
  );

/** How the worker says an answer ended; `approve` is what the user pressed. */
export function endingOf(approve: boolean, result: AnswerResult): Ending {
  if (result.refused !== undefined) return { status: 'refused', refusal: result.refused };
  return { status: approve ? 'approved' : 'rejected' };
}

/** The most of the wallet's or node's own words the window shows under its own line. */
const MAX_DETAIL = 160;

/** Why nothing was signed or connected: a plain line, and the raw words under it when they help. */
export interface RefusalWords {
  line: string;
  detail: string | null;
}

/** The wallet's own sentences the site gets, in the window's words; null for any other. */
function knownLine(message: string): string | null {
  switch (message) {
    case 'The network did not answer. Try again in a moment.':
      return t('dapp.refused.offline');
    case 'Fund this address first.':
      return t('dapp.refused.unfunded');
    case "This address can't pay the network fee.":
      return t('dapp.refused.noFee');
    case 'The request was not confirmed as trusted.':
      return t('dapp.refused.untrusted');
    case "This is a vesting account. BeePocket can't sign for it yet.":
      return t('dapp.refused.vesting');
    case "BeePocket can't sign for this kind of account yet.":
      return t('dapp.refused.account');
    default:
      return null;
  }
}

/**
 * Why nothing was signed or connected, in plain words. The site is told as little as before, so
 * a connect refused because the network switched only reads "not connected" there: the window
 * says what happened. Words the window does not know (the node's or the verifier's) get a
 * general line, with those words shortened beneath it.
 */
export function refusalWords(kind: Answer['kind'], refusal: Refusal): RefusalWords {
  if (refusal.code === 'wrong-chain') return { line: t('dapp.refused.network'), detail: null };
  if (refusal.code === 'not-connected') {
    const line = kind === 'connect' ? t('dapp.refused.network') : t('dapp.refused.notConnected');
    return { line, detail: null };
  }
  const known = knownLine(refusal.message);
  if (known !== null) return { line: known, detail: null };
  const general = kind === 'connect' ? t('dapp.refused.generalConnect') : t('dapp.refused.general');
  const words = refusal.message.trim();
  if (words === '') return { line: general, detail: null };
  const detail = words.length > MAX_DETAIL ? `${words.slice(0, MAX_DETAIL - 1).trimEnd()}…` : words;
  return { line: general, detail };
}

/** The "1 of N" badge of a request window's header while others wait, else nothing. */
export function requestBadge(
  queue: number | undefined,
): { text: string; label: string } | undefined {
  if (queue === undefined || queue < 2) return undefined;
  const n = { n: '1', count: String(queue) };
  return { text: t('dapp.queue.pill', n), label: t('dapp.queue.label', n) };
}
