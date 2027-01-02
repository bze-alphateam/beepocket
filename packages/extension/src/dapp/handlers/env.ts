import {
  HttpStatusError,
  SimulationError,
  TransportError,
  UnexpectedResponseError,
  UnsupportedAccountError,
  type ChainClient,
  type FeeEstimator,
  type Network,
  type TokenInfo,
} from '@beepocket/core';
import { refusalText } from '../../features/send/format';
import type { Outcome } from '../types';
import { refuse } from '../types';
import { DappErrorCodes } from '../wire';
import type { CancelledRequests } from '../cancellations';
import type { KeyDeps } from './key';

/** The node-facing pieces a transaction request needs, for the active network. */
export interface ChainEnv {
  network: Network;
  chain: Pick<
    ChainClient,
    | 'account'
    | 'balances'
    | 'balance'
    | 'broadcast'
    | 'markets'
    | 'liquidityPools'
    | 'marketOrder'
    | 'tradebinParams'
    | 'tokenFactoryParams'
    | 'stakingReward'
    | 'rewardSchedule'
    | 'raffle'
    | 'publisher'
    | 'rewardsParams'
    | 'cointrunkParams'
    | 'dao'
    | 'daoParams'
    | 'denomReward'
  >;
  fees: Pick<FeeEstimator, 'estimate' | 'feeData'>;
  tokens: { resolve(denom: string): Promise<TokenInfo> };
}

/**
 * Builds the clients when a request needs them; nothing is kept between calls. With `signal`,
 * every node request they make stops once it aborts.
 */
export type ChainEnvProvider = (signal?: AbortSignal) => Promise<ChainEnv>;

/** What the transaction handlers use on top of what `connect` and `getKey` use. */
export interface TxDeps extends KeyDeps {
  env: ChainEnvProvider;
  /** Requests their page gave up on: nothing is broadcast for them. */
  cancelled: CancelledRequests;
}

/**
 * Runs a node call. A node that fails or refuses becomes the refusal the page sees (`ok:
 * false`), so a flaky network never reaches the page as "the wallet is not ready". An account
 * the wallet can't sign for yet (a vesting account) is said as such, not as a network problem.
 */
export async function guarded<T>(
  run: () => Promise<T>,
  rejected: (e: unknown) => string | null,
): Promise<{ ok: true; value: T } | { ok: false; outcome: Outcome }> {
  try {
    return { ok: true, value: await run() };
  } catch (e) {
    const message = rejected(e);
    if (message !== null) {
      return { ok: false, outcome: refuse(DappErrorCodes.invalidRequest, message) };
    }
    if (e instanceof UnsupportedAccountError) {
      return {
        ok: false,
        outcome: refuse(
          DappErrorCodes.invalidRequest,
          e.vesting
            ? "This is a vesting account. BeePocket can't sign for it yet."
            : "BeePocket can't sign for this kind of account yet.",
        ),
      };
    }
    if (
      e instanceof TransportError ||
      e instanceof HttpStatusError ||
      e instanceof UnexpectedResponseError
    ) {
      return {
        ok: false,
        outcome: refuse(
          DappErrorCodes.invalidRequest,
          'The network did not answer. Try again in a moment.',
        ),
      };
    }
    throw e;
  }
}

/**
 * What the page hears for the node's own text: plain words for a refusal that has them (a rate
 * limit, a closed route, a paused action), else the node's words as they are.
 */
export const nodeWords = (nodeText: string): string => refusalText(nodeText) ?? nodeText;

/** A simulation the node would not take is the node's own words to the page (`nodeWords`). */
export const simulationMessage = (e: unknown): string | null =>
  e instanceof SimulationError ? nodeWords(e.message) : null;
