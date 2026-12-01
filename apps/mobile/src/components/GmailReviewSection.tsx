import { Fragment, useCallback, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useConvexAuth } from "convex/react";
import { useStoreMutation, useStoreQuery } from "../store";
import { haptic } from "../lib/haptic";
import { api } from "../../../../convex/_generated/api";
import type { Doc, Id } from "../../../../convex/_generated/dataModel";
import { colors, radii, spacing, typography } from "../theme/tokens";
import { createThemedStyles } from "../theme/themeRuntime";
import { classifyError, createActionId, mobileLogger } from "../lib/logger";
import { shortDate } from "../lib/calendarImport";
import {
  buildApproveArgs,
  defaultChoice,
  describeApproveResult,
  gmailAccountCount,
  parseReviewPayload,
  reviewChoices,
  reviewLink,
  reviewSnippet,
  senderName,
  suggestedDate,
  type ReviewChoice,
} from "../lib/gmailReview";
import { ArrowUpRightIcon, LedgerCheckIcon } from "./UiIcons";
import EmptyMailboxArt from "../assets/icons/empty-mailbox.svg";

type ReviewItem = Doc<"reviewQueue">;

type Outcome =
  | { kind: "added"; message: string; taskIds: Id<"tasks">[] }
  | { kind: "info"; message: string }
  | { kind: "error"; message: string };

/**
 * Mail the Gmail scan flagged as possible tasks. Nothing becomes a task until
 * it is approved here. Results show in place with Undo: Settings is a
 * full-screen modal, so app toasts would be hidden behind it.
 */
