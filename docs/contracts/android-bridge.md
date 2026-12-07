# Android Native Contract — bridge, service, widget, DataStore

Owner: SUBAGENT 5 (native Android). Consumed by SUBAGENT 4 (React Native UI).

## Authentication model (two independent consumers — no shared refresh token)

The mobile client credential (`client_id` + `client_secret`, created on the gateway
with the admin CLI) is handed to the app by the user ONCE. From then on the RN app
and the native service are SEPARATE OAuth-style consumers:

- RN app: exchanges the credential itself (`POST /api/v1/auth/token`), keeps its
  own access+refresh pair in react-native-keychain (Keystore-backed), refreshes
  independently. Never sends its tokens to native.
- Native service: receives `{gatewayUrl, clientId, clientSecret}` via the bridge,
  obtains its own token pair, persists it ONLY in Android-Keystore-encrypted
  storage (AES/GCM key in AndroidKeyStore, ciphertext in DataStore), refreshes
  independently. Rotation by one consumer can therefore never trip the other's
  refresh-reuse detection.

## Bridge surface (ReactMethod, exposed as `HomelabMonitor`)

```ts
interface MonitoringConfig {
  gatewayUrl: string;        // https://home-server.<tailnet>.ts.net
  clientId: string;          // mobile client credential
  clientSecret: string;
  pollIntervalSeconds?: number;   // WorkManager fallback cadence, default 900 (15 min minimum)
}

interface MonitoringStatus {
  running: boolean;
  serviceState: "idle" | "starting" | "running" | "reconnecting" | "workmanager" | "stopped";
  transport: "websocket" | "polling" | "workmanager" | "none";
  lastUpdateEpochMs: number | null;   // last SUCCESSFUL gateway contact
  lastError: string | null;
}

startMonitoring(config: MonitoringConfig): Promise<void>
stopMonitoring(): Promise<void>
getMonitoringStatus(): Promise<MonitoringStatus>
refreshWidget(): Promise<void>        // one-shot fetch + widget refresh, also from widget button
getWidgetConfiguration(): Promise<WidgetConfig>
updateGatewayConfiguration(config: MonitoringConfig): Promise<void>  // hot-reconfigure a running service
pushWidgetOverview(overviewJson: string): Promise<void> // RN-validated /overview -> shared widget store
markWidgetGatewayUnreachable(): Promise<void>           // failed RN request; keep cached metrics
setBackgroundMode(enabled: boolean): Promise<void>      // WorkManager fallback, not the FGS
consumePendingMachineDeepLink(): Promise<string | null> // warm widget tap; node ID only
```

All bridge methods off the main thread. Secrets live only in service memory and
Android Keystore-encrypted storage; the widget NEVER displays or stores
credentials; DataStore metric snapshots hold no secrets.

## Foreground service — `MonitoringService`

- Type: `dataSync` — declared `android:foregroundServiceType="dataSync"` with
  `FOREGROUND_SERVICE` + `FOREGROUND_SERVICE_DATA_SYNC` permissions, targetSdk 35.
- Explicit user action only: started from the React Native app via the bridge
  (Settings screen toggle). It is NEVER started at boot.
- Connects `WS /api/v1/ws/monitor` with a one-time ticket obtained via
  `POST /api/v1/auth/ws-ticket` (falls back to REST polling on WS failure).
- Validates snapshots (schema_version 1, node_id known, receipt timestamp present),
  writes them to `WidgetDataStore`, triggers widget refresh, reconnects with
  exponential backoff + jitter, stops cleanly on `stopMonitoring` and on swipe of
  the foreground notification (Android 14+ semantics: the service must then stop
  and report `stopped` through the status bridge).
- **Honesty requirement:** the persistent notification and the status bridge show
  the true state (`running` / `reconnecting` / `workmanager`), and the app's
  Settings screen documents the Android 15 six-hour-per-day dataSync budget.
- On Android 15 the system may stop the FGS after the dataSync budget is spent:
  the service detects its own impending/actual stop (`onTimeout` callback for
  dataSync) and schedules the WorkManager fallback BEFORE stopping.

## WorkManager fallback — `MonitoringWorker`

- Periodic work, 15-minute minimum, network-constrained; one-shot expedited work
  for manual refreshes from the widget button.
- Reads the latest snapshot via the validated `GET /overview` REST call and
  refreshes both machine widgets. This keeps them alive when the FGS is stopped.

