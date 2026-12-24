// Run with `bun test ./electron/local-store/backup.test.ts`.
// BE-62: a copy and a check before a migration; a damaged file is an error.
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { migrate as migrateApp } from "../main/app-db/migrations";
import {
  BACKUPS_KEPT,
  backupsOf,
  DatabaseDamagedError,
  guardMigration,
} from "./backup";
import { openDatabase } from "./driver";
import { openLocalStore } from "./index";

let dir: string;

before(() => {
  dir = mkdtempSync(join(tmpdir(), "lanework-backup-"));
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

const backupNames = (name: string) =>
  readdirSync(dir).filter((entry) => entry.startsWith(`${name}.backup-`));

describe("before a migration", () => {
  test("V3: a migration leaves a backup that opens and holds the old rows", () => {
    const path = join(dir, "app.sqlite");
    const db = openDatabase(path);
    migrateApp(db);
    db.exec("CREATE TABLE keepsake (x TEXT)");
    db.exec("INSERT INTO keepsake VALUES ('old row')");
    // Back to the schema before the last step.
    db.exec("ALTER TABLE mobile_devices DROP COLUMN send_needs_approval");
    db.exec("PRAGMA user_version = 5");
    migrateApp(db);
    db.close();
    const backups = backupNames("app.sqlite");
    assert.equal(backups.length, 1);
    assert.match(backups[0] as string, /-v5$/);
    const copy = openDatabase(join(dir, backups[0] as string));
    assert.deepEqual(copy.prepare("SELECT x FROM keepsake").all(), [
      { x: "old row" },
    ]);
    assert.equal(
      Number(copy.prepare("PRAGMA user_version").get()?.user_version),
      5,
    );
    copy.close();
  });

  test("no backup when no step will run, or the file is new", () => {
    const path = join(dir, "quiet.sqlite");
    const db = openDatabase(path);
    migrateApp(db);
    migrateApp(db);
    db.close();
    assert.equal(backupNames("quiet.sqlite").length, 0);
  });

  test("only the last two backups stay", () => {
    const path = join(dir, "many.sqlite");
    const db = openDatabase(path);
    db.exec("CREATE TABLE t (x)");
    for (let n = 0; n < 4; n += 1)
      guardMigration(db, 3, new Date(2026, 0, 1 + n));
    db.close();
    assert.equal(backupsOf(path).length, BACKUPS_KEPT);
    assert.match(backupsOf(path)[0] as string, /2026-01-04/);
  });
});

describe("a damaged database", () => {
  test("V4: a file that is not a database is an error naming it, and is untouched", () => {
    const path = join(dir, "data.sqlite");
    const garbage = "this is not a database\n".repeat(200);
    writeFileSync(path, garbage);
    assert.throws(
      () => openLocalStore({ path }),
      (error: unknown) =>
        error instanceof DatabaseDamagedError && error.message.includes(path),
    );
    assert.equal(readFileSync(path, "utf8"), garbage);
    assert.equal(existsSync(`${path}-wal`), false);
  });

  test("the error names the newest backup beside it", () => {
    const path = join(dir, "named.sqlite");
    writeFileSync(`${path}.backup-2026-01-01-000000-000-v3`, "old");
    writeFileSync(`${path}.backup-2026-02-01-000000-000-v3`, "newer");
    writeFileSync(path, "garbage garbage garbage".repeat(100));
    assert.throws(
      () => openLocalStore({ path }),
      (error: unknown) =>
        error instanceof DatabaseDamagedError &&
        error.backup === `${path}.backup-2026-02-01-000000-000-v3` &&
        error.message.includes("2026-02-01"),
    );
  });
});