export function GmailReviewSection() {
  // Skip while signed out so a session ending under an open Settings sheet
  // does not throw from the queries.
  const { isAuthenticated } = useConvexAuth();
  const accounts = useStoreQuery(api.googleAccounts.list, isAuthenticated ? {} : "skip");
  // Filter server-side so the row cap applies to Gmail items only.
  const pendingItems = useStoreQuery(
    api.sync.listReviewQueue,
    isAuthenticated ? { status: "pending", provider: "gmail", limit: 25 } : "skip"
  );
  const approveGmail = useStoreMutation(api.intake.approveGmail);
  const undoImport = useStoreMutation(api.intake.undoImport);

  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [choiceByItem, setChoiceByItem] = useState<Record<string, ReviewChoice>>({});
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // Blocks a second tap synchronously, before React re-renders busy state.
  const inFlight = useRef<Set<string>>(new Set());

  const run = useCallback(
    async (ids: string[], work: () => Promise<void>) => {
      if (ids.some((id) => inFlight.current.has(id))) return;
      ids.forEach((id) => inFlight.current.add(id));
      setBusy((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, true])) }));
      try {
        await work();
      } finally {
        ids.forEach((id) => inFlight.current.delete(id));
        setBusy((prev) => {
          const next = { ...prev };
          ids.forEach((id) => delete next[id]);
          return next;
        });
      }
    },
    []
  );

  const approve = useCallback(
    (items: ReviewItem[]) =>
      run(
        items.map((item) => item._id),
        async () => {
          try {
            const args = buildApproveArgs(items, choiceByItem, createActionId("gmail-approve"));
            const result = await approveGmail({
              ...args,
              approve: args.approve.map((entry) => ({
                reviewId: entry.reviewId as Id<"reviewQueue">,
                deadline: entry.deadline,
              })),
              reject: [],
            });
            haptic.success();
            setOutcome({ kind: "added", message: describeApproveResult(result), taskIds: result.taskIds });
          } catch (error) {
            mobileLogger.warn("gmail_review_approve_failed", { errorType: classifyError(error) });
            setOutcome({ kind: "error", message: "Could not add. Try again." });
            haptic.error();
          }
        }
      ),
    [approveGmail, choiceByItem, run]
  );

  const dismiss = useCallback(
    (item: ReviewItem) =>
      run([item._id], async () => {
        try {
          await approveGmail({ idempotencyKey: createActionId("gmail-dismiss"), approve: [], reject: [item._id] });
          haptic.light();
          setOutcome(null);
        } catch (error) {
          mobileLogger.warn("gmail_review_dismiss_failed", { errorType: classifyError(error) });
          setOutcome({ kind: "error", message: "Could not skip. Try again." });
          haptic.error();
        }
      }),
    [approveGmail, run]
  );

  const undo = useCallback(
    (taskIds: Id<"tasks">[]) =>
      run(["undo"], async () => {
        try {
          const { removed, kept } = await undoImport({ taskIds });
          haptic.light();
          const message =
            kept > 0
              ? `Removed ${removed}. ${kept} kept because they have images.`
              : "Undone. The mail is back in review.";
          setOutcome({ kind: "info", message });
        } catch (error) {
          mobileLogger.warn("gmail_review_undo_failed", { errorType: classifyError(error) });
          setOutcome({ kind: "error", message: "Could not undo. Try again." });
          haptic.error();
        }
      }),
    [run, undoImport]
  );

  const enabled = gmailAccountCount(accounts?.accounts ?? []) > 0;
  const items = pendingItems ?? [];
  // Mail captured before still shows while an account is unlinked, so it can
  // be cleared. With no Gmail account and nothing pending, stay out of the way.
  if (!enabled && items.length === 0 && !outcome) return null;

  const loading = pendingItems === undefined && enabled;
  const empty = pendingItems !== undefined && items.length === 0;
  const anyBusy = items.some((item) => busy[item._id]);

  const outcomeRow = outcome ? (
    <View style={styles.outcomeRow}>
      <Text
        style={[styles.outcomeText, outcome.kind === "error" && styles.outcomeTextError]}
        accessibilityLiveRegion="polite"
      >
        {outcome.message}
      </Text>
      {outcome.kind === "added" && outcome.taskIds.length > 0 ? (
        <Pressable
          onPress={() => void undo(outcome.taskIds)}
          disabled={Boolean(busy.undo)}
          accessibilityRole="button"
          accessibilityLabel="Undo adding these tasks"
          hitSlop={6}
          style={({ pressed }) => [styles.softButton, pressed && styles.pressed, busy.undo && styles.disabled]}
        >
          <Text style={styles.softButtonText}>{busy.undo ? "Undoing…" : "Undo"}</Text>
        </Pressable>
      ) : null}
    </View>
  ) : null;

  if (empty) {
    return (
      <View style={styles.section}>
        <Text style={styles.sectionLabel}>To review</Text>
        <View style={[styles.card, styles.emptyCard]}>
          <EmptyMailboxArt
            color={colors.textPrimary}
            width={150}
            height={110}
            style={styles.emptyArt}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          />
          <Text style={styles.emptyTitle}>You're all caught up</Text>
          <Text style={styles.emptyBody}>
            Mail that needs action shows up here.
          </Text>
          {outcomeRow ? (
            <>
              <View style={[styles.divider, styles.emptyDivider]} />
              {outcomeRow}
            </>
          ) : null}
        </View>
      </View>
    );
  }

  return (
    <View style={styles.section}>
      <Text style={styles.sectionLabel}>To review</Text>
      <View style={styles.card}>
        <View style={styles.headerRow}>
          <View style={styles.iconWrap}>
            <LedgerCheckIcon color={colors.textPrimary} size={18} />
          </View>
          <View style={styles.headerCopy}>
            <Text style={styles.label}>From your mail</Text>
            <Text style={styles.help}>
              {loading
                ? "Loading…"
                : items.length === 1
                  ? "1 email waiting for review"
                  : `${items.length} emails waiting for review`}
            </Text>
          </View>
          {items.length > 1 ? (
            <Pressable
              onPress={() => void approve(items)}
              disabled={anyBusy}
              accessibilityRole="button"
              accessibilityLabel={`Add all ${items.length} as tasks`}
              hitSlop={6}
              style={({ pressed }) => [styles.softButton, pressed && styles.pressed, anyBusy && styles.disabled]}
            >
              <Text style={styles.softButtonText}>Add all</Text>
            </Pressable>
          ) : null}
        </View>

        {outcomeRow ? (
          <>
            <View style={styles.divider} />
            {outcomeRow}
          </>
        ) : null}

        {loading ? <ActivityIndicator color={colors.textMuted} style={styles.loading} /> : null}

        {items.map((item) => (
          <Fragment key={item._id}>
            <View style={styles.divider} />
            <ReviewRow
              item={item}
              choice={choiceByItem[item._id]}
              busy={Boolean(busy[item._id])}
              onChoose={(choice) => setChoiceByItem((prev) => ({ ...prev, [item._id]: choice }))}
              onApprove={() => void approve([item])}
              onDismiss={() => void dismiss(item)}
            />
          </Fragment>
        ))}
      </View>
    </View>
  );
}

