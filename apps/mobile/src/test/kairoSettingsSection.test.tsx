/** @vitest-environment happy-dom */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as SecureStore from "expo-secure-store";

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(async () => undefined),
  deleteItemAsync: vi.fn(async () => undefined),
}));
vi.mock("../hooks/useConfirm", () => ({ useConfirm: () => vi.fn(async () => true) }));
vi.mock("../components/LoadingSkeleton", () => ({
  KairoSettingsSkeleton: () => React.createElement("div", { "data-testid": "kairo-skeleton" }),
}));

import { KairoSettingsSection } from "../components/KairoSettingsSection";

const multiConfig = JSON.stringify({
  defaultProvider: "anthropic",
  profiles: {
    anthropic: { apiKey: "anthropic-key", baseUrl: "https://api.anthropic.com/v1/messages", model: "claude-haiku-4-5" },
    openai: { apiKey: "openai-key", baseUrl: "https://api.openai.com/v1/chat/completions", model: "gpt-5.4-mini" },
    gemini: { apiKey: "", baseUrl: "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent", model: "gemini-2.5-flash" },
  },
});

describe("KairoSettingsSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(SecureStore.getItemAsync).mockResolvedValue(null);
    vi.mocked(SecureStore.setItemAsync).mockResolvedValue(undefined);
  });

  it("shows loading skeleton until SecureStore resolves and toggles advanced fields", async () => {
    let resolveLoad!: (v: string | null) => void;
    vi.mocked(SecureStore.getItemAsync).mockReturnValueOnce(new Promise((r) => { resolveLoad = r; }));
    const onFieldFocus = vi.fn();
    render(<KairoSettingsSection onFieldFocus={onFieldFocus} />);

    expect(screen.getByTestId("kairo-skeleton")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /save kairo configuration/i })).toBeNull();
    await act(async () => resolveLoad(null));

    fireEvent.click(screen.getByRole("button", { name: /edit anthropic provider profile/i }));
    expect(screen.queryByText("Endpoint URL")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /show advanced kairo settings/i }));
    expect(screen.getByText("Endpoint URL")).toBeTruthy();

    for (const field of screen.getAllByRole("textbox")) fireEvent.focus(field);
    expect(onFieldFocus.mock.calls).toEqual([["apiKey"], ["baseUrl"], ["model"]]);
  });

  it("saves, clears, and surfaces storage errors without marking unsaved drafts configured", async () => {
    render(<KairoSettingsSection />);
    await waitFor(() => expect(screen.queryByTestId("kairo-skeleton")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: /edit anthropic provider profile/i }));
    expect(screen.getByRole("button", { name: /clear kairo configuration/i }).getAttribute("aria-disabled")).toBe("true");

    fireEvent.change(screen.getByPlaceholderText("Paste API key"), { target: { value: "anthropic-key" } });
    expect(screen.queryByText("Configured")).toBeNull();

    vi.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error("keychain"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /save kairo configuration/i })); });
    expect(screen.getByText("Could not save Kairo settings.")).toBeTruthy();

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /save kairo configuration/i })); });
    expect(screen.getByRole("button", { name: /save kairo configuration/i }).textContent).toBe("Saved");
  });

  it("persists default provider changes and surfaces clear errors", async () => {
    vi.mocked(SecureStore.getItemAsync).mockImplementation(async (k) => (k === "pravah_kairo_settings_v2" ? multiConfig : null));
    render(<KairoSettingsSection />);
    await waitFor(() => expect(screen.queryByTestId("kairo-skeleton")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: /choose default kairo provider/i }));
    await act(async () => { fireEvent.click(screen.getByRole("radio", { name: /set openai as the default provider/i })); });
    const saved = vi.mocked(SecureStore.setItemAsync).mock.calls.find(([k]) => k === "pravah_kairo_settings_v2")?.[1];
    expect(JSON.parse(saved as string).defaultProvider).toBe("openai");

    fireEvent.click(screen.getByRole("button", { name: /edit anthropic provider profile/i }));
    vi.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error("keychain"));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /clear kairo configuration/i })); });
    await waitFor(() => expect(screen.getByText("Could not clear Anthropic settings.")).toBeTruthy());
  });
});
