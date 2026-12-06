import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

// Git in a spec, and in the app a spec launches, never reads the developer's
// own config: a global `commit.gpgsign=true` with an SSH signer (1Password)
// fails every fixture commit with "failed to write commit object". The config
// is loaded by the runner and by each worker, and launches copy `process.env`
// (`launchEnv`), so setting it here reaches all of them.
const gitConfig = join(tmpdir(), "lanework-playwright.gitconfig");
writeFileSync(
  gitConfig,
  "[user]\n\tname = Lanework Test\n\temail = test@lanework.invalid\n" +
    "[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n" +
    "[init]\n\tdefaultBranch = main\n",
);
process.env.GIT_CONFIG_GLOBAL = gitConfig;
process.env.GIT_CONFIG_NOSYSTEM = "1";

export default defineConfig({
  testDir: "./tests",
  outputDir: "../../.agents/artifacts/test-results",
  workers: 1,
  projects: [
    // `gallery.spec.ts` is excluded from `production`. It is not a test: it
    // asserts nothing and writes ~30 PNGs. Running it with the suite would slow
    // every run and rewrite artifacts nobody asked for.
    {
      name: "production",
      testIgnore: [
        "dev.spec.ts",
        "packaged.spec.ts",
        "gallery.spec.ts",
        "showcase.spec.ts",
      ],
    },
    { name: "gallery", testMatch: "gallery.spec.ts", timeout: 180_000 },
    // Marketing shots at 2x, raw and framed. Not a test either.
    { name: "showcase", testMatch: "showcase.spec.ts", timeout: 240_000 },
    { name: "development", testMatch: "dev.spec.ts" },
    { name: "packaged", testMatch: "packaged.spec.ts" },
  ],
  timeout: 30_000,
  use: { trace: "retain-on-failure" },
});
