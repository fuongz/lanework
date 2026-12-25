// Every keyboard shortcut the app handles, for Settings › Keybindings.
//
// NOTE: A LIST, not the source of the keys. The menu's accelerators live in
// `electron/main/menu.ts` and each screen's in its own key handler; this only
// says what they are. Adding or changing a shortcut means changing it there
// AND here — `where` names the file, so the two can be checked.
//
// Keys are spelled the macOS way. The renderer's handlers take Ctrl for ⌘ off
// macOS (all but ⌘⇧M, and ⇧⌘I, which is macOS only: Ctrl+Shift+I is the
// View menu's Toggle Developer Tools elsewhere).

interface Keybinding {
  /** "Area: Action", the way the list sorts and reads. */
  command: string;
  /** One or more ways to press it: `["⌘`", "⌃`"]`. */
  keys: string[];
  /** When it works. */
  when: string;
  /** Where it is handled — for whoever changes it. */
  where: string;
  /**
   * The system's or Electron's own (Hide, Quit, Copy, Paste, Reload,
   * Full Screen…), or a form's usual keys (↩ or ⌘↩ to send, Esc to cancel,
   * ⌘S to save): kept here so the list stays whole, but not shown in
   * Settings, which lists what Lanework itself adds.
   */
  standard?: true;
}