function ReviewRow({
  item,
  choice,
  busy,
  onChoose,
  onApprove,
  onDismiss,
}: {
  item: ReviewItem;
  choice: ReviewChoice | undefined;
  busy: boolean;
  onChoose: (choice: ReviewChoice) => void;
  onApprove: () => void;
  onDismiss: () => void;
}) {
  const { from } = parseReviewPayload(item.payloadJson);
  const snippet = reviewSnippet(item.description);
  const link = reviewLink(item.description);
  const options = reviewChoices(item);
  const active = choice ?? defaultChoice(item);
  const due = suggestedDate(item);
  const meta = [from ? senderName(from) : undefined, due ? `due ${shortDate(due)}` : undefined]
    .filter(Boolean)
    .join(" · ");

  return (
    <View style={styles.item}>
      <View style={styles.itemTop}>
        <View style={styles.itemCopy}>
          <Text style={styles.label} numberOfLines={2}>
            {item.title}
          </Text>
          {meta ? (
            link ? (
              <Pressable
                onPress={() => void Linking.openURL(link)}
                accessibilityRole="link"
                accessibilityLabel={`${meta}. Open in Gmail`}
                hitSlop={6}
                style={({ pressed }) => [styles.metaLink, pressed && styles.pressed]}
              >
                <Text style={styles.help} numberOfLines={1}>
                  {meta}
                </Text>
                <ArrowUpRightIcon color={colors.textMuted} size={13} strokeWidth={1.8} />
              </Pressable>
            ) : (
              <Text style={styles.help} numberOfLines={1}>
                {meta}
              </Text>
            )
          ) : null}
        </View>
        <View style={styles.itemActions}>
          <Pressable
            onPress={onDismiss}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={`Skip ${item.title}`}
            hitSlop={6}
            style={({ pressed }) => [styles.softButton, pressed && styles.pressed, busy && styles.disabled]}
          >
            <Text style={styles.softButtonText}>Skip</Text>
          </Pressable>
          <Pressable
            onPress={onApprove}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={`Add ${item.title} as a task`}
            hitSlop={6}
            style={({ pressed }) => [styles.solidButton, pressed && styles.pressed, busy && styles.disabled]}
          >
            {busy ? (
              <ActivityIndicator color={colors.textInverse} size="small" style={styles.buttonSpinner} />
            ) : (
              <Text style={styles.solidButtonText}>Add</Text>
            )}
          </Pressable>
        </View>
      </View>

      {snippet ? (
        <Text style={styles.snippet} numberOfLines={2}>
          {snippet}
        </Text>
      ) : null}

      <View style={styles.chipRow} accessibilityLabel="When to schedule it">
        {options.map((option) => {
          const selected = active === option.value;
          return (
            <Pressable
              key={option.value}
              onPress={() => onChoose(option.value)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              hitSlop={4}
              style={({ pressed }) => [styles.chip, selected && styles.chipActive, pressed && styles.pressed]}
            >
              <Text style={[styles.chipText, selected && styles.chipTextActive]}>{option.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = createThemedStyles({
  // Mirrors SettingsSheet's sectionCard so this reads as one more settings card.
  card: {
    backgroundColor: colors.bgCard,
    borderRadius: radii.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  section: {
    gap: spacing.sm,
  },
  sectionLabel: {
    ...typography.micro,
    color: colors.textMuted,
    paddingHorizontal: spacing.xs,
  },
  emptyCard: {
    alignItems: "center",
    paddingTop: spacing.xl,
    paddingBottom: spacing.xl + spacing.sm,
    gap: spacing.xs,
  },
  emptyArt: {
    marginBottom: spacing.md,
  },
  emptyTitle: {
    ...typography.title,
    color: colors.textPrimary,
    textAlign: "center",
  },
  emptyBody: {
    ...typography.bodyMd,
    color: colors.textMuted,
    textAlign: "center",
    maxWidth: 260,
  },
  emptyDivider: {
    alignSelf: "stretch",
    marginTop: spacing.md,
  },
  divider: {
    height: 1,
    backgroundColor: colors.bgInput,
    marginHorizontal: -spacing.lg,
    marginVertical: spacing.xs,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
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
  headerCopy: {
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
    flexShrink: 1,
  },
  loading: {
    marginVertical: spacing.sm,
  },
  outcomeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  outcomeText: {
    ...typography.bodyMd,
    flex: 1,
    lineHeight: 18,
    color: colors.textSecondary,
  },
  outcomeTextError: {
    color: colors.error,
  },
  item: {
    gap: spacing.sm,
  },
  itemTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.md,
  },
  itemCopy: {
    flex: 1,
    gap: 4,
  },
  metaLink: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
  snippet: {
    ...typography.bodyMd,
    color: colors.textSecondary,
    lineHeight: 18,
  },
  itemActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  // Same squircle as SettingsSheet's softButton.
  softButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm - 2,
    borderRadius: radii.md,
    backgroundColor: colors.bgSurface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  softButtonText: {
    ...typography.bodyMd,
    color: colors.textPrimary,
  },
  solidButton: {
    minWidth: 52,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm - 2,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.accent,
    backgroundColor: colors.accent,
  },
  solidButtonText: {
    ...typography.bodyMd,
    fontFamily: "Geist_600SemiBold",
    color: colors.textInverse,
  },
  buttonSpinner: {
    height: 18,
    transform: [{ scale: 0.8 }],
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.md,
    backgroundColor: colors.bgSurface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
  },
  chipActive: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  chipText: {
    ...typography.bodyMd,
    color: colors.textSecondary,
  },
  chipTextActive: {
    color: colors.textInverse,
    fontFamily: "Geist_500Medium",
  },
  pressed: {
    opacity: 0.7,
  },
  disabled: {
    opacity: 0.5,
  },
});
