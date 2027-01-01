import {
  Argon2idKdf,
  buildAuthInfo,
  buildBody,
  deriveAccount,
  encodeMsgSend,
  NETWORKS,
  Vault,
  WebCryptoCipher,
  type ChainClient,
  type NetworkId,
  type Random,
} from '@beepocket/core';
import { describe, expect, it, vi } from 'vitest';
import { HandlerRegistry } from '../background/registry';
import type { Services } from '../background/services';
import { ChromeSessionStorage, ChromeStorage, type Platform } from '../platform';
import { FakeArea } from '../platform/test-support';
import { WalletService } from '../features/wallet/service';
import { createDappService, registerSitesHandlers } from '.';
import type { UserAnswer } from './registry';
import type { DappSender } from './types';
import { bytesFromWire, bytesToWire } from './wire';

const PHRASE = `${'abandon '.repeat(23)}art`;
const PASSWORD = 'correct horse';
const ORIGIN = 'https://dex.getbze.com';

const counterRandom = (): Random => {
  let n = 0;
  return {
    bytes(len) {
      n++;
      return Uint8Array.from({ length: len }, (_, i) => (n * 31 + i * 7 + (n >> 8)) % 256);
    },
  };
};

async function rig() {
  const local = new FakeArea();
  const sessionArea = new FakeArea();
  const storage = new ChromeStorage(local);
  const session = await ChromeSessionStorage.open(sessionArea);
  const random = counterRandom();
  const vault = new Vault({
    random,
    cipher: new WebCryptoCipher(globalThis.crypto.subtle),
    kdf: new Argon2idKdf(),
    params: { alg: 'argon2id', m: 8, t: 1, p: 1 },
  });
  const clock = {
    t: 5_000,
    now: () => clock.t,
    sleep: () => Promise.resolve(),
  };
  const wallet = new WalletService({
    storage,
    session,
    vault,
    random,
    clock,
    alarms: { set: () => Promise.resolve(), clear: () => Promise.resolve() },
    chain: () =>
      Promise.resolve({
        balances: () => Promise.resolve(new Map()),
        account: () => Promise.resolve(null),
      } as unknown as ChainClient),
  });
  let network: NetworkId = 'mainnet';
  // The node behind sign requests: BZE pays the fee, Scan is never reached.
  const chain = {
    account: () => Promise.resolve({ accountNumber: 7n, sequence: 3n, pubKey: null }),
    balances: () => Promise.resolve(new Map([['ubze', 100_000_000n]])),
    simulate: () => Promise.resolve({ gasUsed: 100_000n }),
    feeParams: () => Promise.resolve({ minGasPrice: { denom: 'ubze', amount: '0.01' } }),
    tradebinParams: () =>
      Promise.resolve({ nativeDenom: 'ubze', minNativeLiquidityForModuleSwap: 1_000n }),
    liquidityPools: () => Promise.resolve([]),
    haltedDenoms: () => Promise.resolve([]),
    markets: () => Promise.resolve([]),
    marketOrder: () => Promise.resolve(null),
    denomMetadata: () => Promise.resolve(null),
    denomBranding: () => Promise.resolve(null),
  } as unknown as ChainClient;
  /** What each `services.clients` call was given. */
  const clientCalls: unknown[][] = [];
  /** `broken`: the worker fails while handling a request after the ack. */
  const faults = { create: 'ok' as 'ok' | 'fail' | 'hang', broken: false };
  const services = {
    activeNetwork: () =>
      faults.broken
        ? Promise.reject(new Error('storage gone'))
        : Promise.resolve(NETWORKS[network]),
    clients: (...args: unknown[]) => {
      clientCalls.push(args);
      return Promise.resolve({ network: NETWORKS[network], chain, scan: {} });
    },
  } as unknown as Services;
  const unreachable = new Set<string>();
  const delivered: { tabId: number; documentId: string | undefined; message: unknown }[] = [];
  const created: { url: string; type: string; width: number; height: number }[] = [];
  const open = new Set<number>();
  const focused: number[] = [];
  const alarms = new Map<string, number>();
  /** What `tabs.query` answers for the tab the popup opened over; an Error makes it reject. */
  const active: { tabs: { url?: string }[] | Error } = { tabs: [] };
  const queried: unknown[] = [];
  const build = () =>
    createDappService({ session, clock } as unknown as Platform, services, wallet, {
      alarms: {
        set: (name, minutes) => {
          alarms.set(name, minutes);
          return Promise.resolve();
        },
        clear: (name) => {
          alarms.delete(name);
          return Promise.resolve();
        },
      },
      tabs: {
        query: (info) => {
          queried.push(info);
          return active.tabs instanceof Error
            ? Promise.reject(active.tabs)
            : Promise.resolve(active.tabs);
        },
        sendMessage: (tabId, message, options) => {
          if (options?.documentId !== undefined && unreachable.has(options.documentId)) {
            return Promise.reject(new Error('no such document'));
          }
          delivered.push({ tabId, documentId: options?.documentId, message });
          return Promise.resolve();
        },
      },
      windows: {
        create: (info) => {
          if (faults.create === 'fail') return Promise.reject(new Error('no window'));
          if (faults.create === 'hang') return new Promise(() => undefined);
          created.push(info);
          open.add(created.length);
          return Promise.resolve({ id: created.length });
        },
        get: (id) => (open.has(id) ? Promise.resolve({}) : Promise.reject(new Error('no window'))),
        getLastFocused: () => Promise.reject(new Error('no window')),
        update: (id) => {
          focused.push(id);
          return Promise.resolve({});
        },
      },
    });
  const dapp = build();

  let n = 0;
  const nextId = () => (++n).toString(16).padStart(32, '0');
  const site = (origin = ORIGIN, tabId = 1, documentId = 'doc-1'): DappSender => ({
    origin,
    tabId,
    documentId,
  });
  /** A page call: acked at once, answer delivered afterwards. Returns the id and the ack. */
  const ask = async (method: string, params: unknown, from: DappSender = site()) => {
    const id = nextId();
    const received = await dapp.receive(from, { id, method, params });
    await received.after();
    return { id, ack: received.ack };
  };
  const answersFor = (id: string) =>
    delivered
      .map((d) => d.message as { dapp: { id: string } })
      .filter((m) => m.dapp.id === id)
      .map((m) => m.dapp);

  /**
   * The window's answer to the request at the head of the queue, naming it as the window does:
   * its id, the ticket it was shown with and, for a connect, its site.
   */
  const answer = async (id: string, user: Omit<UserAnswer, 'ticket'>) => {
    const { head, headId, headTicket } = await dapp.queue();
    const named = headId === id;
    return dapp.answer(id, {
      ticket: named ? (headTicket ?? '') : '',
      ...(named && head !== null ? { origin: head } : {}),
      ...user,
    });
  };

  await wallet.createWallet(PASSWORD, PHRASE);
  await wallet.deriveNext();
  await wallet.deriveNext();
  return {
    wallet,
    dapp,
    answer,
    /** A fresh service over the same storage: the worker was stopped and started again. */
    restart: build,
    ask,
    site,
    answersFor,
    delivered,
    unreachable,
    clock,
    alarms,
    session,
    created,
    focused,
    open,
    local,
    sessionArea,
    storage,
    vault,
    active,
    queried,
    faults,
    clientCalls,
    setNetwork: (id: NetworkId) => {
      network = id;
    },
  };
}

const chainId = (id: NetworkId = 'mainnet') => ({ chainId: NETWORKS[id].chainId });
const one = <T>(xs: T[]): T => {
  expect(xs).toHaveLength(1);
  return xs[0] as T;
};

const NOT_CONNECTED = { code: 'not-connected', message: 'This site is not connected.' };

