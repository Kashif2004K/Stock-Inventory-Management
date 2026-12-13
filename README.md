# Retail Inventory & Stock Intelligence System

Multi-store retail inventory operations platform built on **MERN in JavaScript** (React JS + Vite, Node.js + Express, MongoDB + Mongoose). Every stock balance change is backed by an atomic transaction and an immutable stock movement ledger.

See [AGENTS.md](./AGENTS.md) and [`docs/`](./docs/domain-model.md) for architecture rules, invariants, domain schemas, API contracts, and milestones.

## Styling System

The frontend uses plain modular CSS with design tokens in `client/src/styles/tokens.css` and layout/component primitives in `client/src/styles/global.css` (semantic HTML, high-contrast status badges with text labels, responsive sidebar/drawer layout, and visible `:focus-visible` outlines).

## Prerequisites

- **Node.js** 20+ (tested on Node 22) and **npm** 10+
- **MongoDB Atlas** cluster (or any MongoDB deployment running as a replica set)

> **Why a replica set?** Multi-document stock posting uses Mongoose sessions/transactions. MongoDB Atlas clusters run as replica sets by default. For automated tests (`npm test`), `mongodb-memory-server` spins up an isolated in-memory replica set automatically.

## Setup

1. Install dependencies from the repository root:

   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env` and set `MONGODB_URI` to your MongoDB Atlas connection string:

   ```bash
   cp .env.example .env
   ```

   In MongoDB Atlas, ensure your database user has read/write permissions on the target database and your IP address is allowed in Network Access.
   If Node reports `querySrv ECONNREFUSED` with `mongodb+srv://` on Windows, switch `MONGODB_URI` (and `TEST_MONGODB_URI`) to the **standard `mongodb://` (non-SRV) connection string** provided by Atlas Connect → Drivers.

3. Start development servers:

   ```bash
   npm run dev
   ```

   - API server: `http://localhost:5000` (`GET /health`, `GET /api/v1/health`)
   - React client: `http://localhost:5173` (proxies `/api` and `/health` to port `5000`)

## Scripts

| Command | Description |
| --- | --- |
| `npm install` | Install dependencies across root, `server`, and `client` workspaces |
| `npm run dev` | Run Express API and Vite React dev server concurrently |
| `npm run dev:server` | Run Express API only (`node --watch`) |
| `npm run dev:client` | Run Vite React dev server only |
| `npm test` | Run all backend unit & replica-set integration tests (Vitest) |
| `npm run test:unit` | Run backend unit tests only (no database required) |
| `npm run test:integration` | Run backend replica-set integration tests (uses `TEST_MONGODB_URI` if set, else `mongodb-memory-server`) |
| `npm run seed` | Create the development-only demo business and workflows (refuses to run in production) |
| `npm run lint` | Run ESLint across `server` and `client` |
| `npm run build` | Build production React bundle (`client/dist`) |

## Demo data (development only)

```bash
npm run seed
```

Creates a clearly marked demo business (`demo-retail`) with two stores, five role accounts, 40 products, three suppliers, opening balances, and purchase orders, adjustments, transfers, and stock counts in every major state. All data is fictitious. The script refuses to run when `NODE_ENV=production` and re-running it is a no-op.

Demo logins use the password `DemoPassw0rd!2024` and the emails `owner@demo.test`, `admin@demo.test`, `manager@demo.test`, `clerk@demo.test`, and `viewer@demo.test`. **Change these credentials before any shared use.** Set `SEED_MONGODB_URI` to seed a scratch database instead of the development database.

## Deployment

See [`docs/deployment.md`](./docs/deployment.md) for environment variables, replica-set and backup requirements, the production build/run flow, nginx HTTPS proxying, `TRUST_PROXY` and rate limiting, health checks, and the production checklist.
