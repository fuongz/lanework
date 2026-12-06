/**
 * Playwright's Electron launcher, with the arguments every spec's launch
 * needs (BE-22). Import `electron` from here, never `_electron` from
 * `@playwright/test`, so no launch can go without them.
 */
import { _electron } from "@playwright/test";
import { LAUNCH_ARGS } from "./auth-fixtures";

type LaunchOptions = NonNullable<Parameters<typeof _electron.launch>[0]>;

export const electron = {
  /** `_electron.launch` with {@link LAUNCH_ARGS} after the spec's own args. */
  launch(options: LaunchOptions = {}) {
    const args = options.args ?? [];
    return _electron.launch({
      ...options,
      args: args.includes(LAUNCH_ARGS[0] as string)
        ? args
        : [...args, ...LAUNCH_ARGS],
    });
  },
};
