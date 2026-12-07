/** @vitest-environment happy-dom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { SettingsPage } from "../components/settings/SettingsPage";
import { initializeAppearance } from "../lib/appearance";
import type { Task } from "../types";

const fullExportTasks: Task[] = [
  { _id: "active" as Id<"tasks">, title: "Active", position: 0, scheduledAt: 1, createdBy: "user", createdAt: 1, updatedAt: 1 },
  { _id: "completed" as Id<"tasks">, title: "Completed", position: 0, scheduledAt: 1, completedAt: 2, createdBy: "user", createdAt: 1, updatedAt: 2 },
];
let exportTasksResult: Task[] | undefined = fullExportTasks;
const exportGoals = [{ id: "goal-1", text: "Goal" }];
const exportLinks = { completed: "goal-1" };
const queryReadMock = vi.fn();
const approveReviewItemMock = vi.fn();
const rejectReviewItemMock = vi.fn();
const unlinkAccountMock = vi.fn();
const issueBootstrapTokenMock = vi.fn();
const revokeCredentialMock = vi.fn();
const mutationMocks: Record<string, ReturnType<typeof vi.fn>> = {
  "sync.approveReviewItem": approveReviewItemMock,
  "sync.rejectReviewItem": rejectReviewItemMock,
  "automation.issueBootstrapToken": issueBootstrapTokenMock,
  "automation.revokeCredential": revokeCredentialMock,
};

vi.mock("framer-motion", () => ({
  AnimatePresence: ({ children }: { children: ReactNode }) => <>{children}</>,
  motion: {
    div: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
    button: ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => <button {...props}>{children}</button>,
    span: ({ children, ...props }: HTMLAttributes<HTMLSpanElement>) => <span {...props}>{children}</span>,
  },
}));
vi.mock("convex/react", () => ({
  useMutation: (ref: string) => mutationMocks[ref],
  useAction: () => unlinkAccountMock,
  useQuery: (query: unknown, args: unknown) => {
    queryReadMock(query, args);
    if (query === "tasks.listTasks") return exportTasksResult;
    if (query === "goals.list") return exportGoals;
    if (query === "goals.listLinks") return exportLinks;
    if (query === "automation.listCredentials") {
      return [{ _id: "cred_1", label: "Laptop", credentialPreview: "pravah_cred_abcd...", scopes: ["tasks:read"], status: "active", lastUsedAt: 1770000000000 }];
    }
    if (query === "googleAccounts.list") {
      return {
        accounts: [
          { _id: "acct_1", email: "work@example.com", capabilities: ["calendar"], status: "active", calendarIds: ["primary"], createdAt: 1 },
          { _id: "acct_2", email: "home@example.com", capabilities: ["calendar", "gmail"], status: "needs_reconnect", calendarIds: [], createdAt: 2 },
        ],
        legacyIntegration: false,
      };
    }
    if (query === "auth.getCurrentUser") return { email: "user@example.com" };
    if (args && typeof args === "object" && "status" in args) {
      return [{ _id: "review_1", title: "Follow up", deadline: "2026-04-12", payloadJson: JSON.stringify({ from: "pm@example.com" }) }];
    }
    return undefined;
  },
}));
vi.mock("../../convex/_generated/api", () => ({
  api: {
    tasks: { listTasks: "tasks.listTasks" },
    goals: { list: "goals.list", listLinks: "goals.listLinks" },
    automation: { issueBootstrapToken: "automation.issueBootstrapToken", revokeCredential: "automation.revokeCredential", listCredentials: "automation.listCredentials" },
    sync: { approveReviewItem: "sync.approveReviewItem", rejectReviewItem: "sync.rejectReviewItem", listReviewQueue: "sync.listReviewQueue" },
    googleAccounts: { list: "googleAccounts.list", unlink: "googleAccounts.unlink" },
    auth: { getCurrentUser: "auth.getCurrentUser" },
  },
}));
vi.mock("../components/useToast", () => ({ useToast: () => ({ showError: vi.fn(), showSuccess: vi.fn() }) }));

const openCategory = (name: string) => fireEvent.click(screen.getByRole("button", { name: `Open ${name} settings` }));

describe("SettingsPage", () => {
  beforeEach(() => {
    exportTasksResult = fullExportTasks;
    vi.clearAllMocks();
    approveReviewItemMock.mockResolvedValue({ taskId: "task_1" });
    issueBootstrapTokenMock.mockResolvedValue({
      bootstrapToken: "pravah_bootstrap_demo", expiresAt: Date.now() + 900_000, label: "Codex local", scopes: ["tasks:read", "review:read", "sync:read"],
    });
    revokeCredentialMock.mockResolvedValue({ revoked: true });
  });

  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("renders all nine categories, switches accessible themes, and expands Kairo provider editors", async () => {
    localStorage.removeItem("pravah:web-appearance");
    const dispose = initializeAppearance();
    try {
      render(<SettingsPage initialCategory="appearance" onBack={vi.fn()} />);
      for (const title of ["Kairo", "Access tokens", "Sync", "Reminders", "Interaction", "Appearance", "Data & diagnostics", "Account", "About"]) {
        expect(screen.getByRole("button", { name: `Open ${title} settings` })).toBeInTheDocument();
      }
      fireEvent.click(screen.getByRole("button", { name: "Dark" }));
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(localStorage.getItem("pravah:web-appearance")).toBe("dark");
      fireEvent.click(screen.getByRole("button", { name: "Warm light" }));
      expect(document.documentElement.dataset.theme).toBe("light");

      openCategory("Kairo");
      expect(screen.getByText("Kairo providers")).toBeInTheDocument();
      fireEvent.click(screen.getAllByText("Anthropic")[0]!);
      expect(await screen.findByText("Save credentials")).toBeInTheDocument();
    } finally { dispose(); }
  });

  it("gates export query on Data category, disables while loading, and downloads full payload", async () => {
    const { unmount } = render(<SettingsPage onBack={vi.fn()} />);
    expect(queryReadMock).not.toHaveBeenCalledWith("tasks.listTasks", {});
    openCategory("Data & diagnostics");
    expect(queryReadMock).toHaveBeenCalledWith("tasks.listTasks", {});

    const createObjectURL = vi.fn((_b: Blob) => "blob:pravah-export");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    const payload = JSON.parse(await (createObjectURL.mock.calls[0]![0] as Blob).text());
    expect(payload).toMatchObject({ schemaVersion: 1, tasks: fullExportTasks, goals: exportGoals, goalLinks: exportLinks });
    expect(click).toHaveBeenCalledOnce();
    unmount();

    exportTasksResult = undefined;
    render(<SettingsPage onBack={vi.fn()} initialCategory="data" />);
    expect(screen.getByRole("button", { name: "Loading export…" })).toBeDisabled();
  });

  it("displays review queue, approves with date override, lists Google accounts, and confirms unlink", async () => {
    render(<SettingsPage onBack={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Open Sync settings" })).toHaveTextContent("Attention");
    openCategory("Sync");

    expect(await screen.findByText("Your Task Review Queue")).toBeInTheDocument();
    expect(screen.getByText("From: pm@example.com")).toBeInTheDocument();
    expect(screen.getByText("work@example.com")).toBeInTheDocument();
    expect(screen.getByText("Reconnect in app")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Schedule date on approve/i), { target: { value: "2026-04-10" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(approveReviewItemMock).toHaveBeenCalledWith({ reviewId: "review_1", scheduledDate: "2026-04-10" }));

    fireEvent.click(screen.getAllByRole("button", { name: "Unlink" })[0]!);
    expect(unlinkAccountMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm unlink" }));
    await waitFor(() => expect(unlinkAccountMock).toHaveBeenCalledWith({ accountId: "acct_1" }));
  });

  it("issues scoped bootstrap tokens (opt-in writes) and revokes existing automation credentials", async () => {
    render(<SettingsPage onBack={vi.fn()} />);
    openCategory("Access tokens");

    fireEvent.click(screen.getByRole("button", { name: "Issue Bootstrap Token" }));
    await waitFor(() => expect(issueBootstrapTokenMock).toHaveBeenCalledWith({
      label: "Codex local", scopes: ["tasks:read", "review:read", "sync:read"], ttlMinutes: 15,
    }));
    expect(screen.getByText("pravah_bootstrap_demo")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("switch", { name: /Allow task writes/i }));
    fireEvent.click(screen.getByRole("button", { name: "Issue Bootstrap Token" }));
    await waitFor(() => expect(issueBootstrapTokenMock).toHaveBeenLastCalledWith({
      label: "Codex local", scopes: ["tasks:read", "review:read", "sync:read", "tasks:write"], ttlMinutes: 15,
    }));

    fireEvent.click((await screen.findAllByRole("button", { name: "Revoke" }))[0]!);
    await waitFor(() => expect(revokeCredentialMock).toHaveBeenCalledWith({ credentialId: "cred_1" }));
  });
});
