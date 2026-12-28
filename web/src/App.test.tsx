import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { ThemeProvider } from "./context/ThemeContext";
import { DEFAULT_USER_OPTIONS, type DemoUser } from "./lib/mockData";

const appState = {
  user: null as DemoUser | null,
  authLoading: true,
  walletLoading: true,
  signIn: vi.fn(),
  signOut: vi.fn(),
  updateProfile: vi.fn(),
  deleteAccount: vi.fn(),
  refreshAccount: vi.fn(),
  wallet: null,
  refreshWallet: vi.fn(),
  setWalletFromServer: vi.fn(),
  claimDaily: vi.fn(),
  registerNavigationGuard: vi.fn(() => () => {}),
  requestGuardedNavigation: vi.fn(() => true),
  options: DEFAULT_USER_OPTIONS,
  updateOptions: vi.fn(),
  sfxVolume: 0.7,
  sfxMuted: false,
  setSfxVolume: vi.fn(),
  toggleSfxMuted: vi.fn(),
  musicVolume: 0.25,
  musicMuted: false,
  setMusicVolume: vi.fn(),
  toggleMusicMuted: vi.fn(),
  toasts: [],
  pushToast: vi.fn(),
  dismissToast: vi.fn(),
};

let tableMountCount = 0;

vi.mock("./context/AppContext", () => ({
  useApp: () => appState,
}));

vi.mock("./pages/TablePage", async () => {
  const { useEffect } = await import("react");
  return {
    TablePage: function MockTablePage() {
      useEffect(() => {
        tableMountCount += 1;
      }, []);
      return <div data-testid="mock-table">Table</div>;
    },
  };
});

const alice: DemoUser = {
  id: "alice-1",
  name: "Alice",
  email: "alice@example.com",
  emailVerified: true,
  profileIcon: "crown",
  memberSince: "",
};

const bob: DemoUser = {
  id: "bob-2",
  name: "Bob",
  email: "bob@example.com",
  emailVerified: true,
  profileIcon: "cat",
  memberSince: "",
};

beforeEach(() => {
  appState.user = null;
  appState.authLoading = true;
  tableMountCount = 0;
});

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ThemeProvider>
        <App />
      </ThemeProvider>
    </MemoryRouter>,
  );
}

describe("App route stability", () => {
  it("keeps the landing page mounted when initial auth resolves and when accounts change", () => {
    const { container, rerender } = renderAt("/");

    const initialSection = container.querySelector("section.home-page");
    expect(initialSection).not.toBeNull();
    expect(screen.getByText("Guest")).toBeTruthy();

    appState.user = alice;
    appState.authLoading = false;
    rerender(
      <MemoryRouter initialEntries={["/"]}>
        <ThemeProvider>
          <App />
        </ThemeProvider>
      </MemoryRouter>,
    );

    expect(container.querySelector("section.home-page")).toBe(initialSection);
    expect(screen.getByText("Alice")).toBeTruthy();

    appState.user = null;
    rerender(
      <MemoryRouter initialEntries={["/"]}>
        <ThemeProvider>
          <App />
        </ThemeProvider>
      </MemoryRouter>,
    );

    expect(container.querySelector("section.home-page")).toBe(initialSection);
    expect(screen.getByText("Guest")).toBeTruthy();
  });

  it("does not remount TablePage on initial auth hydration, but remounts on subsequent account switches", () => {
    const { rerender } = renderAt("/room/ABCDEF");
    expect(screen.getByTestId("mock-table")).toBeTruthy();
    expect(tableMountCount).toBe(1);

    // Initial session hydration finishes as Alice: keep live table mounted
    appState.user = alice;
    appState.authLoading = false;
    rerender(
      <MemoryRouter initialEntries={["/room/ABCDEF"]}>
        <ThemeProvider>
          <App />
        </ThemeProvider>
      </MemoryRouter>,
    );
    expect(tableMountCount).toBe(1);

    // Subsequent account switch to Bob: remount table to clear Alice's state
    appState.user = bob;
    rerender(
      <MemoryRouter initialEntries={["/room/ABCDEF"]}>
        <ThemeProvider>
          <App />
        </ThemeProvider>
      </MemoryRouter>,
    );
    expect(tableMountCount).toBe(2);
  });
});