describe('a site that is not connected', () => {
  const states: [string, (t: Awaited<ReturnType<typeof rig>>) => Promise<unknown>][] = [
    ['unlocked', () => Promise.resolve()],
    ['weak locked', (t) => t.wallet.weakLock()],
    ['without a wallet', (t) => t.local.remove('vault')],
  ];
  for (const [name, enter] of states) {
    it(`gets one answer from getKey whatever the chain, ${name}, without a window`, async () => {
      const t = await rig();
      await enter(t);
      for (const params of [chainId('mainnet'), chainId('testnet'), { chainId: 'other-1' }]) {
        const a = await t.ask('getKey', params);
        expect(one(t.answersFor(a.id))).toEqual({ id: a.id, error: NOT_CONNECTED });
      }
      t.setNetwork('testnet');
      const b = await t.ask('getKey', chainId('mainnet'));
      expect(one(t.answersFor(b.id))).toEqual({ id: b.id, error: NOT_CONNECTED });
      expect(t.created).toHaveLength(0);
    });
  }

  it('gets the same answer from connect for another chain, or without a wallet', async () => {
    const t = await rig();
    const wrong = await t.ask('connect', chainId('testnet'));
    expect(one(t.answersFor(wrong.id))).toEqual({ id: wrong.id, error: NOT_CONNECTED });
    await t.local.remove('vault');
    const none = await t.ask('connect', chainId());
    expect(one(t.answersFor(none.id))).toEqual({ id: none.id, error: NOT_CONNECTED });
    expect(t.created).toHaveLength(0);
  });

  it('is not told the network while the wallet is fully locked', async () => {
    const t = await rig();
    await t.wallet.lock();
    const a = await t.ask('getKey', chainId('testnet'));
    expect(t.answersFor(a.id)).toEqual([]);
    expect(await t.dapp.current()).toMatchObject({ status: 'locked', origin: ORIGIN });
    await t.wallet.unlock(PASSWORD);
    expect(await t.dapp.current()).toEqual({ status: 'none' });
    expect(one(t.answersFor(a.id))).toEqual({ id: a.id, error: NOT_CONNECTED });
  });
});

describe('wrong chain, connected site', () => {
  it('refuses a chain id that is not the active network, naming the active one', async () => {
    const t = await rig();
    const first = await t.ask('connect', chainId());
    await t.answer(first.id, { approve: true, index: 0 });
    const windows = t.created.length;
    const a = await t.ask('connect', chainId('testnet'));
    expect(one(t.answersFor(a.id))).toMatchObject({
      error: { code: 'wrong-chain', message: 'BeePocket is on Mainnet' },
    });
    t.setNetwork('testnet');
    const b = await t.ask('getKey', chainId('mainnet'));
    expect(one(t.answersFor(b.id))).toMatchObject({
      error: { code: 'wrong-chain', message: 'BeePocket is on Testnet' },
    });
    expect(t.created).toHaveLength(windows);
  });

  it('names the active network once a fully locked wallet is unlocked', async () => {
    const t = await rig();
    const first = await t.ask('connect', chainId());
    await t.answer(first.id, { approve: true, index: 0 });
    await t.wallet.lock();
    const a = await t.ask('getKey', chainId('testnet'));
    expect(t.answersFor(a.id)).toEqual([]);
    expect(await t.dapp.current()).toMatchObject({ status: 'locked', origin: ORIGIN });
    await t.wallet.unlock(PASSWORD);
    expect(await t.dapp.current()).toEqual({ status: 'none' });
    expect(one(t.answersFor(a.id))).toMatchObject({
      error: { code: 'wrong-chain', message: 'BeePocket is on Mainnet' },
    });
  });

  it('names the active network in the weak lock too', async () => {
    const t = await rig();
    const first = await t.ask('connect', chainId());
    await t.answer(first.id, { approve: true, index: 0 });
    await t.wallet.weakLock();
    const a = await t.ask('getKey', chainId('testnet'));
    expect(one(t.answersFor(a.id))).toMatchObject({
      error: { code: 'wrong-chain', message: 'BeePocket is on Mainnet' },
    });
  });
});

describe('connect and getKey, wallet unlocked', () => {
  it('refuses getKey for a site that is not connected, without a window', async () => {
    const t = await rig();
    const a = await t.ask('getKey', chainId());
    expect(a.ack).toEqual({ accepted: true });
    expect(one(t.answersFor(a.id))).toMatchObject({ error: { code: 'not-connected' } });
    expect(t.created).toHaveLength(0);
  });

  it('opens the request window, saves the picked address and answers the page', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId());
    expect(a.ack).toEqual({ accepted: true });
    expect(t.answersFor(a.id)).toEqual([]);
    expect(one(t.created)).toMatchObject({
      url: 'popup.html?window=request',
      type: 'popup',
      width: 360,
      height: 600,
    });

    const view = await t.dapp.current();
    expect(view).toMatchObject({ status: 'connect', origin: ORIGIN, network: 'mainnet', id: a.id });
    if (view.status !== 'connect') throw new Error('unreachable');
    expect(view.addresses.map((x) => x.index)).toEqual([0, 1, 2]);

    expect(await t.answer(a.id, { approve: true, index: 2 })).toEqual({ ok: true, value: {} });
    const expected = deriveAccount(PHRASE, 2);
    const answer = one(t.answersFor(a.id)) as unknown as { result: Record<string, unknown> };
    expect(answer.result).toMatchObject({
      address: expected.address,
      bech32Address: expected.address,
      name: 'Address 3',
      algo: 'secp256k1',
      isNanoLedger: false,
    });
    expect(bytesFromWire(answer.result.pubKey as string)).toEqual(expected.pubKey);
    expect(t.delivered[0]).toMatchObject({ tabId: 1, documentId: 'doc-1' });
    expect(await t.dapp.current()).toEqual({ status: 'none' });

    const profile = await t.wallet.getProfile();
    expect(profile.ok && profile.value.sites.mainnet[ORIGIN]).toEqual({
      address: expected.address,
      connectedAt: 5_000,
    });
  });

  it('answers a connected site at once, on that network only, and per exact origin', async () => {
    const t = await rig();
    const first = await t.ask('connect', chainId());
    await t.answer(first.id, { approve: true, index: 1 });
    const windows = t.created.length;

    const again = await t.ask('getKey', chainId());
    expect(one(t.answersFor(again.id))).toMatchObject({
      result: { address: deriveAccount(PHRASE, 1).address, name: 'Address 2' },
    });
    const reconnect = await t.ask('connect', chainId());
    expect(one(t.answersFor(reconnect.id))).toMatchObject({
      result: { address: deriveAccount(PHRASE, 1).address },
    });
    expect(t.created).toHaveLength(windows);

    const port = await t.ask('getKey', chainId(), t.site('https://dex.getbze.com:8443'));
    expect(one(t.answersFor(port.id))).toMatchObject({ error: { code: 'not-connected' } });

    t.setNetwork('testnet');
    const testnet = await t.ask('getKey', chainId('testnet'));
    expect(one(t.answersFor(testnet.id))).toMatchObject({ error: { code: 'not-connected' } });
  });

  it('answers rejected when the user cancels', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId());
    expect(await t.answer(a.id, { approve: false })).toEqual({ ok: true, value: {} });
    expect(one(t.answersFor(a.id))).toMatchObject({ error: { code: 'rejected' } });
    const profile = await t.wallet.getProfile();
    expect(profile.ok && profile.value.sites.mainnet).toEqual({});
  });

  it('focuses the open window instead of opening another, and opens a new one after it closed', async () => {
    const t = await rig();
    const first = await t.ask('connect', chainId());
    await t.answer(first.id, { approve: false });
    await t.ask('connect', chainId());
    expect(t.created).toHaveLength(1);
    expect(t.focused).toEqual([1]);
  });

  it('opens a new window once the old one is gone', async () => {
    const t = await rig();
    const first = await t.ask('connect', chainId());
    await t.answer(first.id, { approve: false });
    t.open.clear();
    await t.ask('connect', chainId());
    expect(t.created).toHaveLength(2);
  });

  it('forgets the requests of a closed tab', async () => {
    const t = await rig();
    await t.ask('connect', chainId(), t.site(ORIGIN, 7, 'doc-7'));
    await t.dapp.onTabRemoved(8);
    expect(await t.dapp.current()).toMatchObject({ status: 'connect' });
    await t.dapp.onTabRemoved(7);
    expect(await t.dapp.current()).toEqual({ status: 'none' });
    const late = await t.ask('connect', chainId());
    expect(late.ack).toEqual({ accepted: true });
  });

  it('refuses malformed requests at once', async () => {
    const t = await rig();
    for (const message of [
      null,
      'connect',
      { id: 'short', method: 'connect', params: chainId() },
      { id: 'a'.repeat(32), method: 'wallet.unlock', params: {} },
      { id: 'a'.repeat(32), method: 'connect', params: { chainId: 5 } },
      { id: 'a'.repeat(32), method: 'connect' },
    ]) {
      const received = await t.dapp.receive(t.site(), message);
      expect(received.ack).toMatchObject({ error: { code: 'invalid-request' } });
    }
    expect(t.created).toHaveLength(0);
  });

  it('keeps a request waiting when its answer cannot complete', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId());
    expect(await t.answer('f'.repeat(32), { approve: true, index: 0 })).toMatchObject({
      ok: false,
      error: { code: 'unknown-request' },
    });
    expect(await t.answer(a.id, { approve: true, index: 99 })).toMatchObject({
      ok: false,
      error: { code: 'unknown_address' },
    });
    expect(await t.dapp.current()).toMatchObject({ status: 'connect', id: a.id });
  });
});

