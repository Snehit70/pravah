import { useCallback, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { haptic } from "../lib/haptic";
import { api } from "../../../../convex/_generated/api";
import type { Doc, Id } from "../../../../convex/_generated/dataModel";
import { colors, radii, spacing, typography } from "../theme/tokens";
import { createThemedStyles } from "../theme/themeRuntime";
import { classifyError, createActionId, mobileLogger } from "../lib/logger";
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
  type ReviewChoice,
} from "../lib/gmailReview";
import { InboxTrayIcon } from "./UiIcons";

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
  const accounts = useQuery(api.googleAccounts.list, isAuthenticated ? {} : "skip");
  // Filter server-side so the row cap applies to Gmail items only.
  const pendingItems = useQuery(
    api.sync.listReviewQueue,
    isAuthenticated ? { status: "pending", provider: "gmail", limit: 25 } : "skip"
  );
  const approveGmail = useMutation(api.intake.approveGmail);
  const undoImport = useMutation(api.intake.undoImport);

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
          setOutcome({ kind: "error", message: "Could not dismiss. Try again." });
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

  return (
    <View style={styles.wrap}>
      <View style={styles.headingRow}>
        <Text style={styles.heading}>{items.length > 0 ? `Mail to review · ${items.length}` : "Mail to review"}</Text>
        {items.length > 1 ? (
          <Pressable
            onPress={() => void approve(items)}
            disabled={items.some((item) => busy[item._id])}
            accessibilityRole="button"
            accessibilityLabel={`Add all ${items.length} as tasks`}
            hitSlop={8}
            style={({ pressed }) => [styles.headingAction, pressed && styles.pressed]}
          >
            <Text style={styles.headingActionText}>Add all</Text>
          </Pressable>
        ) : null}
      </View>

      {outcome ? (
        <View style={[styles.outcome, outcome.kind === "error" && styles.outcomeError]}>
          <Text style={styles.outcomeText}>{outcome.message}</Text>
          {outcome.kind === "added" && outcome.taskIds.length > 0 ? (
            <Pressable
              onPress={() => void undo(outcome.taskIds)}
              disabled={Boolean(busy.undo)}
              accessibilityRole="button"
              accessibilityLabel="Undo adding these tasks"
              hitSlop={8}
              style={({ pressed }) => [styles.outcomeAction, pressed && styles.pressed]}
            >
              <Text style={styles.outcomeActionText}>{busy.undo ? "Undoing…" : "Undo"}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {pendingItems === undefined && enabled ? (
        <ActivityIndicator color={colors.textMuted} style={{ marginTop: spacing.sm }} />
      ) : null}

      {pendingItems !== undefined && items.length === 0 ? (
        <View style={styles.emptyState}>
          <View style={styles.emptyIconWrap}>
            <InboxTrayIcon color={colors.textSecondary} size={22} />
          </View>
          <Text style={styles.emptyText}>Nothing to review. Scan mail to look for tasks.</Text>
        </View>
      ) : null}

      {items.map((item) => (
        <ReviewCard
          key={item._id}
          item={item}
          choice={choiceByItem[item._id]}
          busy={Boolean(busy[item._id])}
          onChoose={(choice) => setChoiceByItem((prev) => ({ ...prev, [item._id]: choice }))}
          onApprove={() => void approve([item])}
          onDismiss={() => void dismiss(item)}
        />
      ))}
    </View>
  );
}

function ReviewCard({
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
  const { from, reasons } = parseReviewPayload(item.payloadJson);
  const snippet = reviewSnippet(item.description);
  const link = reviewLink(item.description);
  const options = reviewChoices(item);
  const active = choice ?? defaultChoice(item);

  return (
    <View style={styles.itemCard}>
      {from ? (
        <Text style={styles.itemFrom} numberOfLines={1}>
          {senderName(from)}
        </Text>
      ) : null}
      <Text style={styles.itemTitle} numberOfLines={2}>
        {item.title}
      </Text>
      {snippet ? (
        <Text style={styles.itemBody} numberOfLines={2}>
          {snippet}
        </Text>
      ) : null}
      {reasons.length > 0 ? (
        <View style={styles.reasonRow}>
          {reasons.map((reason) => (
            <Text key={reason} style={styles.reason}>
              {reason}
            </Text>
          ))}
        </View>
      ) : null}

      <View style={styles.chipRow}>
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

      <View style={styles.actionRow}>
        {link ? (
          <Pressable
            onPress={() => void Linking.openURL(link)}
            accessibilityRole="link"
            accessibilityLabel="Open in Gmail"
            hitSlop={8}
            style={({ pressed }) => [styles.secondaryAction, styles.leading, pressed && styles.pressed]}
          >
            <Text style={styles.secondaryActionText}>Open in Gmail</Text>
          </Pressable>
        ) : null}
        <Pressable
          onPress={onDismiss}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`Dismiss ${item.title}`}
          hitSlop={8}
          style={({ pressed }) => [styles.secondaryAction, pressed && styles.pressed, busy && styles.disabled]}
        >
          <Text style={styles.secondaryActionText}>Dismiss</Text>
        </Pressable>
        <Pressable
          onPress={onApprove}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`Add ${item.title} as a task`}
          style={({ pressed }) => [styles.primaryAction, pressed && styles.pressed, busy && styles.disabled]}
        >
          <Text style={styles.primaryActionText}>{busy ? "Adding…" : "Add task"}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = createThemedStyles({
  wrap: {
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  headingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 32,
  },
  heading: {
    ...typography.micro,
    color: colors.textMuted,
  },
  headingAction: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  headingActionText: {
    ...typography.bodyMd,
    fontFamily: "Geist_600SemiBold",
    color: colors.textPrimary,
  },
  outcome: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.bgSurface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
  },
  outcomeError: {
    borderColor: colors.error,
  },
  outcomeText: {
    ...typography.bodyMd,
    flex: 1,
    color: colors.textPrimary,
  },
  outcomeAction: {
    minHeight: 32,
    justifyContent: "center",
    paddingHorizontal: spacing.xs,
  },
  outcomeActionText: {
    ...typography.bodyMd,
    fontFamily: "Geist_600SemiBold",
    color: colors.textPrimary,
  },
  emptyText: {
    ...typography.bodyMd,
    flex: 1,
    color: colors.textSecondary,
  },
  emptyState: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  emptyIconWrap: {
    width: 36,
    height: 36,
    borderRadius: radii.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.bgSurface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
  },
  itemCard: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    backgroundColor: colors.bgCard,
    padding: spacing.md,
    gap: spacing.xs,
  },
  itemFrom: {
    ...typography.micro,
    color: colors.textMuted,
  },
  itemTitle: {
    ...typography.bodyLg,
    color: colors.textPrimary,
  },
  itemBody: {
    ...typography.bodyMd,
    color: colors.textSecondary,
  },
  reasonRow: {
    gap: 2,
    marginTop: 2,
  },
  reason: {
    ...typography.micro,
    color: colors.textSecondary,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs,
    marginTop: spacing.xs,
  },
  chip: {
    paddingHorizontal: spacing.sm,
    minHeight: 36,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderControl,
    justifyContent: "center",
  },
  chipActive: {
    backgroundColor: colors.textPrimary,
    borderColor: colors.textPrimary,
  },
  chipText: {
    ...typography.micro,
    color: colors.textSecondary,
  },
  chipTextActive: {
    color: colors.textInverse,
  },
  actionRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  leading: {
    marginRight: "auto",
  },
  secondaryAction: {
    minHeight: 44,
    paddingHorizontal: spacing.sm,
    justifyContent: "center",
  },
  secondaryActionText: {
    ...typography.bodyMd,
    color: colors.textSecondary,
  },
  primaryAction: {
    backgroundColor: colors.textPrimary,
    borderRadius: radii.lg,
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryActionText: {
    ...typography.bodyMd,
    fontFamily: "Geist_600SemiBold",
    color: colors.textInverse,
  },
  pressed: {
    opacity: 0.7,
  },
  disabled: {
    opacity: 0.5,
  },
});
