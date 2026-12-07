/** @vitest-environment happy-dom */
import { fireEvent, render, screen } from "@testing-library/react";
import * as Reanimated from "react-native-reanimated";
import { beforeEach, describe, expect, it, vi } from "vitest";

let reducedMotion = false;
vi.mock("../hooks/useReducedMotion", () => ({ useReducedMotion: () => reducedMotion }));
vi.mock("../hooks/useUserPreferences", () => ({ useUserPreferences: () => ({ prefs: { density: "cozy", taskColorScheme: "purple" } }) }));

import { TaskCard, type MobileTask } from "../components/TaskCard";
import type { Id } from "../../../../convex/_generated/dataModel";

const makeTask = (overrides: Partial<MobileTask> = {}): MobileTask => ({
  _id: "task1" as Id<"tasks">,
  title: "Ship redesign",
  scheduledAt: 1000,
  position: 0,
  updatedAt: 1000,
  createdAt: 1000,
  ...overrides,
});

describe("TaskCard", () => {
  const withTimingSpy = vi.spyOn(Reanimated, "withTiming");
  beforeEach(() => { reducedMotion = false; withTimingSpy.mockClear(); });

  it("toggles checkbox semantics and suppresses completion sweep under reduced motion", () => {
    const { rerender } = render(<TaskCard task={makeTask()} onDone={vi.fn()} onReopen={vi.fn()} onEdit={vi.fn()} />);
    expect(screen.getByRole("checkbox", { name: "Mark Ship redesign complete" }).getAttribute("aria-checked")).toBe("false");

    reducedMotion = true;
    withTimingSpy.mockClear();
    rerender(<TaskCard task={makeTask({ completedAt: 2000 })} onDone={vi.fn()} onReopen={vi.fn()} onEdit={vi.fn()} />);
    expect(screen.getByRole("checkbox", { name: "Mark Ship redesign incomplete" }).getAttribute("aria-checked")).toBe("true");
    expect(withTimingSpy).not.toHaveBeenCalled();
  });

  it("advertises available accessibility actions and routes inbox schedule", () => {
    const onSchedule = vi.fn();
    const onMoveToday = vi.fn();
    const { rerender } = render(<TaskCard task={makeTask()} onDone={vi.fn()} onEdit={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Ship redesign" }).getAttribute("data-accessibility-actions")).not.toContain("move_today");

    rerender(<TaskCard task={makeTask()} onDone={vi.fn()} onMoveToday={onMoveToday} onSchedule={onSchedule} onEdit={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Ship redesign" }).getAttribute("data-accessibility-actions")).toContain("move_today");
    fireEvent.click(screen.getByRole("button", { name: "Schedule Ship redesign" }));
    expect(onSchedule).toHaveBeenCalledWith(expect.objectContaining({ title: "Ship redesign" }));
    expect(onMoveToday).not.toHaveBeenCalled();
  });

  it("resolves a ready primary image through the authenticated card boundary", async () => {
    const resolveTaskImage = vi.fn(async () => ({ kind: "ready" as const, url: "https://transient.example/signed-card" }));
    render(
      <TaskCard
        task={makeTask({ imageCollection: { revision: 1, observedAt: 100, active: [{ taskImageId: "image-1", position: 0, state: "ready" }] } })}
        onDone={vi.fn()}
        onEdit={vi.fn()}
        resolveTaskImage={resolveTaskImage}
      />,
    );
    expect(await screen.findByLabelText("Primary Task image")).toBeTruthy();
    expect(resolveTaskImage).toHaveBeenCalledWith("image-1", "card", { download: false });
    expect(document.body.textContent).not.toContain("transient.example");
  });
});
