// Sync settings on web: the Google accounts linked as import sources, and
// the review queue for mail the old Gmail sync captured. Linking accounts and
// importing happen in the Pravah mobile app.
import { useState } from "react";
import { useAction, useMutation, useQuery } from "../../lib/data";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { cn } from "../../lib/utils";
import { useToast } from "../useToast";
import { SettingsCard, SettingRow, StatusBadge, SettingsButton } from "./primitives";
import { providerGoogleIcon } from "../ui/traced-icons";

const GoogleIcon = providerGoogleIcon;

type LinkedAccount = {
  _id: Id<"googleAccounts">;
  email: string;
  capabilities: string[];
  status: string;
};

interface ReviewPayloadPreview {
  from?: string;
  date?: string;
  threadId?: string;
}

function parseReviewPayload(payloadJson?: string): ReviewPayloadPreview | null {
  if (!payloadJson) return null;
  try {
    const parsed = JSON.parse(payloadJson) as Record<string, unknown>;
    return {
      from: typeof parsed.from === "string" ? parsed.from : undefined,
      date: typeof parsed.date === "string" ? parsed.date : undefined,
      threadId: typeof parsed.threadId === "string" ? parsed.threadId : undefined,
    };
  } catch {
    return null;
  }
}

function capabilityLabel(capabilities: readonly string[]): string {
  const names = [
    capabilities.includes("calendar") ? "Calendar" : null,
    capabilities.includes("gmail") ? "Gmail" : null,
  ].filter((name): name is string => name !== null);
  return names.length > 0 ? names.join(" · ") : "No access";
}

