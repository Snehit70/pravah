import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { BlurView } from "expo-blur";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAction, useMutation } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { colors, radii, spacing, typography } from "../theme/tokens";
import { createThemedStyles, getThemeRuntimeSnapshot } from "../theme/themeRuntime";
import { haptic } from "../lib/haptic";
import { classifyError, createActionId, mobileLogger } from "../lib/logger";
import { serverErrorMessage } from "../lib/googleLink";
import {
  addButtonLabel,
  badgeLabel,
  buildConfirmArgs,
  chunk,
  CONFIRM_LIMITS,
  dayLabel,
  declinedKeys,
  describeImportResult,
  emptyMessage,
  importWindow,
  initialSelection,
  loadingMessage,
  mergeConfirmResults,
  multipleAccounts,
  previewRows,
  rowWhen,
  selectedCount,
  setDeclinedSelected,
  splitConfirmArgs,
  toggleKey,
  type ConfirmArgs,
  type ImportRange,
} from "../lib/calendarImport";
import { ScrollViewWithScrollbar } from "./ScrollViewWithScrollbar";
import { AlertCircleIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon, CloseIcon } from "./UiIcons";

type Preview = FunctionReturnType<typeof api.calendarImport.preview>;
type Row = Preview["days"][number]["rows"][number];
type ConfirmResult = FunctionReturnType<typeof api.calendarImport.confirm>;

export type CalendarImportRequest = { id: number; range: ImportRange };

type Props = {
  /** A new request object starts a fresh preview; null closes the sheet. */
  request: CalendarImportRequest | null;
  calendarCount: number;
  onClose: () => void;
  onReconnect: (accountId: Id<"googleAccounts">) => void;
};

type Phase =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; preview: Preview; today: string; idempotencyKey: string }
  | { kind: "done"; preview: Preview; result: ConfirmResult; undone?: { removed: number; kept: number } };

/**
 * The calendar import preview. Reads the chosen window from every linked
 * account, lets the user pick which events become tasks, and shows the result
 * with Undo in place: Settings is a full-screen modal, so app toasts would be
 * hidden behind it.
 */
