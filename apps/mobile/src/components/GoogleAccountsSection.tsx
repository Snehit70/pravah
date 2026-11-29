import { useCallback, useEffect, useRef, useState } from "react";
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
  describeAccountActivity,
  isCalendarSelected,
  missingCapabilities,
  serverErrorMessage,
  toggleCalendar,
  type GoogleCapability,
} from "../lib/googleLink";
import { calendarCount } from "../lib/calendarImport";
import { describeScanResult, gmailAccountCount, scanArgs, scanLabel } from "../lib/gmailReview";
import { CalendarImportSheet, type CalendarImportRequest } from "./CalendarImportSheet";
import {
  AlertCircleIcon,
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  InfoCircleIcon,
  MailIcon,
  PlusIcon,
} from "./UiIcons";

type ShowToast = (next: { kind: "error" | "info"; message: string }) => void;

type Props = {
  showToast: ShowToast;
};

type CalendarOption = { id: string; summary: string; primary: boolean; selected: boolean };

const CAPABILITIES: GoogleCapability[] = ["calendar", "gmail"];

function CapabilityIcon({ capability, color }: { capability: GoogleCapability; color: string }) {
  return capability === "calendar" ? (
    <CalendarIcon color={color} size={14} strokeWidth={1.8} />
  ) : (
    <MailIcon color={color} size={14} strokeWidth={1.8} />
  );
}

/**
 * Settings → Sync → Import from Google. Lists the Google accounts linked as
 * import sources (separate from the Pravah sign-in), links new ones through
 * Google's consent page in the browser, and manages each account's calendars,
 * reconnect, and unlink. The list is a reactive query, so it updates on its
 * own when the browser flow finishes.
 */
export function GoogleAccountsSection({ showToast }: Props) {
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
  const canImport = calendars > 0;

  const mailAccounts = gmailAccountCount(accounts);
  const lastScanAt = accounts.reduce<number | undefined>(
    (latest, account) =>
      account.lastGmailScanAt !== undefined && (latest === undefined || account.lastGmailScanAt > latest)
        ? account.lastGmailScanAt
        : latest,
    undefined
  );

  // Settings is a full-screen modal, so the result shows under the button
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

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.headerCopy}>
          <Text style={styles.title}>Import from Google</Text>
          <Text style={styles.help}>
            Link any Google account to import calendar events and mail as tasks. Pravah only
            reads; nothing is written back.
          </Text>
        </View>
      </View>

      {data === undefined ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator color={colors.textMuted} />
        </View>
      ) : null}

      {canImport ? (
        <View style={styles.importRow}>
          <Pressable
            onPress={() => openImport("today")}
            accessibilityRole="button"
            accessibilityLabel="Import today's events"
            style={({ pressed }) => [styles.importButton, pressed && styles.pressed]}
          >
            <CalendarIcon color={colors.textInverse} size={16} strokeWidth={1.8} />
            <Text style={styles.importButtonText}>Import today</Text>
          </Pressable>
          <Pressable
            onPress={() => openImport("week")}
            accessibilityRole="button"
            accessibilityLabel="Import the next 7 days of events"
            style={({ pressed }) => [styles.importButtonSecondary, pressed && styles.pressed]}
          >
            <Text style={styles.importButtonSecondaryText}>Next 7 days</Text>
          </Pressable>
        </View>
      ) : null}

      {mailAccounts > 0 ? (
        <View style={styles.scanBlock}>
          <Pressable
            onPress={() => void startScan()}
            disabled={scanning}
            accessibilityRole="button"
            accessibilityLabel="Scan the last 7 days of mail for tasks"
            style={({ pressed }) => [styles.scanButton, pressed && styles.pressed]}
          >
            {scanning ? (
              <ActivityIndicator color={colors.textPrimary} size="small" />
            ) : (
              <MailIcon color={colors.textPrimary} size={16} strokeWidth={1.8} />
            )}
            <Text style={styles.importButtonSecondaryText}>
              {scanning ? "Scanning mail…" : "Scan last 7 days of mail"}
            </Text>
          </Pressable>
          {scanMessage || scanLabel(lastScanAt) ? (
            <Text style={styles.scanMeta} accessibilityLiveRegion="polite">
              {scanMessage ?? scanLabel(lastScanAt)}
            </Text>
          ) : null}
        </View>
      ) : null}

      {data?.legacyIntegration && accounts.length === 0 ? (
        <View style={styles.hintRow}>
          <InfoCircleIcon color={colors.textMuted} size={14} strokeWidth={1.8} />
          <Text style={styles.hintText}>
            Tasks from the old Google sync stay where they are. Link an account to import again.
          </Text>
        </View>
      ) : null}

      {accounts.map((account) => (
        <AccountRow
          key={account._id}
          account={account}
          expanded={expandedId === account._id}
          onToggleExpanded={() =>
            setExpandedId((current) => (current === account._id ? null : account._id))
          }
          onReconnect={(capabilities) => void startLink(capabilities, account._id)}
          linkBusy={opening}
          showToast={showToast}
        />
      ))}

      {chooserOpen ? (
        <View style={styles.chooser}>
          <Text style={styles.chooserLabel}>What should Pravah read from this account?</Text>
          {CAPABILITIES.map((capability) => {
            const checked = chosen.includes(capability);
            return (
              <Pressable
                key={capability}
                onPress={() =>
                  setChosen((current) =>
                    checked ? current.filter((c) => c !== capability) : [...current, capability]
                  )
                }
                accessibilityRole="checkbox"
                accessibilityState={{ checked }}
                accessibilityLabel={capabilityLabel(capability)}
                style={({ pressed }) => [styles.checkRow, pressed && styles.pressed]}
              >
                <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
                  {checked ? <CheckIcon color={colors.textInverse} size={14} /> : null}
                </View>
                <View style={styles.checkCopy}>
                  <Text style={styles.label}>{capabilityLabel(capability)}</Text>
                  <Text style={styles.meta}>
                    {capability === "calendar"
                      ? "Events you choose to import, today or the next 7 days"
                      : "Mail with deadlines or requests, for you to review"}
                  </Text>
                </View>
              </Pressable>
            );
          })}
          <Text style={styles.meta}>
            Google will say Pravah isn't verified. That's expected for this app; choose Continue.
          </Text>
          <View style={styles.buttonRow}>
            <Pressable
              onPress={() => setChooserOpen(false)}
              accessibilityRole="button"
              style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
            >
              <Text style={styles.secondaryButtonText}>Cancel</Text>
            </Pressable>
            <Pressable
              onPress={() => void startLink(chosen)}
              disabled={opening || chosen.length === 0}
              accessibilityRole="button"
              accessibilityLabel="Continue to Google"
              style={({ pressed }) => [
                styles.primaryButton,
                (opening || chosen.length === 0) && styles.disabled,
                pressed && styles.pressed,
              ]}
            >
              {opening ? (
                <ActivityIndicator color={colors.textInverse} />
              ) : (
                <Text style={styles.primaryButtonText}>Continue to Google</Text>
              )}
            </Pressable>
          </View>
        </View>
      ) : (
        <Pressable
          onPress={() => {
            setChosen(["calendar", "gmail"]);
            setChooserOpen(true);
          }}
          accessibilityRole="button"
          accessibilityLabel="Link Google account"
          style={({ pressed }) => [styles.linkButton, pressed && styles.pressed]}
        >
          <PlusIcon color={colors.textPrimary} size={16} />
          <Text style={styles.linkButtonText}>
            {accounts.length === 0 ? "Link Google account" : "Link another account"}
          </Text>
        </Pressable>
      )}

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
    </View>
  );
}

