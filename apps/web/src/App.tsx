// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useEffect } from 'react';

import { AuditScreen } from './screens/AuditScreen';
import { ChatScreen } from './screens/ChatScreen';
import { JoinScreen } from './screens/JoinScreen';
import { LoginScreen } from './screens/LoginScreen';
import { ResetScreen } from './screens/ResetScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { SetupScreen } from './screens/SetupScreen';
import { UnlockScreen } from './screens/UnlockScreen';
import { WaitingScreen } from './screens/WaitingScreen';
import { isKnownRoute, navigate, useRoute, type Route } from './router';
import { AppProvider, useApp, type SessionState } from './state/app';

type Screen =
  | 'setup'
  | 'join'
  | 'reset'
  | 'login'
  | 'unlock'
  | 'waiting'
  | 'chat'
  | 'settings'
  | 'audit';

interface Decision {
  readonly screen: Screen | null;
  readonly to: string | null;
  readonly replace: boolean;
}

function redirect(to: string): Decision {
  return { screen: null, to, replace: true };
}

function show(screen: Screen): Decision {
  return { screen, to: null, replace: false };
}

function decide(
  route: Route,
  session: SessionState | null,
  setupRequired: boolean,
): Decision {
  if (!isKnownRoute(route.path)) {
    return redirect('/');
  }

  if (session !== null) {
    switch (route.path) {
      case '/login':
      case '/setup':
      case '/join':
      case '/reset':
      case '/':
        return redirect('/chat');
      case '/unlock':
        return show('unlock');
      case '/waiting':
        return show('waiting');
      case '/chat':
      case '/channels/:id':
        return show('chat');
      case '/settings':
        return show('settings');
      case '/audit':
        return session.account.role === 'admin'
          ? show('audit')
          : redirect('/chat');
    }
  } else {
    switch (route.path) {
      case '/setup':
        return show('setup');
      case '/join':
        return show('join');
      case '/reset':
        return show('reset');
      case '/login':
        return show('login');
      case '/':
        return redirect(setupRequired ? '/setup' : '/login');
      case '/unlock':
      case '/waiting':
      case '/chat':
      case '/channels/:id':
      case '/settings':
      case '/audit':
        return redirect('/login');
    }
  }

  return redirect('/');
}

function Redirecting() {
  return (
    <section className="card boot-card" role="status" aria-live="polite">
      <p className="loading-text">Redirecting…</p>
    </section>
  );
}

function AppRoutes() {
  const { session, setupRequired } = useApp();
  const route = useRoute();
  const decision = decide(route, session, setupRequired);

  useEffect(() => {
    if (decision.to !== null) {
      navigate(decision.to, { replace: decision.replace });
    }
  }, [decision.replace, decision.to]);

  switch (decision.screen) {
    case 'setup':
      return <SetupScreen />;
    case 'join':
      return <JoinScreen />;
    case 'reset':
      return <ResetScreen />;
    case 'login':
      return <LoginScreen />;
    case 'unlock':
      return <UnlockScreen />;
    case 'waiting':
      return <WaitingScreen />;
    case 'chat':
      return <ChatScreen />;
    case 'settings':
      return <SettingsScreen />;
    case 'audit':
      return <AuditScreen />;
    default:
      return <Redirecting />;
  }
}

export function App() {
  return (
    <main className="shell">
      <AppProvider>
        <AppRoutes />
      </AppProvider>
    </main>
  );
}