export function CalendarImportSheet({ request, calendarCount, onClose, onReconnect }: Props) {
  const insets = useSafeAreaInsets();
  const fetchPreview = useAction(api.calendarImport.preview);
  const confirmImport = useMutation(api.calendarImport.confirm);
  const undoImport = useMutation(api.intake.undoImport);

  // Content outlives `request`, so the sheet doesn't go blank as it slides out.
  const [shown, setShown] = useState(request);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [openFooter, setOpenFooter] = useState<"changed" | "skipped" | null>(null);
  const [confirmProgress, setConfirmProgress] = useState<{
    batches: ConfirmArgs[];
    results: ConfirmResult[];
  } | null>(null);
  const [undoProgress, setUndoProgress] = useState<{
    remaining: Id<"tasks">[][];
    removed: number;
    kept: number;
  } | null>(null);

  if (request && request !== shown) {
    setShown(request);
    setPhase({ kind: "loading" });
    setSelected(new Set());
    setBusy(false);
    setActionError(null);
    setOpenFooter(null);
    setConfirmProgress(null);
    setUndoProgress(null);
  }

  useEffect(() => {
    if (!request) return;
    let cancelled = false;
    const window = importWindow(request.range);
    fetchPreview(window)
      .then((preview) => {
        if (cancelled) return;
        setSelected(initialSelection(preview));
        setPhase({ kind: "ready", preview, today: window.today, idempotencyKey: createActionId("cal-import") });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        mobileLogger.warn("calendar_import_preview_failed", { errorType: classifyError(error) });
        setPhase({ kind: "failed", message: serverErrorMessage(error, "Could not read your calendars. Try again.") });
      });
    return () => {
      cancelled = true;
    };
  }, [request, fetchPreview]);

  const close = () => {
    if (busy) return;
    onClose();
  };

  const handleConfirm = async () => {
    if (phase.kind !== "ready" || busy) return;
    setBusy(true);
    setActionError(null);
    // After a partial failure the remaining batches are resent unchanged, so
    // each batch keeps the payload its idempotency key was first used with.
    const progress = confirmProgress ?? {
      batches: splitConfirmArgs(buildConfirmArgs(phase.preview, selected, phase.idempotencyKey)),
      results: [],
    };
    const results = [...progress.results];
    try {
      for (const batch of progress.batches.slice(results.length)) {
        results.push(await confirmImport(batch as FunctionArgs<typeof api.calendarImport.confirm>));
      }
      setConfirmProgress(null);
      haptic.success();
      setPhase({ kind: "done", preview: phase.preview, result: mergeConfirmResults(results) });
    } catch (error) {
      mobileLogger.warn("calendar_import_confirm_failed", { errorType: classifyError(error) });
      const partial = results.length > 0;
      setConfirmProgress(partial ? { batches: progress.batches, results } : null);
      setActionError(
        partial
          ? "Some tasks were added. Try again to add the rest."
          : serverErrorMessage(error, "Could not add the tasks. Try again.")
      );
      haptic.error();
    } finally {
      setBusy(false);
    }
  };

  const handleUndo = async () => {
    if (phase.kind !== "done" || busy) return;
    setBusy(true);
    setActionError(null);
    // Counts carry over a failed attempt, so the final message covers every
    // batch, not only the ones in the last try.
    const progress = undoProgress ?? {
      remaining: chunk(phase.result.taskIds, CONFIRM_LIMITS.undo),
      removed: 0,
      kept: 0,
    };
    const remaining = [...progress.remaining];
    let { removed, kept } = progress;
    try {
      while (remaining.length > 0) {
        const part = await undoImport({ taskIds: remaining[0] });
        removed += part.removed;
        kept += part.kept;
        remaining.shift();
      }
      setUndoProgress(null);
      haptic.success();
      setPhase({ ...phase, undone: { removed, kept } });
    } catch (error) {
      mobileLogger.warn("calendar_import_undo_failed", { errorType: classifyError(error) });
      setUndoProgress({ remaining, removed, kept });
      setActionError(serverErrorMessage(error, "Could not undo. Try again."));
      haptic.error();
    } finally {
      setBusy(false);
    }
  };

  const title = shown?.range === "today" ? "Import today" : "Import next 7 days";

  return (
    <Modal
      visible={request !== null}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={close}
    >
      <View style={styles.overlay}>
        <BlurView
          intensity={38}
          tint={getThemeRuntimeSnapshot().appearance === "dark" ? "dark" : "light"}
          style={StyleSheet.absoluteFill}
        />
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel="Close import" />
        <View style={[styles.sheet, { marginBottom: insets.bottom + spacing.md }]} accessibilityViewIsModal>
          <View style={styles.header}>
            <Text style={styles.title} accessibilityRole="header">
              {title}
            </Text>
            <Pressable
              onPress={close}
              disabled={busy}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Close"
              style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
            >
              <CloseIcon color={colors.textSecondary} size={20} />
            </Pressable>
          </View>

          {phase.kind === "loading" ? (
            <View style={styles.centered}>
              <ActivityIndicator color={colors.textMuted} />
              <Text style={styles.meta}>{loadingMessage(calendarCount)}</Text>
            </View>
          ) : null}

          {phase.kind === "failed" ? (
            <View style={styles.centered}>
              <Text style={styles.body}>{phase.message}</Text>
              <Pressable
                onPress={close}
                accessibilityRole="button"
                style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              >
                <Text style={styles.secondaryButtonText}>Close</Text>
              </Pressable>
            </View>
          ) : null}

          {phase.kind === "ready" ? (
            <PreviewBody
              preview={phase.preview}
              today={phase.today}
              selected={selected}
              onSelect={(next) => {
                // Part of this selection is already imported; keep it fixed
                // until the rest goes through.
                if (confirmProgress) return;
                haptic.selection();
                setSelected(next);
              }}
              openFooter={openFooter}
              onToggleFooter={(footer) => setOpenFooter((current) => (current === footer ? null : footer))}
              onReconnect={onReconnect}
            />
          ) : null}

          {phase.kind === "done" ? (
            <View style={styles.resultBody}>
              <View style={styles.resultIcon}>
                <CheckIcon color={colors.textPrimary} size={20} />
              </View>
              <Text style={styles.body}>
                {phase.undone
                  ? undoneMessage(phase.undone)
                  : describeImportResult(phase.result)}
              </Text>
            </View>
          ) : null}

          {actionError ? <Text style={styles.errorText}>{actionError}</Text> : null}

          {phase.kind === "ready" ? (
            <ReadyFooter
              count={selectedCount(phase.preview, selected)}
              busy={busy}
              onCancel={close}
              onConfirm={() => void handleConfirm()}
            />
          ) : null}

          {phase.kind === "done" ? (
            <View style={styles.footer}>
              {!phase.undone && phase.result.taskIds.length > 0 ? (
                <Pressable
                  onPress={() => void handleUndo()}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel="Undo import"
                  style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
                >
                  {busy ? (
                    <ActivityIndicator color={colors.textSecondary} />
                  ) : (
                    <Text style={styles.secondaryButtonText}>Undo</Text>
                  )}
                </Pressable>
              ) : null}
              <Pressable
                onPress={close}
                disabled={busy}
                accessibilityRole="button"
                style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}
              >
                <Text style={styles.primaryButtonText}>Done</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

function undoneMessage(undone: { removed: number; kept: number }): string {
  const removed = undone.removed === 1 ? "Removed 1 task." : `Removed ${undone.removed} tasks.`;
  if (undone.kept === 0) return removed;
  return `${removed} Kept ${undone.kept} that now ${undone.kept === 1 ? "has" : "have"} images.`;
}

function ReadyFooter({
  count,
  busy,
  onCancel,
  onConfirm,
}: {
  count: number;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const disabled = busy || count === 0;
  return (
    <View style={styles.footer}>
      <Pressable
        onPress={onCancel}
        disabled={busy}
        accessibilityRole="button"
        style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
      >
        <Text style={styles.secondaryButtonText}>Cancel</Text>
      </Pressable>
      <Pressable
        onPress={onConfirm}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        style={({ pressed }) => [styles.primaryButton, disabled && styles.disabled, pressed && styles.pressed]}
      >
        {busy ? (
          <ActivityIndicator color={colors.textInverse} />
        ) : (
          <Text style={styles.primaryButtonText}>{addButtonLabel(count)}</Text>
        )}
      </Pressable>
    </View>
  );
}

function PreviewBody({
  preview,
  today,
  selected,
  onSelect,
  openFooter,
  onToggleFooter,
  onReconnect,
}: {
  preview: Preview;
  today: string;
  selected: Set<string>;
  onSelect: (next: Set<string>) => void;
  openFooter: "changed" | "skipped" | null;
  onToggleFooter: (footer: "changed" | "skipped") => void;
  onReconnect: (accountId: Id<"googleAccounts">) => void;
}) {
  const showAccount = multipleAccounts(preview);
  const declined = declinedKeys(preview);
  const includeDeclined = declined.length > 0 && declined.every((key) => selected.has(key));
  const empty = previewRows(preview).length === 0;

  return (
    <ScrollViewWithScrollbar style={styles.scroll} contentContainerStyle={styles.content}>
      {preview.accountErrors.map((error) => (
        <View key={error.accountId} style={styles.warningRow}>
          <AlertCircleIcon color={colors.warning} size={16} />
          <Text style={styles.warningText}>
            {error.kind === "reconnect"
              ? `Skipped ${error.email}: Google access expired.`
              : `Could not read ${error.email}. Its events are missing.`}
          </Text>
          {error.kind === "reconnect" ? (
            <Pressable
              onPress={() => onReconnect(error.accountId)}
              accessibilityRole="button"
              accessibilityLabel={`Reconnect ${error.email}`}
              style={({ pressed }) => [styles.smallButton, pressed && styles.pressed]}
            >
              <Text style={styles.smallButtonText}>Reconnect</Text>
            </Pressable>
          ) : null}
        </View>
      ))}

      {empty ? <Text style={styles.body}>{emptyMessage(preview.windowStart, preview.windowEnd)}</Text> : null}

      {declined.length > 0 ? (
        <Pressable
          onPress={() => onSelect(setDeclinedSelected(preview, selected, !includeDeclined))}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: includeDeclined }}
          style={({ pressed }) => [styles.optionRow, pressed && styles.pressed]}
        >
          <Checkbox checked={includeDeclined} />
          <Text style={styles.optionText}>
            Include declined events ({declined.length})
          </Text>
        </Pressable>
      ) : null}

      {preview.days.map((day) => (
        <View key={day.date} style={styles.daySection}>
          <Text style={styles.dayLabel}>{dayLabel(day.date, today)}</Text>
          {day.rows.map((row) => (
            <EventRow
              key={row.key}
              row={row}
              showAccount={showAccount}
              checked={selected.has(row.key)}
              onToggle={() => onSelect(toggleKey(selected, row.key))}
            />
          ))}
        </View>
      ))}

      <View style={styles.summarySection}>
        {preview.alreadyImported > 0 ? (
          <Text style={styles.meta}>
            {preview.alreadyImported === 1
              ? "1 event is already in Pravah."
              : `${preview.alreadyImported} events are already in Pravah.`}
          </Text>
        ) : null}

        {preview.changedSinceImport.length > 0 ? (
          <FooterGroup
            label={`Changed in Calendar since import (${preview.changedSinceImport.length})`}
            open={openFooter === "changed"}
            onToggle={() => onToggleFooter("changed")}
          >
            <Text style={styles.meta}>Their tasks were not updated. Edit them in Pravah if needed.</Text>
            {preview.changedSinceImport.map((row) => (
              <View key={row.key} style={styles.staticRow}>
                <Text style={styles.rowTitle} numberOfLines={2}>
                  {row.title}
                </Text>
                <Text style={styles.meta}>{`${dayLabel(row.deadline, today)} · ${rowWhen(row)}`}</Text>
              </View>
            ))}
          </FooterGroup>
        ) : null}

        {preview.skippedBefore.length > 0 ? (
          <FooterGroup
            label={`Skipped before (${preview.skippedBefore.length})`}
            open={openFooter === "skipped"}
            onToggle={() => onToggleFooter("skipped")}
          >
            <Text style={styles.meta}>You left these out last time. Check any to add them now.</Text>
            {preview.skippedBefore.map((row) => (
              <EventRow
                key={row.key}
                row={row}
                showAccount={showAccount}
                showDay={today}
                checked={selected.has(row.key)}
                onToggle={() => onSelect(toggleKey(selected, row.key))}
              />
            ))}
          </FooterGroup>
        ) : null}
      </View>
    </ScrollViewWithScrollbar>
  );
}

function FooterGroup({
  label,
  open,
  onToggle,
  children,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <View style={styles.footerGroup}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        style={({ pressed }) => [styles.footerGroupHeader, pressed && styles.pressed]}
      >
        <Text style={styles.footerGroupLabel}>{label}</Text>
        {open ? (
          <ChevronUpIcon color={colors.textMuted} size={16} />
        ) : (
          <ChevronDownIcon color={colors.textMuted} size={16} />
        )}
      </Pressable>
      {open ? <View style={styles.footerGroupBody}>{children}</View> : null}
    </View>
  );
}

function Checkbox({ checked }: { checked: boolean }) {
  return (
    <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
      {checked ? <CheckIcon color={colors.textInverse} size={14} /> : null}
    </View>
  );
}

function EventRow({
  row,
  showAccount,
  showDay,
  checked,
  onToggle,
}: {
  row: Row;
  showAccount: boolean;
  /** Pass today's date to prefix the row's own day (rows outside a day group). */
  showDay?: string;
  checked: boolean;
  onToggle: () => void;
}) {
  const when = rowWhen(row);
  // The "when" line already shows where a carried-over event started.
  const badges = row.badges.filter((badge) => badge !== "started_earlier");
  const details = [
    showDay ? `${dayLabel(row.deadline, showDay)} · ${when}` : when,
    showAccount ? row.accountEmail : null,
    row.alsoIn.length > 0 ? `Also in ${row.alsoIn.join(", ")}` : null,
  ].filter(Boolean);

  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={`${row.title}, ${details.join(", ")}`}
      style={({ pressed }) => [styles.eventRow, pressed && styles.pressed]}
    >
      <Checkbox checked={checked} />
      <View style={styles.eventCopy}>
        <Text style={styles.rowTitle} numberOfLines={2}>
          {row.title}
        </Text>
        <Text style={styles.meta} numberOfLines={2}>
          {details.join(" · ")}
        </Text>
        {badges.length > 0 ? (
          <View style={styles.badgeRow}>
            {badges.map((badge) => (
              <View key={badge} style={styles.badge}>
                <Text style={styles.badgeText}>{badgeLabel(badge, row)}</Text>
              </View>
            ))}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = createThemedStyles({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
    alignItems: "center",
    paddingHorizontal: spacing.md,
    paddingTop: spacing.section,
  },
  sheet: {
    width: "100%",
    maxWidth: 480,
    maxHeight: "88%",
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.bgCard,
    overflow: "hidden",
  },
  header: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm,
  },
  title: {
    ...typography.bodyLg,
    color: colors.textPrimary,
    fontFamily: "Geist_600SemiBold",
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  centered: {
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xl,
  },
  scroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  content: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
    gap: spacing.md,
  },
  body: {
    ...typography.bodyMd,
    color: colors.textSecondary,
    lineHeight: 20,
    textAlign: "center",
  },
  meta: {
    ...typography.bodyMd,
    color: colors.textMuted,
    lineHeight: 18,
  },
  errorText: {
    ...typography.bodyMd,
    color: colors.error,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
  },
  warningRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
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
  optionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    minHeight: 44,
  },
  optionText: {
    ...typography.bodyMd,
    color: colors.textSecondary,
    flex: 1,
  },
  daySection: {
    gap: 2,
  },
  dayLabel: {
    ...typography.micro,
    color: colors.textMuted,
    letterSpacing: 0.6,
    textTransform: "uppercase",
    paddingVertical: spacing.xs,
  },
  eventRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.md,
    minHeight: 48,
    paddingVertical: spacing.sm,
  },
  eventCopy: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    ...typography.bodyMd,
    color: colors.textPrimary,
    fontFamily: "Geist_600SemiBold",
  },
  badgeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs,
    marginTop: 4,
  },
  badge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radii.md,
    backgroundColor: colors.bgSurface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
  },
  badgeText: {
    ...typography.bodyMd,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textSecondary,
  },
  checkbox: {
    width: 22,
    height: 22,
    marginTop: 1,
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
  summarySection: {
    gap: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
    paddingTop: spacing.md,
  },
  footerGroup: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.bgSurface,
    overflow: "hidden",
  },
  footerGroupHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    minHeight: 44,
    paddingHorizontal: spacing.md,
  },
  footerGroupLabel: {
    ...typography.bodyMd,
    color: colors.textSecondary,
    fontFamily: "Geist_600SemiBold",
    flex: 1,
  },
  footerGroupBody: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
    gap: spacing.xs,
  },
  staticRow: {
    gap: 2,
    paddingVertical: spacing.xs,
  },
  resultBody: {
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xl,
  },
  resultIcon: {
    width: 40,
    height: 40,
    borderRadius: radii.lg,
    backgroundColor: colors.bgCardGlass,
    alignItems: "center",
    justifyContent: "center",
  },
  footer: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: spacing.sm,
    padding: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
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
  disabled: {
    opacity: 0.5,
  },
  pressed: {
    opacity: 0.6,
  },
});
