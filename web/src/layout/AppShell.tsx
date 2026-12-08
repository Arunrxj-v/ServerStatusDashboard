import React, { useEffect, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import {
  Activity,
  Bell,
  Boxes,
  ChartNoAxesCombined,
  LayoutDashboard,
  ListTree,
  LogOut,
  Menu,
  Server,
  Settings,
  ShieldCheck,
  Wifi,
  X,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { useHealth, useOverview, useSessionQuery } from '../api/queries';
import { useNow } from '../hooks/useNow';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useLive } from '../live/context';
import { Badge, Button, StatusDot } from '../components/ui';
import { cn } from '../lib/cn';
import { formatAge, formatClock, parseTimestamp } from '../lib/format';

const NAV: ReadonlyArray<{ to: string; label: string; icon: LucideIcon; end?: boolean }> = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/machines', label: 'Machines', icon: Server },
  { to: '/analytics', label: 'Analytics', icon: ChartNoAxesCombined },
  { to: '/processes', label: 'Processes', icon: ListTree },
  { to: '/docker', label: 'Docker', icon: Boxes },
  { to: '/alerts', label: 'Alerts', icon: Bell },
  { to: '/settings', label: 'Settings', icon: Settings },
] as const;

function pageTitle(pathname: string): string {
  if (pathname.startsWith('/machines/')) return 'Machine details';
  return NAV.find((item) => (item.end ? pathname === item.to : pathname.startsWith(item.to)))?.label || 'Overview';
}

function Brand(): React.JSX.Element {
  return (
    <div className="flex items-center gap-3">
      <div className="flex size-9 items-center justify-center rounded-inner bg-accent-soft text-accent">
        <Activity className="size-5" aria-hidden="true" />
      </div>
      <div className="min-w-0">
        <p className="text-[9px] font-bold uppercase tracking-[0.18em] text-accent">Homelab</p>
        <p className="truncate text-sm font-bold tracking-tight text-ink-primary">Monitor</p>
      </div>
    </div>
  );
}

