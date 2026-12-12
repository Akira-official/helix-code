/**
 * The desktop shell, when there is one.
 *
 * Helix runs identically in a browser tab and in its own window; this is the
 * small surface the window adds — a native folder picker and a menu bar — and
 * every call is a no-op in a browser, so nothing has to branch on it.
 */
export interface DesktopBridge {
  version: string;
  chooseFolder(): Promise<void>;
  onSetCwd(handler: (path: string) => void): () => void;
  onNewSession(handler: () => void): () => void;
  onSettings(handler: () => void): () => void;
}

declare global {
  interface Window {
    helixDesktop?: DesktopBridge;
  }
}

export const desktop = (): DesktopBridge | undefined => window.helixDesktop;

export const isDesktop = () => Boolean(window.helixDesktop);

const noop = () => () => {};

/** Subscribe to a shell event, or to nothing at all in a browser. */
export const onDesktop = <K extends "onSetCwd" | "onNewSession" | "onSettings">(
  event: K,
  handler: Parameters<NonNullable<DesktopBridge[K]>>[0],
): (() => void) => (window.helixDesktop?.[event] as any ?? noop)(handler);