describe('a Connect that the last check refuses', () => {
  it('tells the window the site was not connected; the page hears what it hears today', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId());
    expect(await t.dapp.current()).toMatchObject({ status: 'connect', id: a.id });
    // The network switches while the window is open.
    t.setNetwork('testnet');
    const res = await t.answer(a.id, { approve: true, index: 0 });
    expect(res).toEqual({ ok: true, value: { refused: NOT_CONNECTED } });
    expect(one(t.answersFor(a.id))).toEqual({ id: a.id, error: NOT_CONNECTED });
    const profile = await t.wallet.getProfile();
    expect(profile.ok && profile.value.sites).toEqual({ mainnet: {}, testnet: {} });
    expect(await t.dapp.queue()).toMatchObject({ count: 0 });
  });

  it('says so too while another request waits, which keeps waiting', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId());
    const other = t.site('https://other.example', 2, 'doc-2');
    const b = await t.ask('connect', chainId(), other);
    t.setNetwork('testnet');
    const res = await t.answer(a.id, { approve: true, index: 0 });
    expect(res).toEqual({ ok: true, value: { refused: NOT_CONNECTED } });
    expect(one(t.answersFor(a.id))).toEqual({ id: a.id, error: NOT_CONNECTED });
    expect(t.answersFor(b.id)).toEqual([]);
    expect(await t.dapp.queue()).toMatchObject({ count: 1, headId: b.id });
  });
});

describe('connect and getKey, wallet locked', () => {
  it('waits on the unlock screen for both methods, then asks (connect) or answers (getKey)', async () => {
    const t = await rig();
    await t.wallet.lock();
    const connect = await t.ask('connect', chainId());
    expect(connect.ack).toEqual({ accepted: true });
    expect(t.created).toHaveLength(1);
    expect(await t.dapp.current()).toMatchObject({ status: 'locked', origin: ORIGIN });
    await t.wallet.unlock(PASSWORD);
    expect(await t.dapp.current()).toMatchObject({ status: 'connect', id: connect.id });
    await t.answer(connect.id, { approve: false });

    await t.wallet.lock();
    const key = await t.ask('getKey', chainId());
    expect(t.answersFor(key.id)).toEqual([]);
    expect(await t.dapp.current()).toMatchObject({ status: 'locked', origin: ORIGIN });
    await t.wallet.unlock(PASSWORD);
    expect(await t.dapp.current()).toEqual({ status: 'none' });
    expect(one(t.answersFor(key.id))).toMatchObject({ error: { code: 'not-connected' } });
  });

  it('answers a wallet that does not exist yet with not-connected', async () => {
    const t = await rig();
    await t.local.remove('vault');
    const a = await t.ask('getKey', chainId());
    expect(one(t.answersFor(a.id))).toEqual({ id: a.id, error: NOT_CONNECTED });
  });
});

describe('connect and getKey, wallet weakly locked', () => {
  it('answers a connected site from the stored public key without the password', async () => {
    const t = await rig();
    const first = await t.ask('connect', chainId());
    await t.answer(first.id, { approve: true, index: 1 });
    await t.wallet.weakLock();
    const a = await t.ask('getKey', chainId());
    expect(one(t.answersFor(a.id))).toMatchObject({
      result: { address: deriveAccount(PHRASE, 1).address },
    });
  });

  it('needs the password to save a new site: the request keeps waiting', async () => {
    const t = await rig();
    await t.wallet.weakLock();
    const a = await t.ask('connect', chainId());
    expect(await t.dapp.current()).toMatchObject({ status: 'connect' });
    expect(await t.answer(a.id, { approve: true, index: 0 })).toMatchObject({
      ok: false,
      error: { code: 'needs-password' },
    });
    expect(await t.dapp.current()).toMatchObject({ status: 'connect', id: a.id });
    await t.wallet.reauth(PASSWORD);
    expect(await t.answer(a.id, { approve: true, index: 0 })).toMatchObject({ ok: true });
    expect(one(t.answersFor(a.id))).toMatchObject({ result: { name: 'Main' } });
  });

  it('waits for the password when the stored public key is missing, then backfills it', async () => {
    const t = await rig();
    const first = await t.ask('connect', chainId());
    await t.answer(first.id, { approve: true, index: 0 });
    await t.wallet.updateProfile((p) => {
      p.addresses = p.addresses.map((a) => ({
        index: a.index,
        label: a.label,
        address: a.address,
      }));
      return p;
    });
    await t.wallet.weakLock();

    const a = await t.ask('getKey', chainId());
    expect(t.answersFor(a.id)).toEqual([]);
    expect(await t.dapp.current()).toMatchObject({ status: 'unlock', origin: ORIGIN });

    await t.wallet.reauth(PASSWORD);
    expect(await t.dapp.current()).toEqual({ status: 'none' });
    expect(one(t.answersFor(a.id))).toMatchObject({
      result: { address: deriveAccount(PHRASE, 0).address },
    });
  });
});

describe('public keys in the profile', () => {
  it('stores the key of every derived address', async () => {
    const t = await rig();
    const profile = await t.wallet.getProfile();
    if (!profile.ok) throw new Error('locked');
    for (const a of profile.value.addresses) {
      expect(bytesFromWire(a.pubKey ?? '')).toEqual(deriveAccount(PHRASE, a.index).pubKey);
    }
  });

  it('backfills missing keys on the next full unlock', async () => {
    const t = await rig();
    await t.wallet.updateProfile((p) => {
      p.addresses = p.addresses.map((a) => ({
        index: a.index,
        label: a.label,
        address: a.address,
      }));
      return p;
    });
    await t.wallet.lock();
    await t.wallet.unlock(PASSWORD);
    const profile = await t.wallet.getProfile();
    if (!profile.ok) throw new Error('locked');
    expect(profile.value.addresses.every((a) => a.pubKey !== undefined)).toBe(true);
    // Stored too, not only in the session: a second full unlock finds them.
    await t.wallet.lock();
    await t.wallet.unlock(PASSWORD);
    const again = await t.wallet.getProfile();
    expect(again.ok && again.value.addresses[1]?.pubKey).toBe(profile.value.addresses[1]?.pubKey);
  });
});

describe('connected sites in the profile', () => {
  it('drops invalid site entries on load and keeps the valid ones', async () => {
    const t = await rig();
    const good = deriveAccount(PHRASE, 1).address;
    await t.wallet.updateProfile((p) => {
      p.sites.mainnet[ORIGIN] = { address: good, connectedAt: 1 };
      return p;
    });
    // Seal a profile that also holds bad entries, as an older or damaged one might.
    const key = await t.vault.unlock(PASSWORD, (await t.storage.get('vault')) as never);
    const record = (await t.storage.get('profile')) as never;
    const profile = (await t.wallet.getProfile()) as unknown as { value: Record<string, unknown> };
    await t.storage.set(
      'profile',
      await t.vault.sealProfile(key, record, {
        ...profile.value,
        sites: {
          mainnet: {
            [ORIGIN]: { address: good, connectedAt: 1 },
            'https://dex.getbze.com/path': { address: good, connectedAt: 1 },
            'https://stranger.example': { address: 'bze1notmine', connectedAt: 1 },
            'https://broken.example': 'nope',
          },
          testnet: [],
        },
      }),
    );
    await t.wallet.lock();
    expect((await t.wallet.unlock(PASSWORD)).ok).toBe(true);
    const loaded = await t.wallet.getProfile();
    expect(loaded.ok && loaded.value.sites).toEqual({
      mainnet: { [ORIGIN]: { address: good, connectedAt: 1 } },
      testnet: {},
    });
  });

  it('refuses a stored profile whose public key is malformed', async () => {
    const t = await rig();
    const key = await t.vault.unlock(PASSWORD, (await t.storage.get('vault')) as never);
    const profile = (await t.wallet.getProfile()) as unknown as {
      value: { addresses: Record<string, unknown>[] };
    };
    const addresses = profile.value.addresses.map((a, i) =>
      i === 1 ? { ...a, pubKey: 'not a key' } : a,
    );
    await t.storage.set(
      'profile',
      await t.vault.sealProfile(key, (await t.storage.get('profile')) as never, {
        ...profile.value,
        addresses,
      }),
    );
    await t.wallet.lock();
    expect(await t.wallet.unlock(PASSWORD)).toMatchObject({
      ok: false,
      error: { code: 'profile_invalid' },
    });
  });
});

