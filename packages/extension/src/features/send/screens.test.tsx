import { deriveAccount, type Clock } from '@beepocket/core';
import { act } from 'preact/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, ok, type Method, type Result } from '../../protocol';
import type { Client } from '../../protocol/client';
import type { SendQuote } from '../../protocol/send';
import { ClientProvider } from '../../popup/client-context';
import { Router } from '../../popup/router';
import { cleanup, fireEvent, render } from '../../ui/test-render';
import { LockEnvProvider } from '../lock/env';
import { SendEnvProvider, type SendEnv } from './env';
import { SendFlow, type SendRoute } from './SendFlow';

type TestRoute = SendRoute | { name: 'home.main'; denom?: string };

/** Home stands in as the token it was asked to open on. */
const HomeStub = ({ route }: { route: { denom?: string } }) => (
  <p>{`HOME ${route.denom ?? '(first token)'}`}</p>
);

afterEach(cleanup);

const PHRASE = `${'abandon '.repeat(23)}art`;
const OWN = deriveAccount(PHRASE, 0).address;
const TO = deriveAccount(PHRASE, 7).address;
const HASH = 'AB'.repeat(32);

const clock: Clock = { now: () => 1_000_000, sleep: () => Promise.resolve() };
const events = { subscribe: () => () => undefined };

const quote = (over: Partial<SendQuote> = {}): SendQuote => ({
  network: 'mainnet',
  from: { index: 0, address: OWN },
  to: TO,
  token: { denom: 'ubze', symbol: 'BZE', decimals: 6 },
  amount: '1500000',
  balance: '5000000',
  gasLimit: '200000',
  fee: {
    denom: 'ubze',
    amount: '2000',
    gasLimit: '200000',
    gasUsed: '166666',
    symbol: 'BZE',
    decimals: 6,
  },
  options: [
    {
      denom: 'ubze',
      amount: '2000',
      gasLimit: '200000',
      gasUsed: '166666',
      symbol: 'BZE',
      decimals: 6,
    },
    {
      denom: 'factory/x/page',
      amount: '5000',
      gasLimit: '300000',
      gasUsed: '250000',
      symbol: 'PAGE',
      decimals: 2,
    },
  ],
  ...over,
});

type Handler = (req: Record<string, unknown>) => Result<unknown> | Promise<Result<unknown>>;

/** Timers run only when the test says so: the fee estimate's debounce is driven by hand. */
function manualScheduler() {
  const timers = new Set<() => void>();
  return {
    timers,
    after(_ms: number, fn: () => void) {
      const timer = () => {
        fn();
      };
      timers.add(timer);
      return () => {
        timers.delete(timer);
      };
    },
    every: () => () => undefined,
    async fire() {
      const due = [...timers];
      timers.clear();
      for (const fn of due) fn();
      await flush();
    },
  };
}

function setup(
  handlers: Partial<Record<Method, Handler>> = {},
  weak = false,
  initial: SendRoute = { name: 'send', denom: 'ubze' },
) {
  const defaults: Partial<Record<Method, Handler>> = {
    'tokens.lookup': () =>
      ok({
        denom: 'ubze',
        symbol: 'BZE',
        name: 'BeeZee',
        decimals: 6,
        kind: 'native',
        source: 'builtin',
        branding: null,
      }),
    'tokens.balances': () =>
      ok({
        denom: 'ubze',
        addresses: [{ index: 0, address: OWN, amount: '5000000' }],
        total: '5000000',
        partial: false,
      }),
    'wallet.addresses': () => ok({ addresses: [{ index: 0, label: 'Main', address: OWN }] }),
    'wallet.state': () => ok({ state: weak ? 'weakLocked' : 'unlocked', retryAt: null }),
    'book.match': (r) =>
      ok(r.input === TO ? { kind: 'contact', name: 'Alex' } : { kind: 'unknown' }),
    'book.list': () => ok({ contacts: [{ name: 'Alex', address: TO }], own: [] }),
    'send.prepare': () => ok(quote()),
    'send.submit': () => ok({ txHash: HASH }),
    'send.status': () =>
      ok({ status: 'confirmed', height: '10', gasUsed: '1', explorerUrl: 'https://scan/txs/x' }),
    'wallet.reauth': () => ok({ status: 'ok' }),
  };
  const table = { ...defaults, ...handlers };
  const call = vi.fn((method: Method, req: unknown) => {
    const h = table[method];
    return Promise.resolve(h ? h(req as Record<string, unknown>) : ok({}));
  });
  const scheduler = manualScheduler();
  const listeners = new Set<() => void>();
  let scheme: 'dark' | 'light' = 'dark';
  const setProperty = vi.fn();
  const themeTarget = { style: { setProperty }, dataset: {} as { scheme?: string } };
  const writeText = vi.fn(() => Promise.resolve());
  const env: SendEnv = {
    scheduler,
    themeTarget,
    scheme: {
      current: () => scheme,
      subscribe: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    },
    clipboard: { writeText },
  };
  const { host } = render(
    <ClientProvider client={{ call } as unknown as Client}>
      <LockEnvProvider clock={clock} events={events}>
        <SendEnvProvider env={env}>
          <Router<TestRoute> table={{ send: SendFlow, 'home.main': HomeStub }} initial={initial} />
        </SendEnvProvider>
      </LockEnvProvider>
    </ClientProvider>,
  );
  const switchScheme = (next: 'dark' | 'light') => {
    scheme = next;
    for (const l of listeners) l();
  };
  return { host, call, scheduler, themeTarget, switchScheme, writeText };
}

