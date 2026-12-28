import { Component, type ReactNode } from "react";
import { Icon } from "./Icon";

/** Keeps one broken renderer from blanking the app; shows what failed and lets the user retry. */
export class ErrorBoundary extends Component<{ children: ReactNode; label: string; compact?: boolean }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.warn(`[ekara] ${this.props.label} failed to render:`, error);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className={`render-error${this.props.compact ? " compact" : ""}`} role="alert">
        <Icon name="alert" size={14} />
        <span><b>{this.props.label}</b> could not be displayed: <code>{this.state.error.message}</code></span>
        <button type="button" className="btn ghost sm" onClick={() => this.setState({ error: null })}>Retry</button>
      </div>
    );
  }
}