describe('connected sites', () => {
  const OTHER = 'https://app.cointrunk.io';
  const pushes = (t: Awaited<ReturnType<typeof rig>>) =>
    t.delivered
      .filter((d) => (d.message as { dapp: { event?: string } }).dapp.event === 'accountChanged')
      .map((d) => `${String(d.tabId)}:${String(d.documentId)}`)
      .sort();

  /** Connects `from` with the address at `index`. */
  async function connectSite(t: Awaited<ReturnType<typeof rig>>, from: DappSender, index = 0) {
    const a = await t.ask('connect', chainId(), from);
    expect((await t.answer(a.id, { approve: true, index })).ok).toBe(true);
  }

  it('lists the sites of the active network, newest first, with the current address labels', async () => {
    const t = await rig();
    await connectSite(t, t.site(OTHER, 2, 'doc-2'), 0);
    t.clock.t += 1_000;
    await connectSite(t, t.site(ORIGIN, 1, 'doc-1'), 2);
    const listed = await t.dapp.sites.list();
    if (!listed.ok) throw new Error('list failed');
    expect(listed.value.network).toBe('mainnet');
    expect(listed.value.sites.map((s) => [s.origin, s.label])).toEqual([
      [ORIGIN, 'Address 3'],
      [OTHER, 'Main'],
    ]);
    expect(listed.value.addresses.map((a) => a.index)).toEqual([0, 1, 2]);

    t.setNetwork('testnet');
    const other = await t.dapp.sites.list();
    expect(other.ok && other.value.sites).toEqual([]);
  });

  it('Change rewrites the address, pushes to that origin only and getKey follows', async () => {
    const t = await rig();
    await connectSite(t, t.site(ORIGIN, 1, 'doc-1'), 0);
    await connectSite(t, t.site(OTHER, 2, 'doc-2'), 0);
    await t.ask('getKey', chainId(), t.site(ORIGIN, 3, 'doc-3'));

    expect(await t.dapp.sites.change(ORIGIN, 1, 'mainnet')).toEqual({ ok: true, value: {} });
    expect(pushes(t)).toEqual(['1:doc-1', '3:doc-3']);
    expect(t.delivered.at(-1)?.message).toEqual({ dapp: { event: 'accountChanged' } });

    const key = await t.ask('getKey', chainId());
    expect(one(t.answersFor(key.id))).toMatchObject({
      result: { address: deriveAccount(PHRASE, 1).address, name: 'Address 2' },
    });
  });

  it('Change refuses an unknown site or address and pushes nothing', async () => {
    const t = await rig();
    await connectSite(t, t.site());
    expect(await t.dapp.sites.change(OTHER, 1, 'mainnet')).toMatchObject({
      ok: false,
      error: { code: 'unknown-site' },
    });
    expect(await t.dapp.sites.change(ORIGIN, 9, 'mainnet')).toMatchObject({
      ok: false,
      error: { code: 'unknown_address' },
    });
    expect(pushes(t)).toEqual([]);
  });

  it('Disconnect removes the site, tells its pages and the next getKey is not-connected', async () => {
    const t = await rig();
    await connectSite(t, t.site(ORIGIN, 1, 'doc-1'));
    await connectSite(t, t.site(OTHER, 2, 'doc-2'));

    expect(await t.dapp.sites.disconnect(ORIGIN, 'mainnet')).toEqual({ ok: true, value: {} });
    expect(pushes(t)).toEqual(['1:doc-1']);
    const key = await t.ask('getKey', chainId());
    expect(one(t.answersFor(key.id))).toMatchObject({ error: { code: 'not-connected' } });
    const listed = await t.dapp.sites.list();
    expect(listed.ok && listed.value.sites.map((s) => s.origin)).toEqual([OTHER]);
    expect(await t.dapp.sites.disconnect(ORIGIN, 'mainnet')).toMatchObject({
      ok: false,
      error: { code: 'unknown-site' },
    });
  });

  it('needs the wallet unlocked to change or disconnect', async () => {
    const t = await rig();
    await connectSite(t, t.site());
    await t.wallet.weakLock();
    expect(await t.dapp.sites.disconnect(ORIGIN, 'mainnet')).toMatchObject({
      ok: false,
      error: { code: 'needs-password' },
    });
    expect(pushes(t)).toEqual([]);
  });

  it('the current site is the connected site in the tab the popup opened over', async () => {
    const t = await rig();
    await connectSite(t, t.site(ORIGIN, 1, 'doc-1'), 2);
    await connectSite(t, t.site(OTHER, 2, 'doc-2'), 0);
    t.active.tabs = [{ url: `${ORIGIN}/trade?market=ubze#top` }];
    const current = await t.dapp.sites.current();
    if (!current.ok) throw new Error('current failed');
    expect(current.value.site).toMatchObject({ origin: ORIGIN, label: 'Address 3' });
    expect(current.value.addresses.map((a) => a.index)).toEqual([0, 1, 2]);
    expect(t.queried).toEqual([{ active: true, lastFocusedWindow: true }]);
  });

  it.each([
    ['a site that is not connected', [{ url: 'https://stranger.example/' }]],
    ['a tab without a readable url', [{}]],
    ['no tab at all', []],
    ['a browser page', [{ url: 'chrome://settings' }]],
    ['an extension page', [{ url: 'chrome-extension://abc/popup.html' }]],
    ['a file', [{ url: 'file:///home/me/page.html' }]],
    ['a malformed url', [{ url: 'not a url' }]],
  ])('there is no current site for %s', async (_, tabs: { url?: string }[]) => {
    const t = await rig();
    await connectSite(t, t.site());
    t.active.tabs = tabs;
    const current = await t.dapp.sites.current();
    expect(current.ok && current.value.site).toBeNull();
  });

  it.each([
    ['drops the default port', 'https://x.com', 'https://x.com:443/path', true],
    ['drops userinfo', 'https://x.com', 'https://u:p@x.com/', true],
    ['lowercases the host', 'https://dex.getbze.com', 'https://DEX.GetBZE.com/trade', true],
    ['punycodes an IDN host', 'https://xn--bcher-kva.example', 'https://bücher.example/', true],
    ['keeps a non-default port distinct', 'https://x.com', 'https://x.com:8443/', false],
    ['keeps the scheme distinct', 'https://x.com', 'http://x.com/', false],
    ['keeps a local dev port', 'http://localhost:5173', 'http://localhost:5173/x?y=1', true],
  ])('the tab url %s before matching', async (_, stored: string, url: string, matches: boolean) => {
    const t = await rig();
    await connectSite(t, t.site(stored));
    t.active.tabs = [{ url }];
    const current = await t.dapp.sites.current();
    expect(current.ok && current.value.site?.origin).toBe(matches ? stored : undefined);
  });

  it('there is no current site when the tab query fails', async () => {
    const t = await rig();
    await connectSite(t, t.site());
    t.active.tabs = new Error('no access');
    const current = await t.dapp.sites.current();
    expect(current.ok && current.value.site).toBeNull();
  });

  it('a site connected on the other network is not the current site', async () => {
    const t = await rig();
    await connectSite(t, t.site());
    t.active.tabs = [{ url: `${ORIGIN}/` }];
    t.setNetwork('testnet');
    const current = await t.dapp.sites.current();
    expect(current.ok && current.value.site).toBeNull();
  });

  it('the current site follows Change and Disconnect', async () => {
    const t = await rig();
    await connectSite(t, t.site(ORIGIN, 1, 'doc-1'), 0);
    t.active.tabs = [{ url: ORIGIN }];
    expect((await t.dapp.sites.change(ORIGIN, 1, 'mainnet')).ok).toBe(true);
    const changed = await t.dapp.sites.current();
    expect(changed.ok && changed.value.site?.label).toBe('Address 2');
    expect(pushes(t)).toEqual(['1:doc-1']);
    expect((await t.dapp.sites.disconnect(ORIGIN, 'mainnet')).ok).toBe(true);
    const gone = await t.dapp.sites.current();
    expect(gone.ok && gone.value.site).toBeNull();
  });

  describe('bound to the network on screen', () => {
    /** The popup's own calls, through the handlers and their validation. */
    const popup = (t: Awaited<ReturnType<typeof rig>>) => {
      const registry = new HandlerRegistry();
      registerSitesHandlers(registry, t.dapp);
      return (method: string, payload: unknown) => registry.dispatch({ method, payload });
    };
    /** The same origin connected on both networks, mainnet active again. */
    async function onBoth(t: Awaited<ReturnType<typeof rig>>) {
      await connectSite(t, t.site(ORIGIN, 1, 'doc-1'), 0);
      t.setNetwork('testnet');
      const a = await t.ask('connect', chainId('testnet'), t.site(ORIGIN, 1, 'doc-1'));
      expect((await t.answer(a.id, { approve: true, index: 0 })).ok).toBe(true);
      t.setNetwork('mainnet');
      t.delivered.length = 0;
    }
    const origins = async (t: Awaited<ReturnType<typeof rig>>) => {
      const listed = await t.dapp.sites.list();
      if (!listed.ok) throw new Error('list failed');
      return listed.value.sites.map((s) => `${s.origin}=${s.address}`);
    };

    it('Disconnect for the listed network leaves the other network alone', async () => {
      const t = await rig();
      await onBoth(t);
      const call = popup(t);
      const listed = await call('sites.list', {});
      expect(listed).toMatchObject({ ok: true, value: { network: 'mainnet' } });

      t.setNetwork('testnet');
      expect(await call('sites.disconnect', { origin: ORIGIN, network: 'mainnet' })).toMatchObject({
        ok: false,
        error: { code: 'unknown-site' },
      });
      expect(await origins(t)).toEqual([`${ORIGIN}=${deriveAccount(PHRASE, 0).address}`]);
      expect(pushes(t)).toEqual([]);

      t.setNetwork('mainnet');
      expect(await call('sites.disconnect', { origin: ORIGIN, network: 'mainnet' })).toEqual({
        ok: true,
        value: {},
      });
      expect(await origins(t)).toEqual([]);
      t.setNetwork('testnet');
      expect(await origins(t)).toHaveLength(1);
    });

    it('Change for the listed network leaves the other network alone', async () => {
      const t = await rig();
      await onBoth(t);
      const call = popup(t);
      t.setNetwork('testnet');
      expect(
        await call('sites.change', { origin: ORIGIN, index: 1, network: 'mainnet' }),
      ).toMatchObject({ ok: false, error: { code: 'unknown-site' } });
      expect(await origins(t)).toEqual([`${ORIGIN}=${deriveAccount(PHRASE, 0).address}`]);
      expect(pushes(t)).toEqual([]);

      expect(await call('sites.change', { origin: ORIGIN, index: 1, network: 'testnet' })).toEqual({
        ok: true,
        value: {},
      });
      expect(await origins(t)).toEqual([`${ORIGIN}=${deriveAccount(PHRASE, 1).address}`]);
      t.setNetwork('mainnet');
      expect(await origins(t)).toEqual([`${ORIGIN}=${deriveAccount(PHRASE, 0).address}`]);
    });

    it('the current site names the network it was read on', async () => {
      const t = await rig();
      await onBoth(t);
      t.active.tabs = [{ url: ORIGIN }];
      expect(await popup(t)('sites.current', {})).toMatchObject({
        ok: true,
        value: { network: 'mainnet', site: { origin: ORIGIN } },
      });
    });

    it('refuses Change and Disconnect that do not name a network', async () => {
      const t = await rig();
      await onBoth(t);
      const call = popup(t);
      for (const [method, payload] of [
        ['sites.disconnect', { origin: ORIGIN }],
        ['sites.disconnect', { origin: ORIGIN, network: 'constructor' }],
        ['sites.change', { origin: ORIGIN, index: 1 }],
        ['sites.change', { origin: ORIGIN, index: 1, network: 7 }],
      ] as const) {
        expect(await call(method, payload)).toMatchObject({
          ok: false,
          error: { code: 'bad_request' },
        });
      }
      expect(await origins(t)).toHaveLength(1);
      expect(pushes(t)).toEqual([]);
    });
  });

  describe('a network switch', () => {
    const UNCONNECTED = 'https://unconnected.example';
    /** Mainnet active; ORIGIN connected on mainnet, OTHER on testnet only; pushes cleared. */
    async function connectedOnEach(t: Awaited<ReturnType<typeof rig>>) {
      await connectSite(t, t.site(ORIGIN, 1, 'doc-1'));
      t.setNetwork('testnet');
      const a = await t.ask('connect', chainId('testnet'), t.site(OTHER, 2, 'doc-2'));
      expect((await t.answer(a.id, { approve: true, index: 1 })).ok).toBe(true);
      t.setNetwork('mainnet');
    }
    const switchTo = async (t: Awaited<ReturnType<typeof rig>>, to: NetworkId) => {
      const from: NetworkId = to === 'mainnet' ? 'testnet' : 'mainnet';
      t.setNetwork(to);
      await t.dapp.networkChanged(from, to);
    };

    it('tells the sites connected on the network left or entered, and no other page', async () => {
      const t = await rig();
      await connectedOnEach(t);
      // A page of OTHER that last talked while mainnet was active: its site is on testnet.
      await t.ask('getKey', chainId(), t.site(OTHER, 4, 'doc-4'));
      await t.ask('getKey', chainId(), t.site(UNCONNECTED, 3, 'doc-3'));
      t.delivered.length = 0;
      await switchTo(t, 'testnet');
      expect(pushes(t)).toEqual(['1:doc-1', '2:doc-2', '4:doc-4']);
      t.delivered.length = 0;
      await switchTo(t, 'mainnet');
      expect(pushes(t)).toEqual(['1:doc-1', '2:doc-2', '4:doc-4']);
    });

    it('tells a page that is not connected nothing', async () => {
      const t = await rig();
      await t.ask('getKey', chainId(), t.site(UNCONNECTED, 3, 'doc-3'));
      await t.ask('connect', chainId('testnet'), t.site(UNCONNECTED, 5, 'doc-5'));
      t.delivered.length = 0;
      await switchTo(t, 'testnet');
      await switchTo(t, 'mainnet');
      expect(pushes(t)).toEqual([]);
    });

    it('tells the connected sites while weakly locked', async () => {
      const t = await rig();
      await connectedOnEach(t);
      await t.ask('getKey', chainId(), t.site(UNCONNECTED, 3, 'doc-3'));
      await t.wallet.weakLock();
      t.delivered.length = 0;
      await switchTo(t, 'testnet');
      expect(pushes(t)).toEqual(['1:doc-1', '2:doc-2']);
    });

    it('tells no page while fully locked, and stores nothing about the sites', async () => {
      const t = await rig();
      await connectedOnEach(t);
      await t.ask('getKey', chainId(), t.site(UNCONNECTED, 3, 'doc-3'));
      await t.wallet.lock();
      t.delivered.length = 0;
      const snapshot = () => ({
        local: structuredClone(Object.fromEntries(t.local.data)),
        session: structuredClone(Object.fromEntries(t.sessionArea.data)),
      });
      const before = snapshot();
      await switchTo(t, 'testnet');
      await switchTo(t, 'mainnet');
      expect(pushes(t)).toEqual([]);
      expect(snapshot()).toEqual(before);
    });

    it('leaves Connect, Change and Disconnect telling only their own site', async () => {
      const t = await rig();
      await connectedOnEach(t);
      expect(pushes(t)).toEqual([]);
      await t.ask('getKey', chainId(), t.site(ORIGIN, 6, 'doc-6'));
      t.delivered.length = 0;
      expect((await t.dapp.sites.change(ORIGIN, 2, 'mainnet')).ok).toBe(true);
      expect(pushes(t)).toEqual(['1:doc-1', '6:doc-6']);
      t.delivered.length = 0;
      expect((await t.dapp.sites.disconnect(ORIGIN, 'mainnet')).ok).toBe(true);
      expect(pushes(t)).toEqual(['1:doc-1', '6:doc-6']);
    });

    it('forgets a document whose push failed, and a closed tab', async () => {
      const t = await rig();
      await connectSite(t, t.site(ORIGIN, 1, 'doc-1'));
      await t.ask('getKey', chainId(), t.site(ORIGIN, 2, 'doc-2'));
      await t.ask('getKey', chainId(), t.site(ORIGIN, 3, 'doc-3'));
      t.unreachable.add('doc-1');
      await switchTo(t, 'testnet');
      t.unreachable.clear();
      await t.dapp.onTabRemoved(2);
      t.delivered.length = 0;
      await switchTo(t, 'mainnet');
      expect(pushes(t)).toEqual(['3:doc-3']);
    });

    it('records a document once and keeps the 200 newest', async () => {
      const t = await rig();
      await connectSite(t, t.site(ORIGIN, 0, 'doc-0'));
      for (let i = 0; i < 201; i++) {
        await t.ask('getKey', chainId(), t.site(ORIGIN, i, `doc-${String(i)}`));
      }
      await t.ask('getKey', chainId(), t.site(ORIGIN, 5, 'doc-5'));
      t.delivered.length = 0;
      await switchTo(t, 'testnet');
      const sent = pushes(t);
      expect(sent).toHaveLength(200);
      expect(sent).not.toContain('0:doc-0');
      expect(sent.filter((s) => s === '5:doc-5')).toHaveLength(1);
    });
  });
});