const prepares = (call: ReturnType<typeof vi.fn>) =>
  call.mock.calls.filter(([m]) => m === 'send.prepare').map(([, req]) => req as object);
const submits = (call: ReturnType<typeof vi.fn>) =>
  call.mock.calls.filter(([m]) => m === 'send.submit').length;

const flush = async () => {
  for (let i = 0; i < 4; i++) await act(() => new Promise<void>((r) => setTimeout(r, 0)));
};
const field = (host: HTMLElement, label: string): HTMLInputElement => {
  const l = [...host.querySelectorAll('label')].find((x) => x.textContent === label);
  const input = l && host.querySelector<HTMLInputElement>(`#${l.getAttribute('for') ?? ''}`);
  if (!input) throw new Error(`no field ${label}`);
  return input;
};
const type = (el: HTMLInputElement, value: string) => {
  el.value = value;
  fireEvent(el, 'input');
};
const button = (host: HTMLElement, text: string): HTMLButtonElement | null =>
  [...host.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent).trim() === text,
  ) ?? null;
const press = async (host: HTMLElement, text: string) => {
  fireEvent(button(host, text), 'click');
  await flush();
};
const submitForm = async (host: HTMLElement) => {
  fireEvent(host.querySelector('form'), 'submit');
  await flush();
};

async function toReview(host: HTMLElement) {
  await flush();
  type(field(host, 'To'), TO);
  type(field(host, 'Amount'), '1.5');
  await flush();
  await submitForm(host);
}

describe('send form', () => {
  it('preselects the sender a Home row asked for, not the richest one', async () => {
    const SECOND = deriveAccount(PHRASE, 1).address;
    const { host, call, scheduler } = setup(
      {
        'wallet.addresses': () =>
          ok({
            addresses: [
              { index: 0, label: 'Main', address: OWN },
              { index: 1, label: 'Savings', address: SECOND },
            ],
          }),
        'tokens.balances': () =>
          ok({
            denom: 'ubze',
            addresses: [
              { index: 0, address: OWN, amount: '5000000' },
              { index: 1, address: SECOND, amount: '2000000' },
            ],
            total: '7000000',
            partial: false,
          }),
      },
      false,
      { name: 'send', denom: 'ubze', fromIndex: 1 },
    );
    await flush();
    expect(button(host, 'From Savings, 2.00 BZE. Change address')).not.toBeNull();
    type(field(host, 'To'), TO);
    type(field(host, 'Amount'), '1');
    await scheduler.fire();
    expect(prepares(call)).toEqual([{ fromIndex: 1, to: TO, denom: 'ubze', amount: '1' }]);
  });

  it('shows the token, the sender and what is available', async () => {
    const { host } = setup();
    await flush();
    expect(host.textContent).toContain('Send BZE');
    expect(host.textContent).toContain('Main');
    expect(host.textContent).toContain('Available 5.00 BZE');
  });

  it('shows the book match line and offers Save it for an unknown valid address', async () => {
    const { host, call } = setup({
      'book.match': (r) =>
        ok(r.input === TO ? { kind: 'contact', name: 'Alex' } : { kind: 'unknown' }),
    });
    await flush();
    type(field(host, 'To'), TO);
    await flush();
    expect(host.querySelector('.bp-send-match')?.textContent).toBe('Alex· address book');

    // An address that is valid but unknown offers "Save it".
    const unknown = 'bze1' + 'q'.repeat(38);
    type(field(host, 'To'), unknown);
    await flush();
    expect(call).toHaveBeenCalledWith('book.match', { input: unknown });
  });

  it('fills the recipient from the address book picker', async () => {
    const { host } = setup();
    await flush();
    await press(host, 'Open address book');
    await press(host, 'Choose Alex');
    expect(field(host, 'To').value).toBe(TO);
    expect(host.querySelector('[role=dialog]')).toBeNull();
  });

  it('Review in the pinned footer submits the form, so Enter in a field reaches Review', async () => {
    const { host } = setup();
    await flush();
    type(field(host, 'To'), TO);
    type(field(host, 'Amount'), '1.5');
    const review = button(host, 'Review');
    const form = host.querySelector('form');
    // Enter submits a form through its submit button: the footer button must belong to it.
    expect(review?.type).toBe('submit');
    expect(review?.form).toBe(form);
    fireEvent(review, 'click');
    await flush();
    expect(host.querySelector('.bp-send-hero')).not.toBeNull();
  });

  it('puts the whole balance in the amount with Max and sends max to prepare', async () => {
    const { host, call } = setup();
    await flush();
    type(field(host, 'To'), TO);
    await press(host, 'Max');
    expect(field(host, 'Amount').value).toBe('5');
    await submitForm(host);
    expect(call).toHaveBeenCalledWith(
      'send.prepare',
      expect.objectContaining({ max: true, amount: '5', denom: 'ubze', fromIndex: 0, to: TO }),
    );
  });

  it('shows the reason a send cannot be prepared', async () => {
    const { host } = setup({
      'send.prepare': () => fail('cannot-pay-fee', 'x'),
    });
    await toReview(host);
    expect(host.textContent).toContain("This address can't pay the network fee.");
    expect(host.querySelector('.bp-send-hero')).toBeNull();
  });
});

