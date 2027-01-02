import { describe, expect, expectTypeOf, it } from 'vitest';
import accountMain from '../../test/fixtures/rest/mainnet/account.json';
import balancesMain from '../../test/fixtures/rest/mainnet/balances.json';
import balancesPage1 from '../../test/fixtures/rest/mainnet/balances-page1.json';
import balancesPage2 from '../../test/fixtures/rest/mainnet/balances-page2.json';
import broadcastError from '../../test/fixtures/rest/mainnet/broadcast-error.json';
import brandingMissing from '../../test/fixtures/rest/mainnet/denom-branding-missing.json';
import denomConfigMain from '../../test/fixtures/rest/mainnet/denom-config.json';
import denomConfigOld from '../../test/fixtures/rest/mainnet/denom-config-not-implemented.json';
import marketOrderMain from '../../test/fixtures/rest/mainnet/market-order.json';
import marketOrderMissing from '../../test/fixtures/rest/mainnet/market-order-missing.json';
import marketsMain from '../../test/fixtures/rest/mainnet/markets.json';
import marketsPage1 from '../../test/fixtures/rest/mainnet/markets-page1.json';
import marketsPage2 from '../../test/fixtures/rest/mainnet/markets-page2.json';
import metadataMain from '../../test/fixtures/rest/mainnet/denom-metadata.json';
import metadataMissing from '../../test/fixtures/rest/mainnet/denom-metadata-missing.json';
import feeParamsMain from '../../test/fixtures/rest/mainnet/fee-params.json';
import haltedMain from '../../test/fixtures/rest/mainnet/halted-denoms.json';
import poolsMain from '../../test/fixtures/rest/mainnet/liquidity-pools.json';
import poolsPage1 from '../../test/fixtures/rest/mainnet/liquidity-pools-page1.json';
import poolsPage2 from '../../test/fixtures/rest/mainnet/liquidity-pools-page2.json';
import simulateError from '../../test/fixtures/rest/mainnet/simulate-error.json';
import supplyMain from '../../test/fixtures/rest/mainnet/supply.json';
import tradebinMain from '../../test/fixtures/rest/mainnet/tradebin-params.json';
import tokenFactoryMain from '../../test/fixtures/rest/mainnet/tokenfactory-params.json';
import txMain from '../../test/fixtures/rest/mainnet/tx.json';
import txMissing from '../../test/fixtures/rest/mainnet/tx-missing.json';
import accountTest from '../../test/fixtures/rest/testnet/account.json';
import brandingTest from '../../test/fixtures/rest/testnet/denom-branding.json';
import { FakeClock, json, MockTransport, reply, type Fixture } from '../../test/support';
import {
  balancesMayBeCut,
  BroadcastError,
  HttpStatusError,
  MAINNET,
  MAX_BALANCES,
  NO_DENOM_CONFIG,
  RestChainClient,
  SimulationError,
  TESTNET,
  TransportError,
  TxTimeoutError,
  UnexpectedResponseError,
  UnsupportedAccountError,
  withBalancesOf,
  type ChainClient,
  type HttpTransport,
} from '../index';

const f = (x: unknown) => x as Fixture;

function mainnet(): MockTransport {
  return new MockTransport(MAINNET.rest);
}

describe('RestChainClient.account', () => {
  it('reads number and sequence, with a null pubkey for an account that never sent', async () => {
    const t = mainnet().replay(f(accountMain));
    const address = accountMain.path.split('/').pop() ?? '';
    const account = await new RestChainClient(t, MAINNET).account(address);
    expect(account).toEqual({ accountNumber: 11706n, sequence: 0n, pubKey: null });
  });

  it('decodes the pubkey of an account that has one', async () => {
    const body = structuredClone(accountTest.body);
    body.account.pub_key = {
      '@type': '/cosmos.crypto.secp256k1.PubKey',
      key: btoa(String.fromCharCode(...new Uint8Array(33).fill(7))),
    };
    const t = new MockTransport(TESTNET.rest).on('GET', accountTest.path, json(200, body));
    const account = await new RestChainClient(t, TESTNET).account(body.account.address);
    expect(account?.pubKey).toEqual(new Uint8Array(33).fill(7));
  });

  it('is null on 404', async () => {
    const t = mainnet().on(
      'GET',
      '/cosmos/auth/v1beta1/accounts/bze1new',
      json(404, { code: 5, message: 'not found', details: [] }),
    );
    expect(await new RestChainClient(t, MAINNET).account('bze1new')).toBeNull();
  });

  /** The base account every other account type nests: here, nowhere at the top level. */
  const base = { address: 'bze1x', pub_key: null, account_number: '11706', sequence: '4' };
  const vesting = (endTime: string) => ({
    base_account: base,
    original_vesting: [{ denom: 'ubze', amount: '1000000' }],
    delegated_free: [],
    delegated_vesting: [],
    end_time: endTime,
  });
  /** Vesting accounts as a node answers them, the base fields under `base_vesting_account`. */
  const vestingAccounts: [string, Record<string, unknown>][] = [
    [
      'ContinuousVestingAccount',
      { base_vesting_account: vesting('1798761600'), start_time: '1767225600' },
    ],
    ['DelayedVestingAccount', { base_vesting_account: vesting('1798761600') }],
    [
      'PeriodicVestingAccount',
      {
        base_vesting_account: vesting('1798761600'),
        start_time: '1767225600',
        vesting_periods: [{ length: '31536000', amount: [{ denom: 'ubze', amount: '1000000' }] }],
      },
    ],
    ['PermanentLockedAccount', { base_vesting_account: vesting('0') }],
  ];
  const answering = (account: Record<string, unknown>) =>
    mainnet().on('GET', '/cosmos/auth/v1beta1/accounts/bze1x', json(200, { account }));

  it('names a vesting account as such, not as a malformed answer', async () => {
    for (const [kind, fields] of vestingAccounts) {
      const type = `/cosmos.vesting.v1beta1.${kind}`;
      const t = answering({ '@type': type, ...fields });
      const read = new RestChainClient(t, MAINNET).account('bze1x');
      await expect(read).rejects.toBeInstanceOf(UnsupportedAccountError);
      await expect(read).rejects.not.toBeInstanceOf(UnexpectedResponseError);
      await expect(read).rejects.toMatchObject({ accountType: type, vesting: true });
    }
  });

  it('rejects any other account type than BaseAccount as unsupported, not vesting', async () => {
    const type = '/cosmos.auth.v1beta1.ModuleAccount';
    const t = answering({
      '@type': type,
      base_account: base,
      name: 'distribution',
      permissions: [],
    });
    const read = new RestChainClient(t, MAINNET).account('bze1x');
    await expect(read).rejects.toBeInstanceOf(UnsupportedAccountError);
    await expect(read).rejects.toMatchObject({ accountType: type, vesting: false });
  });

  it('treats an @type that is not an account type URL as a malformed answer', async () => {
    for (const type of [
      '',
      'not a type',
      'cosmos.vesting.v1beta1.DelayedVestingAccount',
      '/cosmos..DelayedVestingAccount',
      '/cosmos.vesting.v1beta1.DelayedVestingAccount ',
      `/cosmos.${'a'.repeat(200)}.DelayedVestingAccount`,
    ]) {
      const t = answering({ '@type': type, base_vesting_account: vesting('1798761600') });
      const read = new RestChainClient(t, MAINNET).account('bze1x');
      await expect(read).rejects.not.toBeInstanceOf(UnsupportedAccountError);
      await expect(read).rejects.toThrow(
        expect.objectContaining({
          name: 'UnexpectedResponseError',
          path: 'account.@type',
        }) as Error,
      );
    }
  });

  it('names the missing field', async () => {
    const t = mainnet().on(
      'GET',
      '/cosmos/auth/v1beta1/accounts/bze1x',
      json(200, {
        account: { '@type': '/cosmos.auth.v1beta1.BaseAccount', pub_key: null, sequence: '1' },
      }),
    );
    await expect(new RestChainClient(t, MAINNET).account('bze1x')).rejects.toThrow(
      expect.objectContaining({ path: 'account.account_number' }) as Error,
    );
  });

  it('names a malformed number', async () => {
    const body = { account: { ...accountMain.body.account, sequence: 12 } };
    const t = mainnet().on('GET', '/cosmos/auth/v1beta1/accounts/bze1x', json(200, body));
    await expect(new RestChainClient(t, MAINNET).account('bze1x')).rejects.toThrow(
      expect.objectContaining({ path: 'account.sequence' }) as Error,
    );
  });

  it('rejects a body that is not JSON', async () => {
    const t = mainnet().on('GET', '/cosmos/auth/v1beta1/accounts/bze1x', {
      status: 200,
      body: '<html>',
    });
    await expect(new RestChainClient(t, MAINNET).account('bze1x')).rejects.toBeInstanceOf(
      UnexpectedResponseError,
    );
  });

  it('fails on any other status', async () => {
    const t = mainnet().on('GET', '/cosmos/auth/v1beta1/accounts/bze1x', { status: 502, body: '' });
    await expect(new RestChainClient(t, MAINNET).account('bze1x')).rejects.toBeInstanceOf(
      HttpStatusError,
    );
  });
});