const at = (n: number) => `https://site${String(n)}.example`;
const MINUTE = 60_000;

describe('request queue', () => {
  it('shows the head only, in arrival order, with the count behind it', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
    const b = await t.ask('connect', chainId(), t.site(at(2), 2, 'd2'));
    const c = await t.ask('connect', chainId(), t.site(at(3), 3, 'd3'));
    expect(t.created).toHaveLength(1);
    expect(await t.dapp.current()).toMatchObject({ status: 'connect', id: a.id, count: 3 });
    expect(await t.dapp.queue()).toEqual({
      head: at(1),
      headId: a.id,
      headTicket: expect.any(String) as string,
      count: 3,
      origins: [at(1), at(2), at(3)],
    });

    await t.answer(a.id, { approve: false });
    expect(await t.dapp.current()).toMatchObject({ id: b.id, count: 2 });
    await t.answer(b.id, { approve: false });
    expect(await t.dapp.current()).toMatchObject({ id: c.id, count: 1 });
    await t.answer(c.id, { approve: false });
    expect(await t.dapp.current()).toEqual({ status: 'none' });
  });

  it('keeps 5 requests per site, answering the rest invalid-request', async () => {
    const t = await rig();
    for (let i = 0; i < 5; i++) {
      const ok = await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
      expect(ok.ack).toEqual({ accepted: true });
    }
    const sixth = await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
    expect(sixth.ack).toEqual({ accepted: true });
    expect(one(t.answersFor(sixth.id))).toMatchObject({
      error: { code: 'invalid-request', message: 'Too many requests waiting' },
    });
    // The hostile site did not take anybody else's place.
    for (let i = 2; i <= 4; i++) {
      for (let j = 0; j < 5; j++) {
        const ok = await t.ask('connect', chainId(), t.site(at(i), i, `d${String(i)}`));
        expect(ok.ack).toEqual({ accepted: true });
      }
    }
    expect((await t.dapp.queue()).count).toBe(20);
  });

  it("lets a new site in when other sites fill the queue, ending the busiest one's oldest", async () => {
    const t = await rig();
    const first = await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
    for (let i = 1; i <= 4; i++) {
      for (let j = i === 1 ? 1 : 0; j < 5; j++) {
        await t.ask('connect', chainId(), t.site(at(i), i, `d${String(i)}`));
      }
    }
    expect((await t.dapp.queue()).count).toBe(20);
    const fresh = await t.ask('connect', chainId(), t.site(at(5), 5, 'd5'));
    expect(fresh.ack).toEqual({ accepted: true });
    const queue = await t.dapp.queue();
    expect(queue.count).toBe(20);
    expect(queue.origins).toContain(at(5));
    expect(one(t.answersFor(first.id))).toMatchObject({ error: { code: 'invalid-request' } });
  });

  it('opens one window when requests arrive together', async () => {
    const t = await rig();
    await Promise.all([
      t.ask('connect', chainId(), t.site(at(1), 1, 'd1')),
      t.ask('connect', chainId(), t.site(at(2), 2, 'd2')),
    ]);
    expect(t.created).toHaveLength(1);
  });

  it('refuses a request id that is already waiting', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
    const again = await t.dapp.receive(t.site(at(1), 1, 'd1'), {
      id: a.id,
      method: 'connect',
      params: chainId(),
    });
    await again.after();
    expect(one(t.answersFor(a.id))).toMatchObject({
      error: { code: 'invalid-request', message: 'Duplicate request.' },
    });
    expect((await t.dapp.queue()).count).toBe(1);
  });

  it('acks before the window opens: a window that never opens still leaves the request queued', async () => {
    const t = await rig();
    t.faults.create = 'hang';
    const received = await t.dapp.receive(t.site(), {
      id: 'c'.repeat(32),
      method: 'connect',
      params: chainId(),
    });
    expect(received.ack).toEqual({ accepted: true });
    void received.after();
    await vi.waitFor(async () => {
      expect((await t.dapp.queue()).count).toBe(1);
    });
    expect(t.answersFor('c'.repeat(32))).toEqual([]);
  });

  it('keeps the request waiting, without an error, when the window fails to open', async () => {
    const t = await rig();
    t.faults.create = 'fail';
    const a = await t.ask('connect', chainId());
    expect(a.ack).toEqual({ accepted: true });
    expect(t.answersFor(a.id)).toEqual([]);
    expect((await t.dapp.queue()).count).toBe(1);
    // The window opens on the next try (the unlock screen or the next request).
    t.faults.create = 'ok';
    await t.dapp.openWindow();
    expect(t.created).toHaveLength(1);
  });

  it('answers the page with an error when the worker fails after the ack', async () => {
    const t = await rig();
    t.faults.broken = true;
    const a = await t.ask('getKey', chainId());
    expect(a.ack).toEqual({ accepted: true });
    expect(one(t.answersFor(a.id))).toMatchObject({
      error: { code: 'invalid-request', message: 'The wallet could not handle the request.' },
    });
    expect(one(t.delivered)).toMatchObject({ tabId: 1, documentId: 'doc-1' });
  });

  it('does nothing for a request that arrives after the page gave up on it', async () => {
    const t = await rig();
    const late = await t.dapp.receive(t.site(), {
      id: 'c'.repeat(32),
      method: 'connect',
      params: chainId(),
      sentAt: t.clock.now() - 10_000,
    });
    expect(late.ack).toEqual({
      error: { code: 'unavailable', message: 'BeePocket is not responding. Reload this page.' },
    });
    await late.after();
    expect((await t.dapp.queue()).count).toBe(0);
    expect(t.created).toHaveLength(0);
    // Sent just now, the same request is taken.
    const fresh = await t.dapp.receive(t.site(), {
      id: 'd'.repeat(32),
      method: 'connect',
      params: chainId(),
      sentAt: t.clock.now(),
    });
    expect(fresh.ack).toEqual({ accepted: true });
  });

  it('refuses a send time that is not a number', async () => {
    const t = await rig();
    const received = await t.dapp.receive(t.site(), {
      id: 'c'.repeat(32),
      method: 'connect',
      params: chainId(),
      sentAt: 'now',
    });
    expect(received.ack).toMatchObject({ error: { code: 'invalid-request' } });
  });

  it('drops a queued request its page cancels, and the queue head moves on', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId());
    const b = await t.ask('connect', chainId());
    expect(await t.dapp.queue()).toMatchObject({ count: 2, headId: a.id });
    const cancel = await t.dapp.receive(t.site(), { id: a.id, cancel: true });
    await cancel.after();
    expect(await t.dapp.queue()).toMatchObject({ count: 1, headId: b.id });
    expect(await t.dapp.current()).toMatchObject({ status: 'connect', id: b.id });
    // The page stopped waiting: it is told nothing.
    expect(t.answersFor(a.id)).toEqual([]);
  });

  it('ignores a cancel from another document for a request it did not send', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId());
    for (const other of [t.site(ORIGIN, 1, 'doc-2'), t.site(ORIGIN, 2, 'doc-1')]) {
      const cancel = await t.dapp.receive(other, { id: a.id, cancel: true });
      await cancel.after();
    }
    expect(await t.dapp.queue()).toMatchObject({ count: 1, headId: a.id });
  });

  it('never queues a request cancelled while it was being handled', async () => {
    const t = await rig();
    const id = 'c'.repeat(32);
    const received = await t.dapp.receive(t.site(), { id, method: 'connect', params: chainId() });
    const cancel = await t.dapp.receive(t.site(), { id, cancel: true });
    await cancel.after();
    await received.after();
    expect((await t.dapp.queue()).count).toBe(0);
    expect(t.created).toHaveLength(0);
    expect(t.answersFor(id)).toEqual([]);
  });

  it('does not queue what needs no window', async () => {
    const t = await rig();
    for (let i = 0; i < 25; i++) await t.ask('getKey', chainId(), t.site(at(1), 1, 'd1'));
    expect((await t.dapp.queue()).count).toBe(0);
    expect(t.created).toHaveLength(0);
  });

  it('answers every queued request rejected when the window is closed', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
    const b = await t.ask('connect', chainId(), t.site(at(2), 2, 'd2'));
    await t.dapp.onWindowRemoved(99);
    expect((await t.dapp.queue()).count).toBe(2);
    await t.dapp.onWindowRemoved(1);
    expect(one(t.answersFor(a.id))).toMatchObject({ error: { code: 'rejected' } });
    expect(one(t.answersFor(b.id))).toMatchObject({ error: { code: 'rejected' } });
    expect((await t.dapp.queue()).count).toBe(0);
    expect(t.alarms.has('dapp-expiry')).toBe(false);
  });

  it('removes only the requests of a closed tab', async () => {
    const t = await rig();
    await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
    const b = await t.ask('connect', chainId(), t.site(at(2), 2, 'd2'));
    await t.dapp.onTabRemoved(1);
    expect(await t.dapp.queue()).toEqual({
      head: at(2),
      headId: b.id,
      headTicket: expect.any(String) as string,
      count: 1,
      origins: [at(2)],
    });
    expect(await t.dapp.current()).toMatchObject({ id: b.id });
  });

  it('expires a request after 10 minutes with the alarm set to the earliest one', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
    t.clock.t += 4 * MINUTE;
    const b = await t.ask('connect', chainId(), t.site(at(2), 2, 'd2'));
    // 10 minutes after the first request, which is 6 from now.
    expect(t.alarms.get('dapp-expiry')).toBe(6);

    t.clock.t += 6 * MINUTE;
    await t.dapp.onExpiry();
    expect(one(t.answersFor(a.id))).toMatchObject({ error: { code: 'expired' } });
    expect(t.answersFor(b.id)).toEqual([]);
    expect(t.alarms.get('dapp-expiry')).toBe(4);
    expect(await t.dapp.current()).toMatchObject({ id: b.id, count: 1 });

    t.clock.t += 4 * MINUTE;
    await t.dapp.onExpiry();
    expect(one(t.answersFor(b.id))).toMatchObject({ error: { code: 'expired' } });
    expect(t.alarms.has('dapp-expiry')).toBe(false);
  });

  it('never approves an expired request, even if the window answers late', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
    t.clock.t += 10 * MINUTE;
    const res = await t.answer(a.id, { approve: true, index: 0 });
    expect(res).toMatchObject({ ok: false, error: { code: 'unknown-request' } });
    expect(one(t.answersFor(a.id))).toMatchObject({ error: { code: 'expired' } });
  });

  it('lets expired requests make room for a new one', async () => {
    const t = await rig();
    for (let i = 0; i < 5; i++) await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
    t.clock.t += 10 * MINUTE;
    const fresh = await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
    expect(fresh.ack).toEqual({ accepted: true });
    expect((await t.dapp.queue()).count).toBe(1);
  });

  it('keeps the queue, the count and the expiry across a worker restart', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
    const b = await t.ask('connect', chainId(), t.site(at(2), 2, 'd2'));
    const again = t.restart();
    expect(await again.current()).toMatchObject({ id: a.id, count: 2 });
    t.clock.t += 10 * MINUTE;
    await again.onExpiry();
    expect(one(t.answersFor(a.id))).toMatchObject({ error: { code: 'expired' } });
    expect(one(t.answersFor(b.id))).toMatchObject({ error: { code: 'expired' } });
    // The window was stored too: closing it now finds nothing left to reject.
    await t.restart().onWindowRemoved(1);
    expect(t.delivered).toHaveLength(2);
  });

  it('leaves a request waiting while the wallet is locked, then shows it after unlock', async () => {
    const t = await rig();
    await t.wallet.lock();
    const a = await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
    expect(await t.dapp.current()).toMatchObject({ status: 'locked', origin: at(1), count: 1 });
    expect(await t.dapp.queue()).toMatchObject({ head: at(1), count: 1 });
    expect(t.answersFor(a.id)).toEqual([]);
    await t.wallet.unlock(PASSWORD);
    expect(await t.dapp.current()).toMatchObject({ status: 'connect', id: a.id });
  });

  it('opens the window from the unlock screen only when something waits', async () => {
    const t = await rig();
    await t.dapp.openWindow();
    expect(t.created).toHaveLength(0);
    await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
    await t.dapp.openWindow();
    expect(t.focused).toEqual([1]);
  });
});

