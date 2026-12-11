import { QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router';
import { signInPath } from './api/next';
import { makeQueryClient, useMeta } from './api/queries';
import { SessionProvider, useSession } from './api/session';
import { API_URL } from './env';
import { Splash } from './screens/auth-page';
import { SsoCallback } from './screens/clerk-sign-in';
import { NotFound } from './screens/not-found';
import { ProjectsScreen } from './screens/projects';
import { SignInScreen } from './screens/sign-in';
import { Unreachable } from './screens/unreachable';

export function App() {
  const [queryClient] = useState(makeQueryClient);
  return (
    <BrowserRouter>
      <QueryClientProvider client={queryClient}>
        <Boot />
      </QueryClientProvider>
    </BrowserRouter>
  );
}

/** Asks the API how people sign in (`GET /api/v1/meta`), then starts the app that way. */
function Boot() {
  const meta = useMeta();
  if (meta.isPending) return <Splash />;
  if (meta.isError) {
    return (
      <Unreachable apiUrl={API_URL} retrying={meta.isFetching} retry={() => void meta.refetch()} />
    );
  }
  const { signIn } = meta.data;
  return (
    <SessionProvider signIn={signIn} apiUrl={API_URL}>
      <Routes>
        <Route path="/sign-in" element={<SignInScreen />} />
        <Route
          path="/sso-callback"
          element={signIn.mode === 'clerk' ? <SsoCallback /> : <Navigate to="/" replace />}
        />
        <Route element={<SignedIn />}>
          <Route index element={<ProjectsScreen />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
    </SessionProvider>
  );
}

/** Pages for signed-in people: anyone else signs in first, then comes back here. */
function SignedIn() {
  const { who } = useSession();
  const location = useLocation();
  if (who === undefined) return <Splash />;
  if (who === null) {
    return <Navigate to={signInPath(`${location.pathname}${location.search}`)} replace />;
  }
  return <Outlet />;
}
