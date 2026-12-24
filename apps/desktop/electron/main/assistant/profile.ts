// The Assistant's profile of the user (FE-218, `shared/assistant-profile.ts`):
// one JSON file under the app home, `<home>/assistant/profile.json`.
//
// The Assistant's own `memory.*` calls with `about: "you"` and the settings
// page go through the one store here: every write to the file waits on the
// one before it and lands whole (a temporary file renamed over the old one).
//
// BE-62: as the conductor's memory, only a missing file reads as an empty
// profile. A file that cannot be read keeps what it has and refuses every
// write, with an error naming it; the user's own save replaces a broken one
// after copying it to `<name>.broken-<YYYY-MM-DD>`. The Assistant's
// `memory.write` carries the version it read (`updatedAt`, as
// `profileUpdatedAt`): a stale one is refused.
//
// Nothing here imports Electron: `index.ts` hands in where the file lives.

import {
  type AssistantProfile,
  emptyAssistantProfile,
  normalizeAssistantProfile,
  PROFILE_MAX,
} from "../../../shared/assistant-profile";
import { StaleNotesError } from "../conversation/conductor-memory";
import {
  keepBrokenCopy,
  readJsonFile,
  UnreadableFileError,
  writeJsonFile,
} from "../json-file";

/**
 * Who writes the whole profile: the Assistant, with the version it read, or
 * the user from settings, who rewrites it as they see fit (a broken file is
 * copied aside first).
 */
export type ProfileGuard =
  | { expectedProfileUpdatedAt: number }
  | { byUser: true };

/** The profile's version, as `memory.read` names it: 0 when never written. */
export const profileVersion = (profile: AssistantProfile): number =>
  profile.updatedAt ?? 0;

export interface ProfileWrite {
  profileLength: number;
  updatedAt: number;
}

export class AssistantProfileStore {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: () => string) {}

  /**
   * The profile; an empty one when nothing was written yet.
   *
   * @throws {UnreadableFileError} When the file exists and cannot be read.
   */
  read(): Promise<AssistantProfile> {
    return this.queue(() => load(this.file()));
  }

  /**
   * Add `text` on a new line; the rest stays.
   *
   * @throws When `text` is empty, the profile is turned off, it would
   *   grow past {@link PROFILE_MAX}, or the file cannot be read; nothing is
   *   written then.
   */
  append(text: string): Promise<ProfileWrite> {
    const clean = text.trim();
    if (!clean)
      return Promise.reject(new Error("Nothing to add: the text is empty."));
    return this.queue(async () => {
      const file = this.file();
      const profile = await load(file);
      if (!profile.enabled)
        throw new Error(
          "The user turned off what you remember about them: nothing was added.",
        );
      const next = profile.text ? `${profile.text}\n${clean}` : clean;
      if (next.length > PROFILE_MAX)
        throw new Error(
          `What you remember about the user would be ${next.length} characters, more than ${PROFILE_MAX}: nothing was added. Rewrite it shorter, in sections, with memory_write and about "you".`,
        );
      return save(file, { ...profile, text: next });
    });
  }

  /**
   * Replace the profile wholesale; "" clears it.
   *
   * @throws When `text` is longer than {@link PROFILE_MAX}, or, for the
   *   Assistant's own call (`byAssistant`), the profile is turned off; with
   *   {@link StaleNotesError} when the profile changed since the version in
   *   `guard`; with {@link UnreadableFileError} when the file cannot be read
   *   (the user's save copies a broken one aside, then replaces it).
   */
  write(
    text: string,
    guard: ProfileGuard,
    byAssistant = false,
  ): Promise<ProfileWrite> {
    const clean = text.trim();
    if (clean.length > PROFILE_MAX)
      return Promise.reject(
        new Error(
          `The profile is longer than ${PROFILE_MAX} characters: keep what matters.`,
        ),
      );
    return this.queue(async () => {
      const file = this.file();
      let profile: AssistantProfile;
      try {
        profile = await load(file);
      } catch (error) {
        if (
          !("byUser" in guard) ||
          !(error instanceof UnreadableFileError) ||
          !error.broken
        )
          throw error;
        await keepBrokenCopy(file);
        profile = emptyAssistantProfile();
      }
      if (byAssistant && !profile.enabled)
        throw new Error(
          "The user turned off what you remember about them: nothing was written.",
        );
      if (
        "expectedProfileUpdatedAt" in guard &&
        profileVersion(profile) !== guard.expectedProfileUpdatedAt
      )
        throw new StaleNotesError(
          profileVersion(profile),
          "profile.profileUpdatedAt",
        );
      return save(file, { ...profile, text: clean });
    });
  }

  /** Turn the profile on or off; its text stays either way. */
  setEnabled(enabled: boolean): Promise<AssistantProfile> {
    return this.queue(async () => {
      const file = this.file();
      const profile = { ...(await load(file)), enabled };
      await writeWhole(file, profile);
      return profile;
    });
  }

  /** Run `task` once every task queued before it is done. */
  private queue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => {}).then(task);
    this.chain = next;
    return next;
  }
}

async function load(file: string): Promise<AssistantProfile> {
  const raw = await readJsonFile(file);
  return raw === undefined
    ? emptyAssistantProfile()
    : normalizeAssistantProfile(raw);
}

async function save(
  file: string,
  profile: AssistantProfile,
): Promise<ProfileWrite> {
  // Strictly after the old version, so two writes in one millisecond differ.
  const updatedAt = Math.max(Date.now(), profileVersion(profile) + 1);
  await writeWhole(file, { ...profile, updatedAt });
  return { profileLength: profile.text.length, updatedAt };
}

async function writeWhole(
  file: string,
  profile: AssistantProfile,
): Promise<void> {
  await writeJsonFile(file, profile);
}
