import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";
import {
  launchEnv,
  removeProfile,
  seedCredential,
  startStubPlane,
} from "./auth-fixtures";
import { electron } from "./electron";

/** An enrolled install talking to a stub, so every test starts past the gate. */
async function open(
  options: {
    owner?: boolean;
    claudeSettings?: unknown;
    profile?: string;
    /**
     * CLIs that read as installed. A harness that is not installed is off, and
     * an off harness shows only its card, with none of the hook rows.
     */
    installed?: ("claude" | "codex")[];
  } = {},
): Promise<{
  app: ElectronApplication;
  page: Page;
  plane: Awaited<ReturnType<typeof startStubPlane>>;
  profile: string;
  cleanup: () => Promise<void>;
}> {
  const plane = await startStubPlane(options);
  const profile =
    options.profile ?? (await mkdtemp(join(tmpdir(), "lanework-settings-")));
  const home = join(profile, "home");
  await seedCredential(home, plane.origin);
  // `launchEnv` points CLAUDE_CONFIG_DIR here (FE-28).
  if (options.claudeSettings !== undefined) {
    await mkdir(join(profile, "claude"), { recursive: true });
    await writeFile(
      join(profile, "claude", "settings.json"),
      JSON.stringify(options.claudeSettings),
    );
  }
  // Without a `LANEWORK_<AGENT>_BIN` a test run reads the agent as not
  // installed; a stand-in that answers `--version` makes it installed.
  const standIns: Record<string, string> = {};
  for (const agent of options.installed ?? []) {
    await mkdir(join(profile, "bin"), { recursive: true });
    const file = join(profile, "bin", `${agent}-stand-in.sh`);
    await writeFile(file, `#!/bin/sh\necho "${agent} 1.0.0"\n`, {
      mode: 0o755,
    });
    standIns[`LANEWORK_${agent.toUpperCase()}_BIN`] = file;
  }
  const app = await electron.launch({
    args: [process.cwd()],
    env: {
      ...launchEnv({ profile, home, apiUrl: plane.origin }),
      ...standIns,
    },
  });
  const page = await app.firstWindow();
  // ⚠️ Wait for the first load to settle before any test navigates. A `goto`
  // issued while the initial `app://lanework/` load is still in flight aborts
  // it, and the navigation times out — the failure looks like a broken route
  // rather than a race.
  //
  // The signal is the first-run screen: this stub has no project, and with
  // none the screen stands in for the whole shell once the board has loaded
  // (a057f02). Not the rail's project switcher: on an empty install it shows
  // only for the moment before the board loads, so waiting for it raced.
  await page
    .getByRole("heading", { name: "No projects yet" })
    .waitFor({ state: "visible", timeout: 15_000 });
  return {
    app,
    page,
    plane,
    profile,
    cleanup: async () => {
      await app.close();
      await plane.close();
      await removeProfile(profile);
    },
  };
}

