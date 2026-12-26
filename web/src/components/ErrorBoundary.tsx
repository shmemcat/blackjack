import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: "",
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || "An unexpected error occurred.",
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Render the recovery UI cleanly instead of crashing the page tree.
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleGoHome = () => {
    const base = import.meta.env.BASE_URL || "/";
    window.location.assign(base);
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.fallback) {
      return this.props.fallback;
    }

    return (
      <div className="error-boundary-shell">
        <div className="error-boundary-card" role="alert">
          <h1>Something went wrong</h1>
          <p className="error-boundary-copy">
            Blackjack hit an unexpected snag while rendering this view. Your
            server-saved tables and account progress are safe.
          </p>
          {this.state.errorMessage && (
            <p className="error-boundary-detail">{this.state.errorMessage}</p>
          )}
          <div className="btn-stack error-boundary-actions">
            <button
              type="button"
              className="btn"
              onClick={this.handleReload}
            >
              <span className="btn-shine" aria-hidden="true" />
              <span className="btn-label">Reload Page</span>
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={this.handleGoHome}
            >
              <span className="btn-shine" aria-hidden="true" />
              <span className="btn-label">Home</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
