import type { NetworkId } from '@beepocket/core';

/** Error codes of the `send.*` methods (`Result.error.code`). */
export const SendErrorCodes = {
  /** The recipient is not a BeeZee address. */
  invalidAddress: 'invalid-address',
  /** The amount is empty, zero, not a plain decimal or has more decimals than the token. */
  invalidAmount: 'invalid-amount',
  /** The amount is more than the address holds. */
  insufficientFunds: 'insufficient-funds',
  /** The amount leaves nothing for the network fee in the same token: use max. */
  amountLeavesNoFee: 'amount-leaves-no-fee',
  /** No eligible fee token is held in a sufficient amount. UI: "This address can't pay the network fee". */
  cannotPayFee: 'cannot-pay-fee',
  /** The address is not on chain yet, so it has no account number. UI: "Fund this address first". */
  fundFirst: 'fund-first',
  /** The token's display data could not be read, so its decimals are unknown. */
  tokenUnavailable: 'token-unavailable',
  unknownAddress: 'unknown_address',
  /** The node would reject the transaction; the message is the node's own. */
  simulationFailed: 'simulation-failed',
  /**
   * The fee, the amount, the network or the sending address is no longer what was reviewed;
   * review again.
   */
  reviewChanged: 'review-changed',
  /** What a dapp request does or costs reads differently now than on the screen approved. */
  summaryChanged: 'summary-changed',
  /** The node rejected the broadcast; the message is the node's own, verbatim. */
  rejected: 'tx-rejected',
  /** The node could not be reached or answered something unusable. */
  network: 'network-error',
  /** The address is a vesting account: BeePocket can't send from it yet. */
  vestingAccount: 'vesting-account',
  /** The address is an account of another type than a plain one: nothing can be sent yet. */
  unsupportedAccount: 'unsupported-account',
  /** The address's on-chain key is not the wallet's key for it: nothing is signed. */
  keyMismatch: 'key-mismatch',
  /** The address signed a send moments ago that may still land: nothing new is signed yet. */
  pendingSend: 'send-pending',
  /** The memo has a line break, a control or an invisible character: one line of plain text. */
  memoCharacters: 'memo-characters',
  /** The memo is over the chain's limit of 256 bytes of UTF-8. */
  memoTooLong: 'memo-too-long',
  /** The memo is a recovery phrase: memos are public for ever, so it is never signed. */
  memoPhrase: 'memo-phrase',
} as const;

export interface SendDraft {
  /** The wallet address index to send from. */
  fromIndex: number;
  to: string;
  denom: string;
}

/** A gas price pick: the chain minimum (1) or that many times it. BZE has no fee market. */
export type GasPrice = 1 | 2 | 3;

/**
 * The user's Advanced settings for one transaction, picked on the fee sheet: the gas limit to
 * sign and the gas price. Never stored; it applies to the fee token it was picked for.
 */
export interface FeeOverride {
  /** Decimal string. */
  gasLimit: string;
  gasPrice: GasPrice;
}

/** How a fee in one token is priced (core `FeePricing`, its fractions as decimal strings). */
export interface FeePricingWire {
  native: boolean;
  nativePrice: { num: string; den: string };
  rate: { num: string; den: string };
  /** The token's gas surcharge; absent when it has none. */
  surcharge?: { num: string; den: string };
}

export interface FeeChoice {
  denom: string;
  /** Base units of `denom`, decimal string. */
  amount: string;
  /** The gas limit this fee pays for; a fee in another token may pay for a swap as well. */
  gasLimit: string;
  /**
   * What the simulation with a fee in this token's kind (native or another token) used, decimal
   * string: Advanced's bounds start from it.
   */
  gasUsed: string;
  symbol: string;
  decimals: number;
  /** The fee token's logo URL (see `TokenInfo.logo`). */
  logo?: string | null;
  /** Base units of `denom` the paying address holds; set on send quotes (the fee sheet shows it). */
  balance?: string;
  /** The origin of the site that set this fee; absent on the wallet's own options. */
  setBy?: string;
  /** How this token prices a fee, so Advanced can show the fee for any gas limit and price. */
  pricing?: FeePricingWire;
}

/** What the review screen shows. Everything here is exactly what `send.submit` signs. */
export interface SendQuote {
  /** The network the quote was made on: the only one `send.submit` signs it for. */
  network: NetworkId;
  from: { index: number; address: string };
  to: string;
  token: { denom: string; symbol: string; decimals: number };
  /** Base units, decimal string. */
  amount: string;
  /** Base units the address holds of the token. */
  balance: string;
  /** The memo, trimmed; absent when there is none. */
  memo?: string;
  /** The gas limit of `fee`. */
  gasLimit: string;
  fee: FeeChoice;
  /** Every token the address can pay this send's fee with, native first. Includes `fee`. */
  options: FeeChoice[];
  /** The Advanced settings `fee` was priced with; absent when it is the wallet's estimate. */
  override?: FeeOverride;
  /**
   * The request's Advanced settings were dropped: this send now needs more gas than that limit
   * (or the limit is above the new maximum), so `fee` is the estimate again.
   */
  overrideReset?: true;
}

export interface SendPrepareRequest extends SendDraft {
  /** What the user typed, in display units; ignored with `max`. */
  amount: string;
  /** Send the whole balance (less the fee when the fee is paid in the same token). */
  max?: boolean;
  /** The memo as typed; surrounding whitespace is dropped, and empty is none. */
  memo?: string;
  /** A fee token picked on the fee sheet; the default rule applies when absent. */
  feeDenom?: string;
  /** Advanced settings for the fee in `feeDenom`, which must be set with it. */
  override?: FeeOverride;
}

/** The reviewed quote, handed back to sign. The amounts are base units. */
export interface SendSubmitRequest extends SendDraft {
  /** The quote's `network`: refused unless it is still the active one. */
  network: NetworkId;
  /** The quote's `from.address`: refused unless `fromIndex` still holds it. */
  fromAddress: string;
  amount: string;
  feeDenom: string;
  feeAmount: string;
  gasLimit: string;
  /** The quote's `memo`: checked again and signed as it is. */
  memo?: string;
  /** The quote's `override`: the worker prices it again and signs it only if it still matches. */
  override?: FeeOverride;
}

export type TxStatus =
  | { status: 'confirmed'; height: string; gasUsed: string }
  /** Included in a block but failed; `message` is the node's raw log. */
  | { status: 'failed'; message: string }
  /** Not seen within 60 s; `explorerUrl` opens it on Scan. */
  | { status: 'pending' };

/** Send methods. Bigints cross the boundary as decimal strings. */
export interface SendProtocol {
  'send.prepare': { req: SendPrepareRequest; res: SendQuote };
  /**
   * Re-simulates, signs and broadcasts exactly the reviewed quote. `txHash` is always the hash
   * of the signed bytes. `unconfirmed` means the outcome is unknown (no usable answer, the node
   * already had it, or an answer that does not match): it may still land, so the hash is polled.
   */
  'send.submit': { req: SendSubmitRequest; res: { txHash: string; unconfirmed?: true } };
  /** Waits for inclusion for up to 60 s. */
  'send.status': { req: { txHash: string }; res: TxStatus & { explorerUrl: string } };
}
