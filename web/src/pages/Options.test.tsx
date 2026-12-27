import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "../context/ThemeContext";
import { DEFAULT_USER_OPTIONS, type UserOptions } from "../lib/mockData";
import { Options } from "./Options";

const appState = vi.hoisted(() => ({
  user: null,
  options: {
    cardBack: "midnight-espresso",
    cardBackDisplay: "mine",
    showHandTotal: true,
    showPracticeStrategyChart: false,
    turnSoundEnabled: true,
    turnSoundChoice: "pop",
    turnSoundVolume: 0.65,
    motionOverride: false,
  } as UserOptions,
  updateOptions: vi.fn(),
}));

vi.mock("../context/AppContext", () => ({
  useApp: () => appState,
}));

beforeEach(() => {
  appState.options = { ...DEFAULT_USER_OPTIONS };
  appState.updateOptions.mockReset();
});

describe("Options — Practice Strategy Chart", () => {
  it("defaults to hiding the strategy chart in Strategy Practice and updates when toggled", () => {
    render(
      <ThemeProvider>
        <MemoryRouter>
          <Options />
        </MemoryRouter>
      </ThemeProvider>,
    );

    const hideRadio = screen.getByRole("radio", { name: /Hide chart/i });
    const showRadio = screen.getByRole("radio", { name: /Show chart/i });

    expect((hideRadio as HTMLInputElement).checked).toBe(true);
    expect((showRadio as HTMLInputElement).checked).toBe(false);

    fireEvent.click(showRadio);
    expect(appState.updateOptions).toHaveBeenCalledWith({
      showPracticeStrategyChart: true,
    });
  });

  it("reflects enabled state and allows switching back to hide", () => {
    appState.options = {
      ...DEFAULT_USER_OPTIONS,
      showPracticeStrategyChart: true,
    };

    render(
      <ThemeProvider>
        <MemoryRouter>
          <Options />
        </MemoryRouter>
      </ThemeProvider>,
    );

    const hideRadio = screen.getByRole("radio", { name: /Hide chart/i });
    const showRadio = screen.getByRole("radio", { name: /Show chart/i });

    expect((hideRadio as HTMLInputElement).checked).toBe(false);
    expect((showRadio as HTMLInputElement).checked).toBe(true);

    fireEvent.click(hideRadio);
    expect(appState.updateOptions).toHaveBeenCalledWith({
      showPracticeStrategyChart: false,
    });
  });
});
