import { bytesToBase64 } from './base64';
import type { Clock } from './clock';
import {
  BroadcastError,
  HttpStatusError,
  SimulationError,
  TransportError,
  TxTimeoutError,
  UnexpectedResponseError,
  UnsupportedAccountError,
} from './errors';
import type { Network } from './networks';
import type { HttpTransport } from './transport';
import * as v from './validate';

export interface ChainAccount {
  accountNumber: bigint;
  sequence: bigint;
  /** Compressed secp256k1 public key; null until the account has sent a transaction. */
  pubKey: Uint8Array | null;
}

export interface DenomMetadata {
  name: string;
  symbol: string;
  display: string;
  /** Exponent of the display unit (decimals of the token). */
  exponent: number;
  description: string;
}

/** `#RRGGBB` colours. */
export interface Palette {
  background: string;
  text: string;
  primary: string;
  secondary: string;
}

export interface DenomBranding {
  font: string;
  light: Palette;
  dark: Palette;
}

export interface FeeParams {
  /** Minimum gas price; `amount` is a decimal string, not parsed. */
  minGasPrice: { denom: string; amount: string };
}

/** A coin amount read from chain params. */
export interface CoinAmount {
  denom: string;
  amount: bigint;
}

export interface TradebinParams {
  nativeDenom: string;
  minNativeLiquidityForModuleSwap: bigint;
  /** Paid for a new market or pool; absent when the node does not report a readable one. */
  createMarketFee?: CoinAmount;
  /** Paid by an order that waits on the book. */
  marketMakerFee?: CoinAmount;
  /** Paid by an order that fills at once, a fill and a swap. */
  marketTakerFee?: CoinAmount;
}

/**
 * A factory token's own settings (chain v8.3.0 and later). Ratios are 18-decimal fixed point:
 * `10^18` is 1, so a surcharge of 0.5 is `500000000000000000n`.
 */
export interface DenomConfig {
  /** Part of every transfer the chain takes. */
  transferFee: bigint;
  /** When the token pays the network fee, its minimum gas price is multiplied by 1 + this. */
  gasSurcharge: bigint;
}

/** 1 in the 18-decimal fixed point of `DenomConfig`. */
export const DENOM_CONFIG_ONE = 10n ** 18n;

/** The chain caps a gas surcharge at 2: a node reporting more is read as 2. */
export const MAX_GAS_SURCHARGE = 2n * DENOM_CONFIG_ONE;

/** A token with no config, or read from a node that does not know configs: nothing extra. */
export const NO_DENOM_CONFIG: DenomConfig = { transferFee: 0n, gasSurcharge: 0n };

export interface TokenFactoryParams {
  /** Paid for a new token; absent when the node does not report a readable one. */
  createDenomFee?: CoinAmount;
}

/** A staking reward as the chain keeps it. Amounts are base units. */
export interface StakingRewardInfo {
  rewardId: string;
  /** Paid out each day, in `prizeDenom`. */
  prizeAmount: bigint;
  prizeDenom: string;
  stakingDenom: string;
  /** Days of payouts in all. */
  duration: number;
  /** Days already paid out. */
  payouts: number;
  minStake: bigint;
  /** Days a stake stays locked after it leaves the reward. */
  lock: number;
}

/** A holder reward schedule as the chain keeps it. Amounts are base units. */
export interface RewardScheduleInfo {
  scheduleId: string;
  stakingDenom: string;
  prizeDenom: string;
  /** Paid out each day, in `prizeDenom`. */
  dailyAmount: bigint;
  duration: number;
  payouts: number;
}

/** The running raffle of a denom. */
export interface RaffleInfo {
  denom: string;
  /** Base units of `denom` one ticket costs. */
  ticketPrice: bigint;
}

/** The fees of the rewards module; each is absent when the node does not report a readable one. */
export interface RewardsParams {
  createStakingRewardFee?: CoinAmount;
  createTradingRewardFee?: CoinAmount;
  createDenomRewardFee?: CoinAmount;
  /** Paid the first time a prize token is added to a holder reward. */
  createDenomRewardPrizeFee?: CoinAmount;
  addDenomRewardScheduleFee?: CoinAmount;
}

export interface CointrunkParams {
  /** Paid for an article by an address that is not an active publisher. */
  anonArticleCost?: CoinAmount;
}

export interface PublisherInfo {
  address: string;
  active: boolean;
}

/** Where a DAO sends a proposal's cost, or a deposit it keeps. */
export type DaoFundsDestination = 'burn' | 'treasury';

/** When a DAO gives a proposal's deposit back. */
export type DaoDepositRefund = 'always' | 'only-passed' | 'never';

/** What a DAO charges whoever submits a proposal to it. Amounts are base units. */
export interface DaoInfo {
  id: bigint;
  /** The DAO's own account, where a cost kept in its treasury goes. */
  address: string;
  /** Paid for good on submission; null when the DAO asks none. */
  proposalCost: CoinAmount | null;
  /** Locked while the proposal is open; null when the DAO asks none. */
  proposalDeposit: CoinAmount | null;
  costDestination: DaoFundsDestination;
  depositRefund: DaoDepositRefund;
  keptDepositDestination: DaoFundsDestination;
}

export interface DaoParams {
  /** Paid for a new DAO; absent when the node does not report a readable one. */
  daoCreationFee?: CoinAmount;
}

