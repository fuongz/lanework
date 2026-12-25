// The sidebar hidden and shown again (FE-19), and a rail at its narrowest
// that keeps every label on one line. Real app, stub control plane.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ElectronApplication,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import type { Project } from "../shared/projects";
import {
  chooseProject,
  launchEnv,
  removeProfile,
  seedCredential,
  startStubPlane,
} from "./auth-fixtures";
import { electron } from "./electron";

const projects: Project[] = [
  {
    id: "ws-alpha",
    slug: "alpha",
    name: "Alpha",
    path: null,
    baseBranch: null,
  },
];

/** 30 cards in the active lane: more than its 20-card page, so a Load more. */
const board = {
  migratedAt: "2026-09-08T05:00:00.000Z",
  columns: [
    { key: "todo", name: "To-Do", role: "start" },
    { key: "processing", name: "In Progress", role: "active" },
  ],
  categories: [],
  cards: Array.from({ length: 30 }, (_, i) => ({
    id: `card-${i}`,
    revision: 1,
    title: `Card number ${i + 1}`,
    body: "",
    columnKey: "processing",
    categoryKey: null,
    taskId: `FE-${String(i + 1).padStart(2, "0")}`,
    priority: null,
    tags: [],
    rank: String(i).padStart(4, "0"),
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-08T07:00:00.000Z",
    checklist: [],
  })),
};

async function seed(list = projects) {
  const plane = await startStubPlane({ projects: list });
  plane.setBoard("ws-alpha", board);
  const profile = await mkdtemp(join(tmpdir(), "lanew-rail-"));
  const home = join(profile, "home");
  await seedCredential(home, plane.origin);
  const boot = () =>
    electron.launch({
      args: [process.cwd()],
      env: launchEnv({ profile, home, apiUrl: plane.origin }),
    });
  return { plane, profile, boot };
}

async function switchTo(page: Page, name: string) {
  await chooseProject(page, name);
  await expect(
    page.getByRole("button", { name: `Switch project — currently ${name}` }),
  ).toBeVisible();
  // ⚠️ The picker CLOSED, not only chosen from: while it animates away it
  // still covers the window, and a drag started then lands on it instead of
  // the rail's edge.
  await expect(page.getByRole("option")).toHaveCount(0);
}

/** Click a View-menu item the way its accelerator does. */
async function menu(app: ElectronApplication, id: string) {
  await app.evaluate(({ Menu }, itemId) => {
    Menu.getApplicationMenu()?.getMenuItemById(itemId)?.click();
  }, id);
}

/** The hidden rail: nothing is left of it (FE-275). */
const HIDDEN = 1;
/** The open rail at its narrowest. */
const NARROWEST = 248;

const width = async (page: Page) =>
  (await page.getByTestId("sidebar").boundingBox())?.width ?? 0;

/** Drag the rail's edge by `dx` pixels (left is negative). */
async function dragRail(page: Page, dx: number) {
  const box = await page
    .getByRole("separator", { name: "Resize sidebar" })
    .boundingBox();
  if (!box) throw new Error("no rail handle");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 10 });
  await page.mouse.up();
}

/** A box in the page, from the DOM — opacity-0 things included. */
const rect = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((node) => {
      const box = node.getBoundingClientRect();
      return {
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom,
        height: box.height,
        opacity: Number(getComputedStyle(node).opacity),
      };
    });

/**
 * The strip at the top of the rail that the window controls sit on, and the
 * first thing at the top left of the Issues page: its search field. The main
 * window has no title bar of its own.
 */
const BAR = ".app-sidebar-drag";
const HEAD = 'input[aria-label="Search issues"]';

