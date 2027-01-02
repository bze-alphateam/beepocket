import { ErrorCodes, fail, ok, type ReviewedFee } from '../protocol';
import type { HandlerRegistry } from '../background/registry';
import { validOverride } from '../features/send/override';
import type { DappService } from './service';

const BASE_UNITS = /^\d{1,60}$/;

function reviewedFee(x: unknown): ReviewedFee | null {
  if (typeof x !== 'object' || x === null) return null;
  const { denom, amount, gasLimit, override } = x as Record<string, unknown>;
  if (
    typeof denom !== 'string' ||
    typeof amount !== 'string' ||
    typeof gasLimit !== 'string' ||
    !BASE_UNITS.test(amount) ||
    !BASE_UNITS.test(gasLimit)
  ) {
    return null;
  }
  if (override === undefined) return { denom, amount, gasLimit };
  const valid = validOverride(override);
  return valid === null ? null : { denom, amount, gasLimit, override: valid };
}

/** The request window's calls. They live in the popup registry: own pages only. */
export function registerDappPopupHandlers(registry: HandlerRegistry, dapp: DappService): void {
  registry.register('dapp.current', {
    validate: () => ok({}),
    handle: async () => ok(await dapp.current()),
  });
  registry.register('dapp.queue', {
    validate: () => ok({}),
    handle: async () => ok(await dapp.queue()),
  });
  registry.register('dapp.open', {
    validate: () => ok({}),
    handle: async () => {
      await dapp.openWindow();
      return ok({});
    },
  });
  registry.register('dapp.answer', {
    validate: (payload) => {
      if (typeof payload !== 'object' || payload === null) {
        return fail(ErrorCodes.badRequest, 'dapp.answer got a malformed request.');
      }
      const fields = payload as Record<string, unknown>;
      const { id, ticket, approve, origin, index, fee, trusted, reviewKey } = fields;
      if (typeof id !== 'string' || typeof ticket !== 'string' || typeof approve !== 'boolean') {
        return fail(ErrorCodes.badRequest, 'dapp.answer got a malformed request.');
      }
      if (origin !== undefined && typeof origin !== 'string') {
        return fail(ErrorCodes.badRequest, 'dapp.answer got a malformed request.');
      }
      if (index !== undefined && (typeof index !== 'number' || !Number.isInteger(index))) {
        return fail(ErrorCodes.badRequest, 'dapp.answer got a malformed request.');
      }
      if (trusted !== undefined && typeof trusted !== 'boolean') {
        return fail(ErrorCodes.badRequest, 'dapp.answer got a malformed request.');
      }
      if (reviewKey !== undefined && (typeof reviewKey !== 'string' || reviewKey.length > 128)) {
        return fail(ErrorCodes.badRequest, 'dapp.answer got a malformed request.');
      }
      const reviewed = fee === undefined ? null : reviewedFee(fee);
      if (fee !== undefined && reviewed === null) {
        return fail(ErrorCodes.badRequest, 'dapp.answer got a malformed request.');
      }
      return ok({
        id,
        ticket,
        approve,
        ...(origin === undefined ? {} : { origin }),
        ...(index === undefined ? {} : { index }),
        ...(reviewed === null ? {} : { fee: reviewed }),
        ...(trusted === undefined ? {} : { trusted }),
        ...(reviewKey === undefined ? {} : { reviewKey }),
      });
    },
    handle: (request) =>
      dapp.answer(request.id, {
        ticket: request.ticket,
        approve: request.approve,
        ...(request.origin === undefined ? {} : { origin: request.origin }),
        ...(request.index === undefined ? {} : { index: request.index }),
        ...(request.fee === undefined ? {} : { fee: request.fee }),
        ...(request.trusted === undefined ? {} : { trusted: request.trusted }),
        ...(request.reviewKey === undefined ? {} : { reviewKey: request.reviewKey }),
      }),
  });
}
