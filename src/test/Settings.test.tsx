/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";
import type { Task } from "../types";
import type { Id } from "../../convex/_generated/dataModel";
import { initializeAppearance } from "../lib/appearance";
import { SettingsPage } from "../components/settings/SettingsPage";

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
const showErrorMock = vi.fn();
const showSuccessMock = vi.fn();

const pendingReviewItem = {
  _id: "review_1",
  title: "Follow up with design team",
  description: "Please confirm launch timeline",
  deadline: "2026-04-12",
  estimatedMinutes: 30,
  payloadJson: JSON.stringify({ from: "pm@example.com", threadId: "thread-1" }),
};

const linkedAccounts = [
  {
    _id: "acct_1",
    email: "work@example.com",
    capabilities: ["calendar"],
    status: "active",
    calendarIds: ["primary"],
    createdAt: 1,
  },
  {
    _id: "acct_2",
    email: "home@example.com",
    capabilities: ["calendar", "gmail"],
    status: "needs_reconnect",
    calendarIds: [],
    createdAt: 2,
  },
];

const mutationMocks: Record<string, ReturnType<typeof vi.fn>> = {
  "sync.approveReviewItem": approveReviewItemMock,
  "sync.rejectReviewItem": rejectReviewItemMock,
  "automation.issueBootstrapToken": issueBootstrapTokenMock,
  "automation.revokeCredential": revokeCredentialMock,
};

vi.mock("framer-motion", () => ({
  AnimatePresence: ({ children }: { children: ReactNode }) => <>{children}</>,
  motion: {
    div: ({ children, ...props }: HTMLAttributes<HTMLDivElement>) => (
      <div {...props}>{children}</div>
    ),
    button: ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => (
      <button {...props}>{children}</button>
    ),
    span: ({ children, ...props }: HTMLAttributes<HTMLSpanElement>) => (
      <span {...props}>{children}</span>
    ),
  },
}));

vi.mock("convex/react", () => ({
  useMutation: (ref: string) => {
    const mock = mutationMocks[ref];
    if (!mock) throw new Error(`Unexpected useMutation target: ${ref}`);
    return mock;
  },
  useAction: () => unlinkAccountMock,
  useQuery: (query: unknown, args: unknown) => {
    queryReadMock(query, args);
    if (query === "tasks.listTasks") return exportTasksResult;
    if (query === "goals.list") return exportGoals;
    if (query === "goals.listLinks") return exportLinks;
    if (query === "automation.listCredentials") {
      return [
        {
          _id: "cred_1",
          label: "Laptop",
          credentialPreview: "pravah_cred_abcd...",
          scopes: ["tasks:read"],
          status: "active",
          lastUsedAt: 1770000000000,
        },
      ];
    }

    if (query === "googleAccounts.list") {
      return { accounts: linkedAccounts, legacyIntegration: false };
    }

    if (query === "auth.getCurrentUser") {
      return {
        email: "user@example.com",
      };
    }

    if (args && typeof args === "object" && "status" in args) {
      return [pendingReviewItem];
    }

    return undefined;
  },
}));

vi.mock("../../convex/_generated/api", () => ({
  api: {
    tasks: { listTasks: "tasks.listTasks" },
    goals: { list: "goals.list", listLinks: "goals.listLinks" },
    automation: {
      issueBootstrapToken: "automation.issueBootstrapToken",
      revokeCredential: "automation.revokeCredential",
      listCredentials: "automation.listCredentials",
    },
    sync: {
      approveReviewItem: "sync.approveReviewItem",
      rejectReviewItem: "sync.rejectReviewItem",
      listReviewQueue: "sync.listReviewQueue",
    },
    googleAccounts: {
      list: "googleAccounts.list",
      unlink: "googleAccounts.unlink",
    },
    auth: {
      getCurrentUser: "auth.getCurrentUser",
    },
  },
}));

vi.mock("../components/useToast", () => ({
  useToast: () => ({
    showError: showErrorMock,
    showSuccess: showSuccessMock,
  }),
}));

async function openCategory(name: string) {
  fireEvent.click(screen.getByRole("button", { name: `Open ${name} settings` }));
}

