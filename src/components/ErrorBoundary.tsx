import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}
interface State {
  error: Error | null;
}

/**
 * Last line of defence. Orbis is one WebGL canvas and a pile of async data; a
 * throw anywhere below this previously produced a white screen with no way out.
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Orbis crashed:', error, info.componentStack);
  }

  private readonly reload = () => globalThis.location.reload();

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="fatal" role="alert">
        <div className="fatal-inner">
          <p className="fatal-mark" aria-hidden="true">◍</p>
          <h1 className="fatal-title">The globe stopped spinning</h1>
          <p className="fatal-body">
            Something broke while rendering Earth. Reloading usually fixes it — if it keeps happening,
            your browser may not support the 3D features Orbis needs.
          </p>
          <button className="btn-gradient fatal-btn" onClick={this.reload} type="button">
            Reload Orbis
          </button>
          <details className="fatal-details">
            <summary>Technical details</summary>
            <pre>{error.message}</pre>
          </details>
        </div>
      </div>
    );
  }
}