describe('RestChainClient.balances', () => {
  const address = balancesMain.path.split('/').pop() ?? '';

  it('reads every balance as bigint', async () => {
    const t = mainnet().replay(f(balancesMain));
    const balances = await new RestChainClient(t, MAINNET).balances(address);
    expect([...balances.entries()]).toEqual(
      balancesMain.body.balances.map((b) => [b.denom, BigInt(b.amount)]),
    );
  });

  it('follows pagination.next_key, URL-encoded', async () => {
    const t = mainnet().replay(f(balancesPage1)).replay(f(balancesPage2));
    const balances = await new RestChainClient(t, MAINNET, { pageLimit: 1 }).balances(address);
    expect(balances.size).toBe(2);
    expect(t.requests).toHaveLength(2);
    expect(t.requests[1]?.url).toContain('pagination.key=dWJ6ZQ%3D%3D');
  });

  it('stops a node that keeps returning the same key', async () => {
    const page = { balances: [], pagination: { next_key: 'AAAA', total: '0' } };
    const t = mainnet()
      .on('GET', `/cosmos/bank/v1beta1/balances/${address}`, json(200, page))
      .on('GET', `/cosmos/bank/v1beta1/balances/${address}?pagination.key=AAAA`, json(200, page));
    await expect(new RestChainClient(t, MAINNET).balances(address)).rejects.toBeInstanceOf(
      UnexpectedResponseError,
    );
  });

  it('names a malformed amount', async () => {
    const body = {
      balances: [{ denom: 'ubze', amount: '-5' }],
      pagination: { next_key: null, total: '1' },
    };
    const t = mainnet().on('GET', `/cosmos/bank/v1beta1/balances/${address}`, json(200, body));
    await expect(new RestChainClient(t, MAINNET).balances(address)).rejects.toThrow(
      expect.objectContaining({ path: 'balances[0].amount' }) as Error,
    );
  });
});

/**
 * A node listing `count` other denoms for one address, `perPage` at a time, then the address's
 * `held` ones; `by_denom` answers any one of them.
 */
function manyDenomsNode(
  address: string,
  count: number,
  perPage: number,
  held: Map<string, bigint>,
) {
  const requests: string[] = [];
  const other = (i: number) => `ibc/${i.toString(16).padStart(64, '0')}`;
  const transport: HttpTransport = {
    request(req) {
      requests.push(req.url);
      const url = new URL(req.url);
      const list = `/cosmos/bank/v1beta1/balances/${address}`;
      if (url.pathname === `${list}/by_denom`) {
        const denom = url.searchParams.get('denom') ?? '';
        const amount = held.get(denom) ?? (denom.startsWith('ibc/') ? 1n : 0n);
        return Promise.resolve(json(200, { balance: { denom, amount: amount.toString() } }));
      }
      if (url.pathname !== list) return Promise.reject(new Error(`unexpected ${req.url}`));
      const page = Number(url.searchParams.get('pagination.key') ?? '0');
      const from = page * perPage;
      const to = Math.min(from + perPage, count);
      const balances: { denom: string; amount: string }[] = [];
      for (let i = from; i < to; i++) balances.push({ denom: other(i), amount: '1' });
      if (to >= count) {
        for (const [denom, amount] of held) balances.push({ denom, amount: amount.toString() });
      }
      const next = to >= count ? null : String(page + 1);
      return Promise.resolve(json(200, { balances, pagination: { next_key: next } }));
    },
  };
  return { transport, requests };
}

describe('RestChainClient.balances of an address holding many denoms', () => {
  const address = 'bze1many';

  it('reads at most MAX_BALANCES, past the old page limit, without throwing', async () => {
    const node = manyDenomsNode(address, 150_000, 100, new Map([['ubze', 5n]]));
    const balances = await new RestChainClient(node.transport, MAINNET).balances(address);
    expect(balances.size).toBe(MAX_BALANCES);
    expect(balancesMayBeCut(balances)).toBe(true);
    expect(node.requests.length).toBeLessThanOrEqual(Math.ceil(MAX_BALANCES / 100));
  });

  it('is complete, and says so, under the cap', async () => {
    const node = manyDenomsNode(address, 3, 100, new Map([['ubze', 5n]]));
    const balances = await new RestChainClient(node.transport, MAINNET).balances(address);
    expect(balances.get('ubze')).toBe(5n);
    expect(balancesMayBeCut(balances)).toBe(false);
  });

  it('completes a cut list with the denoms a flow needs, each read on its own', async () => {
    const node = manyDenomsNode(address, 150_000, 100, new Map([['ubze', 5n]]));
    const client = new RestChainClient(node.transport, MAINNET);
    const balances = await client.balances(address);
    expect(balances.has('ubze')).toBe(false);
    const filled = await withBalancesOf(client, address, balances, ['ubze', 'uother']);
    expect(filled.get('ubze')).toBe(5n);
    expect(filled.has('uother')).toBe(false);
    expect(node.requests.filter((u) => u.includes('/by_denom?'))).toHaveLength(2);
  });

  it('reads nothing more for a list that is complete', async () => {
    const node = manyDenomsNode(address, 3, 100, new Map([['ubze', 5n]]));
    const client = new RestChainClient(node.transport, MAINNET);
    const balances = await client.balances(address);
    const before = node.requests.length;
    const filled = await withBalancesOf(client, address, balances, ['ubze', 'uother']);
    expect(filled).toEqual(balances);
    expect(node.requests).toHaveLength(before);
  });
});

