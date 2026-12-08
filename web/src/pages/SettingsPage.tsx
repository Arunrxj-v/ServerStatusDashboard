import React from 'react';
import {
  Activity,
  Clock3,
  LogOut,
  Palette,
  RefreshCw,
  ServerCog,
  ShieldCheck,
  Smartphone,
  Wifi,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { useHealth, useNodes, useSessionQuery } from '../api/queries';
import { useLive } from '../live/context';
import { useNow } from '../hooks/useNow';
import {
  Badge,
  Button,
  Card,
  KeyValueRow,
  PageHeader,
  SectionHeader,
  SegmentedControl,
  StatusDot,
} from '../components/ui';
import { ageSeconds, formatAge, formatDateTime, formatUptime } from '../lib/format';
import { cn } from '../lib/cn';
import { POLL_OPTIONS, setPollingSeconds, usePollingSeconds } from '../state/preferences';
import { toneText } from '../lib/tone';

export function SettingsPage(): React.JSX.Element {
  const session = useSessionQuery();
  const health = useHealth();
  const nodesQuery = useNodes();
  const live = useLive();
  const pollingSeconds = usePollingSeconds();
  const now = useNow(5000);
  const queryClient = useQueryClient();

  const liveTone =
    live.state === 'connected'
      ? 'healthy'
      : live.state === 'offline'
        ? 'critical'
        : 'warning';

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
    <div>
      <PageHeader
        title="Settings"
        subtitle="Connection, real-time transport, freshness rules and security. No credentials are displayed."
        actions={
          <Button
            size="sm"
            onClick={() => {
              void session.refetch();
              void health.refetch();
            }}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            Refresh status
          </Button>
        }
      />

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Card className="p-4 sm:p-5">
          <SectionHeader title="Gateway connection" icon={Wifi} />
          <div className="space-y-1">
            <KeyValueRow
              label="Gateway"
              value={
                <span className="inline-flex items-center gap-1.5">
                  <StatusDot tone={health.isError ? 'critical' : health.data ? 'healthy' : 'neutral'} />
                  {health.isError ? 'unreachable' : health.data ? 'reachable' : 'checking'}
                </span>
              }
            />
            <KeyValueRow label="Public endpoint" value={session.data?.gatewayUrl ?? 'configured server-side'} />
            <KeyValueRow label="Gateway uptime" value={health.data ? formatUptime(health.data.uptime_seconds) : 'n/a'} />
            <KeyValueRow label="Gateway time" value={health.data ? formatDateTime(health.data.gateway_time) : 'n/a'} />
            <KeyValueRow label="Session expires" value={session.data?.expiresAt ? formatDateTime(session.data.expiresAt) : 'n/a'} />
          </div>
          <p className="mt-3 text-[11px] leading-5 text-ink-muted">
            The dashboard BFF holds the client credential and gateway tokens server-side. The
            browser receives only an opaque HttpOnly session cookie.
          </p>
        </Card>

        <Card className="p-4 sm:p-5">
          <SectionHeader title="Real-time transport" icon={Activity} />
          <div className="space-y-1">
            <KeyValueRow
              label="WebSocket"
              value={
                <span className={cn('inline-flex items-center gap-1.5', toneText[liveTone])}>
                  <StatusDot tone={liveTone} pulse={live.state === 'connected'} />
                  {live.state}
                </span>
              }
            />
            <KeyValueRow label="Reconnect attempts" value={String(live.reconnectAttempt)} />
            <KeyValueRow
              label="Last frame"
              value={live.lastMessageAt ? formatDateTime(live.lastMessageAt) : 'none yet'}
            />
            <KeyValueRow label="REST fallback" value={`${pollingSeconds} seconds when WebSocket is unavailable`} />
            <KeyValueRow label="History cadence" value="10-second gateway samples; 60-second refresh" />
          </div>
          <p className="mt-3 text-[11px] leading-5 text-ink-muted">
            One shared WebSocket feeds the whole dashboard. Components do not open independent
            sockets, and the client reconnects with exponential backoff.
          </p>
        </Card>

        <Card className="p-4 sm:p-5">
          <SectionHeader title="Refresh cadence" icon={RefreshCw} />
          <p className="mb-3 text-xs leading-5 text-ink-secondary">
            The WebSocket is the live path. This cadence applies only to REST fallback polling when
            the socket is unavailable; history stays on a slower 60-second refresh.
          </p>
          <SegmentedControl
            options={POLL_OPTIONS.map((seconds) => ({ value: String(seconds), label: `${seconds}s` }))}
            value={String(pollingSeconds)}
            onChange={(value) => setPollingSeconds(Number(value))}
            label="REST fallback refresh interval"
          />
        </Card>

        <Card className="p-4 sm:p-5">
          <SectionHeader title="Freshness rules" icon={Clock3} />
          <div className="space-y-1">
            <KeyValueRow label="LIVE" value="receipt age ≤ 15 seconds" />
            <KeyValueRow label="DELAYED" value="receipt age ≤ 60 seconds" />
            <KeyValueRow label="STALE / OFFLINE" value="receipt age > 60 seconds" />
            <KeyValueRow label="Unknown" value="node has never reported telemetry" />
          </div>
          <p className="mt-3 text-[11px] leading-5 text-ink-muted">
            Freshness is computed from gateway receipt time. The client extends the backend age with
            elapsed local time, so a frozen tab cannot keep presenting old telemetry as LIVE.
          </p>
        </Card>

        <Card className="p-4 sm:p-5">
          <SectionHeader title="Appearance" icon={Palette} />
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="healthy" dot>dark console</Badge>
            <Badge tone="neutral">responsive desktop / tablet / mobile</Badge>
          </div>
          <p className="mt-3 text-[11px] leading-5 text-ink-muted">
            The web dashboard mirrors the Android design tokens: deep navy surfaces, restrained
            accent, semantic status colours and tabular metric values. Status is always paired with a
            word, never colour alone.
          </p>
        </Card>

        <Card className="p-4 sm:p-5">
          <SectionHeader title="Agents" icon={ServerCog} />
          {nodesQuery.isError ? (
            <p className="text-sm text-status-critical">Agent inventory is unavailable.</p>
          ) : nodesQuery.isPending && !nodesQuery.data ? (
            <p className="text-sm text-ink-secondary">Loading agent inventory…</p>
          ) : (nodesQuery.data?.nodes.length ?? 0) === 0 ? (
            <p className="text-sm text-ink-secondary">No agents registered.</p>
          ) : (
            <div className="space-y-2">
              {nodesQuery.data?.nodes.map((node) => (
                <div key={node.node_id} className="rounded-inner border border-line-subtle bg-bg-base p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-ink-primary">{node.node_id}</span>
                    <Badge tone={node.status === 'online' ? 'healthy' : node.status === 'offline' ? 'critical' : 'warning'}>
                      {node.status}
                    </Badge>
                  </div>
                  <p className="mt-1 text-[11px] text-ink-secondary">
                    agent {node.agent_version ?? 'n/a'} · last telemetry{' '}
                    {formatAge(ageSeconds(node.last_telemetry_at, now))}
                  </p>
                  <p className="text-[11px] text-ink-muted">
                    capabilities {(node.capabilities ?? []).join(', ') || 'n/a'}
                  </p>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-4 sm:p-5">
          <SectionHeader title="Security" icon={ShieldCheck} />
          <div className="space-y-2 text-xs leading-5 text-ink-secondary">
            <p>• Client secret and gateway tokens stay in the server-side BFF session store.</p>
            <p>• Session cookie is HttpOnly, SameSite=Strict, Secure in production.</p>
            <p>• The BFF exposes only allowlisted read-only gateway routes.</p>
            <p>• No arbitrary proxy, shell, Docker write or admin endpoint is exposed.</p>
            <p>• TLS verification is never disabled; private access is tailnet-only.</p>
            <p>• Agent credentials are never available to the dashboard.</p>
          </div>
        </Card>

        <Card className="p-4 sm:p-5">
          <SectionHeader title="About" icon={ServerCog} />
          <div className="space-y-1">
            <KeyValueRow label="Dashboard version" value={__APP_VERSION__} />
            <KeyValueRow label="Session mode" value="server-side BFF" />
            <KeyValueRow label="Theme" value="dark" />
            <KeyValueRow label="Android app" value="separate client; untouched" />
            <KeyValueRow label="Telemetry source" value="existing FastAPI gateway" />
          </div>
          <Button variant="danger" className="mt-4 w-full" onClick={() => void logout()}>
            <LogOut className="size-4" aria-hidden="true" />
            Disconnect dashboard
          </Button>
        </Card>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 text-[11px] text-ink-muted">
        <Smartphone className="size-4" aria-hidden="true" />
        The Android app and its two machine widgets continue to use the same gateway independently.
      </div>
    </div>
  );
}
