# Deployment

Production deployment guide for the Retail Inventory API and React client. Read this together with `AGENTS.md` and `.env.example`.

## 1. Requirements

- Node.js 20+ (tested on Node 22) and npm 10+.
- MongoDB running as a **replica set**. Multi-document stock postings use transactions and will not run on a standalone `mongod`.
- An HTTPS reverse proxy (nginx, Caddy, a managed load balancer, or the platform's TLS terminator).
- A process supervisor (systemd, PM2, Docker, or the platform runtime) that restarts the API on failure.

## 2. Environment variables

Set these in the process environment or a `.env` file on the server. Never commit `.env`.

| Variable | Required | Notes |
| --- | --- | --- |
| `NODE_ENV` | Yes | Use `production` for deployed environments. Enables secure session cookies and disables the demo seed. |
| `PORT` | No | API port, default `5000`. |
| `MONGODB_URI` | Yes | Replica-set connection string. Prefer the non-SRV `mongodb://` form if SRV DNS fails. Use a least-privilege database user. |
| `MONGODB_SERVER_SELECTION_TIMEOUT_MS` | No | Default `10000`. Raise for slow/cold Atlas clusters. |
| `CLIENT_ORIGIN` | Yes | Comma-separated exact origins allowed for CORS and mutation `Origin` checks, e.g. `https://stock.example.com`. No trailing slash. |
| `TRUST_PROXY` | Recommended | Number of proxy hops, default `1`. Keep `1` behind one nginx/load balancer; set `0` if the API is directly exposed. Rate limiting keys on the resulting client IP. |
| `TEST_MONGODB_URI` | No | Test-only override for integration tests. Never point it at production data. |

Session authentication uses the `stock_session` httpOnly cookie (SHA-256 hashed in MongoDB), so the client and API must be served over HTTPS in production. `secure` cookies are enabled automatically when `NODE_ENV=production`.

## 3. Build and run

From the repository root:

```bash
npm ci
npm run build          # builds client/dist
npm --workspace=server start
```

`npm --workspace=server start` runs `server/src/server.js`, which:

1. Connects to MongoDB and verifies replica-set availability.
2. Starts Express on `PORT`.
3. Handles `SIGINT`/`SIGTERM` with a graceful shutdown.

Serve `client/dist` as static files and proxy `/api` and `/health` to the API port. Client-side routes need an SPA fallback to `index.html`.

### nginx example

```nginx
server {
  listen 443 ssl;
  server_name stock.example.com;

  # ssl_certificate / ssl_certificate_key ...

  root /srv/retail-inventory/client/dist;
  index index.html;

  location /api/ {
    proxy_pass http://127.0.0.1:5000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }

  location = /health {
    proxy_pass http://127.0.0.1:5000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }

  location / {
    try_files $uri /index.html;
  }
}
```

With one proxy in front of Express, keep `TRUST_PROXY=1` so `req.ip` and rate limiting use the real client address. Exposing Express directly with `TRUST_PROXY` greater than `0` lets clients spoof `X-Forwarded-For`.

## 4. MongoDB replica set and backups

- **Atlas:** replica sets are built in; use the cluster connection string and allow the API host in Network Access.
- **Self-hosted:** initialize a replica set (a single-node set is enough for small deployments) and connect through the replica-set URI. Transactions and idempotent posting fail fast if the set is unavailable.
- Back up the database before upgrades and on a schedule appropriate to your recovery point objective (Atlas snapshots, or `mongodump`/managed volume snapshots).
- Test restore procedures periodically. Backups must include audit logs, movements, balances, counters, and idempotency records so posting history stays consistent.
- Create a dedicated database user with read/write access to the application database only.

## 5. Health checks and operations

- `GET /health` and `GET /api/v1/health` return `200` only when MongoDB is connected **and** replica-set status is available; otherwise `503` with `status: "degraded"`. Point load-balancer and platform health checks at `/health`.
- Logs are written to stdout/stderr. Forward them to your platform's log collector. Error responses never include stack traces or database details.
- Rate limits: authentication endpoints are limited per route (registration `5`, login/invitation acceptance `10` per 15 minutes per IP); other state-changing API requests share a `200` per 15 minutes per IP limiter. Counters are in memory, so a multi-instance deployment needs edge/proxy rate limiting or a shared limiter in front of the API.
- Rotating the demo or any seeded credentials is mandatory if a seeded database is ever copied to a shared environment.

## 6. Demo seed (development only)

```bash
npm run seed
```

The script refuses to run when `NODE_ENV=production`, creates only fictitious data, and is idempotent by the `demo-retail` business slug: if the business already exists it exits without changing anything. It creates one business, two stores, five role accounts, categories, 40 products, three suppliers, opening balances, and purchase orders, adjustments, transfers, and stock counts in the states listed in `docs/roadmap.md`.

Demo accounts share the password `DemoPassw0rd!2024` and the emails `owner@demo.test`, `admin@demo.test`, `manager@demo.test`, `clerk@demo.test`, and `viewer@demo.test`. **Change these credentials before any shared or deployed use.** Never include `npm run seed` in a production deployment pipeline.

To try the seed without touching the development database, point it at a scratch replica-set database:

```bash
SEED_MONGODB_URI="mongodb://.../retail_inventory_seed_check?..." npm run seed
```

The scratch database name should contain `seed` or `test`; delete it after verification.

## 7. Production checklist

- [ ] `NODE_ENV=production`, HTTPS enabled, and `CLIENT_ORIGIN` lists only real frontend origins.
- [ ] `TRUST_PROXY` matches the actual proxy chain.
- [ ] MongoDB is a replica set with backups and a least-privilege user.
- [ ] `npm run lint`, `npm test`, and `npm run build` pass in CI.
- [ ] `/health` is wired to the load balancer and alerts on repeated `503`s.
- [ ] The demo seed is not part of the deployment pipeline and no demo credentials remain.
- [ ] `.env` and other secrets are provided by the environment, not committed.
