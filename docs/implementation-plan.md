# Implementation Plan, Milestones, Risks, Verification

Roles: SG1 = Principal Architect/Orchestrator (main agent). SG2–SG10 = specialized
subagents, one workstream each, strict file ownership per `docs/dependency-map.md`.

## Milestones

| # | Milestone | Owner | Exit criteria |
|---|---|---|---|
| M0 | Reconnaissance | SG1 | Inventory + existing work committed (done) |
| M1 | Contracts & architecture | SG1 | Contract docs + extended models merged (done) |
| M2 | Mobile scaffold | SG1 | `mobile/` RN CLI project initialized, deps installed |
| M3 | Wave A: agent core, gateway, RN UI, native Android | SG2, SG3, SG4, SG5 | Each ships code + unit tests; suites run green |
| M4 | Wave B: Docker/Ollama integration, DevOps | SG6, SG10 | Collectors + docker API live; CI + deploy scripts exist |
| M5 | Integration & builds | SG1 | gateway+agent pytest green, `tsc --noEmit` clean, jest green, `gradlew assembleDebug` produces an APK |
| M6 | Independent reviews | SG7, SG8, SG9 | Design/security/QA reports with findings |
| M7 | Remediation & release | SG1 | Findings fixed, suites re-run, final report written |

## Risk assessment

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Two machines unreachable from this workstation | certain | deployment untestable | Agents+gateway built and integration-tested locally against a synthetic in-process agent; installation scripts + acceptance checklist provided for the real hosts |
| No physical Android device here | high | widget UX untestable on-device | compile + unit test the APK; provide on-device test checklist |
| RN/Gradle native build breaks (SDK/deps) | medium | M5 blocked | SDK 35 verified present; fix-forward during integration |
| FGS 6 h dataSync budget (Android 15) | certain (on-device) | widget freshness gaps | documented + WorkManager fallback (contract ADR-008) |
| lm-sensors/GPU absent on targets | medium | null fields | honest-null contract; collectors degrade gracefully (tested) |
| Docker socket privileges | certain | security exposure | read-only proxy recommended + documented; least-privilege user |
| Parallel agent file collisions | low | rework | strict ownership matrix + contracts written before Wave A |

## Verification plan (commands that must actually run, no claims without output)

```bash
# Python (agent + gateway)
cd backend/agent   && uv sync && uv run pytest && uv run ruff check .
cd backend/gateway && uv sync && uv run pytest && uv run ruff check .
uv run bandit -r app && uv run pip-audit   (SG8)

# Mobile
cd mobile && npm ci && npx tsc --noEmit && npm test -- --ci
cd mobile/android && ./gradlew test && ./gradlew assembleDebug

# Security
secret scan (gitleaks-style grep), npm audit, manifest review (SG8)
```

## Acceptance-criteria mapping

Each PART-10 criterion is traced to: an implementing module, a test file, and (where
the hardware is not reachable from this workstation) a documented manual acceptance
step in `docs/testing/known-limitations.md`. The final report must state plainly
which criteria were verified by execution here vs. which require the user's hosts.