describe('review', () => {
  it('shows what will be signed: amount, parties, fee and total', async () => {
    const { host } = setup();
    await toReview(host);
    expect(host.querySelector('.bp-send-hero')?.textContent).toContain('1.50');
    expect(host.textContent).toContain('Alex');
    expect(host.textContent).toContain(TO);
    expect(host.textContent).toContain('1.502');
    expect(host.textContent).toContain("A sent transaction can't be undone");
  });

  it('asks for the password in the weak lock and then sends', async () => {
    const submit = vi.fn(() => ok({ txHash: HASH }));
    const { host, call } = setup({ 'send.submit': submit }, true);
    await toReview(host);
    // The board's label line: the lock icon, then the text; the field shows "Password".
    expect(host.querySelector('.bp-lock-form-label [data-icon="lock"]')).not.toBeNull();
    expect(host.querySelector('.bp-lock-form-label')?.textContent).toBe(
      'Enter your password to sign',
    );
    expect(host.querySelector('input[type=password]')?.getAttribute('placeholder')).toBe(
      'Password',
    );
    // Confirm is the password form's own button, disabled until a password is typed.
    const confirm = button(host, 'Confirm and send');
    expect(confirm?.closest('form')?.querySelector('input[type=password]')).not.toBeNull();
    expect(confirm?.disabled).toBe(true);
    fireEvent(confirm, 'click');
    await flush();
    expect(submit).not.toHaveBeenCalled();
    const password = host.querySelector<HTMLInputElement>('input[type=password]');
    if (!password) throw new Error('no password field');
    type(password, 'pw');
    fireEvent(password.closest('form'), 'submit');
    await flush();
    await flush();
    expect(call).toHaveBeenCalledWith('wallet.reauth', { password: 'pw' });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Sent');
  });

  it('signs nothing in the weak lock while the password is wrong', async () => {
    const submit = vi.fn(() => ok({ txHash: HASH }));
    const { host, call } = setup(
      {
        'send.submit': submit,
        'wallet.reauth': () => ok({ status: 'wrong-password', retryAt: null }),
      },
      true,
    );
    await toReview(host);
    const password = host.querySelector<HTMLInputElement>('input[type=password]');
    if (!password) throw new Error('no password field');
    type(password, 'nope');
    fireEvent(password.closest('form'), 'submit');
    await flush();
    expect(call).toHaveBeenCalledWith('wallet.reauth', { password: 'nope' });
    expect(submit).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Wrong password');
  });

  it('shows the new fee when the worker says the review changed', async () => {
    let calls = 0;
    const { host } = setup({
      'send.submit': () => fail('review-changed', 'changed'),
      'send.prepare': () =>
        ok(
          ++calls === 1
            ? quote()
            : quote({
                fee: {
                  denom: 'ubze',
                  amount: '3000',
                  gasLimit: '200000',
                  gasUsed: '166666',
                  symbol: 'BZE',
                  decimals: 6,
                },
              }),
        ),
    });
    await toReview(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain('The network fee changed');
    expect(host.textContent).toContain('0.003 BZE');
  });

  it('signs for the network and the address on the review screen', async () => {
    const { host, call } = setup({ 'send.prepare': () => ok(quote({ network: 'testnet' })) });
    await toReview(host);
    expect(host.querySelector('.bp-screen-header')?.textContent).toContain('Testnet');
    await press(host, 'Confirm and send');
    expect(call).toHaveBeenCalledWith(
      'send.submit',
      expect.objectContaining({ network: 'testnet', fromIndex: 0, fromAddress: OWN }),
    );
  });

  it('marks no network on a mainnet review, without asking the worker', async () => {
    const { host, call } = setup();
    await toReview(host);
    expect(host.querySelector('.bp-screen-header')?.textContent).not.toContain('Testnet');
    expect(call.mock.calls.some(([m]) => m === 'network.get')).toBe(false);
  });

  it('says the send changed when it cannot be reviewed again, next to the reason', async () => {
    let calls = 0;
    const { host } = setup({
      'send.submit': () => fail('review-changed', 'changed'),
      'send.prepare': () =>
        ++calls === 1
          ? ok(quote({ network: 'testnet' }))
          : fail('token-unavailable', "This token's details could not be read."),
    });
    await toReview(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain(
      'This send changed since you reviewed it and could not be prepared again',
    );
    expect(host.textContent).toContain("This token's details could not be read.");
    expect(host.textContent).not.toContain('The network fee changed');
  });

  it('says the network or the sender changed when that is what moved', async () => {
    let calls = 0;
    const { host } = setup({
      'send.submit': () => fail('review-changed', 'changed'),
      'send.prepare': () => ok(++calls === 1 ? quote({ network: 'testnet' }) : quote()),
    });
    await toReview(host);
    expect(host.querySelector('.bp-screen-header')?.textContent).toContain('Testnet');
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain('The network or the sending address changed');
    expect(host.textContent).not.toContain('The network fee changed');
    expect(host.querySelector('.bp-screen-header')?.textContent).not.toContain('Testnet');
  });
});

describe('result', () => {
  it('shows success and Done goes home with fresh balances', async () => {
    const { host, call } = setup();
    await toReview(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain('Sent');
    expect(host.querySelector('a[href="https://scan/txs/x"]')).not.toBeNull();
    expect(call).toHaveBeenCalledWith('tokens.balances', { denom: 'ubze', refresh: true });
    await press(host, 'Done');
    expect(host.textContent).toBe('HOME ubze');
  });

  it("shows the node's message on failure and Try again goes back to a fresh review", async () => {
    const prepare = vi.fn(() => ok(quote()));
    const { host } = setup({
      'send.submit': () => fail('tx-rejected', 'insufficient fee; got: 1ubze required: 2ubze'),
      'send.prepare': prepare,
    });
    await toReview(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain('Send failed');
    expect(host.textContent).toContain('insufficient fee; got: 1ubze required: 2ubze');
    await press(host, 'Try again');
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(host.querySelector('.bp-send-hero')).not.toBeNull();
  });

  it.each([
    [
      'Outflow exceeds quota - Net Outflow: 1000, Channel Value: 5000, Threshold: 10%: quota exceeded',
      'This transfer is over the daily limit for this route. Try a smaller amount or try again later.',
    ],
    [
      'denom ufoo is blacklisted: denom is blacklisted',
      'Transfers of this token to other chains are stopped.',
    ],
    [
      'channel channel-3: ibc transfers on this channel are stopped',
      'Transfers on this route are stopped.',
    ],
    [
      'circuit breaker disables execution of this message: /cosmos.bank.v1beta1.MsgSend',
      'This action is paused on BeeZee for now. Please try again later.',
    ],
  ])('shows plain words for %s, with the node text kept as its message', async (log, words) => {
    const { host } = setup({ 'send.submit': () => fail('tx-rejected', log) });
    await toReview(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain('Send failed');
    expect(host.textContent).toContain(words);
    expect(host.querySelector('.bp-send-error')?.textContent).toContain(log);
  });

  it('shows plain words for a refusal found once the transaction was included', async () => {
    const log = 'circuit breaker disables execution of this message: /cosmos.bank.v1beta1.MsgSend';
    const { host } = setup({
      'send.status': () => ok({ status: 'failed', message: log, explorerUrl: null }),
    });
    await toReview(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain(
      'This action is paused on BeeZee for now. Please try again later.',
    );
    expect(host.querySelector('.bp-send-error')?.textContent).toContain(log);
  });

  it('reports a transaction that failed on chain, with its hash and the fee it cost', async () => {
    const { host, writeText } = setup({
      'send.status': () =>
        ok({ status: 'failed', message: 'out of gas', explorerUrl: 'https://scan/txs/x' }),
    });
    await toReview(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain('out of gas');
    expect(host.textContent).toContain('The network fee was still charged.');
    expect(host.textContent).toContain('0.002 BZE');
    expect(host.querySelector('a[href="https://scan/txs/x"]')).not.toBeNull();
    await press(host, 'Copy transaction hash');
    expect(writeText).toHaveBeenCalledWith(HASH);
  });

  it('shows no hash or fee for a broadcast the node refused', async () => {
    const { host } = setup({ 'send.submit': () => fail('tx-rejected', 'insufficient fee') });
    await toReview(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain('The network fee may still be charged.');
    expect(host.textContent).not.toContain('Tx hash');
  });

  it('never calls a send failed when the chain could not be asked', async () => {
    const { host } = setup({
      'send.submit': () => ok({ txHash: HASH, unconfirmed: true }),
      'send.status': () => fail('network-error', 'down'),
    });
    await toReview(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain('Status unknown');
    expect(host.textContent).toContain('We could not confirm this send');
    expect(host.textContent).not.toContain('Send failed');
  });

  it('never says the funds did not move when the outcome is unknown, and offers no Try again', async () => {
    const { host } = setup({
      'send.submit': () => ok({ txHash: HASH, unconfirmed: true }),
      'send.status': () => ok({ status: 'pending', explorerUrl: 'https://scan/txs/x' }),
    });
    await toReview(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain('Status unknown');
    expect(host.textContent).toContain('check Activity before you send again');
    expect(host.textContent).not.toContain('did not move');
    expect(button(host, 'Try again')).toBeNull();
  });

  it('never calls a send failed when the wallet service lost its answer, with no hash to show', async () => {
    const { host, call } = setup({
      'send.submit': () => fail('transport', 'The wallet service did not answer.'),
    });
    await toReview(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain('Status unknown');
    expect(host.textContent).toContain('check Activity before you send again');
    expect(host.textContent).not.toContain('Send failed');
    expect(host.textContent).not.toContain('did not move');
    expect(host.textContent).not.toContain('Tx hash');
    expect(button(host, 'Try again')).toBeNull();
    expect(call.mock.calls.some(([m]) => m === 'send.status')).toBe(false);
    await press(host, 'Done');
    expect(host.textContent).toBe('HOME ubze');
  });

  it('still says failed for an error of the wallet service that proves nothing was sent', async () => {
    const { host } = setup({
      'send.submit': () => fail('internal', 'The wallet could not complete the request.'),
    });
    await toReview(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain('Send failed');
    expect(host.textContent).not.toContain('Status unknown');
  });

  it('stays on Review and says a previous send is still pending', async () => {
    const { host, call } = setup({
      'send.submit': () => fail('send-pending', 'A previous send is still pending.'),
    });
    await toReview(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain('A previous send is still pending — check Activity');
    expect(host.textContent).not.toContain('Send failed');
    expect(host.textContent).not.toContain('did not move');
    expect(button(host, 'Confirm and send')).not.toBeNull();
    expect(submits(call)).toBe(1);
  });

  it('says still pending when the chain has not confirmed in time', async () => {
    const { host } = setup({
      'send.status': () => ok({ status: 'pending', explorerUrl: 'https://scan/txs/x' }),
    });
    await toReview(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain('Still pending');
    expect(host.querySelector('a[href="https://scan/txs/x"]')).not.toBeNull();
  });
});

describe('leaving Send', () => {
  const PAGE = 'factory/x/page';
  const onPage = (handlers: Partial<Record<Method, Handler>> = {}) =>
    setup(
      {
        'tokens.lookup': () =>
          ok({
            denom: PAGE,
            symbol: 'PAGE',
            name: 'Page',
            decimals: 6,
            kind: 'factory',
            source: 'chain',
            branding: null,
          }),
        'tokens.balances': () =>
          ok({
            denom: PAGE,
            addresses: [{ index: 0, address: OWN, amount: '5000000' }],
            total: '5000000',
            partial: false,
          }),
        ...handlers,
      },
      false,
      { name: 'send', denom: PAGE },
    );

  it('Back while loading returns Home on the token being sent', async () => {
    const { host } = onPage({ 'tokens.lookup': () => new Promise<never>(() => undefined) });
    await flush();
    expect(host.textContent).toContain('Loading');
    await press(host, 'Back');
    expect(host.textContent).toBe(`HOME ${PAGE}`);
  });

  it('Back on the form returns Home on the token being sent', async () => {
    const { host } = onPage();
    await flush();
    await press(host, 'Back');
    expect(host.textContent).toBe(`HOME ${PAGE}`);
  });

  it('Back on Review returns to the form, not Home', async () => {
    const { host } = onPage();
    await toReview(host);
    await press(host, 'Back');
    expect(field(host, 'Amount').value).toBe('1.5');
  });

  it('Done after a success returns Home on the token sent', async () => {
    const { host } = onPage();
    await toReview(host);
    await press(host, 'Confirm and send');
    await press(host, 'Done');
    expect(host.textContent).toBe(`HOME ${PAGE}`);
  });

  it('Back to wallet after a failure returns Home on the token', async () => {
    const { host } = onPage({
      'send.status': () => ok({ status: 'failed', message: 'out of gas', explorerUrl: null }),
    });
    await toReview(host);
    await press(host, 'Confirm and send');
    await press(host, 'Back to wallet');
    expect(host.textContent).toBe(`HOME ${PAGE}`);
  });

  it('Done on a send still pending returns Home on the token', async () => {
    const { host } = onPage({ 'send.status': () => ok({ status: 'pending', explorerUrl: null }) });
    await toReview(host);
    await press(host, 'Confirm and send');
    await press(host, 'Done');
    expect(host.textContent).toBe(`HOME ${PAGE}`);
  });
});

describe('fee on the form', () => {
  const PAGE_FEE = {
    denom: 'factory/x/page',
    amount: '5000',
    gasLimit: '300000',
    gasUsed: '250000',
    symbol: 'PAGE',
    decimals: 2,
  };
  const priced = (r: Record<string, unknown>) =>
    ok(
      r.feeDenom === PAGE_FEE.denom
        ? quote({ fee: PAGE_FEE, gasLimit: PAGE_FEE.gasLimit })
        : quote(),
    );

  it('simulates only once From, To and Amount are valid', async () => {
    const { host, call, scheduler } = setup();
    await flush();
    type(field(host, 'To'), 'bze1nope');
    type(field(host, 'Amount'), '1.5');
    await scheduler.fire();
    type(field(host, 'To'), TO);
    type(field(host, 'Amount'), '0');
    await scheduler.fire();
    type(field(host, 'Amount'), '6');
    await scheduler.fire();
    expect(host.textContent).toContain('This address holds less than that.');
    type(field(host, 'Amount'), '1.1234567');
    await scheduler.fire();
    expect(prepares(call)).toEqual([]);
    expect(host.textContent).toContain('—');
  });

  it('is debounced: rapid typing simulates once, with the last values, after the delay', async () => {
    const { host, call, scheduler } = setup();
    await flush();
    type(field(host, 'To'), TO);
    type(field(host, 'Amount'), '1');
    type(field(host, 'Amount'), '1.');
    type(field(host, 'Amount'), '1.5');
    await flush();
    // Nothing goes to the network before the timer fires.
    expect(prepares(call)).toEqual([]);
    expect(scheduler.timers.size).toBe(1);
    await scheduler.fire();
    expect(prepares(call)).toEqual([{ fromIndex: 0, to: TO, denom: 'ubze', amount: '1.5' }]);
    expect(button(host, 'Network fee about 0.002 BZE. Change fee token')).not.toBeNull();
  });

  it('changing the fee token on the form re-prices it and Review shows it read-only', async () => {
    const prepare = vi.fn(priced);
    const { host, call, scheduler } = setup({ 'send.prepare': prepare });
    await flush();
    type(field(host, 'To'), TO);
    type(field(host, 'Amount'), '1.5');
    await scheduler.fire();
    await press(host, 'Network fee about 0.002 BZE. Change fee token');
    const dialog = host.querySelector('[role=dialog]');
    expect(dialog?.querySelector('h2')?.textContent).toBe('Pay network fee with');
    expect(dialog?.textContent).toContain('Selected');
    // Only the options: no intro above them and no note below.
    expect(dialog?.querySelectorAll('.bp-send-options > p')).toHaveLength(0);
    expect(dialog?.textContent).not.toContain('Paid from');
    expect(dialog?.textContent).not.toContain('Only tokens held by this address are listed.');
    await press(host, 'PAGE, ≈ 50.00 PAGE');
    await scheduler.fire();
    expect(prepare).toHaveBeenLastCalledWith(
      expect.objectContaining({ feeDenom: 'factory/x/page' }),
    );
    expect(button(host, 'Network fee about 50.00 PAGE. Change fee token')).not.toBeNull();

    await submitForm(host);
    expect(host.querySelector('.bp-send-hero')).not.toBeNull();
    expect(host.textContent).toContain('1.50 BZE + 50.00 PAGE');
    // Review has no fee control: only Confirm, Edit and Back.
    expect(
      [...host.querySelectorAll('button')].map(
        (b) => b.getAttribute('aria-label') ?? b.textContent,
      ),
    ).toEqual(['Back', 'Confirm and send', 'Edit']);
    expect(submits(call)).toBe(0);
    // What is signed is the picked fee with its own gas limit.
    await press(host, 'Confirm and send');
    expect(call).toHaveBeenCalledWith(
      'send.submit',
      expect.objectContaining({
        feeDenom: 'factory/x/page',
        feeAmount: '5000',
        gasLimit: '300000',
      }),
    );
  });

  it("Edit and the form's Review are separate buttons, so a tap on Edit never submits", async () => {
    const { host } = setup();
    await toReview(host);
    const editButton = button(host, 'Edit');
    await press(host, 'Edit');
    const review = button(host, 'Review');
    expect(review?.type).toBe('submit');
    // A reused element turns submit during the tap and the browser submits the form.
    expect(review).not.toBe(editButton);
    expect(editButton?.isConnected).toBe(false);
  });

  it('Edit goes back to the form with every value kept, fee token included', async () => {
    const prepare = vi.fn(priced);
    const { host, scheduler } = setup({ 'send.prepare': prepare });
    await flush();
    type(field(host, 'To'), TO);
    type(field(host, 'Amount'), '1.5');
    await scheduler.fire();
    await press(host, 'Network fee about 0.002 BZE. Change fee token');
    await press(host, 'PAGE, ≈ 50.00 PAGE');
    await submitForm(host);
    await press(host, 'Edit');
    expect(field(host, 'To').value).toBe(TO);
    expect(field(host, 'Amount').value).toBe('1.5');
    await scheduler.fire();
    expect(button(host, 'Network fee about 50.00 PAGE. Change fee token')).not.toBeNull();
    await submitForm(host);
    expect(prepare).toHaveBeenLastCalledWith({
      fromIndex: 0,
      to: TO,
      denom: 'ubze',
      amount: '1.5',
      feeDenom: 'factory/x/page',
    });
  });

  it('a late estimate never changes what Review signs', async () => {
    let release: (r: Result<unknown>) => void = () => undefined;
    let n = 0;
    const { host, call, scheduler } = setup({
      'send.prepare': () =>
        ++n === 1
          ? new Promise<Result<unknown>>((r) => {
              release = r;
            })
          : ok(quote()),
    });
    await flush();
    type(field(host, 'To'), TO);
    type(field(host, 'Amount'), '1.5');
    await scheduler.fire();
    await submitForm(host);
    expect(host.textContent).toContain('1.502 BZE');
    release(
      ok(
        quote({
          fee: {
            denom: 'ubze',
            amount: '9000000',
            gasLimit: '200000',
            gasUsed: '166666',
            symbol: 'BZE',
            decimals: 6,
          },
        }),
      ),
    );
    await flush();
    await scheduler.fire();
    expect(host.textContent).toContain('1.502 BZE');
    await press(host, 'Confirm and send');
    expect(call).toHaveBeenCalledWith(
      'send.submit',
      expect.objectContaining({ feeAmount: '2000', amount: '1500000' }),
    );
  });

  it('signs and broadcasts nothing before Confirm on Review', async () => {
    const { host, call, scheduler } = setup({ 'send.prepare': vi.fn(priced) });
    await flush();
    type(field(host, 'To'), TO);
    type(field(host, 'Amount'), '1.5');
    await scheduler.fire();
    await press(host, 'Network fee about 0.002 BZE. Change fee token');
    await press(host, 'PAGE, ≈ 50.00 PAGE');
    await scheduler.fire();
    await press(host, 'Max');
    await scheduler.fire();
    await submitForm(host);
    await press(host, 'Edit');
    await submitForm(host);
    expect(submits(call)).toBe(0);
    await press(host, 'Confirm and send');
    expect(submits(call)).toBe(1);
  });

  it("applies the token's kit and follows the scheme", async () => {
    const { themeTarget, switchScheme } = setup();
    await flush();
    expect(themeTarget.dataset.scheme).toBe('dark');
    expect(themeTarget.style.setProperty).toHaveBeenCalledWith('--bp-primary', expect.any(String));
    switchScheme('light');
    expect(themeTarget.dataset.scheme).toBe('light');
  });
});

describe('memo', () => {
  /** A quote that carries the memo it was asked for, as the worker's does. */
  const withMemo: Handler = (r) => ok(quote(typeof r.memo === 'string' ? { memo: r.memo } : {}));
  const submitted = (call: ReturnType<typeof vi.fn>) =>
    call.mock.calls.filter(([m]) => m === 'send.submit').map(([, req]) => req as object);
  const labels = (host: HTMLElement) =>
    [...host.querySelectorAll('label')].map((l) => l.textContent);

  async function fill(host: HTMLElement, memo: string) {
    await flush();
    type(field(host, 'To'), TO);
    type(field(host, 'Memo'), memo);
    type(field(host, 'Amount'), '1.5');
    await flush();
  }

  it('sits under To with a hint, and goes to the fee estimate trimmed', async () => {
    const { host, call, scheduler } = setup();
    await flush();
    expect(labels(host).indexOf('Memo')).toBe(labels(host).indexOf('To') + 1);
    expect(host.textContent).toContain('Exchanges often need a memo for a deposit.');
    await fill(host, '  1049 ');
    await scheduler.fire();
    expect(prepares(call)).toEqual([
      { fromIndex: 0, to: TO, denom: 'ubze', amount: '1.5', memo: '1049' },
    ]);
  });

  it('counts bytes: 256 are fine, one more says so and keeps Review out of reach', async () => {
    const { host, call, scheduler } = setup();
    await fill(host, 'é'.repeat(128));
    expect(field(host, 'Memo').getAttribute('aria-invalid')).not.toBe('true');
    expect(button(host, 'Review')?.disabled).toBe(false);

    type(field(host, 'Memo'), `${'é'.repeat(128)}a`);
    await flush();
    expect(field(host, 'Memo').getAttribute('aria-invalid')).toBe('true');
    expect(host.textContent).toContain('The memo can be at most 256 bytes long.');
    expect(button(host, 'Review')?.disabled).toBe(true);
    await scheduler.fire();
    await submitForm(host);
    expect(prepares(call)).toEqual([]);
    expect(host.querySelector('.bp-send-hero')).toBeNull();
  });

  it('refuses hidden characters before Review', async () => {
    const { host, call, scheduler } = setup();
    await fill(host, '10\u200B49');
    expect(host.textContent).toContain('Use one line of plain text, with no line breaks');
    expect(button(host, 'Review')?.disabled).toBe(true);
    await scheduler.fire();
    await submitForm(host);
    expect(prepares(call)).toEqual([]);
  });

  it('refuses a recovery phrase and never hands it to the worker', async () => {
    const { host, call, scheduler } = setup();
    await fill(host, PHRASE);
    expect(host.textContent).toContain('This is a recovery phrase. Never put it in a memo');
    await scheduler.fire();
    await submitForm(host);
    expect(JSON.stringify(call.mock.calls)).not.toContain('abandon');
    expect(host.querySelector('.bp-send-hero')).toBeNull();
  });

  it("shows the worker's refusal under the memo", async () => {
    const { host } = setup({ 'send.prepare': () => fail('memo-phrase', 'x') });
    await fill(host, '1049');
    await submitForm(host);
    expect(field(host, 'Memo').getAttribute('aria-invalid')).toBe('true');
    expect(host.textContent).toContain('This is a recovery phrase. Never put it in a memo');
    expect(host.querySelector('.bp-send-hero')).toBeNull();
  });

  it('is shown on Review, kept on Back and Edit, and the reviewed one is signed', async () => {
    const { host, call } = setup({ 'send.prepare': withMemo });
    await fill(host, ' 1049 ');
    await submitForm(host);
    expect(host.querySelector('.bp-send-memo')?.textContent).toBe('1049');

    await press(host, 'Back');
    expect(field(host, 'Memo').value).toBe(' 1049 ');
    await submitForm(host);
    await press(host, 'Edit');
    expect(field(host, 'Memo').value).toBe(' 1049 ');

    // Changed after a review: it is reviewed again, and only the new one is signed.
    type(field(host, 'Memo'), '2077');
    await submitForm(host);
    expect(host.querySelector('.bp-send-memo')?.textContent).toBe('2077');
    await press(host, 'Confirm and send');
    expect(submitted(call)).toEqual([expect.objectContaining({ memo: '2077' })]);
  });

  it('estimates the fee again when the memo changes', async () => {
    const { host, call, scheduler } = setup({ 'send.prepare': withMemo });
    await fill(host, '1049');
    await scheduler.fire();
    type(field(host, 'Memo'), '104900');
    await flush();
    await scheduler.fire();
    expect(prepares(call).map((r) => (r as { memo?: string }).memo)).toEqual(['1049', '104900']);
  });

  it('keeps the memo when the worker says the review changed', async () => {
    let calls = 0;
    const { host, call } = setup({
      'send.submit': () => fail('review-changed', 'changed'),
      'send.prepare': (r) => {
        const fee = { ...quote().fee, amount: ++calls === 1 ? '2000' : '3000' };
        return ok(quote({ fee, ...(typeof r.memo === 'string' ? { memo: r.memo } : {}) }));
      },
    });
    await fill(host, '1049');
    await submitForm(host);
    await press(host, 'Confirm and send');
    expect(host.textContent).toContain('0.003 BZE');
    expect(prepares(call).at(-1)).toMatchObject({ memo: '1049' });
    expect(host.querySelector('.bp-send-memo')?.textContent).toBe('1049');
  });

  it("signs the quote's memo, not the form's", async () => {
    const { host, call } = setup({ 'send.prepare': () => ok(quote({ memo: 'from the quote' })) });
    await fill(host, '1049');
    await submitForm(host);
    await press(host, 'Confirm and send');
    expect(submitted(call)).toEqual([expect.objectContaining({ memo: 'from the quote' })]);
  });

  it('shows and signs no memo when there is none', async () => {
    const { host, call } = setup();
    await toReview(host);
    expect(host.querySelector('.bp-send-memo')).toBeNull();
    await press(host, 'Confirm and send');
    const [sent] = submitted(call);
    expect(sent).toBeDefined();
    expect(sent).not.toHaveProperty('memo');
  });
});
