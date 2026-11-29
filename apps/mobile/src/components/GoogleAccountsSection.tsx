import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useAction, useConvexAuth, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { colors, radii, spacing, typography } from "../theme/tokens";
import { createThemedStyles } from "../theme/themeRuntime";
import { useConfirm } from "../hooks/useConfirm";
import { haptic } from "../lib/haptic";
import { classifyError, mobileLogger } from "../lib/logger";
import {
  capabilityLabel,
  isCalendarSelected,
  missingCapabilities,
  serverErrorMessage,
  toggleCalendar,
  type GoogleCapability,
} from "../lib/googleLink";
import { calendarCount } from "../lib/calendarImport";
import { describeScanResult, gmailAccountCount, lastRunLabel, scanArgs, scanLabel } from "../lib/gmailReview";
import GoogleIconAsset from "../assets/icons/provider-google.svg";
import { CalendarImportSheet, type CalendarImportRequest } from "./CalendarImportSheet";
import {
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  InfoCircleIcon,
  MailIcon,
  PlusIcon,
  UnlinkIcon,
} from "./UiIcons";

type ShowToast = (next: { kind: "error" | "info"; message: string }) => void;

type Props = {
  showToast: ShowToast;
  /** Rendered between the import card and the accounts card. */
  review?: ReactNode;
};

type CalendarOption = { id: string; summary: string; primary: boolean; selected: boolean };

type Account = FunctionReturnType<typeof api.googleAccounts.list>["accounts"][number];

const CAPABILITIES: GoogleCapability[] = ["calendar", "gmail"];

function CapabilityIcon({ capability, color, size = 18 }: { capability: GoogleCapability; color: string; size?: number }) {
  return capability === "calendar" ? (
    <CalendarIcon color={color} size={size} strokeWidth={1.8} />
  ) : (
    <MailIcon color={color} size={size} strokeWidth={1.8} />
  );
}

function latest(accounts: Account[], pick: (account: Account) => number | undefined): number | undefined {
  return accounts.reduce<number | undefined>((max, account) => {
    const at = pick(account);
    return at !== undefined && (max === undefined || at > max) ? at : max;
  }, undefined);
}

function accessLabel(capabilities: readonly GoogleCapability[]): string {
  const names = CAPABILITIES.filter((capability) => capabilities.includes(capability)).map(capabilityLabel);
  return `${names.join(" and ")} · read only`;
}

/**
 * Settings → Sync. Three cards in the settings card style: import actions
 * (Calendar, Gmail), mail waiting for review (passed in as `review`), and the
 * Google accounts linked as import sources (separate from the Pravah sign-in).
 * Linking runs through Google's consent page in the browser; the account list
 * is a reactive query, so it updates on its own when that flow finishes.
 */
