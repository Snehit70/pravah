import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle } from "react-native";
import { BlurTargetView, BlurView } from "expo-blur";
import { useStoreAction, useStoreAuth, useStoreMutation, useStoreQuery } from "../store";
import { linkDeviceGoogleAccountRef, ONE_GOOGLE_ACCOUNT } from "../store/local/localGoogleOverrides";
import { useCloudFeatures } from "../lib/workspaceMode";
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
import { CalendarImportSheet, type CalendarImportRequest } from "./CalendarImportSheet";
import type { SettingsSyncPage } from "../lib/settingsNavigation";
import CalendarAsset from "../assets/icons/sync-calendar.svg";
import GmailAsset from "../assets/icons/sync-gmail.svg";
import GoogleAsset from "../assets/icons/sync-google.svg";
import {
  CalendarIcon,
  CheckIcon,
  ClockIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GoogleGlyphIcon,
  MailIcon,
  PlusIcon,
} from "./UiIcons";

type ShowToast = (next: { kind: "error" | "info"; message: string }) => void;

// Each Sync page is its own Settings route, so this component remounts on
// every navigation. Scan state lives outside it: a scan started on the Gmail
// page keeps reporting on the overview, and a second tap cannot start another.
type ScanState = { scanning: boolean; message: string | null };
let scanState: ScanState = { scanning: false, message: null };
const scanListeners = new Set<() => void>();
function setScanState(next: ScanState) {
  scanState = next;
  scanListeners.forEach((listener) => listener());
}
function subscribeScan(listener: () => void) {
  scanListeners.add(listener);
  return () => {
    scanListeners.delete(listener);
  };
}
const getScanState = () => scanState;

type Props = {
  showToast: ShowToast;
  /** Which Sync page to show. "overview" lists the sources and links to the rest. */
  view: "overview" | SettingsSyncPage;
  onOpenView: (page: SettingsSyncPage) => void;
  /** Mail waiting for review; shown on the Gmail page only. */
  review?: ReactNode;
};

const RANGE_OPTIONS: { value: CalendarImportRequest["range"]; label: string; Icon: typeof ClockIcon }[] = [
  { value: "today", label: "Today", Icon: ClockIcon },
  { value: "week", label: "Next 7 days", Icon: CalendarIcon },
];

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
 * Settings → Sync. The overview lists Calendar, Gmail and Google accounts as
 * rows; each row opens its own sub-page (`view`). Each page is a separate
 * route, so state that must outlive navigation (the Gmail scan) is kept at
 * module level.
 * Linking runs through Google's consent page in the browser; the account list
 * is a reactive query, so it updates on its own when that flow finishes. A
 * local workspace signs in to Google on the phone instead and keeps one
 * account; more need sync.
 */