describe('signDirect through the composition root', () => {
  it("shows BZE's fee with the wallet's own BZE logo", async () => {
    const t = await rig();
    const c = await t.ask('connect', chainId());
    await t.dapp.current();
    await t.answer(c.id, { approve: true, index: 0 });
    const main = deriveAccount(PHRASE, 0);
    const bodyBytes = buildBody({
      messages: [
        encodeMsgSend({
          fromAddress: main.address,
          toAddress: deriveAccount(PHRASE, 1).address,
          amount: [{ denom: 'ubze', amount: '1000000' }],
        }),
      ],
    });
    const authInfoBytes = buildAuthInfo({
      pubKey: main.pubKey,
      sequence: 3n,
      fee: { amount: [{ denom: 'ubze', amount: '1' }], gasLimit: 1n },
    });
    await t.ask('signDirect', {
      ...chainId(),
      signer: main.address,
      signDoc: {
        bodyBytes: bytesToWire(bodyBytes),
        authInfoBytes: bytesToWire(authInfoBytes),
        ...chainId(),
        accountNumber: '7',
      },
    });
    const view = await t.dapp.current();
    expect(view).toMatchObject({
      status: 'sign',
      fee: { denom: 'ubze', symbol: 'BZE', logo: '/tokens/bze.png' },
    });
    if (view.status !== 'sign') throw new Error('unreachable');
    expect(view.options.find((o) => o.denom === 'ubze')?.logo).toBe('/tokens/bze.png');
    // The clients of the request's first preparation are tied to the request: a page that gives
    // up on it stops their node requests.
    expect(t.clientCalls).toContainEqual([undefined, expect.any(AbortSignal)]);
  });
});