export function AppShell(): React.JSX.Element {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const location = useLocation();
  const queryClient = useQueryClient();
  const session = useSessionQuery();
  const health = useHealth();
  const overview = useOverview();
  const live = useLive();
  const now = useNow(5000);
  const isDesktop = useMediaQuery('(min-width: 1024px)');

  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  const gatewayTone = health.isError ? 'critical' : health.data ? 'healthy' : 'neutral';
  const gatewayWord = health.isError ? 'unreachable' : health.data ? 'reachable' : 'checking';
  const stalled =
    live.state === 'connected' &&
    live.lastMessageAt !== null &&
    now - live.lastMessageAt > 60_000;
  const liveTone =
    stalled
      ? 'warning'
      : live.state === 'connected'
        ? 'healthy'
        : live.state === 'reconnecting' || live.state === 'connecting'
          ? 'warning'
          : 'critical';
  const liveWord = stalled
    ? 'stalled'
    : live.state === 'connected'
      ? 'live updates'
      : live.state === 'reconnecting'
        ? 'reconnecting'
        : live.state === 'connecting'
          ? 'connecting'
          : 'offline';

  const lastSyncMs = parseTimestamp(overview.data?.gateway_time);
  const lastSync = lastSyncMs
    ? formatAge(Math.max(0, (now - lastSyncMs) / 1000))
    : 'no sync yet';

  async function logout(): Promise<void> {
    try {
      await api.logout();
      queryClient.clear();
      queryClient.setQueryData(['session'], {
        authenticated: false,
        configured: session.data?.configured ?? true,
      });
    } catch {
      // Keep the local session if the server did not confirm logout.
    }
  }

  return (
    <div className="min-h-screen bg-bg-base text-ink-primary">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-button focus:bg-accent focus:px-4 focus:py-2 focus:text-bg-base"
      >
        Skip to content
      </a>

      {drawerOpen ? (
        <button
          type="button"
          aria-label="Close navigation"
          className="fixed inset-0 z-30 bg-black/60 backdrop-blur-sm lg:hidden"
          onClick={() => setDrawerOpen(false)}
        />
      ) : null}

      <aside
        id="primary-navigation"
        aria-hidden={!isDesktop && !drawerOpen ? true : undefined}
        inert={!isDesktop && !drawerOpen ? true : undefined}
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex w-[248px] flex-col border-r border-line-subtle bg-bg-surface transition-transform duration-200 lg:translate-x-0',
          drawerOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex h-16 items-center justify-between border-b border-line-subtle px-5">
          <Brand />
          <button
            type="button"
            aria-label="Close navigation"
            className="text-ink-secondary lg:hidden"
            onClick={() => setDrawerOpen(false)}
          >
            <X className="size-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4" aria-label="Primary">
          <ul className="space-y-1">
            {NAV.map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.to}>
                  <Link
                    to={item.to}
                    aria-current={
                      (item.end ? location.pathname === item.to : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`))
                        ? 'page'
                        : undefined
                    }
                    className={cn(
                      'flex min-h-11 items-center gap-3 rounded-button px-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                      (item.end ? location.pathname === item.to : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`))
                        ? 'bg-accent-soft text-accent'
                        : 'text-ink-secondary hover:bg-bg-elevated hover:text-ink-primary',
                    )}
                  >
                    <Icon className="size-[18px] shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="space-y-3 border-t border-line-subtle p-4">
          <div className="rounded-inner border border-line-subtle bg-bg-base p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-ink-muted">Session</span>
              <ShieldCheck className="size-4 text-status-healthy" aria-hidden="true" />
            </div>
            <p className="mt-1 text-xs text-ink-secondary">Private tailnet dashboard</p>
            <p className="mt-1 text-[10px] text-ink-muted">
              {session.data?.expiresAt
                ? `expires ${formatClock(session.data.expiresAt)}`
                : 'server-side session'}
            </p>
          </div>
          <Button variant="ghost" className="w-full justify-start" onClick={() => void logout()}>
            <LogOut className="size-4" aria-hidden="true" />
            Disconnect
          </Button>
        </div>
      </aside>

      <div className="lg:pl-[248px]">
        <header className="sticky top-0 z-20 border-b border-line-subtle bg-bg-base/90 backdrop-blur">
          <div className="flex min-h-16 items-center gap-3 px-4 sm:px-6">
            <button
              type="button"
              aria-label="Open navigation"
              aria-expanded={drawerOpen}
              aria-controls="primary-navigation"
              className="inline-flex size-11 items-center justify-center rounded-button border border-line-subtle bg-bg-surface text-ink-secondary lg:hidden"
              onClick={() => setDrawerOpen(true)}
            >
              <Menu className="size-5" />
            </button>
            <div className="min-w-0 flex-1">
              <p className="text-[9px] font-bold uppercase tracking-[0.16em] text-ink-muted">Homelab Monitor</p>
              <p className="truncate text-sm font-bold text-ink-primary">{pageTitle(location.pathname)}</p>
            </div>
            <div className="hidden items-center gap-2 md:flex">
              <Badge tone={gatewayTone} dot>
                gateway {gatewayWord}
              </Badge>
              <Badge tone={liveTone} dot>
                {liveWord}
              </Badge>
              <span className="inline-flex items-center gap-1.5 rounded-chip border border-line-subtle bg-bg-surface px-2 py-1 text-[10px] font-semibold text-ink-secondary">
                <Wifi className="size-3" aria-hidden="true" />
                synced {lastSync}
              </span>
            </div>
            <div className="flex items-center gap-1.5 md:hidden">
              <Badge tone={gatewayTone} dot>
                {gatewayWord}
              </Badge>
              <Badge tone={liveTone} dot>
                {liveWord}
              </Badge>
            </div>
          </div>
          {live.state !== 'connected' ? (
            <div className="flex items-center gap-2 border-t border-status-warning/20 bg-status-warning/10 px-4 py-2 text-xs text-status-warning sm:px-6">
              <StatusDot tone="warning" />
              Live WebSocket is {liveWord}; REST polling is active and freshness is still computed from gateway timestamps.
            </div>
          ) : null}
        </header>

        <main id="main" className="mx-auto w-full max-w-[1480px] px-4 py-6 sm:px-6 lg:py-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
