# Backup & Restore

## Backup (gateway host)

```bash
sudo deploy/backup.sh --dest /var/backups/homelab
```

- Uses `sqlite3 .backup` — safe with WAL mode while the gateway runs.
- Verifies `PRAGMA integrity_check` and keeps the 14 newest backups.
- The archive contains **hashed credentials and all stored metrics**: treat it
  as sensitive (mode 0600 is enforced). Agent client credentials and app secrets stored outside the database
  (`/etc/homelab/agent/credentials`, `/var/lib/homelab-agent/tokens.json`)
  must be backed up separately (password manager/vault), never in the same
  archive. Token-state files are short-lived and regenerate on demand.

Schedule it daily:

```bash
sudo tee /etc/cron.daily/homelab-backup >/dev/null <<'EOF'
#!/bin/sh
exec sudo /opt/homelab-monitor/deploy/backup.sh
EOF
sudo chmod +x /etc/cron.daily/homelab-backup
```

## Restore

```bash
sudo deploy/restore.sh --from /var/backups/homelab/gateway-20261207T030000Z.sqlite
```

Order: stops the gateway → verifies the backup integrity → moves the current
database aside with a `.pre-restore-<timestamp>` suffix (never deleted) →
restores → starts the service → checks it is active.

## Disaster recovery notes

- Losing the database loses credentials and history: re-create credentials and
  re-enter them in the app/agents. Metric history is not recoverable.
- Restore on a new machine: install the gateway first (empty DB), stop it,
  restore the backup over the DB path, start it.
- After a restore, all previously issued tokens remain valid until expiry or
  revocation; revoke anything you do not recognize with
  `homelab-gateway revoke-credential --client-id <id>`.
