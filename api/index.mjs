// Vercel Serverless Function: every request is rewritten here (see vercel.json).
// dist/app.mjs is built by `npm run vercel-build`: esbuild bundles src/app.ts as ESM and resolves the ~/ paths.
// ESM output is required because some dependencies (jose) ship only as ES modules.
// src/server.ts stays the entry for running the API as a long-lived process (npm start).
import { createApp } from "../dist/app.mjs";

export default createApp();
