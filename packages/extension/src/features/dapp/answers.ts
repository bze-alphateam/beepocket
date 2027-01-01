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

/**
 * Why nothing was signed or connected, in plain words. The site is told as little as before, so
 * a connect refused because the network switched only reads "not connected" there: the window
 * says what happened. Other refusals are already the wallet's plain words.
 */
export function refusalReason(kind: Answer['kind'], refusal: Refusal): string {
  if (refusal.code === 'wrong-chain') return t('dapp.refused.network');
  if (refusal.code === 'not-connected') {
    return kind === 'connect' ? t('dapp.refused.network') : t('dapp.refused.notConnected');
  }
  return refusal.message;
}

/** The "1 of N" badge of a request window's header while others wait, else nothing. */
export function requestBadge(
  queue: number | undefined,
): { text: string; label: string } | undefined {
  if (queue === undefined || queue < 2) return undefined;
  const n = { n: '1', count: String(queue) };
  return { text: t('dapp.queue.pill', n), label: t('dapp.queue.label', n) };
}
