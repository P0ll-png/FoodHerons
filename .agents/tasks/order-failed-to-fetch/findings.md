# Findings: "Failed to fetch" when placing an order

## Summary
"Failed to fetch" is the browser's message when `fetch()` gets no HTTP response at all (connection refused, DNS failure, CORS block, or mixed content). It is not a server error with a status code.

Most likely cause: the servers are not running. At investigation time nothing was listening on `localhost:5173` (Vite dev server) or `localhost:5080` (C# order API). If the page is open in a browser tab from an earlier session, the order request to `/api/orders` has nobody to answer it, so the browser reports "Failed to fetch". (When only the C# API is down but Vite is up, Vite's proxy returns a bare 500 and the app shows "Request failed (500)", per `.agents/tasks/payment-500/findings.md`. "Failed to fetch" means Vite itself is unreachable, or the app is served from somewhere without a working `/api`.)

## What the order button calls
- `src/lib/api.js`: `const BASE = import.meta.env.VITE_API_BASE_URL || '/api'`, then `fetch(`${BASE}${path}`, ...)` (around line 39). Orders go to `POST /api/orders`, a C# service in `server/FoodHerons.Api`, not a Supabase edge function. `supabase/functions` does not exist.
- `.env.local`: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_BASE_URL` are all set (values not printed). `VITE_API_BASE_URL=/api` per `.env.example`, so the call is same-origin.
- `vite.config.js`: dev server on port 5173 proxies `/api` to `http://localhost:5080`.
- The C# API listens on `http://localhost:5080` (`server/FoodHerons.Api/Properties/launchSettings.json`). Its config needs `Supabase:Url` and `Supabase:ServiceRoleKey` from user-secrets or env vars (appsettings hold placeholders), per `payment-500/findings.md`.

## Runtime evidence (read-only probes)
- `GET http://localhost:5173/api/health`: unable to connect.
- `GET http://localhost:5080/api/health`: unable to connect.
- Listening ports include 5040 (svchost) and 9080 (NahimicService), both unrelated to this app. No `node` or `dotnet` process was running.
- CORS/mixed content could not be tested because there is no server to answer. Neither applies in the dev setup: the request is same-origin through the Vite proxy over http. They would matter only if the site is deployed over https with `VITE_API_BASE_URL` set to an `http://` URL or a different origin without CORS allowance.

## Prior notes
- `order-500-fix`, `order-https-rearchitecture`: server-side 500s (empty connection string, blocked raw Postgres), fixed. They return ProblemDetails bodies, so they are different from this no-response failure.
- `payment-500`: same family of problem (API not started), but surfaced as a 500 through the Vite proxy.

## Fix steps for the user (env/run only, no deploy or code change)
1. Start the C# API (needs the Supabase user-secrets to be set): `cd C:\Users\paulc\Projects\FoodHerons\server\FoodHerons.Api; dotnet run` (Development environment, so user-secrets apply). Confirm it listens on http://localhost:5080.
2. Start the frontend: `cd C:\Users\paulc\Projects\FoodHerons; npm run dev`, then open http://localhost:5173 (not a file or an old `dist` server).
3. Retry the order. If the message becomes "Request failed (500)" or a ProblemDetails message, the API is reachable and the remaining issue is server config (see `payment-500/findings.md`).
4. If using a deployed https site: set `VITE_API_BASE_URL` to the deployed https API URL, rebuild (`npm run build`), and allow the site origin in the API's `Cors` setting. This case needs an env change plus a rebuild and deploy.

## Caveats
I did not check browser devtools, so the exact failing URL in the user's session is inferred. Checking the Network tab for the failed `/api/orders` request (status "(failed)" with `ERR_CONNECTION_REFUSED`) would confirm it.