export const KEYBINDINGS: Keybinding[] = [
  // The app menu (menu.ts).
  {
    command: "App: Settings",
    keys: ["⌘,"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "App: Broadcast Mode",
    keys: ["⇧⌘B"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "App: Command Palette",
    keys: ["⌘K"],
    when: "Always",
    where: "command-palette.tsx",
  },
  {
    command: "App: Open Project 1–9",
    keys: ["⌥⌘1…⌥⌘9"],
    when: "Always",
    where: "project-switcher.tsx",
  },
  {
    command: "App: Switch Project",
    keys: ["⌘O"],
    when: "Always",
    where: "project-switcher.tsx",
  },
  {
    command: "App: Hide Lanework",
    standard: true,
    keys: ["⌘H"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "App: Hide Others",
    standard: true,
    keys: ["⌥⌘H"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "App: Minimize",
    standard: true,
    keys: ["⌘M"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "App: Quit",
    standard: true,
    keys: ["⌘Q"],
    when: "Always",
    where: "electron/main/menu.ts",
  },

  {
    command: "Edit: Undo",
    standard: true,
    keys: ["⌘Z"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "Edit: Redo",
    standard: true,
    keys: ["⇧⌘Z"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "Edit: Cut",
    standard: true,
    keys: ["⌘X"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "Edit: Copy",
    standard: true,
    keys: ["⌘C"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "Edit: Paste",
    standard: true,
    keys: ["⌘V"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "Edit: Paste and Match Style",
    standard: true,
    keys: ["⌥⇧⌘V"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "Edit: Select All",
    standard: true,
    keys: ["⌘A"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "Edit: Emoji & Symbols",
    standard: true,
    keys: ["⌃⌘Space"],
    when: "Always",
    where: "electron/main/menu.ts",
  },

  {
    command: "View: Toggle Sidebar",
    keys: ["⌘B"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "View: Reload",
    standard: true,
    keys: ["⌘R"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "View: Force Reload",
    standard: true,
    keys: ["⇧⌘R"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "View: Toggle Developer Tools",
    standard: true,
    keys: ["⌥⌘I"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "View: Toggle Full Screen",
    standard: true,
    keys: ["⌃⌘F"],
    when: "Always",
    where: "electron/main/menu.ts",
  },

  {
    command: "Side Panel: New Tab",
    keys: ["⌘T"],
    when: "In a project",
    where: "side-pane.keys.ts",
  },
  {
    command: "Side Panel: Close Tab",
    keys: ["⌘W"],
    when: "Side panel open",
    where: "side-pane.keys.ts",
  },
  {
    command: "Side Panel: Move Tab Left",
    standard: true,
    keys: ["⌥⌘←"],
    when: "Side panel tab focused",
    where: "side-pane.tab.tsx",
  },
  {
    command: "Side Panel: Move Tab Right",
    standard: true,
    keys: ["⌥⌘→"],
    when: "Side panel tab focused",
    where: "side-pane.tab.tsx",
  },

  {
    command: "Terminal: Open Terminal in Side Panel",
    keys: ["⌘`", "⌃`"],
    when: "In a project",
    where: "electron/main/menu.ts",
  },
  {
    command: "Terminal: New Terminal",
    keys: ["⌃⇧`"],
    when: "Always",
    where: "electron/main/menu.ts",
  },
  {
    command: "Terminal: Move Tab Left",
    standard: true,
    keys: ["⌥⌘←"],
    when: "Terminal tab focused",
    where: "terminal-tab.tsx",
  },
  {
    command: "Terminal: Move Tab Right",
    standard: true,
    keys: ["⌥⌘→"],
    when: "Terminal tab focused",
    where: "terminal-tab.tsx",
  },
  {
    command: "Terminal: Insert Newline",
    standard: true,
    keys: ["⇧↩"],
    when: "Terminal focused",
    where: "xterm-pane.tsx",
  },

  {
    command: "Notifications: Toggle Notification Center",
    keys: ["⇧⌘I"],
    when: "macOS",
    where: "notification-center.tsx",
  },
  {
    command: "Assistant: Open Assistant",
    keys: ["⇧⌘A"],
    when: "Project open",
    where: "app-sidebar.tsx",
  },
  {
    command: "Sessions: Next Session",
    keys: ["⇧⌘]", "⌃⇥"],
    when: "Project open",
    where: "shared/agents/session-nav.ts",
  },
  {
    command: "Sessions: Previous Session",
    keys: ["⇧⌘[", "⌃⇧⇥"],
    when: "Project open",
    where: "shared/agents/session-nav.ts",
  },
  {
    command: "Sessions: Jump to Next Unread",
    keys: ["⇧⌘J"],
    when: "Project open",
    where: "shared/agents/session-nav.ts",
  },
  {
    command: "Issues: New Issue",
    keys: ["⌘N"],
    when: "Project open",
    where: "app-sidebar.tsx",
  },
  {
    command: "Issues: Create Issue",
    standard: true,
    keys: ["⌘↩"],
    when: "New issue form",
    where: "new-issue.tsx",
  },
  {
    command: "Issues: Discard New Issue",
    standard: true,
    keys: ["Esc"],
    when: "New issue form",
    where: "new-issue.tsx",
  },
  {
    command: "Issues: Save Issue",
    standard: true,
    keys: ["⌘S"],
    when: "Issue with unsaved changes",
    where: "issue-detail.tsx",
  },
  {
    command: "Issues: Post Comment",
    standard: true,
    keys: ["⌘↩"],
    when: "Comment editor",
    where: "issue-activity.tsx",
  },
  {
    command: "Issues: Cancel Comment Edit",
    standard: true,
    keys: ["Esc"],
    when: "Editing a comment",
    where: "issue-activity.tsx",
  },

  {
    command: "Composer: Send Message",
    standard: true,
    keys: ["↩"],
    when: "Composer focused",
    where: "composer.tsx",
  },
  {
    command: "Composer: New Line",
    standard: true,
    keys: ["⇧↩"],
    when: "Composer focused",
    where: "composer.tsx",
  },
  {
    command: "Composer: Dictation",
    keys: ["⌘⇧M"],
    when: "Composer or nothing focused",
    where: "composer.tsx",
  },
  {
    command: "Composer: Delete to Line Start",
    keys: ["⌘U"],
    when: "Composer focused",
    where: "composer.tsx",
  },
  {
    command: "Composer: Edit Last Queued Message",
    keys: ["↑"],
    when: "Empty composer, messages queued",
    where: "composer.tsx",
  },
  {
    command: "Composer: Queue Message",
    keys: ["⌘↩"],
    when: "Composer focused, turn running",
    where: "composer.tsx",
  },
  {
    command: "Composer: Steer Queued Message",
    keys: ["⇧⌘↩"],
    when: "Turn running, messages queued",
    where: "conversation-view.tsx",
  },
  {
    command: "Composer: Accept Suggestion",
    standard: true,
    keys: ["↩", "⇥"],
    when: "Suggestions open",
    where: "composer.tsx",
  },
  {
    command: "Chat: Stop Turn",
    keys: ["Esc"],
    when: "Turn running, composer empty or unfocused",
    where: "conversation-view.tsx",
  },
  {
    command: "Chat: Previous Prompt",
    keys: ["⌘↑"],
    when: "Composer empty or unfocused",
    where: "conversation-view.tsx",
  },
  {
    command: "Chat: Next Prompt",
    keys: ["⌘↓"],
    when: "Composer empty or unfocused",
    where: "conversation-view.tsx",
  },
  {
    command: "Chat: Find in Chat",
    keys: ["⌘F"],
    when: "Conversation open",
    where: "conversation-view.tsx",
  },
  {
    command: "Chat: Next Match",
    keys: ["⌘G", "↩"],
    when: "Find in chat open",
    where: "find-bar.tsx",
  },
  {
    command: "Chat: Previous Match",
    keys: ["⇧⌘G", "⇧↩"],
    when: "Find in chat open",
    where: "find-bar.tsx",
  },

  {
    command: "Files: Go to File",
    keys: ["⌘P"],
    when: "Project open",
    where: "quick-open.tsx",
  },
  {
    command: "Files: Search in Files",
    keys: ["⇧⌘F"],
    when: "Files",
    where: "files-layout.tsx",
  },
  {
    command: "Files: Back to the Tree",
    standard: true,
    keys: ["Esc"],
    when: "Search in Files",
    where: "files-search.tsx",
  },
  {
    command: "Files: Close Tab",
    keys: ["⌘W"],
    when: "Files, a file open",
    where: "files-layout.tsx",
  },
  {
    command: "Files: Expand Whole Folder",
    keys: ["⌥Click"],
    when: "File tree",
    where: "files-tree.tsx",
  },
  {
    command: "Files: Rename",
    keys: ["↩", "F2"],
    when: "File tree row focused",
    where: "files-tree.tsx",
  },
  {
    command: "Files: Delete",
    keys: ["⌫", "⌦"],
    when: "File tree rows selected (asks first)",
    where: "files-tree.tsx",
  },
  {
    command: "Commits: Previous or Next Tab",
    standard: true,
    keys: ["←", "→"],
    when: "Commits tabs focused",
    where: "git-tabs.tsx",
  },
  {
    command: "Changes: Commit",
    standard: true,
    keys: ["⌘↩"],
    when: "Commit message",
    where: "commit-box.tsx",
  },

  {
    command: "Pull Requests: Send Comment",
    standard: true,
    keys: ["⌘↩"],
    when: "Comment box",
    where: "comment-box.tsx",
  },

  {
    command: "Projects: Move Up",
    keys: ["⌥↑"],
    when: "Reordering projects",
    where: "project-reorder-list.tsx",
  },
  {
    command: "Projects: Move Down",
    keys: ["⌥↓"],
    when: "Reordering projects",
    where: "project-reorder-list.tsx",
  },

  {
    command: "Settings: Save File",
    standard: true,
    keys: ["⌘S"],
    when: "Skills or Config files editor",
    where: "agent-config-editor.tsx",
  },
  {
    command: "Settings: Close Tab",
    standard: true,
    keys: ["⌘W"],
    when: "Skills or Config files",
    where: "agent-config-page.tsx",
  },
];