describe('RestChainClient.balance', () => {
  it('reads one denom by query, so denoms with a slash work', async () => {
    const denom = 'factory/bze1abc/gold';
    const t = mainnet().on(
      'GET',
      `/cosmos/bank/v1beta1/balances/bze1x/by_denom?denom=${encodeURIComponent(denom)}`,
      json(200, { balance: { denom, amount: '42' } }),
    );
    expect(await new RestChainClient(t, MAINNET).balance('bze1x', denom)).toBe(42n);
  });

  it('is zero for a denom the address does not hold', async () => {
    const t = mainnet().on(
      'GET',
      '/cosmos/bank/v1beta1/balances/bze1x/by_denom?denom=ubze',
      json(200, { balance: { denom: 'ubze', amount: '0' } }),
    );
    expect(await new RestChainClient(t, MAINNET).balance('bze1x', 'ubze')).toBe(0n);
  });
});

describe('RestChainClient.supply', () => {
  it('reads the amount', async () => {
    const t = mainnet().replay(f(supplyMain));
    expect(await new RestChainClient(t, MAINNET).supply('ubze')).toBe(
      BigInt(supplyMain.body.amount.amount),
    );
  });

  it('names the missing field', async () => {
    const t = mainnet().on(
      'GET',
      '/cosmos/bank/v1beta1/supply/by_denom?denom=ubze',
      json(200, { amount: { denom: 'ubze' } }),
    );
    await expect(new RestChainClient(t, MAINNET).supply('ubze')).rejects.toThrow(
      expect.objectContaining({ path: 'amount.amount' }) as Error,
    );
  });
});

describe('RestChainClient.denomMetadata', () => {
  const denom = 'factory/bze13gzq40che93tgfm9kzmkpjamah5nj0j73pyhqk/uvdl';

  it('takes the exponent of the display unit', async () => {
    const t = mainnet().replay(f(metadataMain));
    expect(await new RestChainClient(t, MAINNET).denomMetadata(denom)).toEqual({
      name: 'Vidulum',
      symbol: 'VDL',
      display: 'VDL',
      exponent: 6,
      description: 'Vidulum App Token',
    });
  });

  it('is null on 404 (ubze has no metadata)', async () => {
    const t = mainnet().replay(f(metadataMissing));
    expect(await new RestChainClient(t, MAINNET).denomMetadata('ubze')).toBeNull();
  });

  it('fails when no unit matches display', async () => {
    const body = structuredClone(metadataMain.body);
    body.metadata.display = 'NOPE';
    const t = mainnet().on('GET', metadataMain.path, json(200, body));
    await expect(new RestChainClient(t, MAINNET).denomMetadata(denom)).rejects.toThrow(
      expect.objectContaining({ path: 'metadata.denom_units' }) as Error,
    );
  });
});

describe('RestChainClient.denomBranding', () => {
  it('reads the font and both palettes', async () => {
    const t = new MockTransport(TESTNET.rest).replay(f(brandingTest));
    const branding = await new RestChainClient(t, TESTNET).denomBranding(
      'factory/bze1z3mkcr2jz424w6m49frgjmy9uhlrx69phqwg3l/vidulum',
    );
    expect(branding).toEqual(brandingTest.body.branding);
  });

  it('is null on 404', async () => {
    const t = mainnet().replay(f(brandingMissing));
    expect(await new RestChainClient(t, MAINNET).denomBranding('ubze')).toBeNull();
  });

  it('rejects a colour that is not #RRGGBB, naming it', async () => {
    const body = structuredClone(brandingTest.body);
    body.branding.dark.primary = 'blue';
    const t = new MockTransport(TESTNET.rest).on('GET', brandingTest.path, json(200, body));
    await expect(
      new RestChainClient(t, TESTNET).denomBranding(
        'factory/bze1z3mkcr2jz424w6m49frgjmy9uhlrx69phqwg3l/vidulum',
      ),
    ).rejects.toThrow(expect.objectContaining({ path: 'branding.dark.primary' }) as Error);
  });
});

describe('RestChainClient.denomConfig', () => {
  const VDL = 'factory/bze13gzq40che93tgfm9kzmkpjamah5nj0j73pyhqk/uvdl';

  it('reads the v8.3.0 answer: snake_case ratios, zeros when unset', async () => {
    const t = mainnet().replay(f(denomConfigMain));
    expect(await new RestChainClient(t, MAINNET).denomConfig(VDL)).toEqual({
      transferFee: 0n,
      gasSurcharge: 0n,
    });
  });

  it('parses the ratios as 18-decimal fixed point', async () => {
    const body = structuredClone(denomConfigMain.body);
    body.config.transfer_fee = '0.010000000000000000';
    body.config.gas_surcharge = '1.5';
    const t = mainnet().on('GET', denomConfigMain.path, json(200, body));
    expect(await new RestChainClient(t, MAINNET).denomConfig(VDL)).toEqual({
      transferFee: 10_000_000_000_000_000n,
      gasSurcharge: 1_500_000_000_000_000_000n,
    });
  });

  it.each(['2.000000000000000001', '50.000000000000000000', '99999999999999999999'])(
    'reads a surcharge of %s as the chain cap of 2',
    async (surcharge) => {
      const body = structuredClone(denomConfigMain.body);
      body.config.gas_surcharge = surcharge;
      const t = mainnet().on('GET', denomConfigMain.path, json(200, body));
      expect((await new RestChainClient(t, MAINNET).denomConfig(VDL)).gasSurcharge).toBe(
        2_000_000_000_000_000_000n,
      );
    },
  );

  it('keeps a surcharge of exactly 2', async () => {
    const body = structuredClone(denomConfigMain.body);
    body.config.gas_surcharge = '2.000000000000000000';
    const t = mainnet().on('GET', denomConfigMain.path, json(200, body));
    expect((await new RestChainClient(t, MAINNET).denomConfig(VDL)).gasSurcharge).toBe(
      2_000_000_000_000_000_000n,
    );
  });

  it('is no config on a node before v8.3.0 (501 Not Implemented)', async () => {
    const t = mainnet().replay(f(denomConfigOld));
    expect(await new RestChainClient(t, MAINNET).denomConfig(VDL)).toEqual(NO_DENOM_CONFIG);
    expect(t.requests).toHaveLength(1);
  });

  it.each([
    [
      'a failed connection',
      () => {
        throw new TransportError('timed out');
      },
    ],
    ['a gateway error', () => ({ status: 502, body: '<html>' })],
    ['a missing config', () => json(404, { code: 5, message: 'not found', details: [] })],
    ['a body that is not JSON', () => ({ status: 200, body: 'oops' })],
    ['a malformed ratio', () => json(200, { config: { transfer_fee: '0', gas_surcharge: '-1' } })],
    [
      'too many decimals',
      () => json(200, { config: { transfer_fee: '0', gas_surcharge: `0.${'1'.repeat(19)}` } }),
    ],
  ])('is no config on %s', async (_, answer) => {
    const t = mainnet().on('GET', denomConfigMain.path, answer);
    expect(await new RestChainClient(t, MAINNET).denomConfig(VDL)).toEqual(NO_DENOM_CONFIG);
  });

  it.each(['ubze', 'ibc/ABCDEF', 'ulp_1'])(
    'asks nothing for %s, which is no factory token',
    async (denom) => {
      const t = mainnet();
      expect(await new RestChainClient(t, MAINNET).denomConfig(denom)).toEqual(NO_DENOM_CONFIG);
      expect(t.requests).toHaveLength(0);
    },
  );
});

