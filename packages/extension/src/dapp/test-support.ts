import type { AnyMsg } from '@beepocket/core';

/** A tiny protobuf writer for tests: messages the wallet's own encoders do not build. */
const encoder = new TextEncoder();

function cat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function varint(value: number): Uint8Array {
  const bytes: number[] = [];
  let n = value;
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n > 0) b |= 0x80;
    bytes.push(b);
  } while (n > 0);
  return Uint8Array.from(bytes);
}

const bytesField = (no: number, bytes: Uint8Array): Uint8Array =>
  cat(varint((no << 3) | 2), varint(bytes.length), bytes);
const textField = (no: number, text: string): Uint8Array => bytesField(no, encoder.encode(text));
const any = (typeUrl: string, value: Uint8Array): Uint8Array =>
  cat(textField(1, typeUrl), bytesField(2, value));

/** An authz `MsgGrant` of a generic authorization for `msgTypeUrl`: always dangerous. */
export function grantMsg(granter: string, grantee: string, msgTypeUrl: string): AnyMsg {
  const authorization = any('/cosmos.authz.v1beta1.GenericAuthorization', textField(1, msgTypeUrl));
  const grant = bytesField(1, authorization);
  return {
    typeUrl: '/cosmos.authz.v1beta1.MsgGrant',
    value: cat(textField(1, granter), textField(2, grantee), bytesField(3, grant)),
  };
}

/** An authz `MsgGrant` of a send authorization limited to `spendLimit` ([denom, amount] pairs). */
export function sendGrantMsg(
  granter: string,
  grantee: string,
  spendLimit: [string, string][],
): AnyMsg {
  const coins = spendLimit.map(([denom, amount]) =>
    bytesField(1, cat(textField(1, denom), textField(2, amount))),
  );
  const authorization = any('/cosmos.bank.v1beta1.SendAuthorization', cat(...coins));
  const grant = bytesField(1, authorization);
  return {
    typeUrl: '/cosmos.authz.v1beta1.MsgGrant',
    value: cat(textField(1, granter), textField(2, grantee), bytesField(3, grant)),
  };
}

/** A message of a type the wallet has never heard of, with arbitrary bytes. */
export const nothingMsg = (): AnyMsg => ({
  typeUrl: '/test.v1.MsgNothing',
  value: Uint8Array.from([1, 2, 3, 250]),
});

/** A vesting `MsgCreateVestingAccount` from `from` to `to` of `amount` ubze until `endTime`. */
export function vestingMsg(from: string, to: string, amount: string, endTime = 1): AnyMsg {
  const coin = cat(textField(1, 'ubze'), textField(2, amount));
  return {
    typeUrl: '/cosmos.vesting.v1beta1.MsgCreateVestingAccount',
    value: cat(
      textField(1, from),
      textField(2, to),
      bytesField(3, coin),
      varint(4 << 3),
      varint(endTime),
    ),
  };
}

/** A burner `MsgJoinRaffle`: `creator` buys `tickets` tickets in the raffle of `denom`. */
export function joinRaffleMsg(creator: string, denom: string, tickets: number): AnyMsg {
  return {
    typeUrl: '/bze.burner.MsgJoinRaffle',
    value: cat(textField(1, creator), textField(2, denom), varint(3 << 3), varint(tickets)),
  };
}

/** An authz `MsgExec` run by `grantee`, wrapping `msgs`. */
export function execMsg(grantee: string, ...msgs: AnyMsg[]): AnyMsg {
  return {
    typeUrl: '/cosmos.authz.v1beta1.MsgExec',
    value: cat(textField(1, grantee), ...msgs.map((m) => bytesField(2, any(m.typeUrl, m.value)))),
  };
}

/** A DAO `MsgSubmitProposal` by `proposer` to DAO `daoId`, running no messages. */
export function proposalMsg(proposer: string, daoId: number, title: string): AnyMsg {
  return {
    typeUrl: '/bze.dao.MsgSubmitProposal',
    value: cat(textField(1, proposer), varint(2 << 3), varint(daoId), textField(3, title)),
  };
}

/** A cointrunk `MsgAddArticle` by `publisher`. */
export function articleMsg(publisher: string, title: string, url: string): AnyMsg {
  return {
    typeUrl: '/bze.cointrunk.MsgAddArticle',
    value: cat(textField(1, publisher), textField(2, title), textField(3, url)),
  };
}

/** A burner `MsgStartRaffle` by `creator` with a `pot` of `denom`. */
export function startRaffleMsg(creator: string, denom: string, pot: string): AnyMsg {
  return {
    typeUrl: '/bze.burner.MsgStartRaffle',
    value: cat(
      textField(1, creator),
      textField(2, pot),
      textField(3, '7'),
      textField(4, '100'),
      textField(5, '0.5'),
      textField(6, '1000000'),
      textField(7, denom),
    ),
  };
}
