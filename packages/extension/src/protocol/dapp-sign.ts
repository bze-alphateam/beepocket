import type { NetworkId, TxSummary } from '@beepocket/core';
import type { FeeChoice, FeeOverride } from './send';

/** The fee the user saw. The worker signs it only if it still prices the same. */
export interface ReviewedFee {
  denom: string;
  /** Base units, decimal string. */
  amount: string;
  gasLimit: string;
  /**
   * Set when the user changed the gas limit or price in Advanced: the worker prices this again
   * on a fresh simulation instead of matching one of the options.
   */
  override?: FeeOverride;
}

/** What the sign screen shows. Everything here comes from the very bytes that get signed. */
export interface SignDetails {
  /** The connected address that signs. */
  signer: { label: string; address: string };
  summary: TxSummary;
  /**
   * The fingerprint of `summary`. An approval hands it back: the worker signs only while the
   * summary still reads the same, costs read again from the node included.
   */
  reviewKey: string;
  /** The decoded messages as pretty JSON, for "Message details". */
  rawJson: string;
  /** The decoded JSON of each message, same order as `summary.messages`. */
  messageJson: string[];
  /** The weak lock: the screen asks the password before approving. */
  locked: boolean;
  /** The pre-selected fee, one of `options`: the site's own fee when it set a usable one. */
  fee: FeeChoice;
  /**
   * The site's fee (marked with `setBy`) when it set one that can be paid, then every token the
   * wallet can pay this fee with, native first.
   */
  options: FeeChoice[];
  /** What the wallet makes of the fee the site set; absent when the site set none. */
  siteFee?: SiteFeeCheck;
}

/** The site's fee is more than three times the wallet's own estimate in its token. */
export interface HighSiteFee {
  /** The rounded ratio; null when the wallet's estimate is zero. */
  times: number | null;
}

/**
 * The site's fee, checked: `unusable` when its token cannot pay fees on BZE, the address holds
 * too little of it or it is in more than one token (the wallet's own fee is pre-selected
 * instead); `gas` when its gas limit is below what the simulation with a fee in its token's kind
 * used; `low` when the chain would refuse it for its gas limit; `high` when it is more than three
 * times the wallet's own estimate in its token; `ok` otherwise. `gas` comes before `low`; a fee
 * that is also high says so in `high`, so the high-fee warning is never hidden by the other two.
 */
export type SiteFeeCheck =
  | { status: 'ok' }
  | { status: 'unusable' }
  | { status: 'gas'; high?: HighSiteFee }
  | { status: 'low'; high?: HighSiteFee }
  | { status: 'high'; times: number | null };

export type SignView = {
  status: 'sign';
  id: string;
  /** This queued instance of the request; the answer must carry it. */
  ticket: string;
  origin: string;
  network: NetworkId;
} & SignDetails;
