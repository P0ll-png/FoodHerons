# Findings: "Request failed (500)" when paying

## Summary

The C# order API (`server/FoodHerons.Api`) is not running. Nothing listens on `localhost:5080`. The React app sends `POST /api/orders` (and `/api/orders/{id}/payment`) to the Vite dev server on :5173. Vite proxies `/api` to `http://localhost:5080` (`vite.config.js`). When the connection is refused, Vite answers HTTP 500 with an empty body. `src/lib/api.js` `request()` cannot parse a body, so it falls back to the message `Request failed (500)`. That is the text the user sees.

This is an environment problem (backend not started), not a code regression.

## Evidence

- Port check: `Invoke-WebRequest http://localhost:5080/health` fails with "Unable to connect to the remote server". `netstat` shows only :5173 (node) listening. No `dotnet` process is running.
- Reproduced: `POST http://localhost:5173/api/orders` with body `{}` returns 500 with no body.
- `src/lib/api.js`: `BASE = VITE_API_BASE_URL || '/api'`. `.env.local` has `VITE_API_BASE_URL=/api`, so calls go through the Vite proxy. In `request()`, when `!res.ok` and the payload is empty, the message is `` `Request failed (${res.status})` ``. A real response from the C# API would carry a ProblemDetails `title` (for example "An unexpected error occurred."), so a bare "Request failed (500)" means the API was never reached.
- `vite.config.js` proxy: `/api` -> `http://localhost:5080`.
- Callers: `src/pages/Cart.jsx:47` (`postOrder`), `src/pages/OrderStatus.jsx:406` and `:441` (`submitPayment`). There is no Supabase edge function, Stripe or Paystack code. Payment is a manual GCash reference submitted through the C# API.

## Things checked and ruled out

- Config: `dotnet user-secrets` for `FoodHerons.Api` has `Supabase:Url`, `Supabase:ServiceRoleKey`, `Supabase:Issuer` and `Supabase:Audience` set (values not printed). `appsettings*.json` hold placeholders, so the API only starts when user-secrets or env vars supply real values. `Program.cs` throws on startup if `Url` or `ServiceRoleKey` is empty. This is why the API will not run in any shell that lacks them. In the Development environment, user-secrets apply.
- Database objects: with the service-role key, `rpc/submit_payment` and `rpc/transition_order` (4-arg) both returned HTTP 400 for a nonexistent order. That is the expected FH002 "order not found" error, so migrations 0007 to 0010 are applied. If the functions were missing, PostgREST would return 404. I did not call `place_order`, to avoid creating data. Migration 0010 changes the column default to `awaiting_payment`, so it is covered by the same check.
- Payload shape: `Db.cs` RPC bodies (`p_student`, `p_vendor`, `p_subtotal`, `p_total`, `p_pickup`, `p_note`, `p_items`) match the `place_order` signature in 0007. `submit_payment` parameters match 0010.
- Recent commits: `8d7c06e` (favorites) and `89a60cc` (admin logout) touch only front-end favorites and the admin top bar. Neither touches `src/lib/api.js`, Cart, OrderStatus, `server/` or `supabase/`. They did not cause this.
- Prior reports: `order-500-fix` (empty Npgsql connection string) and `order-https-rearchitecture` (moved to PostgREST over HTTPS) both fixed server-side 500s. Those returned ProblemDetails with `code: INTERNAL` and a correlationId. The current symptom has no body, so it is a different, earlier failure: the server is down.

## Alternative causes (if the API is running and the 500 persists)

1. The API returns a clean 500 `INTERNAL` ("An unexpected error occurred."). The message would then be that title, not "Request failed (500)". Check the API console for `Place-order DB failure` or `Submit-payment DB failure`. Likely causes are an expired or wrong service-role key (PostgREST 401) or an RPC error.
2. `Supabase:Url` or `Supabase:Issuer` wrong in user-secrets, which gives 401 or 500 on JWT validation.
3. `Cart.jsx` sends a payload that fails validation. That gives 422 with a `code`, not 500.

## Recommendation (nothing implemented)

1. Start the API: `dotnet run --project c:\Users\paulc\Projects\FoodHerons\server\FoodHerons.Api` (profile `http`, Development, port 5080). Confirm `http://localhost:5080/health` returns `{"status":"ok"}`, then retry checkout. Run it in a second terminal alongside `npm run dev`.
2. Optional hardening so the cause is obvious next time:
   - In `src/lib/api.js`, wrap `fetch` and map a bare 500/502/503/504 with no JSON body to a message like "Order service is unreachable. Is the API running on :5080?".
   - Add an npm script (for example `dev:all`) that starts both Vite and the API.
3. If the API is running and the error continues, read its console log. The correlationId in the response body matches the log line.
