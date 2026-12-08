import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import type { Alert, WsFrame } from '../api/types';
import { nextBackoff } from '../lib/backoff';
import { LiveContext, type LiveConnectionState } from './context';

function socketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws/monitor`;
}

export function LiveProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const queryClient = useQueryClient();
  const [state, setState] = useState<LiveConnectionState>('connecting');
  const [lastMessageAt, setLastMessageAt] = useState<number | null>(null);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const socketRef = useRef<WebSocket | null>(null);
  const timerRef = useRef<number | null>(null);
  const attemptRef = useRef(0);
  const stoppedRef = useRef(false);
  const pendingInvalidations = useRef<Set<string>>(new Set());
  const flushTimer = useRef<number | null>(null);

  const invalidateSoon = useCallback(
    (...keys: QueryKey[]) => {
      for (const key of keys) pendingInvalidations.current.add(JSON.stringify(key));
      if (flushTimer.current !== null) return;
      flushTimer.current = window.setTimeout(() => {
        flushTimer.current = null;
        for (const serialized of pendingInvalidations.current) {
          queryClient.invalidateQueries({ queryKey: JSON.parse(serialized) as QueryKey });
        }
        pendingInvalidations.current.clear();
      }, 1500);
    },
    [queryClient],
  );

  const handleFrame = useCallback(
    (frame: WsFrame) => {
      setLastMessageAt(Date.now());
      switch (frame.type) {
        case 'hello': {
          queryClient.setQueryData(['nodes'], {
            received_at: frame.gateway_time,
            nodes: frame.nodes,
          });
          invalidateSoon(['overview'], ['alerts'], ['docker']);
          break;
        }
        case 'status': {
          queryClient.setQueryData(['nodes'], {
            received_at: new Date().toISOString(),
            nodes: frame.nodes,
          });
          for (const node of frame.nodes) {
            queryClient.setQueryData(['node', node.node_id], (current: unknown) => {
              if (!current || typeof current !== 'object') return current;
              return { ...(current as Record<string, unknown>), ...node };
            });
          }
          invalidateSoon(['overview']);
          break;
        }
        case 'snapshot': {
          queryClient.setQueryData(['node', frame.node_id], (current: unknown) => {
            if (!current || typeof current !== 'object') return current;
            return {
              ...(current as Record<string, unknown>),
              status: frame.status,
              freshness: 'live',
              last_telemetry_at: frame.received_at,
              age_seconds: 0,
              snapshot: frame.snapshot,
            };
          });
          invalidateSoon(['overview'], ['nodes'], ['docker'], ['processes', frame.node_id]);
          break;
        }
        case 'alert': {
          const alert = frame.alert as Alert;
          queryClient.setQueryData(['alerts', 'open'], (current: unknown) => {
            if (!current || typeof current !== 'object') return current;
            const data = current as { alerts?: Alert[] };
            if (!Array.isArray(data.alerts)) return current;
            if (alert.state === 'resolved') {
              return { ...data, alerts: data.alerts.filter((item) => item.id !== alert.id) };
            }
            const exists = data.alerts.some((item) => item.id === alert.id);
            return exists
              ? { ...data, alerts: data.alerts.map((item) => (item.id === alert.id ? alert : item)) }
              : { ...data, alerts: [alert, ...data.alerts] };
          });
          invalidateSoon(['alerts', 'all'], ['overview']);
          break;
        }
      }
    },
    [invalidateSoon, queryClient],
  );

  const connect = useCallback(() => {
    if (stoppedRef.current) return;
    setState((current) => (current === 'offline' ? 'reconnecting' : 'connecting'));
    let socket: WebSocket;
    try {
      socket = new WebSocket(socketUrl());
    } catch {
      setState('offline');
      return;
    }
    socketRef.current = socket;

    socket.onopen = () => {
      if (socketRef.current !== socket) return;
      attemptRef.current = 0;
      setState('connected');
      setReconnectAttempt(0);
      invalidateSoon(['overview'], ['nodes'], ['alerts'], ['docker']);
    };
    socket.onmessage = (event) => {
      if (socketRef.current !== socket) return;
      try {
        const frame = JSON.parse(String(event.data)) as WsFrame;
        if (frame && typeof frame.type === 'string') handleFrame(frame);
      } catch {
        // Ignore malformed frames; REST remains the source of truth.
      }
    };
    socket.onerror = () => {
      // onclose always follows; do not schedule twice.
    };
    socket.onclose = () => {
      if (socketRef.current !== socket) return;
      socketRef.current = null;
      if (stoppedRef.current) return;
      setState('reconnecting');
      const attempt = attemptRef.current;
      attemptRef.current = attempt + 1;
      setReconnectAttempt(attempt + 1);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(connect, nextBackoff(attempt));
    };
  }, [handleFrame, invalidateSoon]);

  useEffect(() => {
    stoppedRef.current = false;
    connect();
    return () => {
      stoppedRef.current = true;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      if (flushTimer.current !== null) window.clearTimeout(flushTimer.current);
      socketRef.current?.close(1000, 'dashboard unmounted');
      socketRef.current = null;
    };
  }, [connect]);

  const value = useMemo(
    () => ({ state, lastMessageAt, reconnectAttempt }),
    [lastMessageAt, reconnectAttempt, state],
  );

  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}
