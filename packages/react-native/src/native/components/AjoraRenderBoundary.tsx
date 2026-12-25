import React from "react";

export interface AjoraRenderBoundaryProps {
  children: React.ReactNode;
  /** Shown instead of the children after one of them threw. */
  fallback: (error: unknown, retry: () => void) => React.ReactNode;
  onError?: (error: unknown, componentStack?: string | null) => void;
  /** Another value makes it try the children again. */
  resetKey?: unknown;
}

interface State {
  failure: { error: unknown } | null;
  resetKey: unknown;
}

/** Keeps a component that throws while rendering from taking the app down. */
export class AjoraRenderBoundary extends React.Component<
  AjoraRenderBoundaryProps,
  State
> {
  state: State = { failure: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { failure: { error } };
  }

  static getDerivedStateFromProps(
    { resetKey }: AjoraRenderBoundaryProps,
    state: State,
  ): Partial<State> | null {
    return resetKey === state.resetKey ? null : { failure: null, resetKey };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    this.props.onError?.(error, info.componentStack);
  }

  private retry = () => this.setState({ failure: null });

  render() {
    const { failure } = this.state;
    return failure
      ? this.props.fallback(failure.error, this.retry)
      : this.props.children;
  }
}
