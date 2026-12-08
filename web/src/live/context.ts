import { createContext, useContext } from 'react';

export type LiveConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export interface LiveContextValue {
  state: LiveConnectionState;
  lastMessageAt: number | null;
  reconnectAttempt: number;
}

export const LiveContext = createContext<LiveContextValue>({
  state: 'offline',
  lastMessageAt: null,
  reconnectAttempt: 0,
});

export function useLive(): LiveContextValue {
  return useContext(LiveContext);
}
