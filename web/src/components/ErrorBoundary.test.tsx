import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

function Boom({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error("Simulated render crash");
  }
  return <p>Healthy content</p>;
}

describe("ErrorBoundary", () => {
  it("renders children normally when no error occurs", () => {
    render(
      <ErrorBoundary>
        <Boom shouldThrow={false} />
      </ErrorBoundary>,
    );
    expect(screen.getByText("Healthy content")).toBeTruthy();
  });

  it("renders a styled recovery UI when a child throws", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <ErrorBoundary>
          <Boom shouldThrow />
        </ErrorBoundary>,
      );
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toContain("Something went wrong");
      expect(alert.textContent).toContain("Simulated render crash");
      expect(
        screen.getByRole("button", { name: "Reload Page" }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Home" })).toBeTruthy();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("supports a custom fallback node", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <ErrorBoundary fallback={<div role="alert">Custom fallback</div>}>
          <Boom shouldThrow />
        </ErrorBoundary>,
      );
      expect(screen.getByRole("alert").textContent).toBe("Custom fallback");
    } finally {
      errorSpy.mockRestore();
    }
  });
});
