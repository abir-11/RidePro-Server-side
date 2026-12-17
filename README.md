# RidePro backend

The REST API for RidePro. See [../README.md](../README.md) for setup, architecture and demo accounts.

```bash
npm install
cp .env.example .env
npm run db:deploy && npm run db:seed
npm run dev        # http://127.0.0.1:4000, health check at /health
```
