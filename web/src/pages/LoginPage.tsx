import React, { useState } from 'react';
import { Activity, LockKeyhole, ServerCog, ShieldCheck, Wifi } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api/client';
import type { SessionInfo } from '../api/types';
import { Badge, Button, Card } from '../components/ui';
import { useHealth } from '../api/queries';

export function LoginPage({ session }: { session: SessionInfo }): React.JSX.Element {
  const queryClient = useQueryClient();
  const health = useHealth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function connect(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const next = await api.login();
      queryClient.setQueryData(['session'], next);
      await queryClient.invalidateQueries();
    } catch (failure) {
      setError(
        failure instanceof ApiError
          ? failure.message
          : 'The dashboard could not connect to the gateway.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-bg-base px-4 py-10">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-60"
        style={{
          background:
            'radial-gradient(60% 50% at 50% 0%, rgba(124,156,255,0.12) 0%, rgba(6,9,16,0) 70%), radial-gradient(40% 40% at 90% 90%, rgba(52,211,153,0.05) 0%, rgba(6,9,16,0) 70%)',
        }}
      />
      <div className="relative w-full max-w-[440px]">
        <div className="mb-6 flex items-center justify-center gap-3">
          <div className="flex size-11 items-center justify-center rounded-inner bg-accent-soft text-accent">
            <Activity className="size-6" aria-hidden="true" />
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-accent">Homelab</p>
            <p className="text-lg font-bold tracking-tight text-ink-primary">Monitor</p>
          </div>
        </div>

        <Card className="p-6 sm:p-7">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold tracking-tight text-ink-primary">Private dashboard</h1>
              <p className="mt-1 text-sm leading-6 text-ink-secondary">
                Connect to the existing Homelab Monitor gateway over your tailnet. The browser
                never receives the gateway client secret.
              </p>
            </div>
            <LockKeyhole className="mt-0.5 size-5 shrink-0 text-status-healthy" aria-hidden="true" />
          </div>

          <div className="mt-5 space-y-2 rounded-inner border border-line-subtle bg-bg-base p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-2 text-xs text-ink-secondary">
                <Wifi className="size-4" aria-hidden="true" />
                Gateway
              </span>
              <Badge tone={health.isError ? 'critical' : health.data ? 'healthy' : 'neutral'} dot>
                {health.isError ? 'unreachable' : health.data ? 'reachable' : 'checking'}
              </Badge>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-2 text-xs text-ink-secondary">
                <ShieldCheck className="size-4" aria-hidden="true" />
                Dashboard credential
              </span>
              <Badge tone={session.configured ? 'healthy' : 'critical'} dot>
                {session.configured ? 'server-side' : 'not configured'}
              </Badge>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-2 text-xs text-ink-secondary">
                <ServerCog className="size-4" aria-hidden="true" />
                Access
              </span>
              <span className="text-xs font-semibold text-ink-primary">Tailnet only</span>
            </div>
          </div>

          {!session.configured ? (
            <div className="mt-5 rounded-inner border border-status-warning/25 bg-status-warning/10 p-3 text-xs leading-5 text-status-warning">
              The dashboard server is missing <code>HOMELAB_WEB_CLIENT_ID</code> or{' '}
              <code>HOMELAB_WEB_CLIENT_SECRET</code>. Set them in the BFF environment file; never
              place them in Vite variables or browser storage.
            </div>
          ) : null}

          {error ? (
            <p className="mt-4 rounded-inner border border-status-critical/25 bg-status-critical/10 p-3 text-xs leading-5 text-status-critical">
              {error}
            </p>
          ) : null}

          <Button
            variant="primary"
            className="mt-5 w-full"
            disabled={busy || !session.configured}
            onClick={() => void connect()}
          >
            <ShieldCheck className="size-4" aria-hidden="true" />
            {busy ? 'Connecting…' : 'Connect to gateway'}
          </Button>

          <p className="mt-4 text-center text-[11px] leading-5 text-ink-muted">
            The gateway endpoint is only reachable through Tailscale. This dashboard is never
            exposed through Funnel or a public route.
          </p>
        </Card>
      </div>
    </div>
  );
}
