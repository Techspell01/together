import { useSyncExternalStore } from "react";

/**
 * Tiny observable state container for logic that lives outside React.
 * Every `set` makes a new snapshot object, which is what
 * useSyncExternalStore uses to decide whether to re-render.
 */
export class Store<T extends object> {
  private readonly listeners = new Set<() => void>();

  constructor(protected state: T) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): T => this.state;

  protected set(patch: Partial<T>): void {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }
}

export function useStore<T extends object>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
