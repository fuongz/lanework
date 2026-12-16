// What a conductor that does not report to the Assistant (BE-38) may still
// tell it, and what Lanework already heard from one this turn. In memory
// only: a restart forgets both, which at worst refuses one reply or adds one
// note.
//
// Both are keyed by the conductor conversation's head, as the wake does.

const key = (project: string, head: string) => `${project}\0${head}`;

/** Conversations the Assistant wrote to, and that may answer it once. */
const credits = new Set<string>();
/** Conversations that wrote to the Assistant during their current turn. */
const told = new Set<string>();

/** The Assistant wrote to this conductor conversation: one reply is allowed. */
export function grantReply(project: string, head: string): void {
  credits.add(key(project, head));
}

export function hasReply(project: string, head: string): boolean {
  return credits.has(key(project, head));
}

/** The conductor used its reply. */
export function spendReply(project: string, head: string): void {
  credits.delete(key(project, head));
}

/** The conductor answered the Assistant itself during this turn. */
export function markTold(project: string, head: string): void {
  told.add(key(project, head));
}

/** Whether it did, forgetting it: the turn is over. */
export function takeTold(project: string, head: string): boolean {
  return told.delete(key(project, head));
}