export function GoogleAccountsSection({ showToast, review }: Props) {
  // Skip while signed out so a session ending under an open Settings sheet
  // does not throw from the query.
  const { isAuthenticated } = useConvexAuth();
  const data = useQuery(api.googleAccounts.list, isAuthenticated ? {} : "skip");
  const createLinkUrl = useAction(api.googleAccounts.createLinkUrl);
  const [chooserOpen, setChooserOpen] = useState(false);
  const [chosen, setChosen] = useState<GoogleCapability[]>(["calendar", "gmail"]);
  const [opening, setOpening] = useState(false);
  const [expandedId, setExpandedId] = useState<Id<"googleAccounts"> | null>(null);
  const [importRequest, setImportRequest] = useState<CalendarImportRequest | null>(null);
  const importSeq = useRef(0);
  const scanMail = useAction(api.gmailScan.scan);
  const [scanning, setScanning] = useState(false);
  const [scanMessage, setScanMessage] = useState<string | null>(null);

  const startLink = useCallback(
    async (capabilities: GoogleCapability[], accountId?: Id<"googleAccounts">) => {
      if (opening || capabilities.length === 0) return;
      setOpening(true);
      try {
        const { url } = await createLinkUrl({ capabilities, accountId, returnTo: "mobile" });
        await Linking.openURL(url);
        setChooserOpen(false);
      } catch (error) {
        mobileLogger.warn("google_link_start_failed", { errorType: classifyError(error) });
        showToast({ kind: "error", message: serverErrorMessage(error, "Could not open Google. Try again.") });
        haptic.error();
      } finally {
        setOpening(false);
      }
    },
    [createLinkUrl, opening, showToast]
  );

  const accounts = data?.accounts ?? [];
  const calendars = calendarCount(accounts);
  const hasCalendar = accounts.some((account) => account.capabilities.includes("calendar"));
  const mailAccounts = gmailAccountCount(accounts);
  const lastImportAt = latest(accounts, (account) => account.lastCalendarImportAt);
  const lastScanAt = latest(accounts, (account) => account.lastGmailScanAt);

  // Settings is a full-screen modal, so the result shows in the Gmail row
  // instead of in an app toast hidden behind it.
  const startScan = async () => {
    if (scanning) return;
    setScanning(true);
    setScanMessage(null);
    haptic.selection();
    try {
      const result = await scanMail(scanArgs());
      setScanMessage(describeScanResult(result));
      if (result.added > 0) haptic.success();
    } catch (error) {
      mobileLogger.warn("gmail_scan_failed", { errorType: classifyError(error) });
      setScanMessage(serverErrorMessage(error, "Could not scan mail. Try again."));
      haptic.error();
    } finally {
      setScanning(false);
    }
  };

  const openImport = (range: CalendarImportRequest["range"]) => {
    importSeq.current += 1;
    haptic.selection();
    setImportRequest({ id: importSeq.current, range });
  };

  const openChooser = () => {
    haptic.selection();
    setChosen(["calendar", "gmail"]);
    setChooserOpen(true);
  };

  const chooser = chooserOpen ? (
    <LinkChooser
      chosen={chosen}
      opening={opening}
      onToggle={(capability) =>
        setChosen((current) =>
          current.includes(capability) ? current.filter((c) => c !== capability) : [...current, capability]
        )
      }
      onCancel={() => setChooserOpen(false)}
      onContinue={() => void startLink(chosen)}
    />
  ) : null;

  const importSheet = (
    <CalendarImportSheet
      request={importRequest}
      calendarCount={calendars}
      onClose={() => setImportRequest(null)}
      onReconnect={(accountId) => {
        const account = accounts.find((candidate) => candidate._id === accountId);
        setImportRequest(null);
        void startLink(account?.capabilities ?? ["calendar"], accountId);
      }}
    />
  );

  if (data === undefined) {
    return (
      <View style={styles.card}>
        <ActivityIndicator color={colors.textMuted} style={styles.loading} />
      </View>
    );
  }

  if (accounts.length === 0) {
    return (
      <>
        <View style={styles.card}>
          <View style={styles.row}>
            <View style={styles.iconWrap}>
              <GoogleIconAsset width={18} height={18} />
            </View>
            <View style={styles.copy}>
              <Text style={styles.label}>Import from Google</Text>
              <Text style={styles.help}>
                Bring in calendar events and mail that needs action. Pravah only reads; nothing is
                written back.
              </Text>
            </View>
          </View>
          {data.legacyIntegration ? (
            <View style={styles.hintRow}>
              <InfoCircleIcon color={colors.textMuted} size={14} strokeWidth={1.8} />
              <Text style={styles.hintText}>
                Tasks from the old Google sync stay where they are. Link an account to import again.
              </Text>
            </View>
          ) : null}
          {chooser ? (
            <>
              <View style={styles.divider} />
              {chooser}
            </>
          ) : (
            <Pressable
              onPress={openChooser}
              accessibilityRole="button"
              accessibilityLabel="Continue with Google"
              style={({ pressed }) => [styles.softButton, styles.endButton, pressed && styles.pressed]}
            >
              <GoogleIconAsset width={16} height={16} />
              <Text style={[styles.softButtonText, styles.strong]}>Continue with Google</Text>
            </Pressable>
          )}
        </View>
        {review}
        {importSheet}
      </>
    );
  }

  const calendarHelp = !accounts.some((account) => account.capabilities.includes("calendar") && account.status === "active")
    ? "Reconnect your account to import events"
    : calendars === 0
      ? "Choose calendars under your account below"
      : (lastRunLabel("Imported", lastImportAt) ?? "Events you pick become tasks");
  const gmailHelp = scanMessage ?? scanLabel(lastScanAt) ?? "Finds mail with a deadline or a request";

  return (
    <>
      {hasCalendar || mailAccounts > 0 ? (
        <View style={styles.card}>
          {hasCalendar ? (
            <View style={styles.block}>
              <View style={styles.row}>
                <View style={styles.iconWrap}>
                  <CalendarIcon color={colors.textSecondary} size={18} strokeWidth={1.8} />
                </View>
                <View style={styles.copy}>
                  <Text style={styles.label}>Calendar</Text>
                  <Text style={styles.help}>{calendarHelp}</Text>
                </View>
              </View>
              {calendars > 0 ? (
                <View style={styles.actionRow}>
                  <Pressable
                    onPress={() => openImport("today")}
                    accessibilityRole="button"
                    accessibilityLabel="Import today's events"
                    style={({ pressed }) => [styles.solidButton, pressed && styles.pressed]}
                  >
                    <Text style={styles.solidButtonText}>Today</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => openImport("week")}
                    accessibilityRole="button"
                    accessibilityLabel="Import the next 7 days of events"
                    style={({ pressed }) => [styles.softButton, pressed && styles.pressed]}
                  >
                    <Text style={styles.softButtonText}>Next 7 days</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          ) : null}

          {hasCalendar && mailAccounts > 0 ? <View style={styles.divider} /> : null}

          {mailAccounts > 0 ? (
            <View style={styles.block}>
              <View style={styles.row}>
                <View style={styles.iconWrap}>
                  <MailIcon color={colors.textSecondary} size={18} strokeWidth={1.8} />
                </View>
                <View style={styles.copy}>
                  <Text style={styles.label}>Gmail</Text>
                  <Text style={styles.help} accessibilityLiveRegion="polite">
                    {gmailHelp}
                  </Text>
                </View>
              </View>
              <View style={styles.actionRow}>
                <Pressable
                  onPress={() => void startScan()}
                  disabled={scanning}
                  accessibilityRole="button"
                  accessibilityLabel="Scan the last 7 days of mail for tasks"
                  style={({ pressed }) => [styles.softButton, pressed && styles.pressed, scanning && styles.disabled]}
                >
                  {scanning ? (
                    <ActivityIndicator color={colors.textPrimary} size="small" style={styles.buttonSpinner} />
                  ) : (
                    <MailIcon color={colors.textPrimary} size={15} strokeWidth={1.8} />
                  )}
                  <Text style={styles.softButtonText}>{scanning ? "Scanning…" : "Scan last 7 days"}</Text>
                </Pressable>
              </View>
            </View>
          ) : null}
        </View>
      ) : null}

      {review}

      <View style={styles.card}>
        {accounts.map((account, index) => (
          <View key={account._id} style={styles.block}>
            {index > 0 ? <View style={styles.divider} /> : null}
            <AccountRow
              account={account}
              expanded={expandedId === account._id}
              onToggleExpanded={() =>
                setExpandedId((current) => (current === account._id ? null : account._id))
              }
              onReconnect={(capabilities) => void startLink(capabilities, account._id)}
              linkBusy={opening}
              showToast={showToast}
            />
          </View>
        ))}
        <View style={styles.divider} />
        {chooser ?? (
          <Pressable
            onPress={openChooser}
            accessibilityRole="button"
            accessibilityLabel="Link another Google account"
            style={({ pressed }) => [styles.softButton, styles.endButton, pressed && styles.pressed]}
          >
            <PlusIcon color={colors.textPrimary} size={15} />
            <Text style={styles.softButtonText}>Link another account</Text>
          </Pressable>
        )}
      </View>

      {importSheet}
    </>
  );
}

function LinkChooser({
  chosen,
  opening,
  onToggle,
  onCancel,
  onContinue,
}: {
  chosen: GoogleCapability[];
  opening: boolean;
  onToggle: (capability: GoogleCapability) => void;
  onCancel: () => void;
  onContinue: () => void;
}) {
  const blocked = opening || chosen.length === 0;
  return (
    <View style={styles.block}>
      <Text style={styles.label}>What should Pravah read?</Text>
      {CAPABILITIES.map((capability) => {
        const checked = chosen.includes(capability);
        return (
          <Pressable
            key={capability}
            onPress={() => onToggle(capability)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked }}
            accessibilityLabel={capabilityLabel(capability)}
            style={({ pressed }) => [styles.checkRow, pressed && styles.pressed]}
          >
            <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
              {checked ? <CheckIcon color={colors.textInverse} size={14} /> : null}
            </View>
            <View style={styles.copy}>
              <Text style={styles.checkLabel}>{capabilityLabel(capability)}</Text>
              <Text style={styles.help}>
                {capability === "calendar"
                  ? "Events you choose to import, today or the next 7 days"
                  : "Mail with deadlines or requests, for you to review"}
              </Text>
            </View>
          </Pressable>
        );
      })}
      <Text style={styles.help}>
        Google will say Pravah isn't verified. That's expected for this app; choose Continue.
      </Text>
      <View style={styles.actionRow}>
        <Pressable
          onPress={onCancel}
          accessibilityRole="button"
          style={({ pressed }) => [styles.softButton, pressed && styles.pressed]}
        >
          <Text style={styles.softButtonText}>Cancel</Text>
        </Pressable>
        <Pressable
          onPress={onContinue}
          disabled={blocked}
          accessibilityRole="button"
          accessibilityLabel="Continue with Google"
          style={({ pressed }) => [styles.softButton, blocked && styles.disabled, pressed && styles.pressed]}
        >
          {opening ? (
            <ActivityIndicator color={colors.textPrimary} size="small" style={styles.buttonSpinner} />
          ) : (
            <GoogleIconAsset width={16} height={16} />
          )}
          <Text style={[styles.softButtonText, styles.strong]}>Continue with Google</Text>
        </Pressable>
      </View>
    </View>
  );
}

