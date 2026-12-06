"""Gateway configuration (pydantic-settings, env prefix ``HOMELAB_GATEWAY_``)."""

from __future__ import annotations

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """All gateway tunables. Every field maps to ``HOMELAB_GATEWAY_<NAME>``."""

    model_config = SettingsConfigDict(env_prefix="HOMELAB_GATEWAY_", env_file=None, extra="ignore")

    # --- persistence -------------------------------------------------------
    db_path: str = "./data/gateway.sqlite"
    migrate_on_startup: bool = False
    retention_days: int = 30
    history_resolution_s: int = 10
    history_minutes_min: int = 5
    history_minutes_max: int = 4320  # 3 days at 10 s resolution

    # --- network -----------------------------------------------------------
    bind_host: str = "127.0.0.1"
    bind_port: int = 8666
    payload_max_bytes: int = 262144  # 256 KiB (api-v1 contract)
    docs_enabled: bool = False

    # --- freshness / status (ADR-005: receipt-time only) -------------------
    online_threshold_s: float = 15.0
    delayed_threshold_s: float = 60.0

    # --- auth (ADR-003: opaque DB-backed tokens) ---------------------------
    access_token_ttl_s: int = 900
    refresh_token_ttl_s: int = 2_592_000  # 30 days
    ws_ticket_ttl_s: int = 30

    # --- node-mismatch auto-revoke -----------------------------------------
    mismatch_revoke_threshold: int = 5
    mismatch_window_s: float = 600.0  # 10 minutes

    # --- rate limits (ADR-013: in-process token buckets) -------------------
    auth_rate_per_min: int = 10  # per source address
    ws_ticket_rate_per_min: int = 30  # per credential
    telemetry_rate_per_min: int = 120  # per credential
    default_rate_per_min: int = 120  # per credential

    # --- alert rules ---------------------------------------------------------
    alert_cpu_percent: float = 90.0
    alert_cpu_sustain: int = 3
    alert_memory_percent: float = 90.0
    alert_memory_sustain: int = 3
    alert_disk_percent: float = 90.0
    alert_disk_sustain: int = 5
    alert_temperature_c: float = 85.0
    alert_tick_interval_s: float = 5.0

    # --- housekeeping --------------------------------------------------------
    ws_queue_bound: int = 32
    prune_interval_s: float = 3600.0