describe('an approval is bound to the request on screen', () => {
  it('connects nothing when the request on screen is replaced by one from another site', async () => {
    const t = await rig();
    const id = 'b'.repeat(32);
    const first = await t.dapp.receive(t.site(at(1), 1, 'd1'), {
      id,
      method: 'connect',
      params: chainId(),
    });
    await first.after();
    const view = await t.dapp.current();
    if (view.status !== 'connect') throw new Error('unreachable');
    expect(view.origin).toBe(at(1));
    const cancel = await t.dapp.receive(t.site(at(1), 1, 'd1'), { id, cancel: true });
    await cancel.after();
    const second = await t.dapp.receive(t.site(at(2), 2, 'd2'), {
      id,
      method: 'connect',
      params: chainId(),
    });
    await second.after();

    const res = await t.dapp.answer(id, {
      approve: true,
      index: 0,
      ticket: view.ticket,
      origin: view.origin,
    });
    expect(res).toMatchObject({ ok: false, error: { code: 'unknown-request' } });
    const profile = await t.wallet.getProfile();
    expect(profile.ok && profile.value.sites.mainnet).toEqual({});
    expect(t.delivered.filter((d) => d.documentId === 'd2').map((d) => d.message)).toMatchObject([
      { dapp: { id, error: { message: 'Duplicate request.' } } },
    ]);
  });

  it('connects nothing when the answer names another site than the request', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId(), t.site(at(1), 1, 'd1'));
    const view = await t.dapp.current();
    if (view.status !== 'connect') throw new Error('unreachable');
    const res = await t.dapp.answer(a.id, {
      approve: true,
      index: 0,
      ticket: view.ticket,
      origin: at(2),
    });
    expect(res).toMatchObject({ ok: false, error: { code: 'unknown-request' } });
    const profile = await t.wallet.getProfile();
    expect(profile.ok && profile.value.sites.mainnet).toEqual({});
    expect(t.answersFor(a.id)).toEqual([]);
    expect(await t.dapp.current()).toMatchObject({ status: 'connect', id: a.id });
  });

  it("keeps a page's own cancel, whatever another page cancels meanwhile", async () => {
    const t = await rig();
    const id = 'c'.repeat(32);
    const received = await t.dapp.receive(t.site(ORIGIN, 1, 'doc-a'), {
      id,
      method: 'connect',
      params: chainId(),
    });
    const own = await t.dapp.receive(t.site(ORIGIN, 1, 'doc-a'), { id, cancel: true });
    await own.after();
    for (let i = 0; i < 100; i++) {
      const other = await t.dapp.receive(t.site(ORIGIN, 2, 'doc-b'), {
        id: (i + 1).toString(16).padStart(32, 'f'),
        cancel: true,
      });
      await other.after();
    }
    await received.after();
    expect((await t.dapp.queue()).count).toBe(0);
    expect(t.created).toHaveLength(0);
    expect(t.answersFor(id)).toEqual([]);
  });

  it('refuses new requests of a site that used 100 ids lately, and still refuses the old ids', async () => {
    const t = await rig();
    const from = t.site(at(1), 1, 'd1');
    const used: string[] = [];
    for (let i = 0; i < 100; i++) {
      const a = await t.ask('connect', chainId(), from);
      expect(t.answersFor(a.id)).toEqual([]);
      await t.answer(a.id, { approve: false });
      used.push(a.id);
    }
    const next = await t.ask('connect', chainId(), from);
    expect(one(t.answersFor(next.id))).toMatchObject({
      error: { code: 'invalid-request', message: 'Too many requests waiting' },
    });
    const again = await t.dapp.receive(from, { id: used[0], method: 'connect', params: chainId() });
    await again.after();
    expect(t.answersFor(used[0] ?? '').at(-1)).toMatchObject({
      error: { message: 'Duplicate request.' },
    });
    // Another site is not held back.
    const other = await t.ask('connect', chainId(), t.site(at(2), 2, 'd2'));
    expect(t.answersFor(other.id)).toEqual([]);
    expect((await t.dapp.queue()).count).toBe(1);
    // Ten minutes later the site's ids are forgotten and it is served again.
    t.clock.t += 10 * MINUTE;
    const later = await t.ask('connect', chainId(), from);
    expect(t.answersFor(later.id)).toEqual([]);
  });

  it('refuses a request id its page already has in hand', async () => {
    const t = await rig();
    const id = 'c'.repeat(32);
    const first = await t.dapp.receive(t.site(), { id, method: 'connect', params: chainId() });
    const again = await t.dapp.receive(t.site(), { id, method: 'connect', params: chainId() });
    expect(first.ack).toEqual({ accepted: true });
    expect(again.ack).toEqual({
      error: { code: 'invalid-request', message: 'Duplicate request.' },
    });
    await first.after();
    expect((await t.dapp.queue()).count).toBe(1);
  });

  it('takes at most 50 requests of one site in hand at once', async () => {
    const t = await rig();
    const from = t.site(at(1), 1, 'd1');
    const id = (i: number) => (i + 1).toString(16).padStart(32, '0');
    const held = [];
    for (let i = 0; i < 50; i++) {
      const r = await t.dapp.receive(from, { id: id(i), method: 'connect', params: chainId() });
      expect(r.ack).toEqual({ accepted: true });
      held.push(r);
    }
    const over = await t.dapp.receive(from, { id: id(50), method: 'connect', params: chainId() });
    expect(over.ack).toEqual({
      error: { code: 'invalid-request', message: 'Too many requests waiting' },
    });
    // Another site is not held back.
    const other = await t.dapp.receive(t.site(at(2), 2, 'd2'), {
      id: id(51),
      method: 'connect',
      params: chainId(),
    });
    expect(other.ack).toEqual({ accepted: true });
    // Once one is handled, the site has room again.
    await held[0]?.after();
    const room = await t.dapp.receive(from, { id: id(52), method: 'connect', params: chainId() });
    expect(room.ack).toEqual({ accepted: true });
  });

  it('refuses a used id again for ten minutes, then takes it', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId());
    await t.answer(a.id, { approve: false });
    const send = async () => {
      const r = await t.dapp.receive(t.site(), { id: a.id, method: 'connect', params: chainId() });
      await r.after();
    };
    await send();
    expect(t.answersFor(a.id).at(-1)).toMatchObject({ error: { message: 'Duplicate request.' } });
    t.clock.t += 10 * MINUTE;
    const before = t.answersFor(a.id).length;
    await send();
    expect(t.answersFor(a.id)).toHaveLength(before);
    expect(await t.dapp.queue()).toMatchObject({ count: 1, headId: a.id });
  });

  it('completes an approval once, however often the window sends it', async () => {
    const t = await rig();
    const a = await t.ask('connect', chainId());
    const view = await t.dapp.current();
    if (view.status !== 'connect') throw new Error('unreachable');
    const user = { approve: true, index: 1, ticket: view.ticket, origin: view.origin };
    const results = await Promise.all([t.dapp.answer(a.id, user), t.dapp.answer(a.id, user)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toMatchObject([
      { ok: false, error: { code: 'unknown-request' } },
    ]);
    expect(t.answersFor(a.id)).toHaveLength(1);
  });

  it(
    'answers only the instance on screen even once its id is no longer remembered',
    {
      timeout: 120_000,
    },
    async () => {
      const t = await rig();
      const id = 'b'.repeat(32);
      const first = await t.dapp.receive(t.site(ORIGIN, 1, 'doc-a'), {
        id,
        method: 'connect',
        params: chainId(),
      });
      await first.after();
      const view = await t.dapp.current();
      if (view.status !== 'connect') throw new Error('unreachable');
      const gone = await t.dapp.receive(t.site(ORIGIN, 1, 'doc-a'), { id, cancel: true });
      await gone.after();
      // Ten other sites use their full share of ids: the oldest remembered ids are forgotten.
      for (let o = 1; o <= 10; o++) {
        const from = t.site(at(o), 10 + o, `d${String(o)}`);
        for (let i = 0; i < 100; i++) {
          const r = await t.ask('connect', chainId(), from);
          const c = await t.dapp.receive(from, { id: r.id, cancel: true });
          await c.after();
        }
      }
      const second = await t.dapp.receive(t.site(ORIGIN, 2, 'doc-b'), {
        id,
        method: 'connect',
        params: chainId(),
      });
      await second.after();
      const replaced = await t.dapp.current();
      expect(replaced).toMatchObject({ status: 'connect', id });
      if (replaced.status !== 'connect') throw new Error('unreachable');
      expect(replaced.ticket).not.toBe(view.ticket);

      const res = await t.dapp.answer(id, {
        approve: true,
        index: 0,
        ticket: view.ticket,
        origin: view.origin,
      });
      expect(res).toMatchObject({ ok: false, error: { code: 'unknown-request' } });
      const profile = await t.wallet.getProfile();
      expect(profile.ok && profile.value.sites.mainnet).toEqual({});
      expect(await t.dapp.current()).toMatchObject({ id, ticket: replaced.ticket });
    },
  );

  it('puts back the answered request, and refuses one that took its id meanwhile', async () => {
    const t = await rig();
    const id = 'b'.repeat(32);
    const first = await t.dapp.receive(t.site(at(1), 1, 'd1'), {
      id,
      method: 'connect',
      params: chainId(),
    });
    await first.after();
    const view = await t.dapp.current();
    if (view.status !== 'connect') throw new Error('unreachable');
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const update = vi
      .spyOn(t.wallet, 'updateProfile')
      .mockImplementationOnce(() =>
        gate.then(() => ({ ok: false, error: { code: 'internal', message: 'Not saved.' } })),
      );
    const answering = t.dapp.answer(id, {
      approve: true,
      index: 0,
      ticket: view.ticket,
      origin: view.origin,
    });
    await vi.waitFor(() => {
      expect(update).toHaveBeenCalled();
    });
    // Long enough for the id to be forgotten while the answer is still being completed.
    t.clock.t += 10 * MINUTE;
    const second = await t.dapp.receive(t.site(at(2), 2, 'd2'), {
      id,
      method: 'connect',
      params: chainId(),
    });
    await second.after();
    release();
    expect(await answering).toMatchObject({ ok: false, error: { code: 'internal' } });

    expect(t.delivered.filter((d) => d.documentId === 'd2').map((d) => d.message)).toMatchObject([
      { dapp: { id, error: { message: 'Duplicate request.' } } },
    ]);
    // The answered request is back (and, this late, ends as expired rather than silently).
    await t.dapp.queue();
    expect(t.delivered.filter((d) => d.documentId === 'd1').map((d) => d.message)).toMatchObject([
      { dapp: { id, error: { code: 'expired' } } },
    ]);
    const profile = await t.wallet.getProfile();
    expect(profile.ok && profile.value.sites.mainnet).toEqual({});
  });
});
