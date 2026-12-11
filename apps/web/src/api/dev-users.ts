/**
 * Development sign-in (#157): with the API in `AUTH_MODE=dev`, a request signs in as whoever its
 * `X-Dev-User` header names. Nothing is checked, which is why the API refuses that mode in
 * production. Each tab has its own person, so two windows can be two people side by side, and the
 * names used on this browser are remembered for the switcher.
 */

/** The API's rule for a development user's name. */
export const DEV_USER_PATTERN = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

/** A name as typed, the way the API takes it (trimmed, lowercase, without a leading @), or null. */
export function devName(typed: string): string | null {
  const name = typed.trim().replace(/^@+/, '').toLowerCase();
  return DEV_USER_PATTERN.test(name) ? name : null;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** This tab's person, in sessionStorage. */
export const CURRENT_KEY = 'troupe.devUser';
/** The person picked last on this browser, which a new tab starts as. */
export const LAST_KEY = 'troupe.devUser.last';
/** Everyone picked on this browser, most recent first. */
export const KNOWN_KEY = 'troupe.devUsers';
const MAX_KNOWN = 24;

export interface DevUsers {
  /** Who this tab's requests sign in as, or null. */
  readonly current: () => string | null;
  /** Everyone picked on this browser, most recent first. */
  readonly known: () => readonly string[];
  /** Signs this tab in as `name`, which must pass `devName`. */
  readonly signInAs: (name: string) => void;
  readonly signOut: () => void;
  /** Drops `name` from the remembered list. */
  readonly forget: (name: string) => void;
  /** Reads the remembered list again, after another tab changed it. */
  readonly refresh: () => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createDevUsers(tab: Store | null, browser: Store | null): DevUsers {
  let current = devName(read(tab, CURRENT_KEY) ?? read(browser, LAST_KEY) ?? '');
  let known = parseKnown(read(browser, KNOWN_KEY));
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const remember = (list: string[]) => {
    known = list;
    write(browser, KNOWN_KEY, JSON.stringify(list));
  };

  return {
    current: () => current,
    known: () => known,
    signInAs(typed) {
      const name = devName(typed);
      if (!name) throw new Error(`"${typed}" is not a development user's name.`);
      current = name;
      write(tab, CURRENT_KEY, name);
      write(browser, LAST_KEY, name);
      remember([name, ...known.filter((n) => n !== name)].slice(0, MAX_KNOWN));
      notify();
    },
    signOut() {
      current = null;
      write(tab, CURRENT_KEY, null);
      write(browser, LAST_KEY, null);
      notify();
    },
    forget(name) {
      remember(known.filter((n) => n !== name));
      notify();
    },
    refresh() {
      const next = parseKnown(read(browser, KNOWN_KEY));
      if (next.join() === known.join()) return;
      known = next;
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function read(store: Store | null, key: string): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Storage can be full or blocked: then the choice lasts until the page reloads. */
function write(store: Store | null, key: string, value: string | null): void {
  try {
    if (value === null) store?.removeItem(key);
    else store?.setItem(key, value);
  } catch {
    // Kept in memory only.
  }
}

function parseKnown(raw: string | null): string[] {
  try {
    const list: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(list)) return [];
    const names = list.filter(
      (n): n is string => typeof n === 'string' && DEV_USER_PATTERN.test(n),
    );
    return [...new Set(names)].slice(0, MAX_KNOWN);
  } catch {
    return [];
  }
}