describe('RestChainClient params', () => {
  it('reads the PascalCase ValidatorMinGasFee', async () => {
    const t = mainnet().replay(f(feeParamsMain));
    expect(await new RestChainClient(t, MAINNET).feeParams()).toEqual({
      minGasPrice: { denom: 'ubze', amount: '0.010000000000000000' },
    });
  });

  it('does not accept a snake_case guess for the fee field', async () => {
    const t = mainnet().on(
      'GET',
      '/bze/txfeecollector/params',
      json(200, { params: { validator_min_gas_fee: { denom: 'ubze', amount: '0.01' } } }),
    );
    await expect(new RestChainClient(t, MAINNET).feeParams()).rejects.toThrow(
      expect.objectContaining({ path: 'params.ValidatorMinGasFee' }) as Error,
    );
  });

  it('reads native_denom (snake) and minNativeLiquidityForModuleSwap (camel)', async () => {
    const t = mainnet().replay(f(tradebinMain));
    expect(await new RestChainClient(t, MAINNET).tradebinParams()).toMatchObject({
      nativeDenom: 'ubze',
      minNativeLiquidityForModuleSwap: 100000000000n,
    });
  });

  it('reads the market creation fee and the maker and taker fees', async () => {
    const t = mainnet().replay(f(tradebinMain));
    expect(await new RestChainClient(t, MAINNET).tradebinParams()).toEqual({
      nativeDenom: 'ubze',
      minNativeLiquidityForModuleSwap: 100000000000n,
      createMarketFee: { denom: 'ubze', amount: 25000000000n },
      marketMakerFee: { denom: 'ubze', amount: 1000n },
      marketTakerFee: { denom: 'ubze', amount: 100000n },
    });
  });

  it('still reads the other tradebin fields when a fee is missing or malformed', async () => {
    const params = {
      ...tradebinMain.body.params,
      createMarketFee: undefined,
      marketMakerFee: { denom: 'ubze', amount: '-1' },
      marketTakerFee: '100000ubze',
    };
    const t = mainnet().on('GET', '/bze/tradebin/params', json(200, { params }));
    expect(await new RestChainClient(t, MAINNET).tradebinParams()).toEqual({
      nativeDenom: 'ubze',
      minNativeLiquidityForModuleSwap: 100000000000n,
    });
  });

  it('does not accept the other casing of the tradebin fields', async () => {
    const params = { nativeDenom: 'ubze', min_native_liquidity_for_module_swap: '1' };
    const t = mainnet().on('GET', '/bze/tradebin/params', json(200, { params }));
    await expect(new RestChainClient(t, MAINNET).tradebinParams()).rejects.toThrow(
      expect.objectContaining({ path: 'params.native_denom' }) as Error,
    );
  });
});

describe('RestChainClient.tokenFactoryParams', () => {
  it('reads the token creation fee', async () => {
    const t = mainnet().replay(f(tokenFactoryMain));
    expect(await new RestChainClient(t, MAINNET).tokenFactoryParams()).toEqual({
      createDenomFee: { denom: 'ubze', amount: 25000000000n },
    });
  });

  it('reads no fee when the node reports none or a malformed one', async () => {
    for (const fee of [undefined, { denom: 'ubze' }, { denom: '', amount: '1' }, '5ubze']) {
      const t = mainnet().on(
        'GET',
        '/bze/tokenfactory/params',
        json(200, { params: { create_denom_fee: fee } }),
      );
      expect(await new RestChainClient(t, MAINNET).tokenFactoryParams()).toEqual({});
    }
  });

  it('rejects a body without params', async () => {
    const t = mainnet().on('GET', '/bze/tokenfactory/params', json(200, {}));
    await expect(new RestChainClient(t, MAINNET).tokenFactoryParams()).rejects.toBeInstanceOf(
      UnexpectedResponseError,
    );
  });
});

describe('RestChainClient.liquidityPools', () => {
  it('reads reserve_base and reserve_quote as bigint', async () => {
    const t = mainnet().replay(f(poolsMain));
    const pools = await new RestChainClient(t, MAINNET).liquidityPools();
    const first = poolsMain.body.list[0];
    expect(pools[0]).toEqual({
      id: first?.id,
      base: first?.base,
      quote: first?.quote,
      reserveBase: BigInt(first?.reserve_base ?? ''),
      reserveQuote: BigInt(first?.reserve_quote ?? ''),
    });
    expect(pools).toHaveLength(poolsMain.body.list.length);
  });

  it('follows pagination', async () => {
    const lastKey = encodeURIComponent(poolsPage2.body.pagination.next_key);
    const t = mainnet()
      .replay(f(poolsPage1))
      .replay(f(poolsPage2))
      .on(
        'GET',
        `/bze/tradebin/all_liquidity_pools?pagination.limit=1&pagination.key=${lastKey}`,
        json(200, { list: [], pagination: { next_key: null } }),
      );
    const pools = await new RestChainClient(t, MAINNET, { pageLimit: 1 }).liquidityPools();
    expect(pools.map((p) => p.id)).toEqual([
      poolsPage1.body.list[0]?.id,
      poolsPage2.body.list[0]?.id,
    ]);
  });

  it('keeps a halted flag when the node reports one', async () => {
    const pool = { ...poolsMain.body.list[0], halted: true };
    const t = mainnet().on(
      'GET',
      '/bze/tradebin/all_liquidity_pools',
      json(200, { list: [pool], pagination: { next_key: null } }),
    );
    expect((await new RestChainClient(t, MAINNET).liquidityPools())[0]?.halted).toBe(true);
  });

  it('names the wrong reserve field', async () => {
    const pool = { ...poolsMain.body.list[0], reserve_base: undefined, reserveBase: '1' };
    const t = mainnet().on(
      'GET',
      '/bze/tradebin/all_liquidity_pools',
      json(200, { list: [pool], pagination: { next_key: null } }),
    );
    await expect(new RestChainClient(t, MAINNET).liquidityPools()).rejects.toThrow(
      expect.objectContaining({ path: 'list[0].reserve_base' }) as Error,
    );
  });
});

describe('RestChainClient.haltedDenoms', () => {
  it('lists the halted denoms', async () => {
    const t = mainnet().replay(f(haltedMain));
    expect(await new RestChainClient(t, MAINNET).haltedDenoms()).toEqual(haltedMain.body.denoms);
  });

  it('follows pagination', async () => {
    const t = mainnet()
      .on(
        'GET',
        '/bze/tradebin/halted_denoms',
        json(200, { denoms: ['a'], pagination: { next_key: 'S2V5' } }),
      )
      .on(
        'GET',
        '/bze/tradebin/halted_denoms?pagination.key=S2V5',
        json(200, { denoms: ['b'], pagination: { next_key: null } }),
      );
    expect(await new RestChainClient(t, MAINNET).haltedDenoms()).toEqual(['a', 'b']);
  });
});

