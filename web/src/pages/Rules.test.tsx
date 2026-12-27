import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "../context/ThemeContext";
import { DEFAULT_USER_OPTIONS } from "../lib/mockData";
import { Rules } from "./Rules";

vi.mock("../context/AppContext", () => ({
  useApp: () => ({
    options: { ...DEFAULT_USER_OPTIONS },
  }),
}));

describe("Rules page", () => {
  it("lists basic strategy table rows from small to big", () => {
    render(
      <ThemeProvider>
        <MemoryRouter>
          <Rules />
        </MemoryRouter>
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Basic Strategy" }));

    const tables = screen.getAllByRole("table");
    expect(tables).toHaveLength(3);

    const rowHandsByTable = tables.map((table) =>
      Array.from(table.querySelectorAll("tbody th")).map((th) => th.textContent),
    );

    expect(rowHandsByTable).toEqual([
      ["8 or less", "9", "10", "11", "12", "13–14", "15", "16", "17", "18+"],
      ["A,2–A,3", "A,4–A,5", "A,6", "A,7", "A,8", "A,9"],
      ["2,2–3,3", "4,4", "5,5", "6,6", "7,7", "8,8", "9,9", "10,10", "A,A"],
    ]);
  });
});
