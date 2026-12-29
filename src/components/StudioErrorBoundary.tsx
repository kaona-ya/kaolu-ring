import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { ST } from "../core/i18nStudio";
import type { SupportedLocale } from "../types/wheel";

interface Props {
  locale: SupportedLocale;
  /** A new value (another page) tries again. */
  resetKey: string;
  children: ReactNode;
}

/** A page that fails shows a sentence and a button; the menu and the other pages keep working. */
export class StudioErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[studio]", error.message, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    if (prev.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { locale } = this.props;
    return (
      <div className="k-card p-5 max-w-lg space-y-3.5" role="alert">
        <div>
          <h2 className="text-sm font-semibold text-[var(--k-fg)]">{ST(locale, "ui.pageFailed")}</h2>
          <p className="text-xs text-[var(--k-dim)] mt-1">{ST(locale, "ui.pageFailedText")}</p>
        </div>
        <button type="button" className="k-liquid k-liquid--accent k-liquid--sm" onClick={() => this.setState({ failed: false })}>
          <span className="k-lab">{ST(locale, "ui.retry")}</span>
        </button>
      </div>
    );
  }
}