describe('RestChainClient.simulate', () => {
  const tx = new Uint8Array([1, 2, 3]);

  it('posts the base64 tx and returns gasUsed', async () => {
    const t = mainnet().on(
      'POST',
      '/cosmos/tx/v1beta1/simulate',
      json(200, { gas_info: { gas_wanted: '0', gas_used: '123456' }, result: {} }),
    );
    expect(await new RestChainClient(t, MAINNET).simulate(tx)).toEqual({ gasUsed: 123456n });
    expect(t.requests[0]?.body).toBe('{"tx_bytes":"AQID"}');
  });

  it('carries the node message on failure', async () => {
    const t = mainnet().replay(f(simulateError));
    const err = await new RestChainClient(t, MAINNET).simulate(tx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SimulationError);
    expect((err as SimulationError).message).toBe(simulateError.body.message);
    expect((err as SimulationError).status).toBe(500);
  });
});

describe('RestChainClient.broadcast', () => {
  const tx = new Uint8Array([1, 2, 3]);

  it('returns the hash and asks for sync mode', async () => {
    const body = { tx_response: { code: 0, txhash: 'ABCD', codespace: '', raw_log: '' } };
    const t = mainnet().on('POST', '/cosmos/tx/v1beta1/txs', json(200, body));
    expect(await new RestChainClient(t, MAINNET).broadcast(tx)).toEqual({ txHash: 'ABCD' });
    expect(JSON.parse(t.requests[0]?.body ?? '')).toEqual({
      tx_bytes: 'AQID',
      mode: 'BROADCAST_MODE_SYNC',
    });
  });

  it('surfaces code, codespace and raw_log of a rejected tx', async () => {
    const t = mainnet().replay(f(broadcastError));
    const err = await new RestChainClient(t, MAINNET).broadcast(tx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BroadcastError);
    expect(err).toMatchObject({
      code: broadcastError.body.tx_response.code,
      codespace: broadcastError.body.tx_response.codespace,
      rawLog: broadcastError.body.tx_response.raw_log,
    });
  });

  it('turns a gateway rejection into a BroadcastError too', async () => {
    const t = mainnet().on(
      'POST',
      '/cosmos/tx/v1beta1/txs',
      json(400, { code: 3, message: 'bad request', details: [] }),
    );
    await expect(new RestChainClient(t, MAINNET).broadcast(tx)).rejects.toMatchObject({
      code: 3,
      rawLog: 'bad request',
    });
  });
});

describe('RestChainClient.latestHeight', () => {
  const path = '/cosmos/base/tendermint/v1beta1/blocks/latest';

  it('reads the height of the latest block', async () => {
    const t = mainnet().on(
      'GET',
      path,
      json(200, { block_id: {}, block: { header: { chain_id: 'beezee-1', height: '21500123' } } }),
    );
    expect(await new RestChainClient(t, MAINNET).latestHeight()).toBe(21_500_123n);
  });

  it('names a missing or malformed height', async () => {
    for (const body of [{ block: { header: {} } }, { block: { header: { height: '-1' } } }, {}]) {
      const t = mainnet().on('GET', path, json(200, body));
      await expect(new RestChainClient(t, MAINNET).latestHeight()).rejects.toBeInstanceOf(
        UnexpectedResponseError,
      );
    }
  });

  it('fails on any other status', async () => {
    const t = mainnet().on('GET', path, json(503, {}));
    await expect(new RestChainClient(t, MAINNET).latestHeight()).rejects.toBeInstanceOf(
      HttpStatusError,
    );
  });
});

describe('RestChainClient.waitForTx', () => {
  const hash = txMain.body.tx_response.txhash;
  const path = `/cosmos/tx/v1beta1/txs/${hash}`;

  it('resolves after two 404s', async () => {
    const t = mainnet().on('GET', path, reply(f(txMissing)), reply(f(txMissing)), reply(f(txMain)));
    const clock = new FakeClock();
    const result = await new RestChainClient(t, MAINNET).waitForTx(hash, { clock });
    expect(result).toEqual({
      height: BigInt(txMain.body.tx_response.height),
      code: 0,
      rawLog: '',
      gasUsed: BigInt(txMain.body.tx_response.gas_used),
    });
    expect(t.requests).toHaveLength(3);
    expect(clock.sleeps).toEqual([1000, 1000]);
  });

  it('returns a failed transaction without throwing', async () => {
    const body = {
      tx_response: { ...txMain.body.tx_response, code: 5, raw_log: 'insufficient funds' },
    };
    const t = mainnet().on('GET', path, json(200, body));
    expect(
      await new RestChainClient(t, MAINNET).waitForTx(hash, { clock: new FakeClock() }),
    ).toMatchObject({
      code: 5,
      rawLog: 'insufficient funds',
    });
  });

  it('times out with TxTimeoutError', async () => {
    const t = mainnet().on('GET', path, reply(f(txMissing)));
    const clock = new FakeClock();
    const err = await new RestChainClient(t, MAINNET)
      .waitForTx(hash, { clock, intervalMs: 1000, timeoutMs: 5000 })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TxTimeoutError);
    expect(t.requests).toHaveLength(6);
    expect(clock.sleeps).toEqual([1000, 1000, 1000, 1000, 1000]);
  });
});

describe('RestChainClient.markets', () => {
  it('derives each id as base/quote without splitting denoms', async () => {
    const t = mainnet().replay(f(marketsMain));
    const markets = await new RestChainClient(t, MAINNET).markets();
    expect(markets).toHaveLength(marketsMain.body.market.length);
    for (const [i, m] of markets.entries()) {
      const wire = marketsMain.body.market[i];
      expect(m).toEqual({
        id: `${wire?.base ?? ''}/${wire?.quote ?? ''}`,
        base: wire?.base,
        quote: wire?.quote,
      });
    }
    // Both sides carry slashes: the id is a plain concatenation.
    expect(markets.some((m) => m.base.includes('/') && m.quote.includes('/'))).toBe(true);
  });

  it('follows pagination', async () => {
    const lastKey = encodeURIComponent(marketsPage2.body.pagination.next_key);
    const t = mainnet()
      .replay(f(marketsPage1))
      .replay(f(marketsPage2))
      .on(
        'GET',
        `/bze/tradebin/all_markets?pagination.limit=1&pagination.key=${lastKey}`,
        json(200, { market: [], pagination: { next_key: null } }),
      );
    const markets = await new RestChainClient(t, MAINNET, { pageLimit: 1 }).markets();
    expect(markets.map((m) => m.base)).toEqual([
      marketsPage1.body.market[0]?.base,
      marketsPage2.body.market[0]?.base,
    ]);
  });

  it('names the missing field', async () => {
    const t = mainnet().on(
      'GET',
      '/bze/tradebin/all_markets',
      json(200, { market: [{ base: 'a' }], pagination: { next_key: null } }),
    );
    await expect(new RestChainClient(t, MAINNET).markets()).rejects.toMatchObject({
      path: 'market[0].quote',
    });
  });
});

