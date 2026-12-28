import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Play } from "./Play";

const appState = vi.hoisted(() => ({
  refreshWallet: vi.fn(),
}));

vi.mock("../context/AppContext", () => ({
  useApp: () => appState,
}));

beforeEach(() => {
  appState.refreshWallet.mockReset().mockResolvedValue(undefined);
});

describe("Play page", () => {
  it("refreshes live wallet and renders Create, Join, and Strategy Practice without In-Progress Tables", () => {
    render(
      <MemoryRouter>
        <Play />
      </MemoryRouter>,
    );

    expect(appState.refreshWallet).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("link", { name: /Create Game/i }).getAttribute("href"),
    ).toBe("/game/create");
    expect(
      screen.getByRole("link", { name: /Join Game/i }).getAttribute("href"),
    ).toBe("/game/join");
    expect(
      screen
        .getByRole("link", { name: /Strategy Practice/i })
        .getAttribute("href"),
    ).toBe("/table?mode=practice");
    expect(screen.queryByText(/Tables in Progress/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Concede" })).toBeNull();
  });
});
