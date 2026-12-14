import { betterAuth } from "better-auth/minimal"

const origin = "https://otoji.org"
const home = origin + "/auth/"
const basePath = "/auth/api"
const routes = new Map([
  [basePath + "/sign-in/social", "POST"],
  [basePath + "/callback/google", "GET"],
  [basePath + "/get-session", "GET"],
  [basePath + "/sign-out", "POST"],
])

function createAuth(env) {
  return betterAuth({
    baseURL: origin,
    basePath,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [origin],
    socialProviders: {
      google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
    },
    session: {
      expiresIn: 3600,
      cookieCache: { enabled: true, maxAge: 3600, strategy: "jwe", refreshCache: false },
    },
    account: { storeAccountCookie: false, storeStateStrategy: "cookie" },
    advanced: {
      useSecureCookies: true,
      cookiePrefix: "otoji",
      defaultCookieAttributes: { path: basePath, httpOnly: true, secure: true, sameSite: "lax" },
    },
    logger: { disabled: true },
    telemetry: { enabled: false },
  })
}

export default {
  async fetch(request, env) {
    const headers = new Headers({
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    })
    const json = (body, status = 200) => Response.json(body, { status, headers })
    const fail = status => json({ error: "auth_unavailable" }, status)
    const url = new URL(request.url)
    const method = routes.get(url.pathname)
    if (url.origin !== origin || !method) return fail(404)
    if (request.method !== method) return fail(405)
    const callback = url.pathname.endsWith("/callback/google")
    const signIn = url.pathname.endsWith("/sign-in/social")
    if (!callback && url.search) return fail(400)
    if (!callback && (method === "POST" || request.headers.has("origin")) &&
        request.headers.get("origin") !== origin) return fail(403)
    if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.trim().length < 32 ||
        !env.GOOGLE_CLIENT_ID?.trim() || !env.GOOGLE_CLIENT_SECRET?.trim()) return fail(503)

    try {
      if (method === "POST") {
        const body = { provider: "google", callbackURL: home, disableRedirect: true }
        if (signIn) {
          if (!request.headers.get("content-type")?.startsWith("application/json")) return fail(415)
          const input = await request.json().catch(() => null)
          if (input?.provider !== body.provider || input.callbackURL !== home ||
              input.disableRedirect !== true) return fail(400)
        }
        // Never forward optional client-supplied scopes, tokens or redirect URLs.
        request = new Request(url, {
          method,
          headers: { origin, cookie: request.headers.get("cookie") || "", "content-type": "application/json" },
          body: JSON.stringify(signIn ? body : {}),
        })
      }
      const result = await createAuth(env).handler(request)
      const cookies = result.headers.getSetCookie?.() ?? result.headers.getAll("Set-Cookie")
      for (const cookie of cookies) headers.append("Set-Cookie", cookie)
      if (callback) {
        headers.set("Location", result.headers.get("location") === home ? home : home + "?error=oauth")
        return new Response(null, { status: 302, headers })
      }
      if (!result.ok) return fail(result.status >= 400 ? result.status : 502)
      if (method === "POST" && !signIn) return json({ success: true })
      const data = await result.json()
      if (signIn) {
        const target = new URL(data.url)
        if (target.origin !== "https://accounts.google.com") return fail(502)
        return json({ url: target.href, redirect: false })
      }
      if (!data?.user) return json(null)
      const { name, email } = data.user
      return json({ user: { name, email } })
    } catch {
      return fail(503)
    }
  },
}
