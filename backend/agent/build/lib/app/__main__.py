"""``python -m app`` entry point (equivalent to the homelab-agent script)."""

from app.main import main

if __name__ == "__main__":
    raise SystemExit(main())
