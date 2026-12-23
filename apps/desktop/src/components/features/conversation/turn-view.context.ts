import { createContext, type ReactNode } from "react";
import type { LeadIcon } from "#/../shared/orchestration";

/**
 * The conductors a page knows, by id (FE-95): an `@id` in a prompt shows as
 * the conductor's icon and name. Empty where no page provides it: the id.
 */
export const ConductorNames = createContext<
  ReadonlyMap<string, { name: string; icon: LeadIcon }>
>(new Map());

/**
 * Opens a conductor's conversation from an `@id` in a sent prompt
 * (FE-228/D26). Null where no page provides it: the chip only says who.
 */
export const ConductorOpener = createContext<((id: string) => void) | null>(
  null,
);

/**
 * Scrolls to the message a sent quote was taken from: its lines, and the
 * quote's own element, whose turn it is looked for before. Null where no page
 * provides it: the quote is only read.
 */
export const QuoteOpener = createContext<
  ((lines: string[], from: Element) => void) | null
>(null);

/**
 * The Assistant's chat drawn as a messenger (FE-213): bubbles either side,
 * the Assistant's mark beside its own. Null everywhere else: the work view.
 */
export const MessengerContext = createContext<{ mark: ReactNode } | null>(null);