/** The holder reward of a token as the chain keeps it. */
export interface DenomRewardInfo {
  stakingDenom: string;
  /** Days a stake stays locked after it leaves the reward. */
  lock: number;
  minStake: bigint;
}

export interface Pool {
  id: string;
  base: string;
  quote: string;
  reserveBase: bigint;
  reserveQuote: bigint;
  /** Only present when the node reports it. */
  halted?: boolean;
}

export interface Market {
  /** `base + "/" + quote`. Denoms contain `/` themselves, so an id is never split. */
  id: string;
  base: string;
  quote: string;
}

export type OrderType = 'buy' | 'sell';

export interface MarketOrder {
  id: string;
  marketId: string;
  orderType: OrderType;
  /** Base units of the market's base denom. */
  amount: bigint;
  /** Quote base units per base base-unit, a decimal string. */
  price: string;
  owner: string;
}

export interface SimulationResult {
  gasUsed: bigint;
}

export interface BroadcastResult {
  txHash: string;
}

export interface TxResult {
  height: bigint;
  /** 0 is success. */
  code: number;
  rawLog: string;
  gasUsed: bigint;
}

export interface WaitForTxOptions {
  clock: Clock;
  /** Delay between polls, default 1000. */
  intervalMs?: number;
  /** Give up with `TxTimeoutError` after this long, default 60000. */
  timeoutMs?: number;
}

export interface ChainClientOptions {
  /** `pagination.limit` sent with paginated queries; the node's default when unset. */
  pageLimit?: number;
}

/** Read and broadcast access to a BZE node over REST. */
export interface ChainClient {
  /**
   * `null` when the address has never been seen on chain. An account of another type than
   * `BaseAccount` (a vesting account, say) is an `UnsupportedAccountError`.
   */
  account(address: string): Promise<ChainAccount | null>;
  /**
   * In denom order, at most `MAX_BALANCES` of them: a list that long may be cut short
   * (`balancesMayBeCut`), and `withBalancesOf` reads the denoms a flow needs on their own.
   */
  balances(address: string): Promise<Map<string, bigint>>;
  /** One denom's balance; zero when the address holds none. */
  balance(address: string, denom: string): Promise<bigint>;
  supply(denom: string): Promise<bigint>;
  /** `null` when the denom has no bank metadata (e.g. `ubze`). */
  denomMetadata(denom: string): Promise<DenomMetadata | null>;
  /** `null` when the denom has no brand kit. */
  denomBranding(denom: string): Promise<DenomBranding | null>;
  feeParams(): Promise<FeeParams>;
  tradebinParams(): Promise<TradebinParams>;
  tokenFactoryParams(): Promise<TokenFactoryParams>;
  /**
   * A factory token's config. Never throws: a denom that is not a factory token gets
   * `NO_DENOM_CONFIG` without a request, and so does any failure (a node before v8.3.0 answers
   * 501), which is how those nodes price fees.
   */
  denomConfig(denom: string): Promise<DenomConfig>;
  liquidityPools(): Promise<Pool[]>;
  haltedDenoms(): Promise<string[]>;
  markets(): Promise<Market[]>;
  /** `null` when the order does not exist (any more). */
  marketOrder(marketId: string, orderType: OrderType, orderId: string): Promise<MarketOrder | null>;
  /** `null` when the reward does not exist (any more). */
  stakingReward(rewardId: string): Promise<StakingRewardInfo | null>;
  /** One schedule of a holder reward; `null` when it does not exist (any more). */
  rewardSchedule(stakingDenom: string, scheduleId: string): Promise<RewardScheduleInfo | null>;
  /** The running raffle of a denom; `null` when there is none. */
  raffle(denom: string): Promise<RaffleInfo | null>;
  rewardsParams(): Promise<RewardsParams>;
  cointrunkParams(): Promise<CointrunkParams>;
  /** `null` when the address is not a publisher. */
  publisher(address: string): Promise<PublisherInfo | null>;
  /** `null` when the DAO does not exist. */
  dao(daoId: bigint): Promise<DaoInfo | null>;
  daoParams(): Promise<DaoParams>;
  /** The holder reward of a token; `null` when the token has none. */
  denomReward(stakingDenom: string): Promise<DenomRewardInfo | null>;
  /** The height of the latest block the node has. */
  latestHeight(): Promise<bigint>;
  /** Throws `SimulationError` when the node rejects the transaction. */
  simulate(txBytes: Uint8Array): Promise<SimulationResult>;
  /** Throws `BroadcastError` when the node rejects the transaction. */
  broadcast(txBytes: Uint8Array): Promise<BroadcastResult>;
  /** Polls until the transaction is included; throws `TxTimeoutError` when it is not. */
  waitForTx(txHash: string, options: WaitForTxOptions): Promise<TxResult>;
}

const BASE_ACCOUNT = '/cosmos.auth.v1beta1.BaseAccount';
/**
 * An account's `@type` as the chain writes it, `/<package>.<Name>`. Anything else (empty, too
 * long, garbage) is a malformed answer, not an account of another type.
 */
