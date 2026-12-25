// What a conversation's engine holds back (FE-67).
//
// A message sent while a turn runs goes into that turn at once: it steers it.
// One the CLI cannot take in yet waits here, in order, and goes as soon as it
// can. It waits when:
// - the queue is paused;
// - the turn is not ready;
// - it asks for other settings than the running turn's.
//
// Nothing here imports Electron.
import { basename, extname } from "node:path";
import type {
  ComposerSettings,
  EngineQueue,
  OutgoingAttachment,
  QueuedMessage,
} from "../../../shared/conversation";
import type {
  LeadConnectors,
  LegacyLeadConnectors,
} from "../../../shared/orchestration";
import type { ContentBlock } from "./outgoing";

/** One message on its way to a CLI, as the composer sent it. */
export interface Outgoing {
  /** The page's id for it, or main's own. */
  id: string;
  /** What the composer sent: shown while it waits, given back to edit. */
  text: string;
  attachments: OutgoingAttachment[];
  content: ContentBlock[];
  settings: ComposerSettings;
  /** While a turn runs, `"queue"` holds it until the turn ends instead of steering. */
  delivery?: "steer" | "queue";
  /** Why it did not go, while it waits. */
  error?: string | null;
  /**
   * The connector rule of the conductor that started this session (FE-166,
   * FE-220), when the process it starts must hold it before the session is
   * known to main (a new Codex conversation). Read only when a process
   * starts; never queued, never shown.
   */
  connectors?: LeadConnectors | LegacyLeadConnectors;
  /**
   * The conductor whose own conversation this NEW one is (FE-95, FE-225).
   * Main binds it in the store only once the CLI named the conversation,
   * after its first process started, so that process reads its connector
   * rule, tool policy and role from here. Read only when a process starts;
   * never queued, never shown.
   */
  conductor?: string;
  /**
   * Sent by the routines runner (FE-172): the process it starts is an
   * routine run's (`LANEWORK_CONTROL_AS=routine`), so it gets the
   * schedule_* tools. Read only when a process starts; never queued.
   */
  routine?: boolean;
}

/** The extensions of an attached path the queue shows as an image. */
const IMAGE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);

/** A held message as the page shows it in the queue. */
function shown(out: Outgoing): QueuedMessage {
  return {
    id: out.id,
    text: out.text,
    attachments: out.attachments.map((file) =>
      file.kind === "path"
        ? {
            name: basename(file.path),
            image: IMAGE.has(extname(file.path).toLowerCase()),
          }
        : { name: file.name, image: true },
    ),
    error: out.error ?? null,
  };
}

/**
 * Whether a message may go into a turn that runs on settings `a`.
 *
 * Mid-turn, a message goes in only on the settings the turn runs with. A
 * model, effort, speed or permission of its own waits for a turn of its own.
 *
 * @param a The running turn's settings; null when no turn runs.
 */
export function sameSettings(
  a: ComposerSettings | null,
  b: ComposerSettings,
): boolean {
  return (
    !!a &&
    a.model === b.model &&
    a.effort === b.effort &&
    a.fast === b.fast &&
    a.permission === b.permission
  );
}

/** The messages held back, oldest first, and whether Stop paused them. */
export class Held {
  items: Outgoing[] = [];
  paused = false;

  get length(): number {
    return this.items.length;
  }

  /**
   * Take a message out of the queue by id, to edit or to drop.
   *
   * @returns null when no held message has that id.
   */
  remove(id: string): Outgoing | null {
    const at = this.items.findIndex((item) => item.id === id);
    if (at < 0) return null;
    const [item] = this.items.splice(at, 1);
    if (!this.items.length) this.paused = false;
    return item ?? null;
  }

  /**
   * Drop every held message.
   *
   * @returns How many were dropped.
   */
  clear(): number {
    const dropped = this.items.length;
    this.items = [];
    this.paused = false;
    return dropped;
  }

  /**
   * Put messages back in front, in order, and pause the queue.
   *
   * They go in front because they were sent before what waits.
   *
   * @param error Why they did not go, shown on each.
   */
  restore(items: Outgoing[], error: string | null = null): void {
    if (!items.length) return;
    for (const item of items) item.error = error;
    this.items.unshift(...items);
    this.paused = true;
  }

  /**
   * Whether a fresh steer may jump ahead of held items: only when the queue
   * is unpaused and every held item was queued on purpose (FE-262).
   */
  get canJumpQueued(): boolean {
    return (
      !this.paused && this.items.every((item) => item.delivery === "queue")
    );
  }

  /** The queue as the page shows it; empty when nothing is held. */
  state(): EngineQueue {
    return this.items.length
      ? { queue: this.items.map(shown), paused: this.paused }
      : {};
  }
}