describe('RestChainClient.marketOrder', () => {
  const order = marketOrderMain.body.order;
  const ask = (c: RestChainClient) =>
    c.marketOrder(order.market_id, order.order_type as 'sell', order.id);

  it('reads the order with a bigint amount and the price kept as text', async () => {
    const t = mainnet().replay(f(marketOrderMain));
    expect(await ask(new RestChainClient(t, MAINNET))).toEqual({
      id: order.id,
      marketId: order.market_id,
      orderType: 'sell',
      amount: BigInt(order.amount),
      price: order.price,
      owner: order.owner,
    });
  });

  it('gives null for an order that does not exist', async () => {
    const t = mainnet().replay(f(marketOrderMissing));
    const missing = await new RestChainClient(t, MAINNET).marketOrder(order.market_id, 'sell', '0');
    expect(missing).toBeNull();
  });

  it('rejects an order type outside buy and sell', async () => {
    const body = { order: { ...order, order_type: 'swap' } };
    const t = mainnet().on('GET', marketOrderMain.path, json(200, body));
    await expect(ask(new RestChainClient(t, MAINNET))).rejects.toMatchObject({
      path: 'order.order_type',
    });
  });

  it('rejects an amount that is not an unsigned integer string', async () => {
    const body = { order: { ...order, amount: '-5' } };
    const t = mainnet().on('GET', marketOrderMain.path, json(200, body));
    await expect(ask(new RestChainClient(t, MAINNET))).rejects.toMatchObject({
      path: 'order.amount',
    });
  });
});

describe('amounts are never numbers', () => {
  it('types every on-chain amount as bigint or string', () => {
    type Result<K extends keyof ChainClient> = Awaited<ReturnType<ChainClient[K]>>;
    expectTypeOf<Result<'supply'>>().toEqualTypeOf<bigint>();
    expectTypeOf<Result<'balances'>>().toEqualTypeOf<Map<string, bigint>>();
    expectTypeOf<Result<'account'>>().toEqualTypeOf<{
      accountNumber: bigint;
      sequence: bigint;
      pubKey: Uint8Array | null;
    } | null>();
    expectTypeOf<Result<'simulate'>['gasUsed']>().toEqualTypeOf<bigint>();
    expectTypeOf<Result<'waitForTx'>['gasUsed']>().toEqualTypeOf<bigint>();
    expectTypeOf<Result<'waitForTx'>['height']>().toEqualTypeOf<bigint>();
    expectTypeOf<Result<'feeParams'>['minGasPrice']['amount']>().toEqualTypeOf<string>();
    expectTypeOf<
      Result<'tradebinParams'>['minNativeLiquidityForModuleSwap']
    >().toEqualTypeOf<bigint>();
    expectTypeOf<
      NonNullable<Result<'tradebinParams'>['createMarketFee']>['amount']
    >().toEqualTypeOf<bigint>();
    expectTypeOf<
      NonNullable<Result<'tokenFactoryParams'>['createDenomFee']>['amount']
    >().toEqualTypeOf<bigint>();
    expectTypeOf<Result<'liquidityPools'>[number]['reserveBase']>().toEqualTypeOf<bigint>();
    expectTypeOf<Result<'liquidityPools'>[number]['reserveQuote']>().toEqualTypeOf<bigint>();
    expectTypeOf<NonNullable<Result<'marketOrder'>>['amount']>().toEqualTypeOf<bigint>();
    expectTypeOf<NonNullable<Result<'marketOrder'>>['price']>().toEqualTypeOf<string>();
  });
});

describe('RestChainClient hardening', () => {
  const tx = new Uint8Array([1, 2, 3]);
  const html = '<html>502 Bad Gateway</html>';

  it('treats a 404 that is not a gRPC not-found as an error, not as "none"', async () => {
    const t = mainnet().on('GET', '/cosmos/auth/v1beta1/accounts/bze1x', {
      status: 404,
      body: '<html>nginx</html>',
    });
    await expect(new RestChainClient(t, MAINNET).account('bze1x')).rejects.toBeInstanceOf(
      HttpStatusError,
    );
    const gateway = mainnet().on(
      'GET',
      '/bze/tokenfactory/denom_branding?denom=ubze',
      json(404, { code: 12, message: 'Not Implemented' }),
    );
    await expect(
      new RestChainClient(gateway, MAINNET).denomBranding('ubze'),
    ).rejects.toBeInstanceOf(HttpStatusError);
  });

  it('does not report a broadcast as rejected when the gateway fails (outcome unknown)', async () => {
    for (const reply of [
      { status: 502, body: html },
      json(500, { code: 2, message: 'internal' }),
    ]) {
      const t = mainnet().on('POST', '/cosmos/tx/v1beta1/txs', reply);
      const err = await new RestChainClient(t, MAINNET).broadcast(tx).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HttpStatusError);
      expect(err).not.toBeInstanceOf(BroadcastError);
    }
  });

  it('keeps polling through 5xx and transport failures until the tx shows up', async () => {
    const hash = txMain.body.tx_response.txhash;
    const t = mainnet().on(
      'GET',
      `/cosmos/tx/v1beta1/txs/${hash}`,
      { status: 502, body: html },
      () => {
        throw new TransportError('timed out');
      },
      reply(f(txMissing)),
      reply(f(txMain)),
    );
    const clock = new FakeClock();
    const result = await new RestChainClient(t, MAINNET).waitForTx(hash, { clock });
    expect(result.code).toBe(0);
    expect(t.requests).toHaveLength(4);
  });

  it('still times out when the node keeps failing', async () => {
    const t = mainnet().on('GET', '/cosmos/tx/v1beta1/txs/AB', { status: 503, body: '' });
    await expect(
      new RestChainClient(t, MAINNET).waitForTx('AB', { clock: new FakeClock(), timeoutMs: 3000 }),
    ).rejects.toBeInstanceOf(TxTimeoutError);
  });

  it('does not poll through a client error', async () => {
    const t = mainnet().on(
      'GET',
      '/cosmos/tx/v1beta1/txs/AB',
      json(400, { code: 3, message: 'bad hash' }),
    );
    await expect(
      new RestChainClient(t, MAINNET).waitForTx('AB', { clock: new FakeClock() }),
    ).rejects.toBeInstanceOf(HttpStatusError);
    expect(t.requests).toHaveLength(1);
  });

  it('rejects an exponent outside 0..18 in token metadata', async () => {
    const body = structuredClone(metadataMain.body);
    body.metadata.denom_units[1] = { denom: 'VDL', exponent: 255, aliases: [] };
    const t = mainnet().on('GET', metadataMain.path, json(200, body));
    await expect(
      new RestChainClient(t, MAINNET).denomMetadata(
        'factory/bze13gzq40che93tgfm9kzmkpjamah5nj0j73pyhqk/uvdl',
      ),
    ).rejects.toMatchObject({ path: 'metadata.denom_units[1].exponent' });
  });

  it('rejects a font that is not a slug', async () => {
    for (const font of ['Inter', 'a'.repeat(33), '<script>', '']) {
      const body = structuredClone(brandingTest.body);
      body.branding.font = font;
      const t = new MockTransport(TESTNET.rest).on('GET', brandingTest.path, json(200, body));
      await expect(
        new RestChainClient(t, TESTNET).denomBranding(
          'factory/bze1z3mkcr2jz424w6m49frgjmy9uhlrx69phqwg3l/vidulum',
        ),
      ).rejects.toMatchObject({ path: 'branding.font' });
    }
  });

  it('rejects a body that is not JSON on every call', async () => {
    const bad = { status: 200, body: 'not json' };
    const calls: [string, string, (c: RestChainClient) => Promise<unknown>][] = [
      ['GET', '/cosmos/bank/v1beta1/balances/bze1x', (c) => c.balances('bze1x')],
      [
        'GET',
        '/cosmos/bank/v1beta1/balances/bze1x/by_denom?denom=ubze',
        (c) => c.balance('bze1x', 'ubze'),
      ],
      ['GET', '/cosmos/bank/v1beta1/supply/by_denom?denom=ubze', (c) => c.supply('ubze')],
      [
        'GET',
        '/cosmos/bank/v1beta1/denoms_metadata_by_query_string?denom=ubze',
        (c) => c.denomMetadata('ubze'),
      ],
      ['GET', '/bze/tokenfactory/denom_branding?denom=ubze', (c) => c.denomBranding('ubze')],
      ['GET', '/bze/txfeecollector/params', (c) => c.feeParams()],
      ['GET', '/bze/tradebin/params', (c) => c.tradebinParams()],
      ['GET', '/bze/tokenfactory/params', (c) => c.tokenFactoryParams()],
      ['GET', '/bze/tradebin/all_liquidity_pools', (c) => c.liquidityPools()],
      ['GET', '/bze/tradebin/halted_denoms', (c) => c.haltedDenoms()],
      ['GET', '/bze/tradebin/all_markets', (c) => c.markets()],
      [
        'GET',
        '/bze/tradebin/market_order?market=m&order_type=buy&order_id=1',
        (c) => c.marketOrder('m', 'buy', '1'),
      ],
      ['POST', '/cosmos/tx/v1beta1/simulate', (c) => c.simulate(tx)],
      ['POST', '/cosmos/tx/v1beta1/txs', (c) => c.broadcast(tx)],
      ['GET', '/cosmos/tx/v1beta1/txs/AB', (c) => c.waitForTx('AB', { clock: new FakeClock() })],
    ];
    for (const [method, path, call] of calls) {
      const t = mainnet().on(method as 'GET' | 'POST', path, bad);
      await expect(call(new RestChainClient(t, MAINNET))).rejects.toBeInstanceOf(
        UnexpectedResponseError,
      );
    }
  });
});

