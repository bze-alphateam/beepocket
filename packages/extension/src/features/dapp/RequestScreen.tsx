import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../../i18n';
import { Layout } from '../../popup/Layout';
import { useClient } from '../../popup/client-context';
import type { CurrentRequest, QueueView, Result } from '../../protocol';
import { Banner, Button, DetailCard, ResultLayout, SiteCard, Spinner } from '../../ui';
import { PasswordGate } from '../lock/PasswordGate';
import { useHomeEnv } from '../home/env';
import { useLockEnv } from '../lock/env';
import { UnlockPanel } from '../lock/UnlockScreen';
import { feeText } from '../send/format';
import { refusalWords, type Answer } from './answers';
import { ConnectScreen } from './ConnectScreen';
import { SignScreen } from './SignScreen';

export interface RequestScreenProps {
  /** Closes the window (`window.close()`); called when nothing waits any more. */
  close: () => void;
}

const NEXT_MS = 600;
const POLL_MS = 1_000;

/** The host of an origin, for the result line ("dex.getbze.com shows the result"). */
function hostOf(origin: string): string {
  try {
    return new URL(origin).host || origin;
  } catch {
    return origin;
  }
}

/** What was just answered, shown while the next request loads (`W-Sign-Done`, `W-Sign-Next`). */
function Answered({ answer, waiting }: { answer: Answer | null; waiting: number }) {
  const status = (
    <p class="bp-dapp-next" role="status">
      {t('dapp.queue.next', { n: String(waiting) })}
    </p>
  );
  if (answer === null) {
    return (
      <Layout>
        <div class="bp-dapp-center">{status}</div>
      </Layout>
    );
  }
  const site = hostOf(answer.origin);
  const approved = answer.status === 'approved';
  const title = !approved
    ? t('dapp.done.rejected')
    : answer.kind === 'sign'
      ? t('dapp.done.approved')
      : t('dapp.done.connected');
  const sub = !approved
    ? t('dapp.done.rejectSub', { site })
    : answer.kind === 'sign'
      ? t('dapp.done.signSub', { site })
      : t('dapp.done.connectSub', { site, label: answer.label });
  return (
    <Layout>
      <ResultLayout status={approved ? 'ok' : 'bad'} title={title} sub={sub} actions={status}>
        {approved && answer.kind === 'sign' ? (
          <DetailCard
            rows={[
              [t('dapp.done.from'), answer.label],
              [t('dapp.done.fee'), feeText(answer.fee)],
            ]}
          />
        ) : (
          <SiteCard origin={answer.origin} />
        )}
      </ResultLayout>
    </Layout>
  );
}

type Refused = Extract<Answer, { status: 'refused' }>;

/** A refusal on screen: the ticket it answered, and whether what comes next is known yet. */
interface RefusedShown {
  answer: Refused;
  ticket: string;
  known: boolean;
}

interface RefusedAnswerProps {
  answer: Refused;
  /** Another request waits: the button shows it, else it closes the window. */
  waiting: boolean;
  /** What comes next is known: until then the button waits. */
  known: boolean;
  onDone: () => void;
}

/**
 * An approval the wallet refused at its last check: nothing was signed or connected, and why.
 * It stays until the user moves on, whether or not another request waits.
 */
function RefusedAnswer({ answer, waiting, known, onDone }: RefusedAnswerProps) {
  const words = refusalWords(answer.kind, answer.refusal);
  return (
    <Layout>
      <ResultLayout
        status="bad"
        title={answer.kind === 'sign' ? t('dapp.refused.sign') : t('dapp.refused.connect')}
        actions={
          <Button disabled={!known} onClick={onDone}>
            {waiting ? t('dapp.refused.next') : t('dapp.refused.close')}
          </Button>
        }
      >
        {/* Approve is gone from under the user: the reason is read out at once. */}
        <div class="bp-dapp-refused" role="alert">
          <p>{words.line}</p>
          {words.detail !== null && <p class="bp-dapp-refused-detail">{words.detail}</p>}
        </div>
        <SiteCard origin={answer.origin} />
      </ResultLayout>
    </Layout>
  );
}

