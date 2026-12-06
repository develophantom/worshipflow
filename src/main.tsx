import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

interface ErrorBoundaryState {
  error: Error | null;
}

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("UI ErrorBoundary caught:", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            minHeight: "100vh",
            display: "grid",
            placeItems: "center",
            background: "#121212",
            color: "#ededed",
            padding: 24,
            fontFamily: "-apple-system, BlinkMacSystemFont, Inter, sans-serif",
          }}
        >
          <div
            style={{
              maxWidth: 520,
              width: "100%",
              background: "#1b1b1b",
              border: "1px solid rgba(229, 72, 77, 0.45)",
              borderRadius: 12,
              padding: 20,
            }}
          >
            <h2 style={{ margin: "0 0 8px", fontSize: 16, color: "#ededed" }}>
              Display Error Recovered
            </h2>
            <p style={{ margin: "0 0 12px", fontSize: 13, color: "#9a9a9a" }}>
              {this.state.error.message}
            </p>
            <button
              style={{
                background: "#5b6ff0",
                color: "#ffffff",
                border: "none",
                borderRadius: 6,
                padding: "8px 14px",
                fontWeight: 700,
                cursor: "pointer",
              }}
              onClick={() => this.setState({ error: null })}
            >
              Recover UI
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