describe("SettingsPage", () => {
  it("switches and saves accessible Light, Dark and System theme choices", async () => {
    localStorage.removeItem("pravah:web-appearance");
    const disposeAppearance = initializeAppearance();
    try {
      render(<SettingsPage initialCategory="appearance" onBack={vi.fn()} />);
      expect(screen.getByRole("button", { name: "System", pressed: true })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Dark" }));
      expect(document.documentElement.dataset.theme).toBe("dark");
      expect(localStorage.getItem("pravah:web-appearance")).toBe("dark");
      expect(screen.getByRole("button", { name: "Dark", pressed: true })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Warm light" }));
      expect(document.documentElement.dataset.theme).toBe("light");
      fireEvent.click(screen.getByRole("button", { name: "System" }));
      expect(localStorage.getItem("pravah:web-appearance")).toBe("system");
    } finally { disposeAppearance(); }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    exportTasksResult = fullExportTasks;
    queryReadMock.mockClear();
    approveReviewItemMock.mockReset();
    approveReviewItemMock.mockResolvedValue({ taskId: "task_1" });
    rejectReviewItemMock.mockReset();
    rejectReviewItemMock.mockResolvedValue(undefined);
    unlinkAccountMock.mockReset();
    unlinkAccountMock.mockResolvedValue(undefined);
    issueBootstrapTokenMock.mockReset();
    issueBootstrapTokenMock.mockResolvedValue({
      bootstrapToken: "pravah_bootstrap_demo",
      expiresAt: Date.now() + 15 * 60 * 1000,
      label: "Codex local",
      scopes: ["tasks:read", "review:read", "sync:read"],
    });
    revokeCredentialMock.mockReset();
    revokeCredentialMock.mockResolvedValue({ revoked: true });
    showErrorMock.mockReset();
    showSuccessMock.mockReset();
  });

  it("loads the complete export only when Data settings opens", async () => {
    render(<SettingsPage onBack={vi.fn()} />);
    expect(queryReadMock).not.toHaveBeenCalledWith("tasks.listTasks", {});
    await openCategory("Data & diagnostics");
    expect(queryReadMock).toHaveBeenCalledWith("tasks.listTasks", {});
    expect(queryReadMock).toHaveBeenCalledWith("goals.list", {});
    expect(queryReadMock).toHaveBeenCalledWith("goals.listLinks", {});
  });

  it("waits for the complete dataset before enabling export", () => {
    exportTasksResult = undefined;
    render(<SettingsPage onBack={vi.fn()} initialCategory="data" />);
    expect(screen.getByRole("button", { name: "Loading export…" })).toBeDisabled();
  });

  it("downloads completed tasks and goal links with the active tasks", async () => {
    render(<SettingsPage onBack={vi.fn()} initialCategory="data" />);
    const createObjectURL = vi.fn((_blob: Blob) => "blob:pravah-export");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    const blob = createObjectURL.mock.calls[0]?.[0] as Blob | undefined;
    expect(blob).toBeDefined();
    const payload = JSON.parse(await blob!.text());
    expect(payload).toEqual({
      schemaVersion: 1,
      exportedAt: expect.any(String),
      tasks: fullExportTasks,
      goals: exportGoals,
      goalLinks: exportLinks,
    });
    expect(click).toHaveBeenCalledOnce();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:pravah-export");
  });

  it("renders the nine mobile-parity categories in the rail", () => {
    render(<SettingsPage onBack={vi.fn()} />);

    for (const title of [
      "Kairo",
      "Access tokens",
      "Sync",
      "Reminders",
      "Interaction",
      "Appearance",
      "Data & diagnostics",
      "Account",
      "About",
    ]) {
      expect(screen.getByRole("button", { name: `Open ${title} settings` })).toBeInTheDocument();
    }
    expect(screen.getByTestId("settings-page")).toBeInTheDocument();
  });

  it("shows explicit review queue guidance in the Sync section", async () => {
    render(<SettingsPage onBack={vi.fn()} />);
    await openCategory("Sync");

    expect(await screen.findByText("Your Task Review Queue")).toBeInTheDocument();
    expect(
      screen.getByText(/Gmail suggestions wait here for your approval/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Detected deadlines are shown below each item/i)
    ).toBeInTheDocument();
    expect(screen.getByText("Detected deadline: 2026-04-12")).toBeInTheDocument();
    expect(screen.getByText("From: pm@example.com")).toBeInTheDocument();
  });

  it("passes optional schedule date when approving a review item", async () => {
    render(<SettingsPage onBack={vi.fn()} />);
    await openCategory("Sync");

    const scheduleInput = await screen.findByLabelText(/Schedule date on approve/i);
    fireEvent.change(scheduleInput, { target: { value: "2026-04-10" } });

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    await waitFor(() => {
      expect(approveReviewItemMock).toHaveBeenCalledWith({
        reviewId: "review_1",
        scheduledDate: "2026-04-10",
      });
    });
  });

  it("lists linked Google accounts and points imports to the mobile app", async () => {
    render(<SettingsPage onBack={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Open Sync settings" })).toHaveTextContent("Attention");
    await openCategory("Sync");

    expect(await screen.findByText("work@example.com")).toBeInTheDocument();
    expect(screen.getByText("home@example.com")).toBeInTheDocument();
    expect(screen.getByText("Calendar · Gmail")).toBeInTheDocument();
    expect(screen.getByText("Reconnect in app")).toBeInTheDocument();
    expect(screen.getByText(/Import from these in the Pravah mobile app/i)).toBeInTheDocument();
  });

  it("asks once more before unlinking an account", async () => {
    render(<SettingsPage onBack={vi.fn()} />);
    await openCategory("Sync");

    const [firstUnlink] = await screen.findAllByRole("button", { name: "Unlink" });
    fireEvent.click(firstUnlink);
    expect(unlinkAccountMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Confirm unlink" }));
    await waitFor(() => {
      expect(unlinkAccountMock).toHaveBeenCalledWith({ accountId: "acct_1" });
    });
  });

  it("issues a bootstrap token and shows the one-time value", async () => {
    render(<SettingsPage onBack={vi.fn()} />);
    await openCategory("Access tokens");

    fireEvent.click(screen.getByRole("button", { name: "Issue Bootstrap Token" }));

    await waitFor(() => {
      expect(issueBootstrapTokenMock).toHaveBeenCalledWith({
        label: "Codex local",
        scopes: ["tasks:read", "review:read", "sync:read"],
        ttlMinutes: 15,
      });
    });

    expect(screen.getByTestId("automation-bootstrap-token")).toBeInTheDocument();
    expect(screen.getByText("pravah_bootstrap_demo")).toBeInTheDocument();
  });

  it("requires explicit opt-in before issuing task write scope", async () => {
    render(<SettingsPage onBack={vi.fn()} />);
    await openCategory("Access tokens");

    fireEvent.click(screen.getByRole("switch", { name: /Allow task writes/i }));
    fireEvent.click(screen.getByRole("button", { name: "Issue Bootstrap Token" }));

    await waitFor(() => {
      expect(issueBootstrapTokenMock).toHaveBeenCalledWith({
        label: "Codex local",
        scopes: ["tasks:read", "review:read", "sync:read", "tasks:write"],
        ttlMinutes: 15,
      });
    });
  });

  it("revokes an existing automation credential", async () => {
    render(<SettingsPage onBack={vi.fn()} />);
    await openCategory("Access tokens");

    const revokeButtons = await screen.findAllByRole("button", { name: "Revoke" });
    expect(revokeButtons[0]).toBeDefined();
    fireEvent.click(revokeButtons[0] as HTMLButtonElement);

    await waitFor(() => {
      expect(revokeCredentialMock).toHaveBeenCalledWith({
        credentialId: "cred_1",
      });
    });
  });

  it("exposes Kairo provider rows with brand marks and expands the editor", async () => {
    render(<SettingsPage onBack={vi.fn()} initialCategory="kairo" />);

    expect(screen.getByText("Kairo providers")).toBeInTheDocument();
    expect(screen.getAllByText("Anthropic").length).toBeGreaterThan(0);
    expect(screen.getAllByText("OpenAI").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Gemini/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByText("Anthropic")[0]!);
    expect(await screen.findByText("Save credentials")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Paste your provider key")).toBeInTheDocument();
  });
});
