import React, { useEffect } from 'react';
import { Route, Routes, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { onUnauthorized } from './api/client';
import { useSessionQuery } from './api/queries';
import { LiveProvider } from './live/LiveProvider';
import { AppShell } from './layout/AppShell';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { MachinesPage } from './pages/MachinesPage';
import { MachineDetailPage } from './pages/MachineDetailPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { ProcessesPage } from './pages/ProcessesPage';
import { DockerPage } from './pages/DockerPage';
import { AlertsPage } from './pages/AlertsPage';
import { SettingsPage } from './pages/SettingsPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { Button, Card } from './components/ui';
import { Activity } from 'lucide-react';

function Splash(): React.JSX.Element {
  return (
    <div className="flex min-h-screen items-center justify-center bg-bg-base">
      <div className="flex items-center gap-3 text-ink-secondary">
        <div className="flex size-10 items-center justify-center rounded-inner bg-accent-soft text-accent">
          <Activity className="size-5 animate-pulse" aria-hidden="true" />
        </div>
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-accent">Homelab</p>
          <p className="text-sm font-semibold text-ink-primary">Checking private session…</p>
        </div>
      </div>
    </div>
  );
}

function SessionError({ onRetry }: { onRetry: () => void }): React.JSX.Element {
  return (
    <div className="flex min-h-screen items-center justify-center bg-bg-base px-4">
      <Card className="w-full max-w-md p-6">
        <h1 className="text-lg font-bold text-ink-primary">Dashboard server unreachable</h1>
        <p className="mt-2 text-sm leading-6 text-ink-secondary">
          The browser could not reach the dashboard BFF. Check the local service and Nginx, then
          retry.
        </p>
        <Button variant="primary" className="mt-4" onClick={onRetry}>
          Retry
        </Button>
      </Card>
    </div>
  );
}

export function App(): React.JSX.Element {
  const session = useSessionQuery();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  useEffect(
    () =>
      onUnauthorized(() => {
        queryClient.clear();
        queryClient.setQueryData(['session'], {
          authenticated: false,
          configured: true,
        });
        navigate('/', { replace: true });
      }),
    [navigate, queryClient],
  );

  if (session.isPending) return <Splash />;
  if (session.isError) {
    return (
      <SessionError
        onRetry={() => {
          void session.refetch();
        }}
      />
    );
  }
  if (!session.data?.authenticated) {
    return <LoginPage session={session.data ?? { authenticated: false, configured: false }} />;
  }

  return (
    <LiveProvider>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<OverviewPage />} />
          <Route path="machines" element={<MachinesPage />} />
          <Route path="machines/:nodeId" element={<MachineDetailPage />} />
          <Route path="analytics" element={<AnalyticsPage />} />
          <Route path="processes" element={<ProcessesPage />} />
          <Route path="docker" element={<DockerPage />} />
          <Route path="alerts" element={<AlertsPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </LiveProvider>
  );
}