test("the sidebar hides and comes back — by its button beside the window controls, ⌘B or a drag — and a relaunch keeps it hidden", async () => {
  const { plane, profile, boot } = await seed();
  let app = await boot();
  try {
    let page = await app.firstWindow();
    await switchTo(page, "Alpha");
    const accelerator = await app.evaluate(
      ({ Menu }) =>
        Menu.getApplicationMenu()?.getMenuItemById("sidebar-toggle")
          ?.accelerator,
    );
    expect(accelerator).toBe("CommandOrControl+B");
    const full = await width(page);
    expect(full).toBeGreaterThan(180);
    const vibrancy = await page.evaluate(
      () => document.documentElement.dataset.vibrancy === "true",
    );
    const barBottom = async () => (await rect(page, BAR)).bottom;
    // The rail's controls start UNDER the strip the window controls sit on,
    // open or folded (FE-58). The page's card starts at the top, beside it.
    const underBar = async () => {
      const bottom = await barBottom();
      const first = await page
        .getByTestId("sidebar")
        .getByRole("button", { name: /^Switch project/ })
        .boundingBox();
      expect(first?.y ?? 0).toBeGreaterThanOrEqual(bottom - 0.5);
    };
    // Open: the strip is there, the page's header starting where the rail
    // ends — with no rule drawn between the two.
    expect((await rect(page, BAR)).height).toBeGreaterThan(30);
    await underBar();
    // Opaque under vibrancy: see-through, its colour would follow whatever the
    // window sits over.
    await expect(page.locator("aside.app-sidebar")).not.toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    await expect(page.locator(".window-titlebar-divider")).toHaveCount(0);
    expect((await rect(page, HEAD)).left).toBeGreaterThan(full + 8);

    // Dragged shut: gone, not folded to icons (FE-275). Nothing of it is
    // drawn, and nothing in it takes the Tab key.
    await dragRail(page, -(full - 20));
    await expect.poll(() => width(page)).toBeLessThan(HIDDEN);
    await expect(page.getByTestId("sidebar").locator("[inert]")).toHaveCount(1);
    const show = page.getByRole("button", { name: "Show sidebar" });
    // The way back: on macOS the sidebar button beside the window controls,
    // open or hidden; elsewhere the status bar's.
    await expect(show).toBeVisible();
    if (vibrancy)
      expect((await show.boundingBox())?.x ?? 0).toBeGreaterThanOrEqual(90);
    if (vibrancy) {
      // …while back and forward stay beside the window controls, clear of
      // them — the current, larger ones end about 79pt in — at Codex's
      // spacing…
      const back = page.getByRole("button", { name: "Go back" });
      const nav = page.getByRole("navigation", { name: "Window" });
      expect((await back.boundingBox())?.x ?? 0).toBeGreaterThanOrEqual(90);
      // …and the page's header is clear of them: to their right, or below
      // them where the list's column is too narrow for both (FE-275).
      const slotClear = async () => {
        const box = await nav.boundingBox();
        const head = await rect(page, HEAD);
        return Math.max(
          head.left - (box?.x ?? 0) - (box?.width ?? 0),
          head.top - (box?.y ?? 0) - (box?.height ?? 0),
        );
      };
      await expect.poll(slotClear).toBeGreaterThanOrEqual(8);
      // …on the line the window controls sit on, 22pt down (FE-19).
      const middle = async (
        box: Promise<{ y: number; height: number } | null>,
      ) => {
        const b = await box;
        return (b?.y ?? 0) + (b?.height ?? 0) / 2;
      };
      const across = await middle(back.boundingBox());
      expect(Math.abs(across - 22)).toBeLessThanOrEqual(1);
      expect(across).toBeLessThan(await barBottom());
      const lights = await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.getWindowButtonPosition(),
      );
      // The lights are 14pt tall on current macOS (12pt before it).
      expect(Math.abs((lights?.y ?? 0) + 7 - across)).toBeLessThanOrEqual(1.5);
      // It stays put while the window is resized — read in the resize event
      // itself, where a zoom worked out from `outerWidth / innerWidth` came
      // out a few percent off on every step and moved the button with it.
      await page.evaluate(() => {
        const w = window as unknown as { __toggleXs: number[] };
        w.__toggleXs = [];
        const toggle = document.querySelector(".sidebar-nav");
        window.addEventListener("resize", () =>
          w.__toggleXs.push(toggle?.getBoundingClientRect().left ?? -1),
        );
      });
      for (let i = 1; i <= 8; i++) {
        await app.evaluate(({ BrowserWindow }, step) => {
          const win = BrowserWindow.getAllWindows()[0];
          const [w = 1000, h = 760] = win?.getSize() ?? [];
          win?.setSize(w + (step % 2 ? 23 : -17), h);
        }, i);
        await page.waitForTimeout(40);
      }
      const xs = await page.evaluate(
        () => (window as unknown as { __toggleXs: number[] }).__toggleXs,
      );
      expect(xs.length).toBeGreaterThan(3);
      expect(new Set(xs.map((x) => x.toFixed(1)))).toEqual(
        new Set([(xs[0] ?? 0).toFixed(1)]),
      );
      // ⚠️ At 90% too: the page zooms, the controls do not.
      const zoom = (factor: number) =>
        app.evaluate(({ BrowserWindow }, f) => {
          BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(f);
        }, factor);
      await zoom(0.9);
      await expect
        .poll(async () => (await back.boundingBox())?.x ?? 0)
        .toBeGreaterThanOrEqual(90 / 0.9);
      await expect.poll(slotClear).toBeGreaterThanOrEqual(8);
      await expect
        .poll(async () => across - (await barBottom()))
        .toBeLessThan(0);
      await zoom(1);

      // The button brings it back, at the width it was dragged to.
      await show.click();
      await expect.poll(() => width(page)).toBeGreaterThan(full - 4);
      await expect(
        page.getByRole("button", { name: "Hide sidebar" }),
      ).toBeVisible();

      // ⚠️ And no frame of folding it draws the page's header under back and
      // forward: each frame it is clear of them, to the right or below.
      // Read where the page is about to paint: in a ResizeObserver on the
      // rail, called in every frame the rail changes size and — made after
      // the shell's own — after the shell has set `--rail-width` for that
      // frame. The clearance used to follow a re-render, which landed a frame
      // late, and "All issues" flashed up under the lights.
      await page.evaluate(() => {
        const w = window as unknown as { __titleGaps: number[] };
        w.__titleGaps = [];
        const rail = document.querySelector('[data-testid="sidebar"]');
        const toggle = document.querySelector(".sidebar-nav");
        const head = document.querySelector(
          'input[aria-label="Search issues"]',
        );
        if (!rail || !toggle || !head) throw new Error("no rail or header");
        new ResizeObserver(() => {
          const nav = toggle.getBoundingClientRect();
          const box = head.getBoundingClientRect();
          w.__titleGaps.push(
            Math.max(box.left - nav.right, box.top - nav.bottom),
          );
        }).observe(rail);
        // Its first call — the rail as it stands — before it is hidden.
        return new Promise((done) =>
          requestAnimationFrame(() => setTimeout(done, 50)),
        );
      });
      await menu(app, "sidebar-toggle");
      await expect.poll(() => width(page)).toBeLessThan(HIDDEN);
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => setTimeout(done, 50)),
          ),
      );
      const gaps = await page.evaluate(
        () => (window as unknown as { __titleGaps: number[] }).__titleGaps,
      );
      // The first call is the rail as it stood; at least one more is it gone.
      expect(gaps.length).toBeGreaterThan(1);
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
      await menu(app, "sidebar-toggle");
      await expect.poll(() => width(page)).toBeGreaterThan(full - 4);
    } else {
      await menu(app, "sidebar-toggle");
      await expect.poll(() => width(page)).toBeGreaterThan(full - 4);
    }

    // Dragged wider, then ⌘B hides it and brings it back at that width.
    await dragRail(page, 60);
    await expect.poll(() => width(page)).toBeGreaterThan(full + 40);
    const dragged = await width(page);
    // The page's header follows the rail's edge.
    expect((await rect(page, HEAD)).left).toBeGreaterThan(dragged + 8);
    await menu(app, "sidebar-toggle");
    await expect.poll(() => width(page)).toBeLessThan(HIDDEN);
    await menu(app, "sidebar-toggle");
    await expect.poll(() => width(page)).toBeGreaterThan(dragged - 4);
    expect(await width(page)).toBeLessThan(dragged + 4);

    // ⚠️ Hidden by ⌘B — which the group's own saved layout ignores, since
    // only a drag writes it — and hidden still after a relaunch.
    await menu(app, "sidebar-toggle");
    await expect.poll(() => width(page)).toBeLessThan(HIDDEN);
    await app.close();
    app = await boot();
    page = await app.firstWindow();
    await expect(
      page.getByRole("button", { name: "Switch project — currently Alpha" }),
    ).toBeAttached();
    await expect.poll(() => width(page)).toBeLessThan(HIDDEN);
    await menu(app, "sidebar-toggle");
    await expect.poll(() => width(page)).toBeGreaterThan(dragged - 4);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("at its narrowest the rail keeps every label on one line, and a ghost button draws no border", async () => {
  const { plane, profile, boot } = await seed();
  const app = await boot();
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    // 248px is the rail's minimum. It is 12px from the default width, so the drag goes past it, well short of
    // where the rail folds to its icons, and the rail stops at its narrowest.
    await dragRail(page, NARROWEST - 40 - (await width(page)));
    await expect.poll(() => width(page)).toBeLessThan(NARROWEST + 5);
    expect(await width(page)).toBeGreaterThan(NARROWEST - 5);

    // One line each, however little room there is. The header row holds the
    // project switcher, the bell and Search, an icon button: the name keeps
    // to one line and Search stays whole inside the rail.
    const rail = page.getByTestId("sidebar");
    const project = rail.getByRole("button", { name: /^Switch project/ });
    expect((await project.boundingBox())?.height ?? 99).toBeLessThan(36);
    const label = project.getByText("Alpha", { exact: true });
    expect((await label.boundingBox())?.height ?? 99).toBeLessThan(20);
    expect(
      await label.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    const search = await rail
      .getByRole("button", { name: "Search", exact: true })
      .boundingBox();
    expect(search?.width ?? 0).toBeGreaterThanOrEqual(24);
    expect((search?.x ?? 0) + (search?.width ?? 999)).toBeLessThanOrEqual(
      await width(page),
    );
    // A row keeps its 30px.
    for (const name of ["Issues", "Settings"]) {
      const row = page.getByRole("link", { name: new RegExp(`^${name}`) });
      expect((await row.boundingBox())?.height ?? 99, name).toBeLessThan(32);
    }

    // Ghost is ghost: nothing is drawn round Load more (FE-19). An unlayered
    // default border colour used to outrank `border-transparent`.
    const more = page.getByRole("button", { name: /^Load more/ }).first();
    await expect(more).toBeVisible();
    expect(
      await more.evaluate((el) => getComputedStyle(el).borderTopColor),
    ).toBe("rgba(0, 0, 0, 0)");
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("one hover background slides from row to row, and fades once the pointer leaves the rail", async () => {
  const { plane, profile, boot } = await seed();
  const app = await boot();
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    const hover = page.locator(".app-sidebar").getByTestId("rail-hover");
    const rail = page.getByRole("navigation", { name: "Project" });
    const top = async (locator: ReturnType<Page["locator"]>) =>
      Math.round((await locator.boundingBox())?.y ?? -1);
    const opacity = () =>
      hover.evaluate((node) => Number(getComputedStyle(node).opacity));

    // NOTE: Two neighbouring rows: the Project group's Issues and Files.
    const changes = rail.getByRole("link", { name: /^Issues/ });
    const history = rail.getByRole("link", { name: "Files", exact: true });
    await changes.hover();
    await expect.poll(() => top(hover)).toBe(await top(changes));
    await expect.poll(opacity).toBe(1);

    // To the next row: the SAME element goes there, it is not a second one.
    await history.hover();
    await expect.poll(() => top(hover)).toBe(await top(history));
    await expect(hover).toHaveCount(1);

    // Out of the rail: gone, not stuck on the last row.
    await page.mouse.move(900, 400);
    await expect.poll(opacity).toBe(0);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("shared hover follows project, settings, select, filter and issue rows", async () => {
  const { plane, profile, boot } = await seed([
    ...projects,
    { ...projects[0], id: "ws-beta", slug: "beta", name: "Beta" },
  ]);
  const app = await boot();
  try {
    const page = await app.firstWindow();
    const follow = async (row: Locator) => {
      await row.hover();
      const area = row.locator(
        'xpath=ancestor::div[@data-slot="rail-hover-area"][1]',
      );
      const background = area.getByTestId("rail-hover");
      await expect(background).toHaveCount(1);
      await expect
        .poll(async () => {
          const target = await row.boundingBox();
          const box = await background.boundingBox();
          if (!target || !box) return false;
          return ["x", "y", "width", "height"].every(
            (key) =>
              Math.abs(
                target[key as keyof typeof target] -
                  box[key as keyof typeof box],
              ) < 1,
          );
        })
        .toBe(true);
      await expect
        .poll(async () => {
          await row.hover();
          return background.evaluate((node) =>
            Number(getComputedStyle(node).opacity),
          );
        })
        .toBe(1);
      return background;
    };

    await switchTo(page, "Alpha");
    await page.getByRole("button", { name: /^Switch project/ }).click();
    await follow(page.getByRole("option", { name: "Alpha", exact: true }));
    await follow(page.getByRole("option", { name: "Beta", exact: true }));
    await follow(
      // The menu's own: Choose a project behind it has a New project too.
      page
        .locator('[data-slot="popover-content"]')
        .getByRole("button", { name: "New project", exact: true }),
    );
    await follow(
      page.getByRole("button", { name: "Project settings", exact: true }),
    );
    await page.getByRole("option", { name: "Alpha", exact: true }).click();
    await expect(
      page.getByRole("option", { name: "Alpha", exact: true }),
    ).toBeHidden();

    // A row reads title first, its id under it.
    await follow(page.getByRole("link").filter({ hasText: "FE-01" }));
    await follow(page.getByRole("link").filter({ hasText: "FE-02" }));

    // NOTE: The list has no Group by select any more; the filter's own
    // listbox below still covers the select-style hover.
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await follow(page.getByRole("menuitem", { name: "Status", exact: true }));
    await follow(page.getByRole("option", { name: "To-Do", exact: true }));
    for (const row of [
      page.getByRole("menuitem", { name: "Status", exact: true }),
      page.getByRole("option", { name: "To-Do", exact: true }),
      page.getByPlaceholder("Status", { exact: true }),
    ]) {
      expect(
        await row.evaluate((node) => getComputedStyle(node).fontSize),
      ).toBe("13px");
    }
    const filterHover = await follow(
      page.getByRole("option", { name: "In Progress", exact: true }),
    );
    await page.getByPlaceholder("Status", { exact: true }).press("ArrowDown");
    await expect
      .poll(() =>
        filterHover.evaluate((node) => Number(getComputedStyle(node).opacity)),
      )
      .toBe(0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    // The rail's Settings row carries its shortcut: "Settings ⌘,".
    await page
      .getByTestId("sidebar")
      .getByRole("link", { name: /^Settings/ })
      .click();
    await follow(page.getByRole("link", { name: "Account", exact: true }));
    await follow(page.getByRole("link", { name: "Appearance", exact: true }));
    await page.mouse.move(900, 400);
    await expect
      .poll(() =>
        page
          .getByTestId("rail-hover")
          .evaluate((node) => Number(getComputedStyle(node).opacity)),
      )
      .toBe(0);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("back and forward move through the window's history like a browser's, from buttons against the rail's right edge", async () => {
  const { plane, profile, boot } = await seed();
  const app = await boot();
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    const vibrancy = await page.evaluate(
      () => document.documentElement.dataset.vibrancy === "true",
    );
    test.skip(!vibrancy, "the title-bar buttons are drawn on macOS only");
    const back = page.getByRole("button", { name: "Go back" });
    const forward = page.getByRole("button", { name: "Go forward" });

    // Back and forward as one group against the rail's right edge, 6px
    // inside it; the sidebar button stays beside the window controls, before
    // them.
    const nav = await page
      .getByRole("navigation", { name: "Window" })
      .boundingBox();
    const rail = await page.getByTestId("sidebar").boundingBox();
    expect(
      Math.abs(
        (rail?.x ?? 0) +
          (rail?.width ?? 0) -
          6 -
          ((nav?.x ?? 0) + (nav?.width ?? 0)),
      ),
    ).toBeLessThanOrEqual(1);
    const xs = await Promise.all(
      [page.getByRole("button", { name: "Hide sidebar" }), back, forward].map(
        async (button) => (await button.boundingBox())?.x ?? 0,
      ),
    );
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);

    // Forward needs somewhere to go: nothing ahead yet.
    await expect(forward).toBeDisabled();
    await page.getByText("Card number 1", { exact: true }).click();
    await expect.poll(() => page.url()).toContain("/issues/FE-01");
    await expect(forward).toBeDisabled();

    await back.click();
    await expect.poll(() => page.url()).toMatch(/\/issues(\?.*)?$/);
    await expect(forward).toBeEnabled();
    await forward.click();
    await expect.poll(() => page.url()).toContain("/issues/FE-01");
    await expect(forward).toBeDisabled();

    // A new navigation drops what was ahead, as a browser does.
    await back.click();
    await expect(forward).toBeEnabled();
    await page.getByText("Card number 2", { exact: true }).click();
    await expect.poll(() => page.url()).toContain("/issues/FE-02");
    await expect(forward).toBeDisabled();
    await expect(back).toBeEnabled();
    await page.screenshot({
      path: "../../.agents/artifacts/test-results/history-nav.png",
      clip: { x: 0, y: 0, width: 420, height: 60 },
    });
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("hidden, the sidebar is gone — no width, nothing to Tab to, the card fills the window — and its button brings it back", async () => {
  const { plane, profile, boot } = await seed();
  const app = await boot();
  try {
    const page = await app.firstWindow();
    await switchTo(page, "Alpha");
    await menu(app, "sidebar-toggle");
    await expect.poll(() => width(page)).toBeLessThan(HIDDEN);
    const rail = page.getByTestId("sidebar");
    const vibrancy = await page.evaluate(
      () => document.documentElement.dataset.vibrancy === "true",
    );

    // Out of the tab order and the accessibility tree: the rail stays
    // mounted for its keys and dialogs, but inert.
    await expect(rail.locator("[inert]")).toHaveCount(1);
    await page.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur(),
    );
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press("Tab");
      await expect(rail.locator(":focus")).toHaveCount(0);
    }

    // The card fills the window: against the left, top and right edges.
    const card = await rect(page, ".window-card-surface");
    const viewport = await page.evaluate(() => innerWidth);
    expect(Math.abs(card.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(card.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(viewport - card.right)).toBeLessThanOrEqual(1);

    // The way back: the title bar's button on macOS, the status bar's
    // elsewhere. Back and forward are macOS's too, and clear of the card.
    const show = page.getByRole("button", { name: "Show sidebar" });
    await expect(show).toBeVisible();
    if (vibrancy) {
      const header = await rect(page, HEAD);
      const nav = await page
        .getByRole("navigation", { name: "Window" })
        .boundingBox();
      // To their right, or below them where the column is too narrow.
      expect(
        Math.max(
          header.left - (nav?.x ?? 0) - (nav?.width ?? 0),
          header.top - (nav?.y ?? 0) - (nav?.height ?? 0),
        ),
      ).toBeGreaterThanOrEqual(0);
    }

    // The button opens it again at the width it had, and names the next move.
    await show.click();
    await expect.poll(() => width(page)).toBeGreaterThan(180);
    await expect(rail.locator("[inert]")).toHaveCount(0);
    if (vibrancy)
      await expect(
        page.getByRole("button", { name: "Hide sidebar" }),
      ).toBeVisible();
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});

test("with no project open there is no sidebar and no sidebar button, and opening one brings the sidebar back as it was left", async () => {
  const { plane, profile, boot } = await seed();
  const home = join(profile, "home");
  let app = await boot();
  try {
    let page = await app.firstWindow();
    // Nothing remembered: the landing, a window with no sidebar at all.
    await expect(
      page.getByRole("combobox", { name: "Search projects" }),
    ).toBeVisible();
    await expect(page.getByTestId("sidebar")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /^(Show|Hide) sidebar$/ }),
    ).toHaveCount(0);

    // Hide it in a project…
    await switchTo(page, "Alpha");
    await menu(app, "sidebar-toggle");
    await expect.poll(() => width(page)).toBeLessThan(HIDDEN);
    await app.close();

    // …forget the project, so the app lands on the picker again…
    const files = await readdir(join(home, "projects"), { recursive: true });
    for (const file of files)
      if (file.endsWith("active.json"))
        await rm(join(home, "projects", file), { force: true });
    app = await boot();
    page = await app.firstWindow();
    await expect(
      page.getByRole("combobox", { name: "Search projects" }),
    ).toBeVisible();
    await expect(page.getByTestId("sidebar")).toHaveCount(0);
    // …where the visit changes nothing that was saved…
    expect(
      await page.evaluate(() => localStorage.getItem("lanework:rail-hidden")),
    ).toBe("1");

    // …and a project opens with the sidebar still hidden.
    await chooseProject(page, "Alpha");
    await expect(page.getByTestId("sidebar")).toBeAttached();
    await expect.poll(() => width(page)).toBeLessThan(HIDDEN);
    await menu(app, "sidebar-toggle");
    await expect.poll(() => width(page)).toBeGreaterThan(180);
  } finally {
    await app.close();
    await plane.close();
    await removeProfile(profile);
  }
});