/**
 * The parts of an engine {@link HeldQueue} needs (FE-67). Each engine
 * answers what its CLI can take right now; the pump, the order and the
 * retrying are the same for all of them.
 *
 * @template Target What one steer points at: the running turn the engine
 *   chose to steer into, in whatever shape that engine needs it.
 */
export interface QueueHost<Target> {
  /** The messages held back, oldest first. */
  held: Held;
  /** Whether a turn runs (or is starting). */
  busy: boolean;
  /** Tell the page the state, unless it is the one told last. */
  emitState(): void;
  /**
   * Start `out` as a turn of its own.
   *
   * @throws When the CLI cannot take it; the head waits with why.
   */
  deliver(out: Outgoing): Promise<void>;
  /**
   * Whether the head may go into the running turn right now, and which
   * turn that is: the turn is up, nothing is starting or stopping, and
   * the settings match. undefined makes the head wait.
   */
  steerTarget(out: Outgoing): Target | undefined;
  /** Write `out` into the running turn `target` names; may reject. */
  steer(out: Outgoing, target: Target): Promise<void> | void;
  /**
   * A rejected steer: did the turn end first (FE-67/D7)? Then the head is
   * not lost: it goes as a turn of its own. Absent means never.
   */
  lostTurn?(out: Outgoing, target: Target, error: unknown): boolean;
}

/**
 * The held-queue pump every conversation engine shares (FE-67): accept,
 * resume, pump, drain. An engine builds one with itself as the host and
 * forwards those four calls to it; what the CLI can take now comes from
 * its {@link QueueHost} answers.
 */
export class HeldQueue<Target> {
  readonly #host: QueueHost<Target>;
  /** Whether `drain` is running: one at a time, so the order holds. */
  #pumping = false;

  constructor(host: QueueHost<Target>) {
    this.#host = host;
  }

  /** Send `out` (into the running turn, or as a turn), or hold it. */
  async accept(out: Outgoing): Promise<void> {
    if (!this.#host.busy && !this.#host.held.length) {
      await this.#host.deliver(out);
      return;
    }
    if (
      this.#host.busy &&
      out.delivery !== "queue" &&
      this.#host.held.canJumpQueued
    ) {
      const target = this.#host.steerTarget(out);
      if (target !== undefined) {
        try {
          await this.#host.steer(out, target);
          out.error = null;
          return;
        } catch (error) {
          if (!this.#host.lostTurn?.(out, target, error)) {
            this.#host.held.restore([out], (error as Error).message);
            this.#host.emitState();
            return;
          }
        }
      }
    }
    // A new message picks a paused queue back up (FE-67/D5).
    this.#host.held.paused = false;
    this.#host.held.items.push(out);
    // Pump before emitting: one that steers at once is never drawn as queued.
    this.pump();
    this.#host.emitState();
  }

  /** Steer a queued message into the running turn immediately. */
  steer(id: string): boolean {
    const at = this.#host.held.items.findIndex((item) => item.id === id);
    if (at < 0) return false;
    const [item] = this.#host.held.items.splice(at, 1);
    if (!item) return false;
    item.delivery = "steer";
    item.error = null;
    this.#host.held.items.unshift(item);
    this.#host.held.paused = false;
    this.pump();
    this.#host.emitState();
    return true;
  }

  /** Let a paused queue go on. */
  resume(): void {
    this.#host.held.paused = false;
    for (const item of this.#host.held.items) item.error = null;
    this.#host.emitState();
    this.pump();
  }

  /** Start {@link HeldQueue.drain} unless it is already running. */
  pump(): void {
    if (this.#pumping) return;
    this.#pumping = true;
    void this.drain().finally(() => {
      this.#pumping = false;
    });
  }

  /**
   * Send what is held, in order, for as long as the CLI can take it.
   *
   * Idle, the head starts a turn. Busy, it steers the running turn, but only
   * as the host allows; otherwise it waits.
   */
  private async drain(): Promise<void> {
    const host = this.#host;
    while (!host.held.paused && host.held.length) {
      const head = host.held.items[0] as Outgoing;
      if (!host.busy) {
        host.held.items.shift();
        try {
          await host.deliver(head);
        } catch (error) {
          host.held.restore([head], (error as Error).message);
          host.emitState();
          return;
        }
        continue;
      }
      if (head.delivery === "queue") return;
      const target = host.steerTarget(head);
      if (target === undefined) return;
      host.held.items.shift();
      try {
        await host.steer(head, target);
        head.error = null;
        host.emitState();
      } catch (error) {
        // The turn ended first: it goes as a turn of its own (FE-67/D7).
        if (host.lostTurn?.(head, target, error)) {
          host.held.items.unshift(head);
          continue;
        }
        host.held.restore([head], (error as Error).message);
        host.emitState();
        return;
      }
    }
  }
}