export function SyncSettingsSection() {
  const [reviewScheduleOverrides, setReviewScheduleOverrides] = useState<Record<string, string>>(
    {}
  );
  const [activeReviewActionId, setActiveReviewActionId] = useState<string | null>(null);
  const [confirmUnlinkId, setConfirmUnlinkId] = useState<string | null>(null);
  const [unlinkingId, setUnlinkingId] = useState<string | null>(null);
  const linked = useQuery(api.googleAccounts.list, {});
  const unlinkAccount = useAction(api.googleAccounts.unlink);
  const approveReviewItem = useMutation(api.sync.approveReviewItem);
  const rejectReviewItem = useMutation(api.sync.rejectReviewItem);
  const pendingReviewItems = useQuery(api.sync.listReviewQueue, {
    status: "pending",
    limit: 25,
  } as const);
  const safePendingReviewItems = pendingReviewItems ?? [];
  const accounts: LinkedAccount[] = linked?.accounts ?? [];
  const { showError, showSuccess } = useToast();

  const handleUnlink = async (account: LinkedAccount) => {
    if (confirmUnlinkId !== account._id) {
      setConfirmUnlinkId(account._id);
      return;
    }
    setConfirmUnlinkId(null);
    setUnlinkingId(account._id);
    try {
      await unlinkAccount({ accountId: account._id });
      showSuccess(`Unlinked ${account.email}. Imported tasks stay.`);
    } catch (error) {
      console.error("Unlink Google account failed", error);
      showError("Couldn't unlink that account. Try again.");
    } finally {
      setUnlinkingId(null);
    }
  };

  const handleApproveReviewItem = async (reviewId: Id<"reviewQueue">) => {
    setActiveReviewActionId(reviewId);
    const scheduledDate = reviewScheduleOverrides[reviewId];
    try {
      await approveReviewItem({
        reviewId,
        scheduledDate: scheduledDate || undefined,
      });
      showSuccess("Approved and added to tasks");
      setReviewScheduleOverrides((prev) => {
        const next = { ...prev };
        delete next[reviewId];
        return next;
      });
    } catch (error) {
      console.error("Approve review item failed", error);
      showError("Failed to approve review item");
    } finally {
      setActiveReviewActionId(null);
    }
  };

  const handleRejectReviewItem = async (reviewId: Id<"reviewQueue">) => {
    setActiveReviewActionId(reviewId);
    try {
      await rejectReviewItem({ reviewId });
      showSuccess("Review item rejected");
    } catch (error) {
      console.error("Reject review item failed", error);
      showError("Failed to reject review item");
    } finally {
      setActiveReviewActionId(null);
    }
  };

  return (
    <div className="space-y-4">
      <SettingsCard>
        <div className="flex items-center gap-3">
          <span
            className="grid place-items-center shrink-0"
            style={{
              width: 36,
              height: 36,
              borderRadius: 12,
              background: "var(--color-bg-surface)",
              border: "1px solid var(--color-border-subtle)",
              color: "var(--color-text-secondary)",
            }}
          >
            <GoogleIcon size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <span className="block text-[13px] font-semibold text-ink">Google accounts</span>
            <p className="mt-0.5 text-[12.5px] leading-[18px] text-ink-mute">
              Import from these in the Pravah mobile app, under Settings → Sync. Imports only
              read from Google; nothing in Pravah writes back.
            </p>
          </div>
        </div>

        {linked === undefined ? (
          <p className="text-[12px] text-ink-mute">Loading accounts…</p>
        ) : accounts.length === 0 ? (
          <p className="text-[12px] text-ink-dim">
            No accounts linked yet. Link one from the mobile app.
          </p>
        ) : (
          <div className="space-y-2" style={{ borderTop: "1px solid var(--color-border-subtle)", paddingTop: 12 }}>
            {accounts.map((account) => (
              <div key={account._id} className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[13px] text-ink truncate">{account.email}</span>
                    {account.status === "needs_reconnect" && (
                      <StatusBadge tone="warning" label="Reconnect in app" />
                    )}
                  </div>
                  <p className="text-[12px] text-ink-mute">{capabilityLabel(account.capabilities)}</p>
                </div>
                <SettingsButton
                  variant={confirmUnlinkId === account._id ? "danger" : "dangerGhost"}
                  onClick={() => void handleUnlink(account)}
                  disabled={unlinkingId === account._id}
                >
                  {unlinkingId === account._id
                    ? "Unlinking…"
                    : confirmUnlinkId === account._id
                      ? "Confirm unlink"
                      : "Unlink"}
                </SettingsButton>
              </div>
            ))}
          </div>
        )}
      </SettingsCard>

      {/* Mail captured by the old Gmail sync stays reviewable until it is cleared. */}
      {safePendingReviewItems.length > 0 && (
        <SettingsCard>
          <div className="flex items-center justify-between">
            <SettingRow
              title="Your Task Review Queue"
              help="Gmail suggestions wait here for your approval. Items become tasks only after you approve."
            />
            <StatusBadge
              tone={safePendingReviewItems.length > 0 ? "warning" : "idle"}
              label={`${safePendingReviewItems.length} pending`}
            />
          </div>
          <p className="text-[12px] leading-[17px] text-ink-mute">
            Detected deadlines are shown below each item. You can optionally choose a
            schedule date before approving.
          </p>

          {safePendingReviewItems.length === 0 ? (
            <p className="text-[12px] text-ink-dim">No pending approvals</p>
          ) : (
            <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
              {safePendingReviewItems.map((item) => {
                const reviewPayload = parseReviewPayload(item.payloadJson);
                return (
                  <div
                    key={item._id}
                    className="p-3"
                    style={{
                      background: "var(--color-bg-surface)",
                      border: "1px solid var(--color-border-subtle)",
                      borderRadius: 10,
                    }}
                  >
                    <p className="text-[13px] text-ink leading-snug">{item.title}</p>
                    {item.description && (
                      <p className="text-[12px] text-ink-mute mt-1 line-clamp-2">
                        {item.description}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                      <span
                        className="px-2 py-0.5"
                        style={{
                          borderRadius: 7,
                          background: "var(--color-warning-muted)",
                          color: "var(--color-warning)",
                        }}
                      >
                        {item.deadline ? "Deadline task" : "Open task"}
                      </span>
                      <span
                        className="px-2 py-0.5"
                        style={{
                          borderRadius: 7,
                          background: "var(--color-fill-soft)",
                          color: "var(--color-text-secondary)",
                        }}
                      >
                        {item.deadline
                          ? `Detected deadline: ${item.deadline}`
                          : "No deadline detected"}
                      </span>
                      {item.estimatedMinutes && (
                        <span
                          className="px-2 py-0.5"
                          style={{
                            borderRadius: 7,
                            background: "var(--color-fill-soft)",
                            color: "var(--color-text-secondary)",
                          }}
                        >
                          {item.estimatedMinutes} min
                        </span>
                      )}
                      {reviewPayload?.from && (
                        <span
                          className="px-2 py-0.5"
                          style={{
                            borderRadius: 7,
                            background: "var(--color-fill-soft)",
                            color: "var(--color-text-secondary)",
                          }}
                        >
                          From: {reviewPayload.from}
                        </span>
                      )}
                    </div>
                    <div className="mt-2.5">
                      <label
                        htmlFor={`schedule-${item._id}`}
                        className="block mb-1"
                        style={{ fontSize: 10, letterSpacing: "0.1em" }}
                      >
                        <span className="uppercase text-ink-mute" style={{ fontFamily: "var(--font-mono)" }}>
                          Schedule date on approve (optional)
                        </span>
                      </label>
                      <input
                        id={`schedule-${item._id}`}
                        type="date"
                        value={reviewScheduleOverrides[item._id] ?? ""}
                        onChange={(event) =>
                          setReviewScheduleOverrides((prev) => ({
                            ...prev,
                            [item._id]: event.target.value,
                          }))
                        }
                        className={cn(
                          "w-full px-2.5 py-1.5 text-[12.5px]",
                          "text-ink",
                          "focus:outline-none"
                        )}
                        style={{ ...{ background: "var(--color-fill-soft)", border: "1px solid var(--color-border-default)", borderRadius: 8 } }}
                      />
                    </div>
                    <div className="flex items-center gap-2 mt-2.5">
                      <SettingsButton
                        variant="accent"
                        onClick={() => void handleApproveReviewItem(item._id)}
                        disabled={activeReviewActionId === item._id}
                        className="flex-1"
                      >
                        Approve
                      </SettingsButton>
                      <SettingsButton
                        variant="dangerGhost"
                        onClick={() => void handleRejectReviewItem(item._id)}
                        disabled={activeReviewActionId === item._id}
                        className="flex-1"
                      >
                        Reject
                      </SettingsButton>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </SettingsCard>
      )}
    </div>
  );
}
