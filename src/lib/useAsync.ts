import { useCallback, useEffect, useState } from 'react';

export type AsyncState<T> =
  | { status: 'loading'; data: null; error: null }
  | { status: 'ok'; data: T; error: null }
  | { status: 'error'; data: null; error: Error };

const LOADING = { status: 'loading', data: null, error: null } as const;

/**
 * Runs `fn` whenever `deps` change and reports loading / ok / error.
 *
 * Orbis used to `catch` every fetch and return `null`, which made a dead network
 * indistinguishable from "no data here" — the dig panel confidently reported
 * "Open ocean" when reverse-geocoding had simply failed. Callers now have to
 * handle the error case explicitly.
 */
export function useAsync<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
): AsyncState<T> & { retry: () => void } {
  const [state, setState] = useState<AsyncState<T>>(LOADING);
  const [nonce, setNonce] = useState(0);
  const retry = useCallback(() => setNonce(n => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState(LOADING);

    fn(controller.signal).then(
      data => {
        if (active) setState({ status: 'ok', data, error: null });
      },
      (err: unknown) => {
        if (!active || controller.signal.aborted) return;
        setState({
          status: 'error',
          data: null,
          error: err instanceof Error ? err : new Error(String(err)),
        });
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  return { ...state, retry };
}
