# Training Coach App

[Start po polsku i audyt MVP](docs/MVP-PL.md)

Private AI coaching workspace above Intervals.icu, MVP 11: strategy → plan → execution → analysis → athlete feedback → review → next plan. Use the private web interface at http://localhost:3000 after copying .env.example to .env and running `docker compose up -d --build`. The API applies migrations automatically; `GET http://localhost:8000/ready` confirms database readiness. Configure API credentials only on the backend, open the Dzisiaj workspace, and follow the Polish setup guide. Do not expose ports publicly; application authentication is not yet implemented.

## Original API notes

## M0/M1 vertical slice

Create an athlete:

```bash
curl -X POST http://localhost:8000/v1/dev/athletes \
  -H 'Content-Type: application/json' \
  -d '{"display_name":"Local athlete","timezone":"Europe/Warsaw"}'
```

Then sync the last 7 days using the returned athlete UUID:

```bash
curl -X POST 'http://localhost:8000/v1/sync/intervals?athlete_id=<UUID>&days=7'
```

The API will:

1. fetch activity summaries from Intervals.icu,
2. upsert raw source records,
3. detect likely duplicate recordings,
4. construct canonical sessions,
5. preserve metric-level provenance.

## Security status

The `/v1/dev/athletes` endpoint is intentionally temporary and must be removed/replaced by real authentication before public deployment. Intervals credentials remain server-side only.

## Project docs

- `docs/M0-M1.md` — implementation scope and acceptance criteria
- `docs/adr/0001-canonical-session.md` — canonical session decision
- `docs/adr/0002-webhook-plus-reconciliation.md` — sync reliability decision
