# Forgot/reset password and Google/Facebook sign-in and linking via Supabase Auth

The empty stubs in the forgot-password, reset-password, login/signup social buttons and Connected Accounts rows now call Supabase Auth. `AuthContext` gains six methods. The reset page waits for the recovery session, `/auth/callback` reuses `ConfirmEmail` for the OAuth return, and migration 0011 makes the signup trigger tolerate OAuth users. Provider setup is documented in `setup-checklist.md`, and no secrets or `config.toml` were added.

Watch for: nothing in the live flows could be verified (no credentials), so every end-to-end behavior is untested (confirmed). Migration 0011 must be run by hand before Facebook users without an email can sign in (confirmed). Vendors cannot sign up through OAuth (confirmed, by design).

**Verdict**: APPROVED

## High-level view

Forgot password calls `resetPasswordForEmail` with `redirectTo` set to `/reset-password`. Supabase answers the same for unknown emails, and the UI keeps its generic message, so account existence is not leaked. Errors are collapsed to a rate-limit message or a generic one.

The reset page uses the already-subscribed `AuthProvider` session instead of a page-level `PASSWORD_RECOVERY` listener, which avoids missing an event that fires before mount. It shows "Checking your link", then either the form or "Link expired or invalid" (URL error or 8 s timeout). Success calls `updateUser`, signs out and redirects to `/login`.

Social login calls `signInWithOAuth` with `redirectTo` `/auth/callback`, which renders `ConfirmEmail` with OAuth wording and role-based redirect. Errors from the call show in the existing `auth__error` slot. Signup with the Vendor role is blocked with an explanatory message, since OAuth cannot carry role or store name.

Connected Accounts on Profile and Dashboard now read, link and unlink real identities. Migration 0011 replaces `handle_new_user` so OAuth users get a name fallback, an email fallback to `''` and an avatar. Role coercion is unchanged, so OAuth users cannot become admin or vendor.

<details>
<summary>Issues (4)</summary>

1. **No live verification** (confirmed) — the email flow, both providers, link/unlink and migration 0011 are unexercised. Work through section 8 of `setup-checklist.md` after configuring the dashboards.
2. **Silent failure loading linked providers** (confirmed) — `getLinkedProviders().catch(() => {})` in Profile and Dashboard leaves both rows showing "Connect" on error. Non-blocking; consider surfacing the error.
3. **Any session can use the reset form** (confirmed) — a signed-in user who opens `/reset-password` directly sees the form and can change their password without the old one. Equivalent to the existing `changePassword`, and the plan accepted it. Non-blocking.
4. **Account auto-linking on same email** (possible) — whether a Facebook account with an unverified email merges into an existing email account depends on Supabase's linking rules. Confirm during checklist testing.

</details>

<details>
<summary>Details</summary>

### Recovery session handling on the reset page

`ResetPassword` latches `ready` once a user is seen, so `completePasswordReset` calling `setUser(null)` does not flip the page back to "Checking your link" while the success toast shows. The failure state does not distinguish expired from reused links, but both surface Supabase URL errors or the 8 s timeout, which is adequate. Password strength and confirm-match validation were already present and are kept. Supabase settings such as "Secure password change" could still block `updateUser` after recovery (possible, unverified); the error from `updateUser` is thrown unmodified, so it reaches the form.

### OAuth return and profile creation

`/auth/callback` reuses `ConfirmEmail`'s wait, role-based redirect and failure handling instead of adding a page. Provider errors are read from `error_description` in the query string or hash. A first-time OAuth user gets a `profiles` row from the trigger, as email signups do, with `role = student`. 0011 copies the 0004 body with three changes (name fallback, email fallback for Facebook accounts with no email, avatar), and `avatar_url` exists on `profiles` (0003). Role handling is unchanged. The Login page can create a new student account when someone with no account clicks a social button; this matches the plan.

### Connected Accounts

Link uses `linkIdentity` with a return path (`/profile` or `/dashboard`), and unlink uses `unlinkIdentity` and shows Supabase's error (for example, only one identity) through each page's existing error mechanism. Both require "Manual linking" in Supabase, which the checklist lists.

### Scope

Changes stay within the planned files. The `README` line for 0011 and the comment updates in `AuthLayout` are the only incidental edits. No refactors. There is no `supabase/config.toml` in the repo, so the `env()` placeholder check does not apply; the plan deliberately skipped it, and no `.env` files were touched in the diff.

</details>

<details>
<summary>File map</summary>

- `src/context/AuthContext.jsx`: six new auth methods
- `src/pages/ForgotPassword.jsx`: real reset request, email validation, sending state
- `src/pages/ResetPassword.jsx`: recovery session gate, expired state, `updateUser` call
- `src/pages/Login.jsx`, `src/pages/Signup.jsx`: social buttons wired, vendor guard on signup
- `src/pages/ConfirmEmail.jsx`, `src/App.jsx`: `/auth/callback` route and OAuth copy
- `src/pages/Profile.jsx`, `src/pages/Dashboard.jsx`: real Connected Accounts
- `src/components/AuthLayout.jsx`: stub comments updated
- `supabase/migrations/0011_oauth_profile.sql`, `supabase/README.md`: trigger update and docs
- `.agents/tasks/auth-oauth-reset/*`: plan, checklist, verification, report

Full diff: `git diff HEAD~1`.

</details>
