// The server closes the oldest of a session's sockets (1008) when a fourth
// connects. A client told that must not reconnect on its own, or two tabs
// would keep closing each other.

export const REPLACED_REASON = "Replaced by a newer socket";

export function wasReplaced(code: number, reason: string): boolean {
  return code === 1008 && reason === REPLACED_REASON;
}