## Boot — `BootReceiver`

- Does NOT start the foreground service (user-enabled only).
- If the user had activated background (WorkManager) mode before reboot, it
  re-schedules the periodic worker; otherwise a no-op. `RECEIVE_BOOT_COMPLETED`
  permission, `exported="false"` on all receivers except the two widget providers.

## Widget data model — persisted in DataStore (survives app process death)

```json
{
  "schema_version": 1,
  "gateway_reachable": true,
  "gateway_last_contact_epoch_ms": 1765031400000,
  "nodes": [
    {
      "node_id": "home-server",
      "hostname": "home-server",
      "status": "online",            // online | delayed | offline | degraded | unknown
      "freshness": "live",           // live | delayed | stale
      "cpu_percent": 23.5,
      "memory_used_percent": 51.2,
      "temperature_celsius": 45.2,
      "rx_bytes_per_second": 102400.0,
      "tx_bytes_per_second": 51200.0,
      "uptime_seconds": 864000,
      "received_at_epoch_ms": 1765031400000,
      "docker_node_role": "manager",
      "ollama_available": true
    }
  ]
}
```

`status` and `freshness` are re-evaluated at render time from `received_at_epoch_ms`
against the persisted thresholds (live ≤ 15 s, delayed ≤ 60 s, stale beyond), so a
dead service still renders an honest "stale" widget instead of fake-live data.

## Widgets (Jetpack Glance, two independent providers)

There are TWO launcher-installable widgets, each permanently bound to one
gateway node ID and declared as its own receiver + provider-info XML:

| Widget | Provider class | Node ID |
| --- | --- | --- |
| Home Server | `HomeServerWidget` / `HomeServerWidgetReceiver` | `home-server` |
| HP Laptop | `HpLaptopWidget` / `HpLaptopWidgetReceiver` | `hp-laptop` |

There is no combined widget and no machine-selector configuration screen. The
fixed widget class is the stable per-widget identity: multiple instances of the
same type all render that type's node, instances update independently, and
removing one instance never touches another. Both projections read the same
validated snapshot and select their node in `MachineWidgetModel`.

Layout (single-machine card matching the React Native `NodeCard`):

- **Narrow (3×2 / resized small):** icon + display name/status + LIVE/STALE/
  OFFLINE chip, inline CPU and RAM cards, refresh footer.
- **Compact (4×3):** adds stacked CPU/RAM value + real progress bars.
- **Medium/Large (4×4 and up):** full card — CPU/RAM cards, 2×2
  temperature/uptime/RX/TX grid, freshness footer.

The normal card uses `wrapContentHeight()` and explicit, consistent section
gaps (header → CPU/RAM → temperature/uptime → RX/TX → footer). There are no
weighted vertical spacers, so a tall launcher cell does not push telemetry
sections apart; surplus space stays outside the card. The same
`MachineWidgetContent` component backs both widget providers.

States (rendered from DataStore truth, never simulated): `EMPTY` (never
received), `LIVE` (green, only when status is online and receipt ≤ 15 s old),
`DELAYED`, `STALE` (amber), `OFFLINE` (red), `DEGRADED`, `UNKNOWN` (machine not
yet in the snapshot), and `GATEWAY_UNREACHABLE` (keeps cached metrics, distinct
from node offline). Null metrics render `n/a` and an empty track, never `0`.

Tapping a card opens `homelabmonitor://machine/{nodeId}`; the manifest VIEW
filter handles cold starts and `MainActivity.onNewIntent` + the bridge method
handles warm starts. The footer Refresh button performs a real one-shot
WorkManager fetch. A local-only `WidgetFreshnessWorker` re-renders both widgets
after telemetry stops so an idle card cannot keep a stale LIVE label indefinitely.

## Design tokens (from the design system)

```
background      #060910    surface #0D1422    elevated #141D2E
accent          #7C9CFF    healthy #34D399    warning  #FBBF24
critical        #FB7185    text-secondary #93A1B8    muted #64748B
```

Glance constraint: use only Glance-supported composables (Text, Row, Column, Box,
Image, Button/Action); remote-view-safe; legible on arbitrary launcher backgrounds
(opaque dark surfaces, not translucent-only text).

## Consistency rule

React Native UI state and native service state must agree: the RN Settings screen
reads `getMonitoringStatus()` on focus (and subscribes to a `monitoring-status`
event emitted by the service) — it never assumes the service is running.
