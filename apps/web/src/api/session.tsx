import { ClerkProvider, useAuth, useClerk } from '@clerk/react';
import { useQueryClient } from '@tanstack/react-query';
import type { components, TroupeClient } from '@troupe/client';
import {
  createContext,
  Fragment,
  type ReactNode,
  use,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { useNavigate } from 'react-router';
import { clerkClient, devClient } from './clients';
import { createDevUsers, type DevUsers, KNOWN_KEY } from './dev-users';

export type SignIn = components['schemas']['SignIn'];

/** Who is using the web app, and the typed client that signs their requests in. */
export interface Session {
  /** How the API signs people in (`GET /api/v1/meta`). */
  readonly mode: SignIn['mode'];
  /**
   * Who is signed in: a development user's name, or Clerk's user id. Null when nobody is, and
   * undefined until Clerk knows.
   */
  readonly who: string | null | undefined;
  readonly client: TroupeClient;
  readonly signOut: () => Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = use(SessionContext);
  if (!session) throw new Error('useSession() needs a <SessionProvider> above it.');
  return session;
}

/**
 * Signs people in the way the API does: development sign-in with its person switcher, or Clerk.
 * Everything under it starts afresh when the person changes, so nothing typed or loaded for one
 * person ever shows for another.
 */
export function SessionProvider(props: {
  readonly signIn: SignIn;
  readonly apiUrl: string;
  readonly children: ReactNode;
}) {
  const { signIn, apiUrl, children } = props;
  if (signIn.mode === 'dev') return <DevSession apiUrl={apiUrl}>{children}</DevSession>;
  return (
    <ClerkSession apiUrl={apiUrl} publishableKey={signIn.publishableKey}>
      {children}
    </ClerkSession>
  );
}

function Scoped(props: { readonly session: Session; readonly children: ReactNode }) {
  const { session, children } = props;
  return (
    <SessionContext value={session}>
      <Fragment key={session.who ?? ''}>{children}</Fragment>
    </SessionContext>
  );
}

let devUsersOfThisTab: DevUsers | null = null;

/** The development users of this tab, made once. Storage can be missing, as in a sandboxed frame. */
export function devUsers(): DevUsers {
  if (!devUsersOfThisTab) {
    const storage = (name: 'sessionStorage' | 'localStorage') => {
      try {
        return window[name];
      } catch {
        return null;
      }
    };
    devUsersOfThisTab = createDevUsers(storage('sessionStorage'), storage('localStorage'));
  }
  return devUsersOfThisTab;
}

/** The people picked on this browser, kept up to date across tabs. */
export function useDevUsers(): {
  readonly current: string | null;
  readonly known: readonly string[];
} {
  const users = devUsers();
  const current = useSyncExternalStore(users.subscribe, users.current);
  const known = useSyncExternalStore(users.subscribe, users.known);
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === KNOWN_KEY || event.key === null) users.refresh();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [users]);
  return { current, known };
}

function DevSession(props: { readonly apiUrl: string; readonly children: ReactNode }) {
  const { apiUrl, children } = props;
  const queryClient = useQueryClient();
  const { current } = useDevUsers();
  const [client] = useState(() => devClient(apiUrl, devUsers()));
  const session = useMemo<Session>(
    () => ({
      mode: 'dev',
      who: current,
      client,
      signOut: () => {
        devUsers().signOut();
        queryClient.clear();
        return Promise.resolve();
      },
    }),
    [current, client, queryClient],
  );
  return <Scoped session={session}>{children}</Scoped>;
}

function ClerkSession(props: {
  readonly apiUrl: string;
  readonly publishableKey: string;
  readonly children: ReactNode;
}) {
  const { apiUrl, publishableKey, children } = props;
  const navigate = useNavigate();
  return (
    <ClerkProvider
      publishableKey={publishableKey}
      routerPush={(to) => navigate(to)}
      routerReplace={(to) => navigate(to, { replace: true })}
      signInUrl="/sign-in"
      signUpUrl="/sign-in"
      afterSignOutUrl="/sign-in"
    >
      <ClerkSignedIn apiUrl={apiUrl}>{children}</ClerkSignedIn>
    </ClerkProvider>
  );
}

function ClerkSignedIn(props: { readonly apiUrl: string; readonly children: ReactNode }) {
  const { apiUrl, children } = props;
  const clerk = useClerk();
  const { isLoaded, isSignedIn, userId } = useAuth();
  const queryClient = useQueryClient();
  const [client] = useState(() => clerkClient(apiUrl, () => clerk.session?.getToken() ?? null));
  const who = !isLoaded ? undefined : isSignedIn ? userId : null;
  const session = useMemo<Session>(
    () => ({
      mode: 'clerk',
      who,
      client,
      signOut: async () => {
        await clerk.signOut();
        queryClient.clear();
      },
    }),
    [who, client, clerk, queryClient],
  );
  return <Scoped session={session}>{children}</Scoped>;
}