function AccountRow({
  account,
  expanded,
  onToggleExpanded,
  onReconnect,
  linkBusy,
  showToast,
}: {
  account: Account;
  expanded: boolean;
  onToggleExpanded: () => void;
  onReconnect: (capabilities: GoogleCapability[]) => void;
  linkBusy: boolean;
  showToast: ShowToast;
}) {
  const needsReconnect = account.status === "needs_reconnect";
  const missing = missingCapabilities(account.capabilities);

  return (
    <View style={styles.block}>
      <Pressable
        onPress={onToggleExpanded}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${account.email}, ${expanded ? "hide" : "show"} options`}
        style={({ pressed }) => [styles.row, styles.rowCentered, pressed && styles.pressed]}
      >
        <View style={styles.iconWrap}>
          <GoogleIconAsset width={18} height={18} />
        </View>
        <View style={styles.copy}>
          <Text style={styles.label} numberOfLines={1}>
            {account.email}
          </Text>
          <Text style={[styles.help, needsReconnect && styles.warningText]} numberOfLines={1}>
            {needsReconnect ? "Google access expired" : accessLabel(account.capabilities)}
          </Text>
        </View>
        {expanded ? (
          <ChevronDownIcon color={colors.textMuted} size={18} />
        ) : (
          <ChevronRightIcon color={colors.textMuted} size={18} />
        )}
      </Pressable>

      {needsReconnect ? (
        <Pressable
          onPress={() => onReconnect(account.capabilities)}
          disabled={linkBusy}
          accessibilityRole="button"
          accessibilityLabel={`Reconnect ${account.email}`}
          style={({ pressed }) => [styles.softButton, styles.endButton, pressed && styles.pressed]}
        >
          <GoogleIconAsset width={16} height={16} />
          <Text style={[styles.softButtonText, styles.strong]}>Reconnect</Text>
        </Pressable>
      ) : null}

      {expanded ? (
        <AccountDetail
          account={account}
          missing={missing}
          onAddAccess={(capability) => onReconnect([...account.capabilities, capability])}
          linkBusy={linkBusy}
          showToast={showToast}
        />
      ) : null}
    </View>
  );
}

function AccountDetail({
  account,
  missing,
  onAddAccess,
  linkBusy,
  showToast,
}: {
  account: Account;
  missing: GoogleCapability[];
  onAddAccess: (capability: GoogleCapability) => void;
  linkBusy: boolean;
  showToast: ShowToast;
}) {
  const confirm = useConfirm();
  const unlink = useAction(api.googleAccounts.unlink);
  const [unlinking, setUnlinking] = useState(false);
  const canReadCalendar = account.capabilities.includes("calendar") && account.status === "active";

  const handleUnlink = async () => {
    const ok = await confirm({
      title: `Unlink ${account.email}?`,
      message: "Tasks already imported from it stay in Pravah.",
      confirmLabel: "Unlink",
      destructive: true,
    });
    if (!ok) return;
    setUnlinking(true);
    try {
      await unlink({ accountId: account._id });
      haptic.success();
      showToast({ kind: "info", message: `Unlinked ${account.email}.` });
    } catch (error) {
      mobileLogger.warn("google_unlink_failed", { errorType: classifyError(error) });
      showToast({ kind: "error", message: "Could not unlink. Try again." });
      haptic.error();
      setUnlinking(false);
    }
  };

  return (
    <View style={styles.detail}>
      {canReadCalendar ? (
        <CalendarChecklist accountId={account._id} selectedIds={account.calendarIds} showToast={showToast} />
      ) : null}
      <View style={styles.actionRow}>
        {missing.map((capability) => (
          <Pressable
            key={capability}
            onPress={() => onAddAccess(capability)}
            disabled={linkBusy}
            accessibilityRole="button"
            style={({ pressed }) => [styles.softButton, pressed && styles.pressed, linkBusy && styles.disabled]}
          >
            <CapabilityIcon capability={capability} color={colors.textPrimary} size={15} />
            <Text style={styles.softButtonText}>Add {capabilityLabel(capability)}</Text>
          </Pressable>
        ))}
        <Pressable
          onPress={() => void handleUnlink()}
          disabled={unlinking}
          accessibilityRole="button"
          accessibilityLabel={`Unlink ${account.email}`}
          style={({ pressed }) => [styles.softButton, pressed && styles.pressed, unlinking && styles.disabled]}
        >
          {unlinking ? (
            <ActivityIndicator color={colors.error} size="small" style={styles.buttonSpinner} />
          ) : (
            <UnlinkIcon color={colors.error} size={15} />
          )}
          <Text style={[styles.softButtonText, styles.dangerText]}>Unlink</Text>
        </Pressable>
      </View>
    </View>
  );
}

function CalendarChecklist({
  accountId,
  selectedIds,
  showToast,
}: {
  accountId: Id<"googleAccounts">;
  selectedIds: string[];
  showToast: ShowToast;
}) {
  const listCalendars = useAction(api.googleAccounts.listCalendars);
  const setCalendars = useMutation(api.googleAccounts.setCalendars);
  const [calendars, setCalendarOptions] = useState<CalendarOption[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // Optimistic selection; the server copy wins once it changes.
  const [pending, setPending] = useState<string[] | null>(null);
  const saveSeq = useRef(0);

  useEffect(() => {
    let cancelled = false;
    listCalendars({ accountId })
      .then((result) => {
        if (!cancelled) setCalendarOptions(result);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        mobileLogger.warn("google_calendars_load_failed", { errorType: classifyError(error) });
        setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, listCalendars]);

  const selection = pending ?? selectedIds;

  const handleToggle = async (calendar: CalendarOption) => {
    const next = toggleCalendar(selection, calendar);
    const seq = ++saveSeq.current;
    setPending(next);
    haptic.selection();
    try {
      await setCalendars({ accountId, calendarIds: next });
    } catch (error) {
      mobileLogger.warn("google_calendars_save_failed", { errorType: classifyError(error) });
      showToast({ kind: "error", message: serverErrorMessage(error, "Could not save calendars.") });
    } finally {
      if (seq === saveSeq.current) setPending(null);
    }
  };

  if (loadFailed) {
    return <Text style={styles.help}>Could not load this account's calendars.</Text>;
  }
  if (calendars === null) {
    return (
      <View style={styles.loadingRow}>
        <ActivityIndicator color={colors.textMuted} size="small" />
        <Text style={styles.help}>Loading calendars…</Text>
      </View>
    );
  }

  return (
    <View style={styles.calendarList}>
      <Text style={styles.detailTitle}>Calendars to import</Text>
      {calendars.map((calendar) => {
        const checked = isCalendarSelected(selection, calendar);
        return (
          <Pressable
            key={calendar.id}
            onPress={() => void handleToggle(calendar)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked }}
            accessibilityLabel={`${calendar.summary}${calendar.primary ? ", primary" : ""}`}
            style={({ pressed }) => [styles.checkRow, pressed && styles.pressed]}
          >
            <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
              {checked ? <CheckIcon color={colors.textInverse} size={14} /> : null}
            </View>
            <View style={styles.copy}>
              <Text style={styles.checkLabel} numberOfLines={1}>
                {calendar.summary}
              </Text>
              {calendar.primary ? <Text style={styles.help}>Primary</Text> : null}
            </View>
          </Pressable>
        );
      })}
      {selection.length === 0 ? (
        <Text style={styles.help}>No calendars selected. Calendar import skips this account.</Text>
      ) : null}
    </View>
  );
}

// Mirrors SettingsSheet's sectionCard, settingRow, syncIconWrap, softButton
// and sectionDivider so Sync reads like the other settings pages.
const styles = createThemedStyles({
  card: {
    backgroundColor: colors.bgCard,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  block: {
    gap: spacing.sm,
  },
  divider: {
    height: 1,
    backgroundColor: colors.bgInput,
    marginHorizontal: -spacing.lg,
    marginVertical: spacing.xs,
  },
  loading: {
    marginVertical: spacing.sm,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.md,
  },
  rowCentered: {
    alignItems: "center",
  },
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.bgSurface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
  },
  copy: {
    flex: 1,
    gap: 4,
  },
  label: {
    ...typography.bodyMd,
    color: colors.textPrimary,
    fontFamily: "Geist_600SemiBold",
  },
  help: {
    ...typography.bodyMd,
    color: colors.textMuted,
    lineHeight: 18,
  },
  warningText: {
    color: colors.warning,
  },
  hintRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
  },
  hintText: {
    ...typography.bodyMd,
    color: colors.textMuted,
    flex: 1,
    lineHeight: 18,
    marginTop: -2,
  },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: spacing.sm,
  },
  softButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.bgSurface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  endButton: {
    alignSelf: "flex-end",
  },
  softButtonText: {
    ...typography.bodyMd,
    color: colors.textPrimary,
  },
  strong: {
    fontFamily: "Geist_600SemiBold",
  },
  dangerText: {
    color: colors.error,
  },
  solidButton: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.textPrimary,
    backgroundColor: colors.textPrimary,
  },
  solidButtonText: {
    ...typography.bodyMd,
    fontFamily: "Geist_600SemiBold",
    color: colors.textInverse,
  },
  buttonSpinner: {
    height: 16,
    width: 16,
    transform: [{ scale: 0.75 }],
  },
  detail: {
    marginLeft: 36 + spacing.md,
    gap: spacing.sm,
  },
  detailTitle: {
    ...typography.bodyMd,
    color: colors.textSecondary,
    fontFamily: "Geist_500Medium",
  },
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.xs,
  },
  calendarList: {
    gap: 2,
  },
  checkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    minHeight: 44,
    paddingVertical: spacing.xs,
  },
  checkLabel: {
    ...typography.bodyMd,
    color: colors.textPrimary,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderControl,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.bgSurface,
  },
  checkboxChecked: {
    backgroundColor: colors.textPrimary,
    borderColor: colors.textPrimary,
  },
  disabled: {
    opacity: 0.5,
  },
  pressed: {
    opacity: 0.6,
  },
});
