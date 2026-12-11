import { QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router';
import { signInPath } from './api/next';
import { makeQueryClient, useMe, useMeta } from './api/queries';
import { SessionProvider, useSession } from './api/session';
import { API_URL } from './env';
import { Splash } from './screens/auth-page';
import { SsoCallback } from './screens/clerk-sign-in';
import { NotFound } from './screens/not-found';
import { NewPitch } from './screens/new-pitch';
import { HomeScreen } from './screens/projects';
import { PublicPageScreen } from './screens/public-page';
import { SignInScreen } from './screens/sign-in';
import { WelcomeScreen } from './screens/welcome';
import { Unreachable } from './screens/unreachable';
import { Workspace } from './screens/workspace/frame';
import { BoardView } from './screens/workspace/board';
import { CreditsScreen } from './screens/credits';
import { NotificationsScreen } from './screens/notifications';
import { ChatView } from './screens/workspace/chat';
import { CostsView } from './screens/workspace/costs';
import { MoneyView } from './screens/workspace/money';
import { ApplicationsView, PageView, PeopleView } from './screens/workspace/people';
import { TaskView } from './screens/workspace/task';
import { TermsView } from './screens/workspace/terms';
import { SettingsScreen } from './screens/settings';
import { InvitationsScreen } from './screens/invitations';
import { ShopScreen } from './screens/shop';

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
        <Route path="/p/:token" element={<PublicPageScreen />} />
        <Route path="/p/:token/shop" element={<ShopScreen />} />
        <Route element={<SignedIn />}>
          <Route index element={<HomeScreen />} />
          <Route path="/new" element={<NewPitch />} />
          <Route path="/projects/:projectId" element={<Workspace />}>
            <Route index element={<Navigate to="chat" replace />} />
            <Route path="chat" element={<ChatView />} />
            <Route path="board" element={<BoardView />} />
            <Route path="people" element={<PeopleView />} />
            <Route path="page" element={<PageView />} />
            <Route path="applications" element={<ApplicationsView />} />
            <Route path="terms" element={<TermsView />} />
            <Route path="tasks/:taskId" element={<TaskView />} />
            <Route path="costs" element={<CostsView />} />
            <Route path="costs/:costId" element={<CostsView />} />
            <Route path="money" element={<MoneyView />} />
          </Route>
          <Route path="/settings" element={<Navigate to="/settings/profile" replace />} />
          <Route path="/settings/:section" element={<SettingsScreen />} />
          <Route path="/notifications" element={<NotificationsScreen />} />
          <Route path="/welcome" element={<WelcomeScreen />} />
          <Route path="/credits" element={<CreditsScreen />} />
          <Route path="/invitations" element={<InvitationsScreen />} />
          <Route path="/invitations/claim" element={<InvitationsScreen />} />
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
  return <Onboarded />;
}

/** Someone new (no handle yet) goes through onboarding first, then on to where they were going. */
function Onboarded() {
  const me = useMe();
  const location = useLocation();
  if (!me.data) return me.isError ? <Outlet /> : <Splash />;
  if (!me.data.handle && location.pathname !== '/welcome') {
    return (
      <Navigate
        to={`/welcome?next=${encodeURIComponent(`${location.pathname}${location.search}`)}`}
        replace
      />
    );
  }
  return <Outlet />;
}
