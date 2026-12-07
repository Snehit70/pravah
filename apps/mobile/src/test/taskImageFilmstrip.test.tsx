/** @vitest-environment happy-dom */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TaskImageFilmstrip } from "../components/TaskImageFilmstrip";
import { reorderTaskImagesByDrag } from "../lib/taskImageReorder";

describe("TaskImageFilmstrip", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("transitions uploading -> verifying -> ready and restores local preview across remount", async () => {
    vi.useFakeTimers();
    const image = { taskImageId: "image-flow", position: 0, previewUri: "file:///durable.png" };
    const resolveDelivery = vi.fn(async () => ({ kind: "ready" as const, url: "file:///library/image-flow.png" }));
    const { rerender, unmount } = render(
      <TaskImageFilmstrip surface="edit" images={[{ ...image, state: "uploading", progress: 0.42 }]} resolveDelivery={resolveDelivery} />,
    );
    expect(screen.getByText("Uploading · 42%")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Upload progress 42 percent" })).toBeTruthy();

    rerender(<TaskImageFilmstrip surface="edit" images={[{ ...image, state: "verifying" }]} resolveDelivery={resolveDelivery} />);
    expect(screen.getByText("Preparing image")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();

    rerender(<TaskImageFilmstrip surface="edit" images={[{ ...image, state: "ready" }]} resolveDelivery={resolveDelivery} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByLabelText("Image uploaded")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(screen.queryByLabelText("Image uploaded")).toBeNull();
    vi.useRealTimers();
    unmount();

    render(<TaskImageFilmstrip surface="edit" images={[{ taskImageId: "image-flow", position: 0, state: "uploading" }]} resolveDelivery={resolveDelivery} />);
    await waitFor(() => expect(screen.getByAltText("Selected Task image preview")).toBeTruthy());
    expect(resolveDelivery).toHaveBeenCalledWith("image-flow", "detail", { download: false });
  });

  it("renders safe non-retryable / foreign-install placeholders and avoids waiting copy on local stage", () => {
    const { rerender } = render(
      <TaskImageFilmstrip surface="capture" images={[{ taskImageId: "i1", position: 0, state: "pending", previewUri: "file:///p.jpg" }]} />,
    );
    expect(screen.queryByText(/Waiting/)).toBeNull();

    rerender(
      <TaskImageFilmstrip images={[{ taskImageId: "i1", position: 0, state: "failed", failure: { code: "animated_image", retryable: false } }]} onRetry={vi.fn()} />,
    );
    expect(screen.getByText("Animated images are not supported.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry Task image" })).toBeNull();

    rerender(
      <TaskImageFilmstrip surface="edit" images={[{ taskImageId: "i2", position: 0, state: "failed", retryAvailable: false, failure: { code: "verification_timeout", retryable: true } }]} onRetry={vi.fn()} />,
    );
    expect(screen.getByText("Upload failed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry Task image" })).toBeNull();
  });

  it("enforces authenticated delivery boundaries for ready, denied, and deferred list images", async () => {
    const resolveReady = vi.fn(async () => ({ kind: "ready" as const, url: "https://transient.example/signed" }));
    const readyView = render(<TaskImageFilmstrip images={[{ taskImageId: "i1", position: 0, state: "ready" }]} resolveDelivery={resolveReady} />);
    expect(await readyView.findByAltText("Primary Task image")).toBeTruthy();
    expect(resolveReady).toHaveBeenCalledWith("i1", "card");
    expect(screen.queryByText("https://transient.example/signed")).toBeNull();
    readyView.unmount();

    const deniedView = render(<TaskImageFilmstrip images={[{ taskImageId: "i1", position: 0, state: "ready" }]} resolveDelivery={vi.fn(async () => ({ kind: "not_found" as const }))} />);
    await waitFor(() => expect(deniedView.getByText("Image unavailable")).toBeTruthy());
    expect(deniedView.queryByRole("img")).toBeNull();
    deniedView.unmount();

    const resolveInbox = vi.fn(async () => ({ kind: "deferred" as const }));
    const deferredView = render(<TaskImageFilmstrip surface="inbox" images={[{ taskImageId: "i1", position: 0, state: "ready" }]} resolveDelivery={resolveInbox} />);
    await waitFor(() => expect(deferredView.getByText("Open to load")).toBeTruthy());
    expect(resolveInbox).toHaveBeenCalledWith("i1", "card", { download: false });
  });

  it("handles ordering, caption editing across management/capture/edit, and drag slot mapping", () => {
    const onCaptionChange = vi.fn();
    const onReorder = vi.fn();
    const onRemove = vi.fn();
    const { rerender } = render(
      <TaskImageFilmstrip
        images={[
          { taskImageId: "i2", position: 1, state: "pending", caption: "Second" },
          { taskImageId: "i1", position: 0, state: "ready", caption: "First" },
        ]}
        onCaptionChange={onCaptionChange}
        onReorder={onReorder}
        onRemove={onRemove}
        onSelectSource={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Move Task image down" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Remove Task image" })[0]);
    expect(onReorder).toHaveBeenCalledWith(["i2", "i1"]);
    expect(onRemove).toHaveBeenCalledWith("i1");

    rerender(
      <TaskImageFilmstrip surface="capture" images={[{ taskImageId: "i1", position: 0, state: "pending", caption: "First" }]} onCaptionChange={onCaptionChange} onReorder={onReorder} />,
    );
    const captureCaption = screen.getByDisplayValue("First") as HTMLInputElement;
    fireEvent.change(captureCaption, { target: { value: "First " } });
    expect(captureCaption.value).toBe("First ");
    expect(onCaptionChange).toHaveBeenCalledWith("i1", "First ");

    onCaptionChange.mockClear();
    rerender(<TaskImageFilmstrip surface="edit" images={[{ taskImageId: "i1", position: 0, state: "pending", caption: "First" }]} onCaptionChange={onCaptionChange} />);
    const editCaption = screen.getByDisplayValue("First");
    fireEvent.change(editCaption, { target: { value: "Edited" } });
    expect(onCaptionChange).not.toHaveBeenCalled();
    fireEvent.blur(editCaption);
    expect(onCaptionChange).toHaveBeenCalledWith("i1", "Edited");

    expect(reorderTaskImagesByDrag([
      { taskImageId: "i1", position: 0, state: "pending" },
      { taskImageId: "i2", position: 1, state: "pending" },
      { taskImageId: "i3", position: 2, state: "pending" },
    ], 0, 145, 70).map((i) => i.taskImageId)).toEqual(["i2", "i3", "i1"]);
  });

  it("supports recoverable restore, full-collection replacement, and automatic expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const onRestore = vi.fn();
    const { rerender } = render(
      <TaskImageFilmstrip surface="edit" images={[]} recoverable={[{ taskImageId: "removed-1", recoverableUntil: 2_000 }]} onRestore={onRestore} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Restore removed Task image" }));
    expect(onRestore).toHaveBeenCalledWith("removed-1");

    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(screen.queryByRole("button", { name: "Restore removed Task image" })).toBeNull();

    const active = Array.from({ length: 5 }, (_, p) => ({ taskImageId: `active-${p}`, position: p, state: "pending" as const }));
    rerender(<TaskImageFilmstrip images={active} recoverable={[{ taskImageId: "removed-2" }]} onRestore={onRestore} />);
    fireEvent.click(screen.getByRole("button", { name: "Restore removed Task image by replacing image 3" }));
    expect(onRestore).toHaveBeenCalledWith("removed-2", "active-2");
  });

  it("gates clipboard paste behind source chooser and hides source actions at the 5-image limit", async () => {
    const onSelectSource = vi.fn();
    const { rerender } = render(<TaskImageFilmstrip surface="capture" images={[]} onSelectSource={onSelectSource} />);
    fireEvent.click(screen.getByRole("button", { name: "Add Task image" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Paste Task image from clipboard" })).toBeTruthy());
    expect(onSelectSource).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Paste Task image from clipboard" }));
    expect(onSelectSource).toHaveBeenCalledWith("paste");

    const five = Array.from({ length: 5 }, (_, p) => ({ taskImageId: `i-${p}`, position: p, state: "ready" as const }));
    rerender(<TaskImageFilmstrip surface="edit" images={five} onSelectSource={onSelectSource} />);
    expect(screen.queryByRole("button", { name: "Add Task image" })).toBeNull();
  });

  it("renders compact summaries and drives private viewer navigation, local preview, and retry", async () => {
    let failDetail = true;
    const resolveDelivery = vi.fn(async (_id: string, variant: string) => {
      if (variant === "card") return { kind: "ready" as const, url: "https://transient.example/card-1" };
      if (failDetail) return { kind: "not_found" as const };
      return { kind: "ready" as const, url: "https://transient.example/retried" };
    });
    const onRetry = vi.fn();
    const images = [
      { taskImageId: "i1", position: 0, state: "ready" as const, caption: "Error capture" },
      { taskImageId: "i2", position: 1, state: "failed" as const, failure: { code: "upload_failed" as const, retryable: true } },
    ];
    const { rerender } = render(<TaskImageFilmstrip surface="inbox" images={images} resolveDelivery={resolveDelivery} />);
    expect(screen.getByText("+1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open primary Task image" }));
    expect(screen.getByText("1 of 1 · Primary")).toBeTruthy();
    expect(screen.getByText("Error capture")).toBeTruthy();
    const retryBtn = await screen.findByRole("button", { name: "Retry loading Task image" });
    failDetail = false;
    fireEvent.click(retryBtn);
    await waitFor(() => expect(screen.getByAltText("Task image 1 of 1, Primary")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Close image viewer" }));

    rerender(<TaskImageFilmstrip surface="edit" images={images} onRetry={onRetry} resolveDelivery={resolveDelivery} />);
    fireEvent.click(screen.getByRole("button", { name: "Select Task image 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry Task image" }));
    expect(onRetry).toHaveBeenCalledWith("i2");

    rerender(<TaskImageFilmstrip surface="capture" images={[{ taskImageId: "i3", position: 0, state: "uploading", previewUri: "file:///p.jpg" }]} resolveDelivery={resolveDelivery} />);
    resolveDelivery.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Open Task image 1" }));
    expect(resolveDelivery).not.toHaveBeenCalled();
  });
});