test("settings is a full window, and every section deep-links", async () => {
  const { page, cleanup } = await open();
  try {
    await page.getByRole("link", { name: /^Settings/ }).click();

    // Bare /settings lands on Account by name, not on whichever section is
    // first — reordering the nav must not move where this goes.
    await expect(
      page.getByRole("heading", { name: "Account", exact: true }),
    ).toBeVisible();
    // Full window: the app's own header is gone, and settings carries its way back.
    await expect(page.getByRole("link", { name: "Back to app" })).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Main navigation" }),
    ).toBeHidden();
    await expect(
      page.getByRole("navigation", { name: "Settings sections" }),
    ).toBeVisible();

    await page.getByRole("link", { name: "Appearance", exact: true }).click();
    await expect(page.getByRole("group", { name: "Theme" })).toBeVisible();

    // A reload straight onto a section is the real test of the route split.
    await page.goto("app://lanework/settings/about");
    await expect(
      page.getByRole("heading", { name: "About", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "About", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    // The Version row reads `v<package version>`, plus a build suffix when run
    // from source. Read from package.json so a release bump moves nothing here.
    const { version } = JSON.parse(
      await readFile(join(process.cwd(), "package.json"), "utf8"),
    ) as { version: string };
    await expect(page.getByText(`v${version}`)).toBeVisible();

    // Back on the app's front door: with no project yet, the first-run screen.
    await page.getByRole("link", { name: "Back to app" }).click();
    await expect(
      page.getByRole("heading", { name: "No projects yet" }),
    ).toBeVisible();
  } finally {
    await cleanup();
  }
});

test("search filters both the sidebar and the page", async () => {
  const { page, cleanup } = await open();
  try {
    await page.goto("app://lanework/settings/appearance");
    const search = page.getByRole("textbox", { name: "Search settings" });
    const nav = page.getByRole("navigation", { name: "Settings sections" });

    await expect(nav.getByRole("link", { name: "Account" })).toBeVisible();
    await expect(page.getByRole("group", { name: "Theme" })).toBeVisible();

    // A word that exists only under Account: the sidebar narrows to it, and the
    // open page — which has no match — says so instead of going blank.
    await search.fill("revoke");
    await expect(nav.getByRole("link", { name: "Account" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Appearance" })).toBeHidden();
    await expect(page.getByText(/Nothing on this page matches/)).toBeVisible();

    // Nonsense narrows the sidebar to an explanation, never to a blank rail.
    await search.fill("zzzznope");
    await expect(page.getByText(/No settings match/)).toBeVisible();

    await search.fill("theme");
    await expect(nav.getByRole("link", { name: "Appearance" })).toBeVisible();
    await expect(page.getByRole("group", { name: "Theme" })).toBeVisible();
  } finally {
    await cleanup();
  }
});

test("the account page shows what the API gives a machine, and no secret", async () => {
  const { page, cleanup } = await open();
  try {
    await page.goto("app://lanework/settings/account");
    await expect(
      page.getByRole("heading", { name: "Account", exact: true }),
    ).toBeVisible();

    // Exactly what `GET /v1/machines/me` returns: the owner block the control
    // plane now sends on this one machine route, plus the ids.
    await expect(page.getByText("Test Person", { exact: true })).toBeVisible();
    await expect(
      page.getByText("test@example.test", { exact: true }),
    ).toBeVisible();
    // The ids are no longer printed: each one sits behind a copy button
    // beside its value.
    await expect(
      page.getByRole("button", { name: "Copy account ID" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Copy machine ID" }),
    ).toBeVisible();
    await expect(page.getByText("test-machine").first()).toBeVisible();

    const body = (await page.locator("body").textContent()) ?? "";
    expect(body).not.toMatch(/lw_mch_|secret/i);
  } finally {
    await cleanup();
  }
});

test("a control plane that sends no owner still gives a usable account page", async () => {
  // The field is new, so an older control plane answering `/v1/machines/me`
  // without it has to degrade to the id rather than to a broken page.
  const { page, cleanup } = await open({ owner: false });
  try {
    await page.goto("app://lanework/settings/account");
    await expect(
      page.getByRole("heading", { name: "Account", exact: true }),
    ).toBeVisible();
    // The name and email read "—"; the account id stays reachable behind its
    // copy button.
    await expect(
      page.getByRole("button", { name: "Copy account ID" }),
    ).toBeVisible();
    await expect(page.getByText("Test Person")).toBeHidden();
    // Sign-out still works, which is the part that would matter most.
    await expect(
      page.getByRole("button", { name: "Sign out", exact: true }),
    ).toBeEnabled();
  } finally {
    await cleanup();
  }
});

test("signing out revokes on the control plane and closes the gate", async () => {
  const { page, plane, cleanup } = await open();
  try {
    await page.goto("app://lanework/settings/account");
    await page.getByRole("button", { name: "Sign out", exact: true }).click();

    // Scoped to the dialog: the row behind it carries the same warning, so a
    // page-wide text locator would match two elements.
    const dialog = page.locator('[data-slot="alert-dialog-content"]');
    // The dialog names the consequence rather than asking "are you sure?".
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Sign out of this machine?");
    await expect(dialog).toContainText("revokes");
    await expect(dialog).toContainText("needs a fresh approval");

    // Cancelling does nothing at all.
    await page.getByRole("button", { name: "Keep this machine" }).click();
    await expect(
      page.getByRole("heading", { name: "Account", exact: true }),
    ).toBeVisible();
    expect(plane.calls).not.toContain("DELETE /v1/machines/me");

    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await page.getByRole("button", { name: "Sign out and revoke" }).click();

    // Revoked on the server, not merely forgotten locally, and the gate returns
    // without a reload.
    await expect(
      page.getByRole("heading", { name: "Sign in to continue" }),
    ).toBeVisible({ timeout: 15_000 });
    expect(plane.calls).toContain("DELETE /v1/machines/me");
  } finally {
    await cleanup();
  }
});

test("appearance switches the window between light, dark and the system", async () => {
  const { app, page, cleanup } = await open();
  try {
    await page.goto("app://lanework/settings/appearance");
    const group = page.getByRole("group", { name: "Theme" });
    const html = page.locator("html");
    const themeSource = () =>
      app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);

    // The whole chain in one pass: renderer → IPC → nativeTheme → the resolved
    // answer coming back → the `.dark` class the tokens hang off.
    await group.getByRole("button", { name: "Dark" }).click();
    await expect(html).toHaveClass(/dark/);
    expect(await themeSource()).toBe("dark");
    // The chosen card is the one marked, so the page shows its own state.
    // Each card is a toggle button: the pressed one is the chosen one.
    await expect(group.getByRole("button", { name: "Dark" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(group.getByRole("button", { name: "Light" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    await group.getByRole("button", { name: "Light" }).click();
    await expect(html).not.toHaveClass(/dark/);
    expect(await themeSource()).toBe("light");

    // Survives a reload: the choice is a persisted preference, not a state the
    // window happened to be left in.
    await group.getByRole("button", { name: "Dark" }).click();
    await expect(html).toHaveClass(/dark/);
    await page.reload();
    await expect(html).toHaveClass(/dark/);
    expect(await themeSource()).toBe("dark");

    // "System" hands the decision back to the OS, so the assertion is that we
    // stopped forcing one and that the class agrees with what main resolved.
    await page
      .getByRole("group", { name: "Theme" })
      .getByRole("button", { name: "System" })
      .click();
    await expect.poll(themeSource).toBe("system");
    const dark = await app.evaluate(
      ({ nativeTheme }) => nativeTheme.shouldUseDarkColors,
    );
    if (dark) await expect(html).toHaveClass(/dark/);
    else await expect(html).not.toHaveClass(/dark/);
  } finally {
    await cleanup();
  }
});

test("the code font is picked from this Mac's fonts, reaches the preview, and outlives a reload", async () => {
  test.skip(process.platform !== "darwin", "Menlo ships with macOS only.");
  const { page, cleanup } = await open();
  try {
    await page.goto("app://lanework/settings/appearance");
    const family = page.getByRole("combobox", { name: "Code font family" });
    const style = page.getByRole("combobox", { name: "Code font style" });
    const preview = page.getByRole("figure", { name: "Code font preview" });
    const codeFont = () =>
      page.evaluate(() =>
        document.documentElement.style.getPropertyValue("--code-font"),
      );

    // At its default there is no family, so no style to pick.
    await expect(family).toHaveText(/Default/);
    await expect(style).toBeDisabled();

    // The list is the machine's own — queryLocalFonts, granted by main.
    // Searchable: typing narrows hundreds of families, and hides the
    // default — it is not a font a search should turn up.
    await family.click();
    await expect(page.getByRole("option", { name: "Default" })).toBeVisible();
    await page.getByPlaceholder("Search fonts").fill("menl");
    await expect(page.getByRole("option", { name: "Default" })).toHaveCount(0);
    await page.getByRole("option", { name: "Menlo", exact: true }).click();
    await expect(family).toHaveText(/Menlo/);
    await expect(style).toBeEnabled();
    await expect(style).toHaveText(/Regular/);
    expect(await codeFont()).toContain('"Menlo"');
    await expect
      .poll(() =>
        preview.evaluate(
          (node) =>
            getComputedStyle(node.firstElementChild as Element).fontFamily,
        ),
      )
      .toContain("Menlo");

    await style.click();
    await page.getByRole("option", { name: "Bold", exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.documentElement.style.getPropertyValue("--code-font-weight"),
        ),
      )
      .toBe("700");

    await page.reload();
    await expect(family).toHaveText(/Menlo/);
    await expect(style).toHaveText(/Bold/);
    expect(await codeFont()).toContain('"Menlo"');

    // Back to the default clears the override rather than pinning a value.
    await family.click();
    await page.getByRole("option", { name: "Default", exact: true }).click();
    await expect(style).toBeDisabled();
    expect(await codeFont()).toBe("");
  } finally {
    await cleanup();
  }
});

test("settings looks the way it was reviewed", async () => {
  const { page, cleanup } = await open();
  try {
    await page.goto("app://lanework/settings/account");
    await expect(
      page.getByRole("heading", { name: "Account", exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: "../../.agents/artifacts/settings-account.png",
    });

    // The confirm dialog, because its destructive button is the third place the
    // registry button's transparent border showed through as a ring.
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    const dialog = page.locator('[data-slot="alert-dialog-content"]');
    // `toBeVisible` resolves as soon as it has a box, which is the START of a
    // 100ms fade — a screenshot then catches it at opacity 0 and looks like the
    // dialog never opened. Waiting on the settled opacity is the real signal.
    await expect(dialog).toHaveCSS("opacity", "1");
    await page.screenshot({
      path: "../../.agents/artifacts/settings-signout-dialog.png",
    });
    await page.getByRole("button", { name: "Keep this machine" }).click();

    // Dark too: a two-pane layout with its own panel colours is exactly the
    // kind of thing that looks fine in one theme and wrong in the other.
    await page.goto("app://lanework/settings/appearance");
    await page
      .getByRole("group", { name: "Theme" })
      .getByRole("button", { name: "Dark" })
      .click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.screenshot({
      path: "../../.agents/artifacts/settings-appearance-dark.png",
    });
  } finally {
    await cleanup();
  }
});

// FE-28/V2: Settings → Agents installs the Claude Code hook and hands it the
// credential, and removes exactly what it added. Both files live in the
// profile (`launchEnv`), never in the real ~/.claude or Keychain.
test("Agents: the switch installs the hook and its credential, and removes only those", async () => {
  const theirs = {
    model: "opus",
    hooks: { Stop: [{ hooks: [{ type: "command", command: "notify.sh" }] }] },
  };
  const { page, profile, cleanup } = await open({
    claudeSettings: theirs,
    installed: ["claude"],
  });
  const settingsFile = join(profile, "claude", "settings.json");
  const secretFile = join(profile, "hook-secret");
  // `launchEnv` sets LANEWORK_HOME to <profile>/home, where the shim lives.
  const shim = join(profile, "home", "hooks", "lanework-checkpoint");
  const hookConfig = join(profile, "home", "hooks", "config.json");
  const read = async () => JSON.parse(await readFile(settingsFile, "utf8"));
  try {
    await page.getByRole("link", { name: /^Settings/ }).click();
    await page.getByRole("link", { name: "Harness" }).click();
    // Each CLI has its own page under Harness, and the hook's switch is there.
    await page.getByRole("link", { name: /^Claude Code/ }).click();
    await expect(
      page.getByRole("heading", { name: "Claude Code", level: 1 }),
    ).toBeVisible();

    const main = page.getByRole("switch", {
      name: "Save progress for the next agent — Claude Code",
    });
    const push = page.getByRole("combobox", {
      name: "Push unfinished code",
    });
    await expect(main).not.toBeChecked();
    await expect(push).toBeDisabled();

    await main.click();
    await expect(main).toBeChecked();
    // The handoff's state is a line under the Harness list's description.
    await page
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("link", { name: "Harness" })
      .click();
    // ⚠️ "No checkpoint yet." on a clean machine. The hook's state folder is
    // under the real `~/.cache/lanework`, which `LANEWORK_HOME` does not move, so
    // a machine that has ever checkpointed shows "Last checkpoint: …" instead.
    await expect(
      page.getByText(/^(No checkpoint yet\.|Last checkpoint: )/),
    ).toBeVisible();
    await page.getByRole("link", { name: /^Claude Code/ }).click();
    const on = await read();
    expect(on.model).toBe("opus");
    const commands = on.hooks.Stop.flatMap(
      (group: { hooks: { command: string }[] }) =>
        group.hooks.map((hook) => hook.command),
    );
    expect(commands).toContain("notify.sh");
    // FE-29/D3: the command is the shim and the CLI, nothing that moves.
    expect(commands).toContain(`'${shim}' --agent claude-code`);
    expect(await readFile(shim, "utf8")).toContain(
      "export ELECTRON_RUN_AS_NODE=1",
    );
    // BE-71: written through a temp file and a rename, the shim keeps 0700,
    // the hook's config 0600, and no temp file is left beside them.
    expect((await stat(shim)).mode & 0o777).toBe(0o700);
    expect(
      (await stat(join(profile, "home", "hooks", "config.json"))).mode & 0o777,
    ).toBe(0o600);
    expect(
      (await readdir(join(profile, "home", "hooks"))).filter((name) =>
        name.endsWith(".tmp"),
      ),
    ).toEqual([]);
    expect((await readFile(secretFile, "utf8")).trim()).toBe(
      "lw_mch_test-secret",
    );

    // D3 (FE-28): pushing code is off until chosen — and choosing it changes
    // a setting the hook reads, never the command.
    await expect(push).toBeEnabled();
    await expect(push).toHaveText("Off");
    await push.click();
    await page.getByRole("option", { name: "Changed files" }).click();
    await expect(push).toHaveText("Changed files");
    expect(JSON.parse(await readFile(hookConfig, "utf8")).pushWip).toBe(true);
    expect(await read()).toEqual(on);

    await main.click();
    await expect(main).not.toBeChecked();
    expect(await read()).toEqual(theirs);
    await expect(readFile(secretFile, "utf8")).rejects.toThrow();
  } finally {
    await cleanup();
  }
});

// FE-29/V3: the Codex switch adds our hook beside supacode's, reports that
// Codex has not approved it yet, notices the approval once Codex records it,
// and removes only ours. config.toml is read, never written.
test("Agents: the Codex switch installs its hook and waits for Codex's approval", async () => {
  const supacode = {
    hooks: {
      Stop: [
        {
          hooks: [
            {
              type: "command",
              command: "b # supacode-managed-hook",
              timeout: 10,
            },
          ],
        },
      ],
    },
  };
  const profile = await mkdtemp(join(tmpdir(), "lanework-settings-codex-"));
  const codexHome = join(profile, "codex");
  const hooksFile = join(codexHome, "hooks.json");
  const configFile = join(codexHome, "config.toml");
  await mkdir(codexHome, { recursive: true });
  await writeFile(hooksFile, JSON.stringify(supacode));
  await writeFile(configFile, "[features]\nhooks = true\n");
  const { page, cleanup } = await open({ profile, installed: ["codex"] });
  try {
    await page.goto("app://lanework/settings/harness/codex");
    const codex = page.getByRole("switch", {
      name: "Save progress for the next agent — Codex",
    });
    await expect(codex).not.toBeChecked();
    await codex.click();
    await expect(codex).toBeChecked();
    await expect(page.getByText("Waiting for approval")).toBeVisible();
    // One click from here to Codex's own review (FE-29): the button opens
    // Codex in the app; it is never an approval by itself.
    await expect(
      page.getByRole("button", { name: "Approve in Codex" }),
    ).toBeVisible();
    await expect(page.getByText("Hooks are off in Codex")).toHaveCount(0);

    const on = JSON.parse(await readFile(hooksFile, "utf8"));
    expect(on.hooks.Stop[0]).toEqual(supacode.hooks.Stop[0]);
    const ours = on.hooks.Stop[1].hooks[0].command as string;
    expect(ours).toMatch(/lanework-checkpoint' --agent codex$/);
    const before = await readFile(configFile, "utf8");

    // What Codex writes once the user approves the hook at Stop[1][0].
    await writeFile(
      configFile,
      `${before}\n[hooks.state."${hooksFile}:stop:1:0"]\ntrusted_hash = "sha256:abc"\n`,
    );
    await page.reload();
    await expect(
      page.getByText("Approved in Codex", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Approve in Codex" }),
    ).toHaveCount(0);

    await codex.click();
    await expect(codex).not.toBeChecked();
    expect(JSON.parse(await readFile(hooksFile, "utf8"))).toEqual(supacode);
    // Never written by the app.
    expect(await readFile(configFile, "utf8")).toContain("sha256:abc");
  } finally {
    await cleanup();
  }
});

// A launch never takes over another install's hook: an entry running some
// other home's shim is left exactly as it is, while a FE-28 entry from before
// shims existed is moved onto this home's shim. The first half is the bug a
// test run once caused on a developer's real ~/.claude and ~/.codex.
test("Agents: startup leaves another install's hook alone and upgrades a pre-shim one", async () => {
  const foreign = {
    hooks: {
      Stop: [
        {
          hooks: [
            {
              type: "command",
              command:
                "'/Users/someone/.lanew/hooks/lanework-checkpoint' --agent claude-code",
              timeout: 10,
            },
          ],
        },
      ],
    },
  };
  const legacyCodex = {
    hooks: {
      Stop: [
        {
          hooks: [
            {
              type: "command",
              command:
                "ELECTRON_RUN_AS_NODE=1 '/Old/Lanework' '/Old/lanework-checkpoint.cjs' --api 'https://api.lanework.dev'",
              timeout: 10,
            },
          ],
        },
      ],
    },
  };
  const profile = await mkdtemp(join(tmpdir(), "lanework-settings-sync-"));
  await mkdir(join(profile, "codex"), { recursive: true });
  await writeFile(
    join(profile, "codex", "hooks.json"),
    JSON.stringify(legacyCodex),
  );
  // A harness that is off keeps its hook exactly as it is, so both CLIs read as
  // installed: otherwise startup would skip them.
  const { page, cleanup } = await open({
    profile,
    claudeSettings: foreign,
    installed: ["claude", "codex"],
  });
  try {
    await page.goto("app://lanework/settings/harness/claude");
    const shim = join(profile, "home", "hooks", "lanework-checkpoint");
    await expect
      .poll(
        async () =>
          JSON.parse(
            await readFile(join(profile, "codex", "hooks.json"), "utf8"),
          ).hooks.Stop[0].hooks[0].command,
      )
      .toBe(`'${shim}' --agent codex`);
    expect(
      JSON.parse(
        await readFile(join(profile, "claude", "settings.json"), "utf8"),
      ),
    ).toEqual(foreign);
    // Still reads as on — a Lanework hook is in the file — but startup left
    // its command alone.
    await expect(
      page.getByRole("switch", {
        name: "Save progress for the next agent — Claude Code",
      }),
    ).toBeChecked();
  } finally {
    await cleanup();
  }
});
