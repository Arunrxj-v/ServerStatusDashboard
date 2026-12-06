# Known Limitations

Honest statement of what this project does not do or could not verify here.

## Verified only by compilation or fixtures

1. **Real Linux hardware paths** (lm-sensors temps, AMD GPU via amdgpu sysfs,
   NVIDIA via nvidia-smi, fan speeds) are implemented and unit-tested against
   fixtures, but the dev machine is macOS: first true validation is
   `homelab-agent --once` on the Ubuntu servers.
2. **Docker/Swarm collectors** are tested against a mocked Engine API; they have
   not talked to a real daemon in this environment.
3. **The widget and foreground service** compile and pass JVM tests, but the
   on-device checklist (launcher install, resize, stale/offline rendering, FGS
   lifecycle, reboot, OEM battery killers) requires a physical Android device.

## Platform limits (by design, documented in the UI)

4. **Foreground service limits**: `dataSync` FGS on Android 15+ has a ~6 h/day
   budget; the service detects timeout, schedules WorkManager, and stops. The
   widget then refreshes at the 15-minute WorkManager minimum (which the system
   may defer further under battery optimization).
5. **Widget updates are system-controlled**: no app can guarantee continuous
   home-screen refresh; the widget always shows the honest "updated Xm ago".
6. **Manufacturer battery management** (Samsung/Xiaomi/OnePlus...) can stop
   services/workers; the user must exempt the app.
7. **WorkManager minimum** is 15 minutes for periodic work.

## Architecture limits

8. **Single-process gateway** (SQLite, in-memory WS fan-out/tickets/rate
   buckets per ADR-004): a restart invalidates WS tickets and re-arms alert
   streaks; horizontal scale-out would need PostgreSQL + Redis.
9. **No admin REST API**: credential management is a CLI on the gateway host
   by design.
10. **Alerting surface** is in-app (Alerts screen) + WS frames; no push
    notifications/email.
11. **History resolution** is 10 s downsampled with 30-day retention; no
    long-term metrics database.
12. **Docker stats are point-in-time** (cached one-shot scans), and Swarm
    service replica counts depend on `/tasks` visibility on the manager.

## Environment limits of this build

13. The debug APK is built for **arm64-v8a only** (the phone's ABI) to keep
    native builds tractable; other ABIs belong to CI.
14. **Both Ubuntu machines were not reachable** from this workstation: the
    deployment scripts are dry-run-verified, not deployed.
15. Rust/NDK variants, iOS, and multi-user support are out of scope.

## Not claimed

The security audit (docs/security) reduces risk; it does not prove the system
is secure. A pen-test against the live deployment is recommended before
exposing anything beyond the tailnet.
