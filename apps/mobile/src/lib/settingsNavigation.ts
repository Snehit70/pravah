export type SettingsCategoryKey =
  | "kairo"
  | "cli"
  | "sync"
  | "reminders"
  | "interaction"
  | "appearance"
  | "data"
  | "account"
  | "about";

/** Sub-pages under Settings → Sync. The Sync overview itself has no sub-page. */
export type SettingsSyncPage = "calendar" | "gmail" | "accounts";

export type SettingsNavigationState =
  | { screen: "list" }
  | {
      screen: "detail";
      category: SettingsCategoryKey;
      page?: "whats-new";
      syncPage?: SettingsSyncPage;
    };

export type SettingsNavigationAction =
  | { type: "open"; category: SettingsCategoryKey }
  | { type: "openWhatsNew" }
  | { type: "openSyncPage"; page: SettingsSyncPage }
  | { type: "back" }
  | { type: "reset" };

export const SETTINGS_CATEGORY_ORDER: readonly SettingsCategoryKey[] = [
  "kairo",
  "cli",
  "sync",
  "reminders",
  "interaction",
  "appearance",
  "data",
  "account",
  "about",
];

export const SETTINGS_CATEGORY_META: Record<
  SettingsCategoryKey,
  { title: string; summary: string }
> = {
  kairo: {
    title: "Kairo",
    summary: "Provider and behavior",
  },
  cli: {
    title: "Access tokens",
    summary: "Short-lived tokens for the pravah CLI",
  },
  sync: {
    title: "Sync",
    summary: "Data sync and accounts",
  },
  reminders: {
    title: "Reminders",
    summary: "Notifications and reminders",
  },
  interaction: {
    title: "Interaction",
    summary: "Gestures and feedback",
  },
  appearance: {
    title: "Appearance",
    summary: "Theme and display",
  },
  data: {
    title: "Data & diagnostics",
    summary: "Exports, retry queue, reset",
  },
  account: {
    title: "Account",
    summary: "Switch account or sign out",
  },
  about: {
    title: "About",
    summary: "Version and updates",
  },
};

export const SETTINGS_CATEGORY_CONTROLS: Record<
  SettingsCategoryKey,
  readonly string[]
> = {
  kairo: ["kairo_config", "kairo_starter_pills"],
  cli: ["automation_bootstrap_token", "automation_credentials"],
  sync: [
    "google_calendar_sync",
    "gmail_review",
    "sync_errors",
  ],
  reminders: [
    "notification_permissions",
    "test_notification",
    "morning_digest_time",
    "reminder_lead_time",
    "quiet_hours",
  ],
  interaction: [
    "bulk_task_capture",
    "hide_goal_linked_inbox_tasks",
    "swipe_actions",
    "haptics",
    "sound",
    "reduced_motion",
  ],
  appearance: [
    "theme_baseline",
    "font_baseline",
    "density",
    "tab_order",
  ],
  data: [
    "export_tasks",
    "export_diagnostics",
    "retry_queue",
    "wipe_local_data",
  ],
  account: [
    "sign_out",
  ],
  about: [
    "app_version",
    "app_update_check",
    "support_links",
  ],
};

export const INITIAL_SETTINGS_NAVIGATION: SettingsNavigationState = { screen: "list" };

export function settingsNavigationReducer(
  state: SettingsNavigationState,
  action: SettingsNavigationAction,
): SettingsNavigationState {
  switch (action.type) {
    case "open":
      return { screen: "detail", category: action.category };
    case "openWhatsNew":
      return { screen: "detail", category: "about", page: "whats-new" };
    case "openSyncPage":
      return { screen: "detail", category: "sync", syncPage: action.page };
    case "back":
      if (state.screen === "list") return state;
      if (state.page === "whats-new") return { screen: "detail", category: "about" };
      if (state.syncPage) return { screen: "detail", category: "sync" };
      return INITIAL_SETTINGS_NAVIGATION;
    case "reset":
      return INITIAL_SETTINGS_NAVIGATION;
  }
}