const ACCOUNT_TYPE_URL = /^\/[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*\.[A-Z][A-Za-z0-9_]*$/;
const MAX_TYPE_URL_LENGTH = 128;
const SECP256K1_PUBKEY = '/cosmos.crypto.secp256k1.PubKey';
const MAX_PAGES = 1000;
/** The most balances read for one address: past it, the list is cut short instead of read on. */
export const MAX_BALANCES = 500;

/** Whether a list read by `balances` may be missing denoms: it is as long as the cap. */
export function balancesMayBeCut(balances: ReadonlyMap<string, bigint>): boolean {
  return balances.size >= MAX_BALANCES;
}

/**
 * `balances` with exact amounts for `denoms`: when the list may be cut short, each of them is
 * read on its own; a complete list is returned as it is, with no further request.
 */
export async function withBalancesOf(
  chain: Pick<ChainClient, 'balance'>,
  address: string,
  balances: Map<string, bigint>,
  denoms: Iterable<string>,
): Promise<Map<string, bigint>> {
  if (!balancesMayBeCut(balances)) return balances;
  const wanted = [...new Set(denoms)];
  const amounts = await Promise.all(wanted.map((denom) => chain.balance(address, denom)));
  const filled = new Map(balances);
  wanted.forEach((denom, i) => {
    const amount = amounts[i] ?? 0n;
    if (amount > 0n) filled.set(denom, amount);
    else filled.delete(denom);
  });
  return filled;
}
const GRPC_NOT_FOUND = 5;
const FACTORY_PREFIX = 'factory/';
const FIXED_POINT_DIGITS = 18;
const FIXED_POINT = /^(\d{1,20})(?:\.(\d{1,18}))?$/;

/** A gas surcharge no higher than the chain allows, so a node cannot inflate every fee. */
function capped(surcharge: bigint): bigint {
  return surcharge > MAX_GAS_SURCHARGE ? MAX_GAS_SURCHARGE : surcharge;
}

/** `"0.500000000000000000"` as 18-decimal fixed point, exactly; anything else is an error. */
function fixedPoint(raw: unknown, path: string): bigint {
  const text = v.string(raw, path);
  const match = FIXED_POINT.exec(text);
  if (!match) throw new UnexpectedResponseError(path, 'expected a non-negative decimal');
  const [, whole = '', fraction = ''] = match;
  return BigInt(whole + fraction.padEnd(FIXED_POINT_DIGITS, '0'));
}

/** `{ [key]: coin }` for a readable `{ denom, amount }` param, `{}` for anything else. */
function paramCoin<K extends string>(
  params: Record<string, unknown>,
  key: K,
): Partial<Record<K, CoinAmount>> {
  const path = `params.${key}`;
  try {
    const coin = v.object(v.field(params, key, 'params'), path);
    const denom = v.string(v.field(coin, 'denom', path), `${path}.denom`);
    const amount = amountOf(v.field(coin, 'amount', path), `${path}.amount`);
    if (denom === '') return {};
    return { [key]: { denom, amount } } as Partial<Record<K, CoinAmount>>;
  } catch {
    return {};
  }
}

/** The first readable coin param among `keys`, the names a param may have on the wire. */
function paramCoinOf(params: Record<string, unknown>, ...keys: string[]): CoinAmount | undefined {
  for (const key of keys) {
    const coin = paramCoin(params, key)[key];
    if (coin) return coin;
  }
  return undefined;
}

/** More digits than any amount the chain can hold (a 256-bit integer has 78). */
const MAX_AMOUNT_DIGITS = 78;
/** The shape the chain allows for a denom. */
const DENOM = /^[a-zA-Z][a-zA-Z0-9/:._-]{2,127}$/;

/** An unsigned amount sent as a decimal string, no longer than the chain can hold. */
function amountOf(raw: unknown, path: string): bigint {
  if (typeof raw === 'string' && raw.length > MAX_AMOUNT_DIGITS)
    throw new UnexpectedResponseError(path, 'expected a shorter amount');
  return v.uintString(raw, path);
}

function denomOf(raw: unknown, path: string): string {
  const denom = v.string(raw, path);
  if (!DENOM.test(denom)) throw new UnexpectedResponseError(path, 'expected a denom');
  return denom;
}

/** A `uint32` field: a JSON number, or a decimal string as some encoders write it. */
function uint32Of(raw: unknown, path: string): number {
  const value = v.safeInteger(
    typeof raw === 'string' && /^\d{1,10}$/.test(raw) ? Number(raw) : raw,
    path,
  );
  if (value < 0 || value > 0xffff_ffff)
    throw new UnexpectedResponseError(path, 'expected a uint32');
  return value;
}

const DAO_DESTINATIONS: Readonly<Record<string, DaoFundsDestination>> = {
  BURN: 'burn',
  '0': 'burn',
  TREASURY: 'treasury',
  '1': 'treasury',
};

const DAO_REFUNDS: Readonly<Record<string, DaoDepositRefund>> = {
  ALWAYS: 'always',
  '0': 'always',
  ONLY_PASSED: 'only-passed',
  '1': 'only-passed',
  NEVER: 'never',
  '2': 'never',
};

/** An enum the gateway writes by name, or by number as some encoders do; anything else throws. */
function enumOf<T>(values: Readonly<Record<string, T>>, raw: unknown, path: string): T {
  const key = typeof raw === 'number' && Number.isSafeInteger(raw) ? String(raw) : raw;
  const value = typeof key === 'string' && Object.hasOwn(values, key) ? values[key] : undefined;
  if (value === undefined) throw new UnexpectedResponseError(path, 'expected a known value');
  return value;
}

/** An optional coin of a DAO config: null when absent or zero, an error when unreadable. */
function daoCoinOf(config: Record<string, unknown>, key: string, path: string): CoinAmount | null {
  const raw = config[key];
  if (raw === undefined || raw === null) return null;
  const coin = v.object(raw, path);
  const amount = amountOf(v.field(coin, 'amount', path), `${path}.amount`);
  if (amount === 0n) return null;
  return { denom: denomOf(v.field(coin, 'denom', path), `${path}.denom`), amount };
}

/**
 * The query parameters of a list page of one item that starts at `key`, the item's key in the
 * module's store: the item itself when it exists, else the one after it.
 */
function pageAt(key: string): string {
  const encoded = bytesToBase64(new TextEncoder().encode(key));
  return `pagination.key=${encodeURIComponent(encoded)}&pagination.limit=1`;
}

export class RestChainClient implements ChainClient {
  constructor(
    private readonly transport: HttpTransport,
    private readonly network: Network,
    private readonly options: ChainClientOptions = {},
  ) {}

  async account(address: string): Promise<ChainAccount | null> {
    const body = await this.getJson(
      `/cosmos/auth/v1beta1/accounts/${encodeURIComponent(address)}`,
      true,
    );
    if (body === null) return null;
    const account = v.object(v.field(v.object(body, '$'), 'account', '$'), 'account');
    const type = v.string(v.field(account, '@type', 'account'), 'account.@type');
    if (type !== BASE_ACCOUNT) {
      if (type.length > MAX_TYPE_URL_LENGTH || !ACCOUNT_TYPE_URL.test(type)) {
        throw new UnexpectedResponseError('account.@type', 'expected an account type URL');
      }
      throw new UnsupportedAccountError(type);
    }
    const pubKey = v.nullable(
      v.field(account, 'pub_key', 'account'),
      'account.pub_key',
      (raw, path) => {
        const key = v.object(raw, path);
        const keyType = v.string(v.field(key, '@type', path), `${path}.@type`);
        if (keyType !== SECP256K1_PUBKEY)
          throw new UnexpectedResponseError(`${path}.@type`, `unsupported key type ${keyType}`);
        return v.base64(v.field(key, 'key', path), `${path}.key`);
      },
    );
    return {
      accountNumber: v.uintString(
        v.field(account, 'account_number', 'account'),
        'account.account_number',
      ),
      sequence: v.uintString(v.field(account, 'sequence', 'account'), 'account.sequence'),
      pubKey,
    };
  }

  async balances(address: string): Promise<Map<string, bigint>> {
    const coins = await this.paginate(
      `/cosmos/bank/v1beta1/balances/${encodeURIComponent(address)}`,
      'balances',
      (raw, path) => {
        const coin = v.object(raw, path);
        return {
          denom: v.string(v.field(coin, 'denom', path), `${path}.denom`),
          amount: v.uintString(v.field(coin, 'amount', path), `${path}.amount`),
        };
      },
      MAX_BALANCES,
    );
    return new Map(coins.map((c) => [c.denom, c.amount]));
  }

  async balance(address: string, denom: string): Promise<bigint> {
    // The query form: a denom with a slash cannot be a path parameter.
    const body = await this.getJson(
      `/cosmos/bank/v1beta1/balances/${encodeURIComponent(address)}/by_denom?denom=${encodeURIComponent(denom)}`,
    );
    const coin = v.object(v.field(v.object(body, '$'), 'balance', '$'), 'balance');
    return v.uintString(v.field(coin, 'amount', 'balance'), 'balance.amount');
  }

  async supply(denom: string): Promise<bigint> {
    const body = await this.getJson(
      `/cosmos/bank/v1beta1/supply/by_denom?denom=${encodeURIComponent(denom)}`,
    );
    const amount = v.object(v.field(v.object(body, '$'), 'amount', '$'), 'amount');
    return v.uintString(v.field(amount, 'amount', 'amount'), 'amount.amount');
  }

  async denomMetadata(denom: string): Promise<DenomMetadata | null> {
    const body = await this.getJson(
      `/cosmos/bank/v1beta1/denoms_metadata_by_query_string?denom=${encodeURIComponent(denom)}`,
      true,
    );
    if (body === null) return null;
    const meta = v.object(v.field(v.object(body, '$'), 'metadata', '$'), 'metadata');
    const display = v.string(v.field(meta, 'display', 'metadata'), 'metadata.display');
    const units = v.arrayOf(
      v.field(meta, 'denom_units', 'metadata'),
      'metadata.denom_units',
      (raw, path) => {
        const unit = v.object(raw, path);
        return {
          denom: v.string(v.field(unit, 'denom', path), `${path}.denom`),
          exponent: v.exponent(v.field(unit, 'exponent', path), `${path}.exponent`),
        };
      },
    );
    const displayUnit = units.find((u) => u.denom === display);
    if (!displayUnit) {
      throw new UnexpectedResponseError(
        'metadata.denom_units',
        `no unit named by display "${display}"`,
      );
    }
    return {
      name: v.string(v.field(meta, 'name', 'metadata'), 'metadata.name'),
      symbol: v.string(v.field(meta, 'symbol', 'metadata'), 'metadata.symbol'),
      display,
      exponent: displayUnit.exponent,
      description: v.string(v.field(meta, 'description', 'metadata'), 'metadata.description'),
    };
  }

  async denomBranding(denom: string): Promise<DenomBranding | null> {
    const body = await this.getJson(
      `/bze/tokenfactory/denom_branding?denom=${encodeURIComponent(denom)}`,
      true,
    );
    if (body === null) return null;
    const branding = v.object(v.field(v.object(body, '$'), 'branding', '$'), 'branding');
    const palette = (key: 'light' | 'dark'): Palette => {
      const path = `branding.${key}`;
      const p = v.object(v.field(branding, key, 'branding'), path);
      const color = (name: keyof Palette): string => {
        const value = v.string(v.field(p, name, path), `${path}.${name}`);
        if (!/^#[0-9A-Fa-f]{6}$/.test(value))
          throw new UnexpectedResponseError(`${path}.${name}`, 'expected #RRGGBB');
        return value;
      };
      return {
        background: color('background'),
        text: color('text'),
        primary: color('primary'),
        secondary: color('secondary'),
      };
    };
    return {
      font: font(v.field(branding, 'font', 'branding')),
      light: palette('light'),
      dark: palette('dark'),
    };
  }

  async feeParams(): Promise<FeeParams> {
    const body = await this.getJson('/bze/txfeecollector/params');
    const params = v.object(v.field(v.object(body, '$'), 'params', '$'), 'params');
    // The module's JSON names are PascalCase on the wire.
    const fee = v.object(
      v.field(params, 'ValidatorMinGasFee', 'params'),
      'params.ValidatorMinGasFee',
    );
    return {
      minGasPrice: {
        denom: v.string(
          v.field(fee, 'denom', 'params.ValidatorMinGasFee'),
          'params.ValidatorMinGasFee.denom',
        ),
        amount: v.decimalString(
          v.field(fee, 'amount', 'params.ValidatorMinGasFee'),
          'params.ValidatorMinGasFee.amount',
        ),
      },
    };
  }

  async tradebinParams(): Promise<TradebinParams> {
    const body = await this.getJson('/bze/tradebin/params');
    const params = v.object(v.field(v.object(body, '$'), 'params', '$'), 'params');
    // Mixed naming on the wire: `native_denom` is snake_case, the threshold camelCase.
    return {
      nativeDenom: v.string(v.field(params, 'native_denom', 'params'), 'params.native_denom'),
      minNativeLiquidityForModuleSwap: v.uintString(
        v.field(params, 'minNativeLiquidityForModuleSwap', 'params'),
        'params.minNativeLiquidityForModuleSwap',
      ),
      // The fees only inform a review: one that cannot be read is left out, not an error.
      ...paramCoin(params, 'createMarketFee'),
      ...paramCoin(params, 'marketMakerFee'),
      ...paramCoin(params, 'marketTakerFee'),
    };
  }

  async tokenFactoryParams(): Promise<TokenFactoryParams> {
    const body = await this.getJson('/bze/tokenfactory/params');
    const params = v.object(v.field(v.object(body, '$'), 'params', '$'), 'params');
    const fee = paramCoin(params, 'create_denom_fee').create_denom_fee;
    return fee ? { createDenomFee: fee } : {};
  }

  async denomConfig(denom: string): Promise<DenomConfig> {
    if (!denom.startsWith(FACTORY_PREFIX)) return NO_DENOM_CONFIG;
    try {
      const body = await this.getJson(
        `/bze/tokenfactory/denom_config?denom=${encodeURIComponent(denom)}`,
        true,
      );
      if (body === null) return NO_DENOM_CONFIG;
      const config = v.object(v.field(v.object(body, '$'), 'config', '$'), 'config');
      return {
        transferFee: fixedPoint(v.field(config, 'transfer_fee', 'config'), 'config.transfer_fee'),
        gasSurcharge: capped(
          fixedPoint(v.field(config, 'gas_surcharge', 'config'), 'config.gas_surcharge'),
        ),
      };
    } catch {
      // A node before v8.3.0 answers 501 and has no surcharge; any other failure is read the
      // same way, as the chain's rule before configs existed.
      return NO_DENOM_CONFIG;
    }
  }

  liquidityPools(): Promise<Pool[]> {
    return this.paginate('/bze/tradebin/all_liquidity_pools', 'list', (raw, path) => {
      const pool = v.object(raw, path);
      const result: Pool = {
        id: v.string(v.field(pool, 'id', path), `${path}.id`),
        base: v.string(v.field(pool, 'base', path), `${path}.base`),
        quote: v.string(v.field(pool, 'quote', path), `${path}.quote`),
        reserveBase: v.uintString(v.field(pool, 'reserve_base', path), `${path}.reserve_base`),
        reserveQuote: v.uintString(v.field(pool, 'reserve_quote', path), `${path}.reserve_quote`),
      };
      if ('halted' in pool) result.halted = v.boolean(pool.halted, `${path}.halted`);
      return result;
    });
  }

  haltedDenoms(): Promise<string[]> {
    return this.paginate('/bze/tradebin/halted_denoms', 'denoms', v.string);
  }

  markets(): Promise<Market[]> {
    // The wire has no id field: the chain derives it as base + "/" + quote.
    return this.paginate('/bze/tradebin/all_markets', 'market', (raw, path) => {
      const market = v.object(raw, path);
      const base = v.string(v.field(market, 'base', path), `${path}.base`);
      const quote = v.string(v.field(market, 'quote', path), `${path}.quote`);
      return { id: `${base}/${quote}`, base, quote };
    });
  }

  async marketOrder(
    marketId: string,
    orderType: OrderType,
    orderId: string,
  ): Promise<MarketOrder | null> {
    const body = await this.getJson(
      `/bze/tradebin/market_order?market=${encodeURIComponent(marketId)}` +
        `&order_type=${orderType}&order_id=${encodeURIComponent(orderId)}`,
      true,
    );
    if (body === null) return null;
    const order = v.object(v.field(v.object(body, '$'), 'order', '$'), 'order');
    const type = v.string(v.field(order, 'order_type', 'order'), 'order.order_type');
    if (type !== 'buy' && type !== 'sell')
      throw new UnexpectedResponseError('order.order_type', `unknown order type ${type}`);
    return {
      id: v.string(v.field(order, 'id', 'order'), 'order.id'),
      marketId: v.string(v.field(order, 'market_id', 'order'), 'order.market_id'),
      orderType: type,
      amount: v.uintString(v.field(order, 'amount', 'order'), 'order.amount'),
      price: v.decimalString(v.field(order, 'price', 'order'), 'order.price'),
      owner: v.string(v.field(order, 'owner', 'order'), 'order.owner'),
    };
  }

  async stakingReward(rewardId: string): Promise<StakingRewardInfo | null> {
    const body = await this.getJson(
      `/bze/rewards/staking_reward/${encodeURIComponent(rewardId)}`,
      true,
    );
    if (body === null) return null;
    const p = 'staking_reward';
    const reward = v.object(v.field(v.object(body, '$'), p, '$'), p);
    const id = v.string(v.field(reward, 'reward_id', p), `${p}.reward_id`);
    if (id !== rewardId) throw new UnexpectedResponseError(`${p}.reward_id`, 'another reward');
    return {
      rewardId: id,
      prizeAmount: amountOf(v.field(reward, 'prize_amount', p), `${p}.prize_amount`),
      prizeDenom: denomOf(v.field(reward, 'prize_denom', p), `${p}.prize_denom`),
      stakingDenom: denomOf(v.field(reward, 'staking_denom', p), `${p}.staking_denom`),
      duration: uint32Of(v.field(reward, 'duration', p), `${p}.duration`),
      payouts: uint32Of(v.field(reward, 'payouts', p), `${p}.payouts`),
      minStake: amountOf(v.field(reward, 'min_stake', p), `${p}.min_stake`),
      lock: uint32Of(v.field(reward, 'lock', p), `${p}.lock`),
    };
  }

  async rewardSchedule(
    stakingDenom: string,
    scheduleId: string,
  ): Promise<RewardScheduleInfo | null> {
    // A denom's schedules are kept by id, each under `id + "\0"`: a page of one that starts
    // there holds the schedule when it exists.
    const path =
      `/bze/rewards/denom_reward_schedules?denom=${encodeURIComponent(stakingDenom)}&` +
      pageAt(`${scheduleId}\u0000`);
    const body = v.object(await this.getJson(path), '$');
    const [raw] = v.array(v.field(body, 'list', '$'), 'list');
    if (raw === undefined) return null;
    const p = 'list.0';
    const schedule = v.object(raw, p);
    const id = v.string(v.field(schedule, 'schedule_id', p), `${p}.schedule_id`);
    const denom = v.string(v.field(schedule, 'staking_denom', p), `${p}.staking_denom`);
    // The next schedule, or one of another denom: the one asked for is not there.
    if (id !== scheduleId || denom !== stakingDenom) return null;
    return {
      scheduleId: id,
      stakingDenom: denom,
      prizeDenom: denomOf(v.field(schedule, 'prize_denom', p), `${p}.prize_denom`),
      dailyAmount: amountOf(v.field(schedule, 'daily_amount', p), `${p}.daily_amount`),
      duration: uint32Of(v.field(schedule, 'duration', p), `${p}.duration`),
      payouts: uint32Of(v.field(schedule, 'payouts', p), `${p}.payouts`),
    };
  }

  async raffle(denom: string): Promise<RaffleInfo | null> {
    // Raffles are kept by denom: a page of one that starts at the denom holds its raffle.
    const body = v.object(await this.getJson(`/bze/burner/raffles?${pageAt(denom)}`), '$');
    const [raw] = v.array(v.field(body, 'list', '$'), 'list');
    if (raw === undefined) return null;
    const raffle = v.object(raw, 'list.0');
    const found = v.string(v.field(raffle, 'denom', 'list.0'), 'list.0.denom');
    if (found !== denom) return null;
    return {
      denom: found,
      ticketPrice: amountOf(v.field(raffle, 'ticket_price', 'list.0'), 'list.0.ticket_price'),
    };
  }

  async rewardsParams(): Promise<RewardsParams> {
    const body = await this.getJson('/bze/rewards/params');
    const params = v.object(v.field(v.object(body, '$'), 'params', '$'), 'params');
    // The fees only inform a review: one that cannot be read is left out, not an error. Both
    // spellings are read, as the module declares one name in its proto and another for JSON.
    const fees: [keyof RewardsParams, string][] = [
      ['createStakingRewardFee', 'create_staking_reward_fee'],
      ['createTradingRewardFee', 'create_trading_reward_fee'],
      ['createDenomRewardFee', 'create_denom_reward_fee'],
      ['createDenomRewardPrizeFee', 'create_denom_reward_prize_fee'],
      ['addDenomRewardScheduleFee', 'add_denom_reward_schedule_fee'],
    ];
    const result: RewardsParams = {};
    for (const [name, snake] of fees) {
      const coin = paramCoinOf(params, name, snake);
      if (coin) result[name] = coin;
    }
    return result;
  }

  async cointrunkParams(): Promise<CointrunkParams> {
    const body = await this.getJson('/bze/cointrunk/params');
    const params = v.object(v.field(v.object(body, '$'), 'params', '$'), 'params');
    const cost = paramCoinOf(params, 'anon_article_cost', 'anonArticleCost');
    return cost ? { anonArticleCost: cost } : {};
  }

  async publisher(address: string): Promise<PublisherInfo | null> {
    const body = await this.getJson(
      `/bze/cointrunk/publisher/${encodeURIComponent(address)}`,
      true,
    );
    if (body === null) return null;
    const publisher = v.object(v.field(v.object(body, '$'), 'publisher', '$'), 'publisher');
    const found = v.string(v.field(publisher, 'address', 'publisher'), 'publisher.address');
    if (found !== address)
      throw new UnexpectedResponseError('publisher.address', 'another address');
    return {
      address: found,
      active: v.boolean(v.field(publisher, 'active', 'publisher'), 'publisher.active'),
    };
  }

  async dao(daoId: bigint): Promise<DaoInfo | null> {
    const body = await this.getJson(`/bze/dao/dao/${daoId.toString()}`, true);
    if (body === null) return null;
    const dao = v.object(v.field(v.object(body, '$'), 'dao', '$'), 'dao');
    const id = amountOf(v.field(dao, 'id', 'dao'), 'dao.id');
    if (id !== daoId) throw new UnexpectedResponseError('dao.id', 'another DAO');
    const config = v.object(v.field(dao, 'config', 'dao'), 'dao.config');
    const at = (name: string) => v.field(config, name, 'dao.config');
    return {
      id,
      address: v.string(v.field(dao, 'address', 'dao'), 'dao.address'),
      proposalCost: daoCoinOf(config, 'proposal_cost', 'dao.config.proposal_cost'),
      proposalDeposit: daoCoinOf(config, 'proposal_deposit', 'dao.config.proposal_deposit'),
      costDestination: enumOf(
        DAO_DESTINATIONS,
        at('cost_destination'),
        'dao.config.cost_destination',
      ),
      depositRefund: enumOf(
        DAO_REFUNDS,
        at('deposit_refund_policy'),
        'dao.config.deposit_refund_policy',
      ),
      keptDepositDestination: enumOf(
        DAO_DESTINATIONS,
        at('kept_deposit_destination'),
        'dao.config.kept_deposit_destination',
      ),
    };
  }

  async daoParams(): Promise<DaoParams> {
    const body = await this.getJson('/bze/dao/params');
    const params = v.object(v.field(v.object(body, '$'), 'params', '$'), 'params');
    const fee = paramCoinOf(params, 'dao_creation_fee', 'daoCreationFee');
    return fee ? { daoCreationFee: fee } : {};
  }

  async denomReward(stakingDenom: string): Promise<DenomRewardInfo | null> {
    const body = await this.getJson(
      `/bze/rewards/denom_reward?denom=${encodeURIComponent(stakingDenom)}`,
      true,
    );
    if (body === null) return null;
    const p = 'denom_reward';
    const reward = v.object(v.field(v.object(body, '$'), p, '$'), p);
    const denom = v.string(v.field(reward, 'staking_denom', p), `${p}.staking_denom`);
    if (denom !== stakingDenom)
      throw new UnexpectedResponseError(`${p}.staking_denom`, 'another token');
    return {
      stakingDenom: denom,
      lock: uint32Of(v.field(reward, 'lock', p), `${p}.lock`),
      minStake: amountOf(v.field(reward, 'min_stake', p), `${p}.min_stake`),
    };
  }

  async latestHeight(): Promise<bigint> {
    const body = v.object(await this.getJson('/cosmos/base/tendermint/v1beta1/blocks/latest'), '$');
    const block = v.object(v.field(body, 'block', '$'), 'block');
    const header = v.object(v.field(block, 'header', 'block'), 'block.header');
    return v.uintString(v.field(header, 'height', 'block.header'), 'block.header.height');
  }

  async simulate(txBytes: Uint8Array): Promise<SimulationResult> {
    const res = await this.transport.request({
      method: 'POST',
      url: this.url('/cosmos/tx/v1beta1/simulate'),
      body: JSON.stringify({ tx_bytes: bytesToBase64(txBytes) }),
    });
    if (res.status !== 200)
      throw new SimulationError(
        v.nodeError(res.body)?.message ?? `HTTP ${String(res.status)}`,
        res.status,
      );
    const body = v.object(v.parseJson(res.body), '$');
    const info = v.object(v.field(body, 'gas_info', '$'), 'gas_info');
    return { gasUsed: v.uintString(v.field(info, 'gas_used', 'gas_info'), 'gas_info.gas_used') };
  }

  async broadcast(txBytes: Uint8Array): Promise<BroadcastResult> {
    const res = await this.transport.request({
      method: 'POST',
      url: this.url('/cosmos/tx/v1beta1/txs'),
      body: JSON.stringify({ tx_bytes: bytesToBase64(txBytes), mode: 'BROADCAST_MODE_SYNC' }),
    });
    if (res.status !== 200) {
      // A 4xx gateway error means the request was refused before the node saw
      // the tx. Anything else (502/504, an HTML page) leaves the outcome unknown.
      const refusal = res.status >= 400 && res.status < 500 ? v.nodeError(res.body) : null;
      if (refusal === null)
        throw new HttpStatusError(res.status, this.url('/cosmos/tx/v1beta1/txs'));
      throw new BroadcastError(refusal.code, 'grpc-gateway', refusal.message);
    }
    const body = v.object(v.parseJson(res.body), '$');
    const tx = v.object(v.field(body, 'tx_response', '$'), 'tx_response');
    const code = v.safeInteger(v.field(tx, 'code', 'tx_response'), 'tx_response.code');
    if (code !== 0) {
      throw new BroadcastError(
        code,
        'codespace' in tx ? v.string(tx.codespace, 'tx_response.codespace') : '',
        'raw_log' in tx ? v.string(tx.raw_log, 'tx_response.raw_log') : '',
      );
    }
    return { txHash: v.string(v.field(tx, 'txhash', 'tx_response'), 'tx_response.txhash') };
  }

  async waitForTx(txHash: string, options: WaitForTxOptions): Promise<TxResult> {
    const { clock, intervalMs = 1000, timeoutMs = 60_000 } = options;
    const deadline = clock.now() + timeoutMs;
    for (;;) {
      let body: unknown;
      try {
        body = await this.getJson(`/cosmos/tx/v1beta1/txs/${encodeURIComponent(txHash)}`, true);
      } catch (e) {
        // A flaky node does not mean the tx is lost: keep polling until the deadline.
        const transient =
          e instanceof TransportError || (e instanceof HttpStatusError && e.status >= 500);
        if (!transient) throw e;
        body = null;
      }
      if (body !== null) {
        const tx = v.object(v.field(v.object(body, '$'), 'tx_response', '$'), 'tx_response');
        return {
          height: v.uintString(v.field(tx, 'height', 'tx_response'), 'tx_response.height'),
          code: v.safeInteger(v.field(tx, 'code', 'tx_response'), 'tx_response.code'),
          rawLog: v.string(v.field(tx, 'raw_log', 'tx_response'), 'tx_response.raw_log'),
          gasUsed: v.uintString(v.field(tx, 'gas_used', 'tx_response'), 'tx_response.gas_used'),
        };
      }
      if (clock.now() + intervalMs > deadline) throw new TxTimeoutError(txHash, timeoutMs);
      await clock.sleep(intervalMs);
    }
  }

  private url(path: string): string {
    return this.network.rest + path;
  }

  /** GET and parse; with `allowNotFound` a 404 gives `null`, otherwise any non-200 throws. */
  private async getJson(path: string, allowNotFound = false): Promise<unknown> {
    const url = this.url(path);
    const res = await this.transport.request({ method: 'GET', url });
    if (allowNotFound && res.status === 404 && v.nodeError(res.body)?.code === GRPC_NOT_FOUND)
      return null;
    if (res.status !== 200) throw new HttpStatusError(res.status, url);
    return v.parseJson(res.body);
  }

  /**
   * Collects `listField` across pages by following `pagination.next_key`. With `maxItems`, the
   * list stops there instead of reading on.
   */
  private async paginate<T>(
    path: string,
    listField: string,
    read: (item: unknown, path: string) => T,
    maxItems?: number,
  ): Promise<T[]> {
    const items: T[] = [];
    const seen = new Set<string>();
    let key: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const params: string[] = [];
      if (this.options.pageLimit !== undefined)
        params.push(`pagination.limit=${String(this.options.pageLimit)}`);
      if (key !== null) params.push(`pagination.key=${encodeURIComponent(key)}`);
      const sep = path.includes('?') ? '&' : '?';
      const body = v.object(
        await this.getJson(params.length ? `${path}${sep}${params.join('&')}` : path),
        '$',
      );
      items.push(...v.arrayOf(v.field(body, listField, '$'), listField, read));
      if (maxItems !== undefined && items.length >= maxItems) return items.slice(0, maxItems);

      const pagination = body.pagination;
      key = null;
      if (pagination !== undefined && pagination !== null) {
        const next = v.object(pagination, 'pagination').next_key;
        key = next === undefined || next === null ? null : v.string(next, 'pagination.next_key');
      }
      if (key === null || key === '') return items;
      if (seen.has(key)) throw new UnexpectedResponseError('pagination.next_key', 'repeated key');
      seen.add(key);
    }
    throw new UnexpectedResponseError(
      'pagination.next_key',
      `more than ${String(MAX_PAGES)} pages`,
    );
  }
}

/** The chain only accepts font slugs of this shape; anything else is not a font id. */
function font(raw: unknown): string {
  const value = v.string(raw, 'branding.font');
  if (!/^[a-z0-9-]{1,32}$/.test(value))
    throw new UnexpectedResponseError('branding.font', 'expected a font slug');
  return value;
}
