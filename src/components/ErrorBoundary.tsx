import { Component, type ErrorInfo, type ReactNode } from "react";

/** Shows what went wrong instead of a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Page crashed:", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <main className="min-h-screen bg-background px-5 py-10 text-foreground">
        <div className="mx-auto max-w-2xl rounded-2xl border border-destructive/50 bg-card p-6">
          <h1 className="text-xl font-bold">這個頁面發生錯誤</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            請把下面的文字複製或截圖給開發者，並按「重新載入」再試一次。
          </p>
          <pre className="mt-4 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-background p-3 text-xs">
            {error.name}: {error.message}
            {"\n\n"}
            {error.stack?.split("\n").slice(1, 8).join("\n")}
          </pre>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-primary-foreground"
          >
            重新載入
          </button>
        </div>
      </main>
    );
  }
}
