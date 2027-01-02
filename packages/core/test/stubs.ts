import { vi } from 'vitest';
import { NO_DENOM_CONFIG, type Cache, type ChainClient, type ScanClient } from '../src/index';

function notStubbed(name: string): () => never {
  return () => {
    throw new Error(`${name} was not stubbed`);
  };
}

/** A `ChainClient` whose methods all throw unless the test supplies them. */
export function stubChain(overrides: Partial<ChainClient> = {}): ChainClient {
  return {
    account: vi.fn(notStubbed('account')),
    balances: vi.fn(notStubbed('balances')),
    balance: vi.fn(notStubbed('balance')),
    supply: vi.fn(notStubbed('supply')),
    denomMetadata: vi.fn(notStubbed('denomMetadata')),
    denomBranding: vi.fn(notStubbed('denomBranding')),
    feeParams: vi.fn(notStubbed('feeParams')),
    tradebinParams: vi.fn(notStubbed('tradebinParams')),
    tokenFactoryParams: vi.fn(notStubbed('tokenFactoryParams')),
    // Like a node before v8.3.0: no token has a config unless the test says otherwise.
    denomConfig: vi.fn().mockResolvedValue(NO_DENOM_CONFIG),
    liquidityPools: vi.fn(notStubbed('liquidityPools')),
    haltedDenoms: vi.fn(notStubbed('haltedDenoms')),
    markets: vi.fn(notStubbed('markets')),
    marketOrder: vi.fn(notStubbed('marketOrder')),
    stakingReward: vi.fn(notStubbed('stakingReward')),
    rewardSchedule: vi.fn(notStubbed('rewardSchedule')),
    raffle: vi.fn(notStubbed('raffle')),
    rewardsParams: vi.fn(notStubbed('rewardsParams')),
    cointrunkParams: vi.fn(notStubbed('cointrunkParams')),
    publisher: vi.fn(notStubbed('publisher')),
    dao: vi.fn(notStubbed('dao')),
    daoParams: vi.fn(notStubbed('daoParams')),
    denomReward: vi.fn(notStubbed('denomReward')),
    latestHeight: vi.fn(notStubbed('latestHeight')),
    simulate: vi.fn(notStubbed('simulate')),
    broadcast: vi.fn(notStubbed('broadcast')),
    waitForTx: vi.fn(notStubbed('waitForTx')),
    ...overrides,
  };
}

export function stubScan(overrides: Partial<ScanClient> = {}): ScanClient {
  return {
    token: vi.fn(notStubbed('token')),
    // Most tests are not about logos: Scan lists no asset unless the test says otherwise.
    asset: vi.fn().mockResolvedValue(null),
    // Nothing is verified unless the test says otherwise.
    assets: vi.fn().mockResolvedValue([]),
    activity: vi.fn(notStubbed('activity')),
    ...overrides,
  };
}

/** An in-memory `Cache` that records TTLs and does not expire anything itself. */
export class MemoryCache implements Cache {
  readonly store = new Map<string, unknown>();
  readonly ttls = new Map<string, number>();

  get(key: string): Promise<unknown> {
    return Promise.resolve(this.store.get(key));
  }

  set(key: string, value: unknown, ttlMs: number): Promise<void> {
    this.store.set(key, value);
    this.ttls.set(key, ttlMs);
    return Promise.resolve();
  }
}