/** Whether a request other than the refused one (answered with `ticket`) waits. */
function othersWait(view: CurrentRequest | null, ticket: string, live: number | null): boolean {
  if (live !== null && live > 0) return true;
  if (view === null || view.status === 'none') return false;
  if (view.status === 'connect' || view.status === 'sign') return view.ticket !== ticket;
  return true;
}

/**
 * Whether the request on screen is no longer the head of the queue. Instances are compared by
 * ticket: a request replaced under the same id is another request.
 */
function headLeft(shown: CurrentRequest | null, queue: QueueView): boolean {
  if (shown === null || shown.status === 'none') return false;
  if (shown.status === 'connect' || shown.status === 'sign') {
    return queue.headTicket !== undefined && queue.headTicket !== shown.ticket;
  }
  return queue.head !== shown.origin;
}

type Load =
  { status: 'loading' } | { status: 'failed' } | { status: 'ready'; view: CurrentRequest };

/**
 * The request window: shows the request that waits. The worker decides what that is, so a
 * lock that happens while the window is open (or an unlock) just asks the worker again.
 */
export function RequestScreen({ close }: RequestScreenProps) {
  const client = useClient();
  const { events, clock } = useLockEnv();
  const { scheduler } = useHomeEnv();
  // The "Next request" state: how many wait behind the one just answered, and that answer.
  const [next, setNext] = useState<number | null>(null);
  const answered = useRef<Answer | null>(null);
  const cancelNext = useRef<() => void>(() => undefined);
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const closed = useRef(false);
  /**
   * A refused approval on screen, with the ticket it was answered with. While it is shown the
   * window never closes by itself: the user reads it first.
   */
  const [refused, setRefused] = useState<RefusedShown | null>(null);
  const holding = useRef(false);
  /**
   * An answer is out. The worker took the request out of the queue before it finishes, so what
   * the poll, a lock change or the expiry timer would read says nothing yet: they wait. One that
   * came meanwhile (`missed`) asks again once the answer is settled.
   */
  const answering = useRef(false);
  const missed = useRef(false);
  /** Counts the answers sent, so a read that started before one is known to be out of date. */
  const answers = useRef(0);

  // Requests that arrive while one is on screen only change the count, never the view.
  const [live, setLive] = useState<number | null>(null);

  /**
   * `from` is the ticket of the request just answered: when any other instance takes its place
   * (even under the same id), "Next request" shows first and its screen starts afresh. Only that
   * read, the answer's own, runs while an answer is out; every other one is passive (`from`
   * left out) and goes through `passiveRefresh`.
   */
  const refresh = useCallback(
    async (from?: string) => {
      const passive = from === undefined;
      let sent: number;
      let res: Result<CurrentRequest>;
      // An answer went out meanwhile: what a passive read says may be out of date. It asks
      // again, at once when that answer is settled, else once it is.
      do {
        sent = answers.current;
        res = await client.call('dapp.current', {});
        if (passive && answering.current) {
          missed.current = true;
          return;
        }
      } while (passive && answers.current !== sent);
      if (!res.ok) {
        setLoad({ status: 'failed' });
        return;
      }
      const view = res.value;
      if (view.status === 'none') {
        if (holding.current) {
          setLive(null);
          setLoad({ status: 'ready', view });
          return;
        }
        if (!closed.current) {
          closed.current = true;
          close();
        }
        return;
      }
      setLive(null);
      setLoad({ status: 'ready', view });
      if (
        (view.status === 'connect' || view.status === 'sign') &&
        from !== undefined &&
        view.ticket !== from
      ) {
        cancelNext.current();
        setNext(view.count ?? 1);
        cancelNext.current = scheduler.after(NEXT_MS, () => {
          setNext(null);
        });
      }
    },
    [client, close, scheduler],
  );
  /** What the poll, a lock change and the expiry timer ask: never while an answer is out. */
  const passiveRefresh = useCallback(() => {
    if (answering.current) {
      missed.current = true;
      return;
    }
    void refresh();
  }, [refresh]);

  // Runs again when `close` changes: passive, so it never cuts into an answer that is out.
  useEffect(() => {
    passiveRefresh();
    // Any change of the lock (here or in the toolbar popup) can change what the head needs.
    return events.subscribe(passiveRefresh);
  }, [events, passiveRefresh]);

  const ready = load.status === 'ready' ? load.view : null;
  const shown = useRef<CurrentRequest | null>(null);
  shown.current = ready;
  const expiresAt = ready?.expiresAt;
  // An expired request leaves the view by itself; the worker answers it `expired`.
  useEffect(() => {
    if (expiresAt === undefined) return undefined;
    return scheduler.after(Math.max(expiresAt - clock.now(), 0) + 50, passiveRefresh);
  }, [expiresAt, scheduler, clock, passiveRefresh]);
  useEffect(
    () => () => {
      cancelNext.current();
    },
    [],
  );
  // The window hears about requests queued behind the one on screen by asking now and then.
  useEffect(
    () =>
      scheduler.every(POLL_MS, () => {
        void client.call('dapp.queue', {}).then((res) => {
          if (!res.ok) return;
          // The request on screen left the queue (its page gave up on it): show the next one.
          if (res.value.count === 0 || headLeft(shown.current, res.value)) passiveRefresh();
          else if (!answering.current) setLive(res.value.count);
        });
      }),
    [client, scheduler, passiveRefresh],
  );
  const count = live ?? ready?.count;
  /** Resolves once the worker's next view is on screen; the answered screen is inert till then. */
  const answeredThen = async (ticket: string, answer: Answer | undefined) => {
    if (answer?.status !== 'refused') {
      answered.current = answer ?? null;
      await refresh(ticket);
      return;
    }
    holding.current = true;
    answered.current = null;
    setRefused({ answer, ticket, known: false });
    try {
      await refresh(ticket);
    } finally {
      setRefused((r) => (r === null ? null : { ...r, known: true }));
    }
  };
  /** Runs one answer of the screen on view, from sending it to what comes next. */
  const hold = async (run: () => Promise<void>) => {
    answers.current++;
    answering.current = true;
    try {
      await run();
    } finally {
      answering.current = false;
      // Something asked while the answer was out: ask now, as it would have.
      if (missed.current) {
        missed.current = false;
        passiveRefresh();
      }
    }
  };
  /** The user read the refusal: on to the next request, or the window closes. */
  const moveOn = () => {
    holding.current = false;
    setRefused(null);
    cancelNext.current();
    setNext(null);
    passiveRefresh();
  };

  if (refused !== null) {
    return (
      <RefusedAnswer
        answer={refused.answer}
        waiting={othersWait(ready, refused.ticket, live)}
        known={refused.known}
        onDone={moveOn}
      />
    );
  }
  if (next !== null) return <Answered answer={answered.current} waiting={next} />;
  if (load.status === 'loading') {
    return (
      <Layout>
        <div class="bp-dapp-center">
          <Spinner />
        </div>
      </Layout>
    );
  }
  if (load.status === 'failed') {
    return (
      <Layout>
        <div class="bp-dapp-center">
          <Banner tone="red">{t('dapp.failed')}</Banner>
          <Button
            onClick={() => {
              setLoad({ status: 'loading' });
              passiveRefresh();
            }}
          >
            {t('dapp.retry')}
          </Button>
        </div>
      </Layout>
    );
  }
  const view = load.view;
  switch (view.status) {
    case 'locked':
      return (
        <UnlockPanel
          noImport
          subtitle={t('dapp.locked.subtitle', { site: view.origin })}
          onUnlocked={passiveRefresh}
        />
      );
    case 'unlock':
      return (
        <Layout>
          <main class="bp-dapp">
            <h1>{t('dapp.unlock.title', { site: view.origin })}</h1>
            <p class="bp-dapp-sub">{t('dapp.unlock.sub')}</p>
            <PasswordGate onUnlocked={passiveRefresh} />
          </main>
        </Layout>
      );
    case 'connect':
      return (
        <ConnectScreen
          key={view.ticket}
          view={view}
          queue={count}
          hold={hold}
          done={(a) => answeredThen(view.ticket, a)}
        />
      );
    case 'sign':
      return (
        <SignScreen
          key={view.ticket}
          view={view}
          queue={count}
          hold={hold}
          done={(a) => answeredThen(view.ticket, a)}
        />
      );
    case 'none':
      return null;
  }
}