type Account = FunctionReturnType<typeof api.googleAccounts.list>["accounts"][number];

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
    <View style={[styles.accountCard, needsReconnect && styles.accountCardWarning]}>
      <Pressable
        onPress={onToggleExpanded}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${account.email}, ${expanded ? "hide" : "show"} options`}
        style={({ pressed }) => [styles.accountRow, pressed && styles.pressed]}
      >
        <View style={styles.accountCopy}>
          <Text style={styles.label} numberOfLines={1}>
            {account.email}
          </Text>
          <View style={styles.chipRow}>
            {account.capabilities.map((capability) => (
              <View key={capability} style={styles.chip}>
                <CapabilityIcon capability={capability} color={colors.textSecondary} />
                <Text style={styles.chipText}>{capabilityLabel(capability)}</Text>
              </View>
            ))}
          </View>
          <Text style={styles.meta}>
            {needsReconnect ? "Google access expired" : describeAccountActivity(account)}
          </Text>
        </View>
        {expanded ? (
          <ChevronUpIcon color={colors.textMuted} size={18} />
        ) : (
          <ChevronDownIcon color={colors.textMuted} size={18} />
        )}
      </Pressable>

      {needsReconnect ? (
        <View style={styles.warningRow}>
          <AlertCircleIcon color={colors.warning} size={16} />
          <Text style={styles.warningText}>Reconnect to keep importing from this account.</Text>
          <Pressable
            onPress={() => onReconnect(account.capabilities)}
            disabled={linkBusy}
            accessibilityRole="button"
            accessibilityLabel={`Reconnect ${account.email}`}
            style={({ pressed }) => [styles.smallButton, pressed && styles.pressed]}
          >
            <Text style={styles.smallButtonText}>Reconnect</Text>
          </Pressable>
        </View>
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
        <CalendarChecklist
          accountId={account._id}
          selectedIds={account.calendarIds}
          showToast={showToast}
        />
      ) : null}
      {missing.map((capability) => (
        <Pressable
          key={capability}
          onPress={() => onAddAccess(capability)}
          disabled={linkBusy}
          accessibilityRole="button"
          style={({ pressed }) => [styles.detailAction, pressed && styles.pressed]}
        >
          <CapabilityIcon capability={capability} color={colors.textPrimary} />
          <Text style={styles.detailActionText}>Add {capabilityLabel(capability)} access</Text>
        </Pressable>
      ))}
      <Pressable
        onPress={() => void handleUnlink()}
        disabled={unlinking}
        accessibilityRole="button"
        accessibilityLabel={`Unlink ${account.email}`}
        style={({ pressed }) => [styles.detailAction, pressed && styles.pressed]}
      >
        {unlinking ? (
          <ActivityIndicator color={colors.error} />
        ) : (
          <Text style={[styles.detailActionText, { color: colors.error }]}>Unlink account</Text>
        )}
      </Pressable>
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
    return <Text style={styles.meta}>Could not load this account's calendars.</Text>;
  }
  if (calendars === null) {
    return (
      <View style={styles.loadingRow}>
        <ActivityIndicator color={colors.textMuted} />
        <Text style={styles.meta}>Loading calendars…</Text>
      </View>
    );
  }

  return (
    <View style={styles.calendarList}>
      <Text style={styles.sectionLabel}>Calendars to import from</Text>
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
            <View style={styles.checkCopy}>
              <Text style={styles.label} numberOfLines={1}>
                {calendar.summary}
              </Text>
              {calendar.primary ? <Text style={styles.meta}>Primary</Text> : null}
            </View>
          </Pressable>
        );
      })}
      {selection.length === 0 ? (
        <Text style={styles.meta}>No calendars selected. Calendar import skips this account.</Text>
      ) : null}
    </View>
  );
}

const styles = createThemedStyles({
  card: {
    backgroundColor: colors.bgCard,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    padding: spacing.lg,
    gap: spacing.md,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.md,
  },
  headerCopy: {
    flex: 1,
    gap: 4,
  },
  title: {
    ...typography.bodyLg,
    color: colors.textPrimary,
    fontFamily: "Geist_600SemiBold",
  },
  help: {
    ...typography.bodyMd,
    color: colors.textMuted,
    lineHeight: 18,
  },
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.xs,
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
  accountCard: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.bgSurface,
    overflow: "hidden",
  },
  accountCardWarning: {
    borderColor: colors.warning,
  },
  accountRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    padding: spacing.md,
    minHeight: 56,
  },
  accountCopy: {
    flex: 1,
    gap: 6,
  },
  label: {
    ...typography.bodyMd,
    color: colors.textPrimary,
    fontFamily: "Geist_600SemiBold",
  },
  meta: {
    ...typography.bodyMd,
    color: colors.textMuted,
    lineHeight: 18,
  },
  sectionLabel: {
    ...typography.micro,
    color: colors.textMuted,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: radii.md,
    backgroundColor: colors.bgCardGlass,
  },
  chipText: {
    ...typography.micro,
    color: colors.textSecondary,
  },
  warningRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
  },
  warningText: {
    ...typography.bodyMd,
    color: colors.warning,
    flex: 1,
    lineHeight: 18,
  },
  smallButton: {
    minHeight: 36,
    paddingHorizontal: spacing.md,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderControl,
    justifyContent: "center",
  },
  smallButtonText: {
    ...typography.bodyMd,
    fontFamily: "Geist_600SemiBold",
    color: colors.textPrimary,
  },
  detail: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
    padding: spacing.md,
    gap: spacing.sm,
  },
  detailAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    minHeight: 44,
  },
  detailActionText: {
    ...typography.bodyMd,
    fontFamily: "Geist_600SemiBold",
    color: colors.textPrimary,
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
  checkCopy: {
    flex: 1,
    gap: 2,
  },
  chooser: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.bgSurface,
  },
  chooserLabel: {
    ...typography.bodyMd,
    color: colors.textSecondary,
  },
  buttonRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  primaryButton: {
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.lg,
    backgroundColor: colors.textPrimary,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryButtonText: {
    ...typography.bodyMd,
    fontFamily: "Geist_600SemiBold",
    color: colors.textInverse,
  },
  secondaryButton: {
    minHeight: 44,
    paddingHorizontal: spacing.md,
    borderRadius: radii.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryButtonText: {
    ...typography.bodyMd,
    fontFamily: "Geist_600SemiBold",
    color: colors.textSecondary,
  },
  importRow: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  importButton: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    minHeight: 44,
    borderRadius: radii.lg,
    backgroundColor: colors.textPrimary,
  },
  importButtonText: {
    ...typography.bodyMd,
    fontFamily: "Geist_600SemiBold",
    color: colors.textInverse,
  },
  importButtonSecondary: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderControl,
  },
  scanBlock: {
    gap: spacing.xs,
  },
  scanButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    minHeight: 44,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderControl,
  },
  scanMeta: {
    ...typography.micro,
    color: colors.textMuted,
    textAlign: "center",
  },
  importButtonSecondaryText: {
    ...typography.bodyMd,
    fontFamily: "Geist_600SemiBold",
    color: colors.textPrimary,
  },
  linkButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    minHeight: 44,
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderControl,
  },
  linkButtonText: {
    ...typography.bodyMd,
    fontFamily: "Geist_600SemiBold",
    color: colors.textPrimary,
  },
  disabled: {
    opacity: 0.5,
  },
  pressed: {
    opacity: 0.6,
  },
});
