/**
 * Refusals the chain gives in its own words that have plain ones for the user. Each is found
 * by a piece of the node's text, since the node puts its own prefix and details around it.
 */
export type ChainRefusal =
  /** An IBC transfer over the route's rate limit. */
  | 'quota-exceeded'
  /** A token the guardian stopped from leaving for other chains. */
  | 'denom-blocked'
  /** An IBC channel the guardian closed. */
  | 'channel-stopped'
  /** A message type the guardian paused (the circuit breaker). */
  | 'message-paused';

const PATTERNS: readonly (readonly [ChainRefusal, readonly string[]])[] = [
  ['channel-stopped', ['ibc transfers on this channel are stopped']],
  ['denom-blocked', ['denom is blacklisted']],
  ['quota-exceeded', ['exceeds quota', 'quota exceeded']],
  ['message-paused', ['circuit breaker disables execution of this message']],
];

/** Which of these refusals the node's text is, or null for any other text. */
export function chainRefusal(nodeText: string): ChainRefusal | null {
  const text = nodeText.toLowerCase();
  for (const [refusal, pieces] of PATTERNS) {
    if (pieces.some((piece) => text.includes(piece))) return refusal;
  }
  return null;
}
