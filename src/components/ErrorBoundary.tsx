import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { reportClientError } from '../lib/api';

interface BoundaryProps {
  moduleName: string;
  children: React.ReactNode;
  isGlobal?: boolean;
}

interface BoundaryState {
  hasError: boolean;
}

export class IsolatedErrorBoundary extends React.Component<BoundaryProps, BoundaryState> {
  constructor(props: BoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): BoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    reportClientError(this.props.moduleName, error, {
      componentStack: info.componentStack?.slice(0, 1200) || null,
      isGlobal: Boolean(this.props.isGlobal),
    });
  }

  handleRetry = () => {
    this.setState({ hasError: false });
  };

  render() {
    if (this.state.hasError) {
      if (this.props.isGlobal) {
        return (
          <div className="min-h-screen bg-[var(--bg-canvas)] flex items-center justify-center p-6">
            <div className="max-w-md w-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 text-center space-y-4">
              <div className="w-11 h-11 rounded-lg bg-[var(--warning-bg)] text-[var(--warning-text)] flex items-center justify-center mx-auto">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <h1 className="text-lg font-semibold text-[var(--text-primary)]">Something interrupted this view</h1>
              <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                This screen encountered an unexpected issue and has been safely isolated. Our team has logged the event.
              </p>
              <button
                type="button"
                onClick={this.handleRetry}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--accent-primary)] text-[var(--text-on-accent)] text-sm font-medium hover:bg-[var(--accent-hover)] transition-colors min-h-[44px]"
              >
                <RotateCcw className="w-4 h-4" />
                Reload Screen
              </button>
            </div>
          </div>
        );
      }

      return (
        <div className="bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-[var(--warning-bg)] text-[var(--warning-text)] flex items-center justify-center shrink-0 mt-0.5">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">Module temporarily unavailable</h3>
              <p className="text-sm text-[var(--text-secondary)] mt-0.5">
                This section hit a problem, while the rest of your workspace continues running normally.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={this.handleRetry}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] text-sm font-medium hover:bg-[var(--bg-surface-muted)] transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
          >
            <RotateCcw className="w-4 h-4" />
            Retry
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