export function GoogleAccountsSection({ showToast, review, view, onOpenView }: Props) {
  // Skip while signed out so a session ending under an open Settings sheet
  // does not throw from the query.
  const { isAuthenticated } = useStoreAuth();
  const data = useStoreQuery(api.googleAccounts.list, isAuthenticated ? {} : "skip");
  // Same arguments as GmailReviewSection, so both share one subscription.
  const pendingReview = useStoreQuery(
    api.sync.listReviewQueue,
    isAuthenticated ? { status: "pending", provider: "gmail", limit: 25 } : "skip"
  );
  const cloud = useCloudFeatures();
  const createLinkUrl = useStoreAction(api.googleAccounts.createLinkUrl);
  const linkOnDevice = useStoreMutation(linkDeviceGoogleAccountRef);
  const [chooserOpen, setChooserOpen] = useState(false);
  const [chosen, setChosen] = useState<GoogleCapability[]>(["calendar", "gmail"]);
  const [opening, setOpening] = useState(false);
  const [expandedId, setExpandedId] = useState<Id<"googleAccounts"> | null>(null);
  const [importRequest, setImportRequest] = useState<CalendarImportRequest | null>(null);
  const importSeq = useRef(0);
  const scanMail = useStoreAction(api.gmailScan.scan);
  const { scanning, message: scanMessage } = useSyncExternalStore(subscribeScan, getScanState);
  const [range, setRange] = useState<CalendarImportRequest["range"]>("today");

  const accounts = data?.accounts ?? [];

  const linkLocally = useCallback(
    async (capabilities: GoogleCapability[], accountId?: Id<"googleAccounts">) => {
      const linked = accountId ? accounts.find((account) => account._id === accountId) : undefined;
      // Keep what the account already reads: the phone's grant covers both.
      const wanted = [...new Set([...(linked?.capabilities ?? []), ...capabilities])];
      const { connectGoogleOnDevice } = await import("../store/local/deviceGoogle");
      const signedIn = await connectGoogleOnDevice({ capabilities: wanted, reuseEmail: linked?.email });
      if (!signedIn) return;
      try {
        await linkOnDevice(signedIn);
      } catch (error) {
        if (error instanceof Error && error.message.includes(ONE_GOOGLE_ACCOUNT)) {
          showToast({
            kind: "error",
            message: linked ? `Choose ${linked.email}, the linked account.` : "This device keeps one Google account.",
          });
          haptic.error();
          return;
        }
        throw error;
      }
      setChooserOpen(false);
      haptic.success();
    },
    [accounts, linkOnDevice, showToast]
  );

  const startLink = useCallback(
    async (capabilities: GoogleCapability[], accountId?: Id<"googleAccounts">) => {
      if (opening || capabilities.length === 0) return;
      setOpening(true);
      try {
        if (!cloud) {
          await linkLocally(capabilities, accountId);
          return;
        }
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
    [cloud, createLinkUrl, linkLocally, opening, showToast]
  );

  const calendars = calendarCount(accounts);
  const hasCalendar = accounts.some((account) => account.capabilities.includes("calendar"));
  const mailAccounts = gmailAccountCount(accounts);
  const lastImportAt = latest(accounts, (account) => account.lastCalendarImportAt);
  const lastScanAt = latest(accounts, (account) => account.lastGmailScanAt);
  // Mail already waiting for review stays reachable after its account loses
  // Gmail access or is unlinked; only scanning needs a Gmail account.
  const reviewCount = pendingReview?.length ?? 0;
  const showGmail = mailAccounts > 0 || reviewCount > 0;
  const reviewHelp = reviewCount === 1 ? "1 email to review" : `${reviewCount} emails to review`;

  // Settings is a full-screen modal, so the result shows in the Gmail row
  // instead of in an app toast hidden behind it.
  const startScan = async () => {
    if (getScanState().scanning) return;
    setScanState({ scanning: true, message: null });
    haptic.selection();
    let message: string;
    try {
      const result = await scanMail(scanArgs());
      message = describeScanResult(result);
      if (result.added > 0) haptic.success();
    } catch (error) {
      mobileLogger.warn("gmail_scan_failed", { errorType: classifyError(error) });
      message = serverErrorMessage(error, "Could not scan mail. Try again.");
      haptic.error();
    }
    setScanState({ scanning: false, message });
  };

  const openImport = (requested: CalendarImportRequest["range"]) => {
    importSeq.current += 1;
    haptic.selection();
    setImportRequest({ id: importSeq.current, range: requested });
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
      onDevice={!cloud}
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

  if (accounts.length === 0 && view !== "gmail") {
    return (
      <>
        <View style={styles.card}>
          {view === "overview" && reviewCount > 0 ? (
            <>
              <View style={styles.block}>
                <SyncNavRow
                  icon={<GmailAsset color={colors.textPrimary} width={18} height={18} />}
                  label="Gmail"
                  help={reviewHelp}
                  onPress={() => onOpenView("gmail")}
                />
              </View>
              <View style={styles.divider} />
            </>
          ) : null}
          <View style={styles.row}>
            <View style={styles.iconWrap}>
              <GoogleAsset color={colors.textPrimary} width={18} height={18} />
            </View>
            <View style={styles.copy}>
              <Text style={styles.label}>Import from Google</Text>
              <Text style={styles.help}>
                Bring in calendar events and mail that needs action. Pravah only reads; nothing is
                written back.
              </Text>
            </View>
          </View>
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
              <GoogleGlyphIcon color={colors.textPrimary} size={16} strokeWidth={1.8} />
              <Text style={[styles.softButtonText, styles.strong]}>Continue with Google</Text>
            </Pressable>
          )}
        </View>
        {importSheet}
      </>
    );
  }

  const calendarHelp = !accounts.some((account) => account.capabilities.includes("calendar") && account.status === "active")
    ? "Reconnect your account to import events"
    : calendars === 0
      ? "Choose calendars on the Accounts page"
      : (lastRunLabel("Imported", lastImportAt) ?? "Events you pick become tasks");
  const gmailHelp =
    mailAccounts === 0
      ? reviewHelp
      : (scanMessage ?? scanLabel(lastScanAt) ?? "Finds mail with a deadline or a request");
  const accountsHelp = accounts.length === 1 ? "1 linked" : `${accounts.length} linked`;

  if (view === "overview") {
    return (
      <>
        <View style={styles.card}>
          {hasCalendar ? (
            <View style={styles.block}>
              <SyncNavRow
                icon={<CalendarAsset color={colors.textPrimary} width={18} height={18} />}
                label="Calendar"
                help={calendarHelp}
                onPress={() => onOpenView("calendar")}
              />
            </View>
          ) : null}
          {hasCalendar && showGmail ? <View style={styles.divider} /> : null}
          {showGmail ? (
            <View style={styles.block}>
              <SyncNavRow
                icon={<GmailAsset color={colors.textPrimary} width={18} height={18} />}
                label="Gmail"
                help={gmailHelp}
                onPress={() => onOpenView("gmail")}
              />
            </View>
          ) : null}
          {hasCalendar || showGmail ? <View style={styles.divider} /> : null}
          <View style={styles.block}>
            <SyncNavRow
              icon={<GoogleAsset color={colors.textPrimary} width={18} height={18} />}
              label="Google accounts"
              help={accountsHelp}
              onPress={() => onOpenView("accounts")}
            />
          </View>
        </View>
        {importSheet}
      </>
    );
  }

  if (view === "calendar") {
    return (
      <>
        <View style={styles.card}>
          <View style={styles.row}>
            <View style={styles.iconWrap}>
              <CalendarAsset color={colors.textPrimary} width={18} height={18} />
            </View>
            <View style={styles.copy}>
              <Text style={styles.label}>Calendar</Text>
              <Text style={styles.help}>{calendarHelp}</Text>
            </View>
          </View>
          {calendars > 0 ? (
            <>
              <View style={styles.segmented} accessibilityRole="radiogroup">
                {RANGE_OPTIONS.map((option) => {
                  const selected = range === option.value;
                  const { Icon } = option;
                  return (
                    <Pressable
                      key={option.value}
                      onPress={() => {
                        haptic.selection();
                        setRange(option.value);
                      }}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      accessibilityLabel={option.label}
                      style={({ pressed }) => [
                        styles.segment,
                        selected && styles.segmentSelected,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Icon size={15} strokeWidth={1.8} color={selected ? colors.textInverse : colors.textPrimary} />
                      <Text style={[styles.segmentText, selected && styles.segmentTextSelected]}>
                        {option.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Pressable
                onPress={() => openImport(range)}
                accessibilityRole="button"
                accessibilityLabel={range === "today" ? "Preview today's events" : "Preview the next 7 days of events"}
                style={({ pressed }) => [styles.accentButton, styles.fullButton, pressed && styles.pressed]}
              >
                <Text style={styles.accentButtonText}>
                  {range === "today" ? "Preview today's events" : "Preview next 7 days"}
                </Text>
              </Pressable>
            </>
          ) : (
            <Pressable
              onPress={() => onOpenView("accounts")}
              accessibilityRole="button"
              accessibilityLabel="Open Google accounts"
              style={({ pressed }) => [styles.softButton, styles.endButton, pressed && styles.pressed]}
            >
              <Text style={[styles.softButtonText, styles.strong]}>Open Google accounts</Text>
            </Pressable>
          )}
        </View>
        {importSheet}
      </>
    );
  }

  if (view === "gmail") {
    return (
      <>
        <View style={styles.card}>
          <View style={styles.row}>
            <View style={styles.iconWrap}>
              <GmailAsset color={colors.textPrimary} width={18} height={18} />
            </View>
            <View style={styles.copy}>
              <Text style={styles.label}>Gmail</Text>
              <Text style={styles.help} accessibilityLiveRegion="polite">
                {mailAccounts > 0 ? gmailHelp : "Link an account with Gmail access to scan mail"}
              </Text>
            </View>
          </View>
          {mailAccounts > 0 ? (
            <Pressable
              onPress={() => void startScan()}
              disabled={scanning}
              accessibilityRole="button"
              accessibilityLabel="Scan the last 7 days of mail for tasks"
              style={({ pressed }) => [
                styles.accentButton,
                styles.fullButton,
                pressed && styles.pressed,
                scanning && styles.disabled,
              ]}
            >
              {scanning ? (
                <ActivityIndicator color={colors.textInverse} size="small" style={styles.buttonSpinner} />
              ) : (
                <MailIcon color={colors.textInverse} size={15} strokeWidth={1.8} />
              )}
              <Text style={styles.accentButtonText}>{scanning ? "Scanning…" : "Scan last 7 days"}</Text>
            </Pressable>
          ) : (
            <Pressable
              onPress={() => onOpenView("accounts")}
              accessibilityRole="button"
              accessibilityLabel="Open Google accounts"
              style={({ pressed }) => [styles.softButton, styles.endButton, pressed && styles.pressed]}
            >
              <Text style={[styles.softButtonText, styles.strong]}>Open Google accounts</Text>
            </Pressable>
          )}
        </View>
        {review}
        {importSheet}
      </>
    );
  }

  return (
    <>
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
        {!cloud ? (
          <Text style={styles.help}>More Google accounts: sync to unlock.</Text>
        ) : (
          (chooser ?? (
            <Pressable
              onPress={openChooser}
              accessibilityRole="button"
              accessibilityLabel="Link another Google account"
              style={({ pressed }) => [styles.accentButton, styles.fullButton, pressed && styles.pressed]}
            >
              <PlusIcon color={colors.textInverse} size={15} />
              <Text style={styles.accentButtonText}>Link another account</Text>
            </Pressable>
          ))
        )}
      </View>
      {importSheet}
    </>
  );
}

function SyncNavRow({
  icon,
  label,
  help,
  onPress,
}: {
  icon: ReactNode;
  label: string;
  help: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.row, styles.rowCentered, pressed && styles.pressed]}
    >
      <View style={styles.iconWrap}>{icon}</View>
      <View style={styles.copy}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.help} numberOfLines={1}>
          {help}
        </Text>
      </View>
      <ChevronRightIcon color={colors.textMuted} size={18} />
    </Pressable>
  );
}

function LinkChooser({
  chosen,
  opening,
  onDevice,
  onToggle,
  onCancel,
  onContinue,
}: {
  chosen: GoogleCapability[];
  opening: boolean;
  /** Local workspace: the phone signs in, and nothing goes to a server. */
  onDevice: boolean;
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
      {onDevice ? (
        <Text style={styles.help}>Your phone talks to Google directly. Nothing goes through a Pravah server.</Text>
      ) : null}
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
            <GoogleGlyphIcon color={colors.textPrimary} size={16} strokeWidth={1.8} />
          )}
          <Text style={[styles.softButtonText, styles.strong]}>Continue with Google</Text>
        </Pressable>
      </View>
    </View>
  );
}

const SCRAMBLE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** Same scramble T3 Code uses for hidden emails: a seeded hash replaces letters and digits, keeping @ . - _ so the shape stays. */
function scrambleEmail(value: string): string {
  let seed = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    seed ^= value.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  const next = () => {
    seed = Math.imul(seed ^ (seed >>> 13), 2246822507);
    seed = Math.imul(seed ^ (seed >>> 16), 3266489909);
    return SCRAMBLE_ALPHABET[Math.abs(seed) % SCRAMBLE_ALPHABET.length] ?? "x";
  };
  return Array.from(value, (char) => (char === "@" || char === "." || char === "-" || char === "_" ? char : next())).join("");
}

/** Email shown blurred until the user taps it. */
function PrivateEmail({ value, style }: { value: string; style: StyleProp<TextStyle> }) {
  const [revealed, setRevealed] = useState(false);
  const blurTarget = useRef<View>(null);

  const handlePress = () => {
    haptic.selection();
    setRevealed((current) => !current);
  };

  return (
    <Pressable
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel={revealed ? value : "Hidden email address, tap to show"}
    >
      <View style={styles.privateWrap}>
        <BlurTargetView ref={blurTarget}>
          {/* Background must live inside the target: Android only snapshots the target's children,
              and fills anything else with the window background, which is dark. */}
          <View style={styles.privateTarget}>
            <Text style={style} numberOfLines={1}>
              {revealed ? value : scrambleEmail(value)}
            </Text>
          </View>
        </BlurTargetView>
        {revealed ? null : (
          <BlurView
            blurTarget={blurTarget}
            blurMethod="dimezisBlurView"
            intensity={10}
            tint="default"
            pointerEvents="none"
            style={StyleSheet.absoluteFill}
          />
        )}
      </View>
    </Pressable>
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
      <View style={[styles.row, styles.rowCentered]}>
        <Pressable
          onPress={onToggleExpanded}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={`${account.email}, ${expanded ? "hide" : "show"} options`}
          style={({ pressed }) => [styles.accountTap, pressed && styles.pressed]}
        >
          <View style={styles.iconWrap}>
            <GoogleAsset color={colors.textPrimary} width={18} height={18} />
          </View>
          <View style={styles.copy}>
            <PrivateEmail value={account.email} style={styles.label} />
            <Text style={[styles.help, needsReconnect && styles.warningText]} numberOfLines={1}>
              {needsReconnect ? "Google access expired" : accessLabel(account.capabilities)}
            </Text>
          </View>
        </Pressable>
        <UnlinkAction account={account} showToast={showToast} />
        <Pressable
          onPress={onToggleExpanded}
          accessibilityRole="button"
          accessible={false}
          hitSlop={12}
          style={({ pressed }) => [styles.chevronTap, pressed && styles.pressed]}
        >
          {expanded ? (
            <ChevronDownIcon color={colors.textMuted} size={18} />
          ) : (
            <ChevronRightIcon color={colors.textMuted} size={18} />
          )}
        </Pressable>
      </View>

      {needsReconnect ? (
        <Pressable
          onPress={() => onReconnect(account.capabilities)}
          disabled={linkBusy}
          accessibilityRole="button"
          accessibilityLabel={`Reconnect ${account.email}`}
          style={({ pressed }) => [styles.softButton, styles.endButton, pressed && styles.pressed]}
        >
          <GoogleGlyphIcon color={colors.textPrimary} size={16} strokeWidth={1.8} />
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

function UnlinkAction({ account, showToast }: { account: Account; showToast: ShowToast }) {
  const confirm = useConfirm();
  const unlink = useStoreAction(api.googleAccounts.unlink);
  const [unlinking, setUnlinking] = useState(false);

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
    <Pressable
      onPress={() => void handleUnlink()}
      disabled={unlinking}
      accessibilityRole="button"
      accessibilityLabel={`Unlink ${account.email}`}
      hitSlop={8}
      style={({ pressed }) => [styles.unlinkButton, pressed && styles.pressed, unlinking && styles.disabled]}
    >
      {unlinking ? (
        <ActivityIndicator color={colors.accent} size="small" />
      ) : (
        <Text style={styles.unlinkText}>Unlink</Text>
      )}
    </Pressable>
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
  const canReadCalendar = account.capabilities.includes("calendar") && account.status === "active";

  return (
    <View style={styles.detail}>
      {canReadCalendar ? (
        <CalendarChecklist accountId={account._id} selectedIds={account.calendarIds} showToast={showToast} />
      ) : null}
      {missing.length > 0 ? (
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
        </View>
      ) : null}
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
  const listCalendars = useStoreAction(api.googleAccounts.listCalendars);
  const setCalendars = useStoreMutation(api.googleAccounts.setCalendars);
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
        // Google names the primary calendar after the account email; show it as "Primary" instead.
        const label = calendar.primary ? "Primary" : calendar.summary;
        const isEmail = label.includes("@");
        return (
          <Pressable
            key={calendar.id}
            onPress={() => void handleToggle(calendar)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked }}
            accessibilityLabel={label}
            style={({ pressed }) => [styles.checkRow, pressed && styles.pressed]}
          >
            <View style={[styles.checkbox, checked && styles.checkboxAccent]}>
              {checked ? <CheckIcon color={colors.textInverse} size={14} /> : null}
            </View>
            <View style={styles.copy}>
              {isEmail ? (
                <PrivateEmail value={label} style={styles.checkLabel} />
              ) : (
                <Text style={styles.checkLabel} numberOfLines={1}>
                  {label}
                </Text>
              )}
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
  accentButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.accent,
  },
  accentButtonText: {
    ...typography.bodyMd,
    fontFamily: "Geist_600SemiBold",
    color: colors.textInverse,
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
  fullButton: {
    alignSelf: "stretch",
    minHeight: 44,
  },
  segmented: {
    flexDirection: "row",
    gap: 4,
    padding: 3,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.bgSurface,
  },
  segment: {
    flex: 1,
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: radii.sm,
  },
  segmentSelected: {
    backgroundColor: colors.accent,
  },
  segmentText: {
    ...typography.bodyMd,
    color: colors.textPrimary,
  },
  segmentTextSelected: {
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
  privateWrap: {
    maxWidth: "100%",
    alignSelf: "flex-start",
    overflow: "hidden",
    borderRadius: radii.sm,
  },
  // Card-coloured backdrop captured with the text, so the blur averages to the card colour.
  privateTarget: {
    backgroundColor: colors.bgCard,
    paddingHorizontal: 4,
  },
  checkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    minHeight: 44,
    paddingVertical: spacing.xs,
  },
  checkboxAccent: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  accountTap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  chevronTap: {
    padding: spacing.xs,
  },
  unlinkButton: {
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.xs,
  },
  unlinkText: {
    ...typography.bodyMd,
    fontFamily: "Geist_600SemiBold",
    color: colors.accent,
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
