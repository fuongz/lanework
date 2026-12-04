// The Assistant's profile of the user (FE-218, `shared/assistant-profile.ts`):
// one JSON file under the app home, `<home>/assistant/profile.json`.
//
// The Assistant's own `memory.*` calls with `about: "you"` and the settings
// page go through the one store here: every write to the file waits on the
// one before it and lands whole (a temporary file renamed over the old one).
//
// Nothing here imports Electron: `index.ts` hands in where the file lives.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  type AssistantProfile,
  emptyAssistantProfile,
  normalizeAssistantProfile,
  PROFILE_MAX,
} from "../../../shared/assistant-profile";

export interface ProfileWrite {
  profileLength: number;
  updatedAt: number;
}

export class AssistantProfileStore {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: () => string) {}

  /** The profile; an empty one when nothing was written yet. */
  read(): Promise<AssistantProfile> {
    return this.queue(() => load(this.file()));
  }

  /**
   * Add `text` on a new line; the rest stays.
   *
   * @throws When `text` is empty, the profile is turned off, or it would
   *   grow past {@link PROFILE_MAX}; nothing is written then.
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
   *   Assistant's own call (`byAssistant`), the profile is turned off.
   */
  write(text: string, byAssistant = false): Promise<ProfileWrite> {
    const clean = text.trim();
    if (clean.length > PROFILE_MAX)
      return Promise.reject(
        new Error(
          `The profile is longer than ${PROFILE_MAX} characters: keep what matters.`,
        ),
      );
    return this.queue(async () => {
      const file = this.file();
      const profile = await load(file);
      if (byAssistant && !profile.enabled)
        throw new Error(
          "The user turned off what you remember about them: nothing was written.",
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
  try {
    return normalizeAssistantProfile(JSON.parse(await readFile(file, "utf8")));
  } catch {
    return emptyAssistantProfile();
  }
}

async function save(
  file: string,
  profile: AssistantProfile,
): Promise<ProfileWrite> {
  const updatedAt = Date.now();
  await writeWhole(file, { ...profile, updatedAt });
  return { profileLength: profile.text.length, updatedAt };
}

async function writeWhole(
  file: string,
  profile: AssistantProfile,
): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(profile, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(temp, file);
}