describe('RestChainClient costs kept on chain', () => {
  const NOT_FOUND = json(404, { code: 5, message: 'not found', details: [] });
  const VDL = 'factory/bze13gzq40che93tgfm9kzmkpjamah5nj0j73pyhqk/uvdl';
  const reward = {
    reward_id: '7',
    prize_amount: '2000000',
    prize_denom: VDL,
    staking_denom: 'ubze',
    duration: 30,
    payouts: 3,
    min_stake: '1000000',
    lock: 7,
    staked_amount: '0',
    distributed_stake: '0',
  };
  const rewardPath = '/bze/rewards/staking_reward/7';
  const schedule = {
    schedule_id: '2',
    staking_denom: VDL,
    prize_denom: 'ubze',
    daily_amount: '3000000',
    duration: 30,
    payouts: 0,
  };
  const coin = (amount: string) => ({ denom: 'ubze', amount });
  /** A page of one that starts at a store key, as the wallet asks for it. */
  const at = (key: string) => `pagination.key=${encodeURIComponent(btoa(key))}&pagination.limit=1`;
  const schedulePath =
    `/bze/rewards/denom_reward_schedules?denom=${encodeURIComponent(VDL)}&` + at('2\u0000');
  const rafflePath = `/bze/burner/raffles?${at(VDL)}`;
  const raffle = { pot: '1', duration: '10', denom: VDL, ticket_price: '2000000', winners: '0' };

  it('reads a staking reward', async () => {
    const t = mainnet().on('GET', rewardPath, json(200, { staking_reward: reward }));
    expect(await new RestChainClient(t, MAINNET).stakingReward('7')).toEqual({
      rewardId: '7',
      prizeAmount: 2_000_000n,
      prizeDenom: VDL,
      stakingDenom: 'ubze',
      duration: 30,
      payouts: 3,
      minStake: 1_000_000n,
      lock: 7,
    });
  });

  it('gives null for a reward that does not exist', async () => {
    const t = mainnet().on('GET', rewardPath, NOT_FOUND);
    expect(await new RestChainClient(t, MAINNET).stakingReward('7')).toBeNull();
  });

  it.each([
    ['another reward', { reward_id: '8' }, 'staking_reward.reward_id'],
    ['a negative prize', { prize_amount: '-1' }, 'staking_reward.prize_amount'],
    [
      'a prize too long to be real',
      { prize_amount: '9'.repeat(79) },
      'staking_reward.prize_amount',
    ],
    ['a prize denom of the wrong shape', { prize_denom: 'a b' }, 'staking_reward.prize_denom'],
    ['a duration that is not a uint32', { duration: 2 ** 32 }, 'staking_reward.duration'],
    ['a lock that is not a number', { lock: 'soon' }, 'staking_reward.lock'],
  ])('rejects a reward with %s', async (_, change, path) => {
    const body = { staking_reward: { ...reward, ...change } };
    const t = mainnet().on('GET', rewardPath, json(200, body));
    await expect(new RestChainClient(t, MAINNET).stakingReward('7')).rejects.toMatchObject({
      path,
    });
  });

  it('reads one schedule with a page of one that starts at its key', async () => {
    const t = mainnet().on('GET', schedulePath, json(200, { list: [schedule], pagination: {} }));
    expect(await new RestChainClient(t, MAINNET).rewardSchedule(VDL, '2')).toEqual({
      scheduleId: '2',
      stakingDenom: VDL,
      prizeDenom: 'ubze',
      dailyAmount: 3_000_000n,
      duration: 30,
      payouts: 0,
    });
  });

  it('gives null when the page holds no schedule or the next one', async () => {
    const client = (list: unknown[]) =>
      new RestChainClient(mainnet().on('GET', schedulePath, json(200, { list })), MAINNET);
    expect(await client([]).rewardSchedule(VDL, '2')).toBeNull();
    expect(await client([{ ...schedule, schedule_id: '3' }]).rewardSchedule(VDL, '2')).toBeNull();
    const other = { ...schedule, staking_denom: 'ubze' };
    expect(await client([other]).rewardSchedule(VDL, '2')).toBeNull();
  });

  it('rejects a schedule with an amount it cannot read', async () => {
    const body = { list: [{ ...schedule, daily_amount: '1.5' }] };
    const t = mainnet().on('GET', schedulePath, json(200, body));
    await expect(new RestChainClient(t, MAINNET).rewardSchedule(VDL, '2')).rejects.toMatchObject({
      path: 'list.0.daily_amount',
    });
  });

  it("reads a denom's raffle, and null for the raffle of another denom", async () => {
    const found = mainnet().on('GET', rafflePath, json(200, { list: [raffle] }));
    expect(await new RestChainClient(found, MAINNET).raffle(VDL)).toEqual({
      denom: VDL,
      ticketPrice: 2_000_000n,
    });
    const next = { ...raffle, denom: `${VDL}x` };
    const other = mainnet().on('GET', rafflePath, json(200, { list: [next] }));
    expect(await new RestChainClient(other, MAINNET).raffle(VDL)).toBeNull();
    const none = mainnet().on('GET', rafflePath, json(200, { list: [] }));
    expect(await new RestChainClient(none, MAINNET).raffle(VDL)).toBeNull();
  });

  it('reads the fees of the rewards module under either name, leaving out what it cannot read', async () => {
    const t = mainnet().on(
      'GET',
      '/bze/rewards/params',
      json(200, {
        params: {
          createStakingRewardFee: coin('1'),
          create_trading_reward_fee: coin('2'),
          createDenomRewardFee: coin('-3'),
          createDenomRewardPrizeFee: coin('4'),
          extraGasForExitStake: '100',
        },
      }),
    );
    expect(await new RestChainClient(t, MAINNET).rewardsParams()).toEqual({
      createStakingRewardFee: { denom: 'ubze', amount: 1n },
      createTradingRewardFee: { denom: 'ubze', amount: 2n },
      createDenomRewardPrizeFee: { denom: 'ubze', amount: 4n },
    });
  });

  it('reads the article cost', async () => {
    const t = mainnet().on(
      'GET',
      '/bze/cointrunk/params',
      json(200, { params: { anon_article_limit: '5', anon_article_cost: coin('25000000') } }),
    );
    expect(await new RestChainClient(t, MAINNET).cointrunkParams()).toEqual({
      anonArticleCost: { denom: 'ubze', amount: 25_000_000n },
    });
  });

  it('reads a publisher, null for an address that is none, and checks the address', async () => {
    const address = 'bze1r5v5srda7xfth3hn2s26txvrcrntldjux0ts9g';
    const path = `/bze/cointrunk/publisher/${address}`;
    const publisher = { name: 'News', address, active: true, articles_count: 3 };
    const found = mainnet().on('GET', path, json(200, { publisher }));
    expect(await new RestChainClient(found, MAINNET).publisher(address)).toEqual({
      address,
      active: true,
    });
    const none = mainnet().on('GET', path, NOT_FOUND);
    expect(await new RestChainClient(none, MAINNET).publisher(address)).toBeNull();
    const renamed = { publisher: { ...publisher, address: 'x' } };
    const other = mainnet().on('GET', path, json(200, renamed));
    await expect(new RestChainClient(other, MAINNET).publisher(address)).rejects.toMatchObject({
      path: 'publisher.address',
    });
  });

  const daoAddress = 'bze1vtad8680vhdfqvxx0f2yaxa6agdylelm92sm6p';
  const daoConfig = {
    min_quorum: '0.500000000000000000',
    threshold: '0.500000000000000000',
    proposal_cost: coin('1000000'),
    proposal_deposit: { denom: VDL, amount: '5000000' },
    deposit_refund_policy: 'ONLY_PASSED',
    cost_destination: 'BURN',
    kept_deposit_destination: 'TREASURY',
  };
  const daoAnswer = (config: object, id = '3') => ({
    dao: { id, address: daoAddress, admin: daoAddress, name: 'Builders', config },
  });

  it("reads what a DAO charges for a proposal, null for a DAO that doesn't exist", async () => {
    const t = mainnet().on('GET', '/bze/dao/dao/3', json(200, daoAnswer(daoConfig)));
    expect(await new RestChainClient(t, MAINNET).dao(3n)).toEqual({
      id: 3n,
      address: daoAddress,
      proposalCost: { denom: 'ubze', amount: 1_000_000n },
      proposalDeposit: { denom: VDL, amount: 5_000_000n },
      costDestination: 'burn',
      depositRefund: 'only-passed',
      keptDepositDestination: 'treasury',
    });
    const none = mainnet().on('GET', '/bze/dao/dao/3', NOT_FOUND);
    expect(await new RestChainClient(none, MAINNET).dao(3n)).toBeNull();
  });

  it('reads an absent or zero DAO charge as none, and enums written as numbers', async () => {
    const config = {
      ...daoConfig,
      proposal_cost: null,
      proposal_deposit: { denom: '', amount: '0' },
      deposit_refund_policy: 2,
      cost_destination: 1,
      kept_deposit_destination: 0,
    };
    const t = mainnet().on('GET', '/bze/dao/dao/3', json(200, daoAnswer(config)));
    expect(await new RestChainClient(t, MAINNET).dao(3n)).toMatchObject({
      proposalCost: null,
      proposalDeposit: null,
      costDestination: 'treasury',
      depositRefund: 'never',
      keptDepositDestination: 'burn',
    });
  });

  it.each([
    ['another DAO', daoAnswer(daoConfig, '4'), 'dao.id'],
    [
      'a cost it cannot read',
      daoAnswer({ ...daoConfig, proposal_cost: coin('1e6') }),
      'dao.config.proposal_cost.amount',
    ],
    [
      'a deposit in a malformed denom',
      daoAnswer({ ...daoConfig, proposal_deposit: { denom: 'x', amount: '5' } }),
      'dao.config.proposal_deposit.denom',
    ],
    [
      'an unknown destination',
      daoAnswer({ ...daoConfig, cost_destination: 'COMMUNITY_POOL' }),
      'dao.config.cost_destination',
    ],
    [
      'an unknown refund policy',
      daoAnswer({ ...daoConfig, deposit_refund_policy: 7 }),
      'dao.config.deposit_refund_policy',
    ],
  ])('refuses a DAO answer with %s', async (_, body, path) => {
    const t = mainnet().on('GET', '/bze/dao/dao/3', json(200, body));
    const read = new RestChainClient(t, MAINNET).dao(3n);
    await expect(read).rejects.toBeInstanceOf(UnexpectedResponseError);
    await expect(read).rejects.toMatchObject({ path });
  });

  it('reads the DAO creation fee', async () => {
    const t = mainnet().on(
      'GET',
      '/bze/dao/params',
      json(200, { params: { max_sr_per_dao: '5', dao_creation_fee: coin('100000000') } }),
    );
    expect(await new RestChainClient(t, MAINNET).daoParams()).toEqual({
      daoCreationFee: { denom: 'ubze', amount: 100_000_000n },
    });
  });

  it("reads a token's holder reward, null when it has none, and checks the token", async () => {
    const path = `/bze/rewards/denom_reward?denom=${encodeURIComponent(VDL)}`;
    const answer = { staking_denom: VDL, lock: 3, min_stake: '1000000', staked_amount: '0' };
    const t = mainnet().on('GET', path, json(200, { denom_reward: answer }));
    expect(await new RestChainClient(t, MAINNET).denomReward(VDL)).toEqual({
      stakingDenom: VDL,
      lock: 3,
      minStake: 1_000_000n,
    });
    const none = mainnet().on('GET', path, NOT_FOUND);
    expect(await new RestChainClient(none, MAINNET).denomReward(VDL)).toBeNull();
    const other = mainnet().on(
      'GET',
      path,
      json(200, { denom_reward: { ...answer, staking_denom: 'ubze' } }),
    );
    await expect(new RestChainClient(other, MAINNET).denomReward(VDL)).rejects.toMatchObject({
      path: 'denom_reward.staking_denom',
    });
  });
});
