import { createContext } from "react";
import type { LeadIcon } from "#/../shared/orchestration";

/**
 * The conductors a page knows, by id (FE-95): an `@id` in a prompt shows as
 * the conductor's icon and name. Empty where no page provides it: the id.
 */
export const ConductorNames = createContext<
  ReadonlyMap<string, { name: string; icon: LeadIcon }>
>(new Map());
