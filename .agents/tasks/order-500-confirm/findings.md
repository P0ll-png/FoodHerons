# Findings: "Request failed (500)" on Confirm Pre-Order

## Summary

The C# order API is not running, so nothing listens on `localhost:5080`. The Vite dev server (:5173) proxies `/api` to that port, can't connect, and returns an empty-body HTTP 500. `src/lib/api.js` finds no JSON body and shows the fallback "Request failed (500)".

Confidence: high (about 95%). Same cause as the earlier `payment-500` finding, and it reproduces right now. This is not a code regression.

## Evidence

Verified by execution (this session):
- `Invoke-WebRequest http://localhost:5080/health` fails with "Unable to connect to the remote server".
- `netstat` shows only `[::1]:5173` listening (PID 7992). `Get-Process dotnet` finds no process.
- `POST http://localhost:5173/api/orders` with body `{}` returns `(500) Internal Server Error`. The API would have answered 401 or 422 with a ProblemDetails body, so the request never reached it.

Verified by reading:
- `src/pages/Cart.jsx:193-212`: the "Pay via GCash next" note, then the "Confirm Pre-Order" submit button. Submit calls `postOrder` (`Cart.jsx:~47`).
- `src/lib/api.js:~48-63`, `request()`: on a non-2xx response the message is `payload?.title || payload?.message || \`Request failed (${res.status})\``. The C# API always returns ProblemDetails with a `title` (for example "An unexpected error occurred." with `code: INTERNAL`), so a bare "Request failed (500)" means the response had no body.
- `vite.config.js` lines 12-17: `/api` proxies to `http://localhost:5080`.
- Prior reports:
  - `order-500-fix` (empty Npgsql connection string) and `order-https-rearchitecture` (moved to PostgREST over HTTPS, migration 0007) both fixed server-side 500s that return a ProblemDetails body.
  - `payment-500/findings.md` found the same bare 500 from a stopped API. It confirmed the 0007-0010 RPCs exist (400 FH002 for a nonexistent order, not 404).
  - Git history since then (`c54b3b1`, `76ffba4`, `8d7c06e`, `89a60cc`) is auth/favorites/admin UI work. None touches the order path, `server/` or `supabase/` order migrations. The only later migration is `0011_oauth_profile.sql`, which is unrelated.

Not verified: I did not start the API (the task is read-only), so the successful 201 path was not exercised in this session. I did not read any `.env` or user-secrets values.

## Conclusions and recommended fix

Minimal fix, no code change:
1. In a second terminal, run `dotnet run --project c:\Users\paulc\Projects\FoodHerons\server\FoodHerons.Api` (Development profile, port 5080). It needs `Supabase:Url` and `Supabase:ServiceRoleKey` from user-secrets or env, and it throws at startup if either is missing.
2. Check `http://localhost:5080/health` returns `{"status":"ok"}`, then retry. Run it alongside `npm run dev`.

If the error persists with the API running, the message would be a ProblemDetails title instead of "Request failed (500)". In that case read the API console for `Place-order DB failure` (matched by the response's `correlationId`). Likely causes are a wrong or expired service-role key or an RPC error.

Optional hardening, not required:
- In `src/lib/api.js`, map a bodiless 500/502/503/504 to "Order service is unreachable. Is the API running on :5080?".
- Add an npm script (for example `dev:all`) that starts Vite and the API together.
