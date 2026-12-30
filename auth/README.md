# OTOJI authentication Worker

Better Auth handles Google sign-in for the same-origin page at https://otoji.org/auth/.
The Worker owns only `otoji.org/auth/api/*`. The website serves the page itself.
No database or KV binding is required.

## Setup

From this directory run `bun install --frozen-lockfile` and `bun test`.
Tests use dummy credentials and do not complete a live Google login.

Create a Google Web application OAuth client with authorized redirect URI
`https://otoji.org/auth/api/callback/google`. Use the Cloudflare account managing
the otoji.org zone. Provision these Worker secrets with Wrangler 4, entering
each value at the prompt. Generate a unique high-entropy secret of at least
32 random bytes for BETTER_AUTH_SECRET, for example with `openssl rand -hex 32`.

```sh
bunx wrangler@4 secret put BETTER_AUTH_SECRET
bunx wrangler@4 secret put GOOGLE_CLIENT_ID
bunx wrangler@4 secret put GOOGLE_CLIENT_SECRET
bunx wrangler@4 deploy
```

Missing settings return HTTP 503. Keep secrets out of the frontend, source
control and logs. Verify sign-in and sign-out on the official site after deployment.

## Session boundary

Session data uses encrypted JWE cookies with a one-hour lifetime. Cookies
are host-only, Secure, HttpOnly, SameSite=Lax and scoped to /auth/api.
Sign-out clears this browser's cookies. Stateless sessions cannot be individually
revoked server-side. Rotating BETTER_AUTH_SECRET invalidates all sessions.
Google account tokens are not persisted. The session endpoint returns only
`null` or `{user:{name,email}}`. No application access token or cross-origin
session exchange is provided. Local clients should open the official login page
and must not infer authorization merely from the popup closing.
