---
module: auth
owner_area: backend
last_verified_against_commit: f8630c6
depends_on: [data-layer]
---

# Auth

Supabase Auth, **Twitch OAuth only** (`provider: "twitch"`). SSR cookie-based sessions via `@supabase/ssr` and Astro middleware.

## Flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant M as Astro Middleware
  participant S as /api/auth/signin
  participant T as Twitch/Supabase
  participant C as /auth/callback
  participant P as Pages / Layout
  B->>M: HTTP Request (with cookies)
  M->>T: getUser() / validate session
  alt Expired or Invalid Refresh Token
    M->>M: signOut({ scope: "local" })
    M-->>B: Set-Cookie (clear auth cookies)
  end
  M->>P: locals.user & locals.supabase
  B->>S: POST (LoginButton form with next path)
  S->>S: Set temporary httpOnly cookie sb-auth-next
  S->>T: signInWithOAuth(twitch, redirectTo=/auth/callback)
  S-->>B: redirect to Twitch
  B->>T: authorize
  T-->>C: redirect ?code=...
  C->>C: Read & clear sb-auth-next cookie
  C->>T: exchangeCodeForSession(code)
  C-->>B: redirect to next (or default /)
```

- **Sign in**: `POST /api/auth/signin` captures `next` route from form data or query parameter and stores it in a short-lived `sb-auth-next` cookie. The `redirectTo` target URL passed to Supabase remains strictly `${origin}/auth/callback` (without query parameters) to guarantee an exact match against Supabase's allowed Redirect URLs list.
- **Callback**: `GET /auth/callback` exchanges `code` for session, extracts and cleans up `sb-auth-next` (falling back to `?next=` if present), sanitizes the path, and redirects the user to their destination.
- **Sign out**: `POST /api/auth/signout` → `supabase.auth.signOut()` → redirect `/`.
- **OAuth errors**: missing/invalid `code` → redirect `/auth/auth-code-error`.
- **Expired sessions**: detected in Astro middleware (`src/middleware.ts`) via `isSessionExpiredError(error)` → triggers `signOut({ scope: "local" })` before response streaming starts, clearing invalid cookies without crashing with `ResponseSentError`. Protected endpoints (such as `vote.astro`) redirect unauthenticated requests to `/auth/session-expired`.

## Session read & Error handling

Session authentication is handled uniformly in **Astro middleware** (`src/middleware.ts`) before any page or component executes:

1. **Client & Session Initialization**:
   The middleware (`src/middleware.ts`) checks `isPublicCacheableRoute()` first: strictly user-agnostic CDN-cacheable routes (`/streams`, `/streams/*`, `/clips`, `/ranking`, `/api/clips/search`, `/api/ranking/search`, `/sitemap.xml`) receive `createSupabasePublicClient()` (cookie-free anonymous client) and `locals.user = null` with zero `getUser()` calls or `Set-Cookie` emission.
   For all other routes, middleware instantiates `createSupabaseServerClient(context.request, context.cookies)`. If `hasSupabaseAuthCookie(Cookie)` is `false` (no `sb-<ref>-auth-token` cookie, explicitly ignoring `sb-auth-next` and PKCE verifiers), it sets `locals.user = null` immediately without calling `supabase.auth.getUser()`.
   When an auth cookie is present, middleware validates the session via `supabase.auth.getUser()` and exposes:
   - `context.locals.supabase`
   - `context.locals.user`
2. **Active session**:
   Returns `{ data: { user } }`. Pages and layouts read `Astro.locals.user` to render user profile data in `UserMenu`.
3. **Unauthenticated / no session**:
   `@supabase/ssr` returns `AuthSessionMissingError`. Handled gracefully with `user: null`, rendering `LoginButton`.
4. **Expired / invalid session token**:
   Detected via `isSessionExpiredError(error)` (checks `session_expired`, `bad_jwt`, `refresh_token_not_found`, HTTP 401/403). The middleware invokes `signOut({ scope: "local" })` before headers stream, clearing stale cookies from the browser. The request continues as an unauthenticated guest (`user: null`), avoiding `ResponseSentError`.
5. **Network / transient failures**:
   Detected as retryable fetch or 5xx server errors. Handled gracefully as `{ user: null }` so connectivity dips do not break site rendering.
6. **Layout & Server Island Decoupling**:
   `Layout.astro` delegates the header auth UI to `AuthNav.astro` (`server:defer`), and `RankingHub.astro` delegates the guest banner to `RankingGuestBanner.astro` (`server:defer`). Both Server Islands call `Astro.cache.set(false)` + `Cache-Control: private, no-store` and consume `Astro.locals.user` without mutating cookies directly, preventing CDN session leakage on cached shells. `LoginButton` resolves the return `next` path safely from `Referer` via `resolveSafeReturnPath()` inside Server Islands.

## Cookie client contract

The helper `createSupabaseServerClient(request, cookieStore)` in `src/lib/createSupabaseServerClient.ts` centralizes client instantiation across middleware and API routes.
It handles `cookies.getAll` (from request `Cookie` header via `parseCookieHeader`) and `cookies.setAll` (writes to Astro `cookies`, guarded with `try / catch` against late streaming writes). Uses `PUBLIC_SUPABASE_URL` + `PUBLIC_SUPABASE_PUBLISHABLE_KEY`. The same module also exports `createSupabasePublicClient()`, `hasSupabaseAuthCookie()`, and `resolveSafeReturnPath()`.

`src/lib/db-client.ts` re-exports `createSupabaseServerClient` (as well as the legacy alias `createDbClient`) and `supabaseClient` for browser-side usage.

## Do not

Do not add other providers, magic links, or client-side auth without an explicit request — Twitch-only is intentional (`docs/adr/0002-twitch-only-auth.md`).
