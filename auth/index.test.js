import { test, expect } from "bun:test"
import worker from "./worker.js"

const env = {
  BETTER_AUTH_SECRET: "local-test-only-862fca7fcb703262882011",
  GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "fake-private-credential",
}
const origin = "https://otoji.org"
const body = { provider: "google", callbackURL: origin + "/auth/", disableRedirect: true }
function call(path, payload, from = origin, config = env) {
  return worker.fetch(new Request(origin + "/auth/api/" + path, {
    headers: { origin: from, "content-type": "application/json" },
    method: payload ? "POST" : "GET",
    body: JSON.stringify(payload),
  }), config)
}

test("missing secrets fail closed", async () => {
  expect((await call("get-session", undefined, origin, {})).status).toBe(503)
})
test("limits routes, methods, origin and redirect", async () => {
  expect((await call("list-accounts")).status).toBe(404)
  expect((await call("sign-out")).status).toBe(405)
  expect((await call("sign-out", {}, "https://example.com")).status).toBe(403)
  expect((await call("sign-in/social", { ...body, callbackURL: "https://example.com/" })).status).toBe(400)
})
test("creates Google authorization with secure state cookie and fixed callback", async () => {
  const res = await call("sign-in/social", { ...body, scopes: ["unexpected"] })
  expect(res.status).toBe(200)
  const payload = await res.json()
  const url = new URL(payload.url)
  expect(url.origin).toBe("https://accounts.google.com")
  expect(url.searchParams.get("redirect_uri")).toBe(origin + "/auth/api/callback/google")
  expect(url.searchParams.get("scope")).not.toContain("unexpected")
  expect(JSON.stringify(payload)).not.toContain(env.GOOGLE_CLIENT_SECRET)
  const cookie = res.headers.get("set-cookie")
  for (const flag of ["Secure", "HttpOnly", "SameSite=Lax", "Path=/auth/api"]) {
    expect(cookie).toContain(flag)
  }
})
test("anonymous session and local logout", async () => {
  const res = await call("get-session")
  expect(res.headers.get("cache-control")).toContain("no-store")
  expect(await res.json()).toBeNull()
  const out = await call("sign-out", {})
  expect(await out.json()).toEqual({ success: true })
  expect(out.headers.get("set-cookie")).toContain("Max-Age=0")
})
test("bad OAuth state cannot forward credentials", async () => {
  const res = await call("callback/google?state=bogus&code=private")
  expect(res.headers.get("location")).toBe(origin + "/auth/?error=oauth")
  expect(await res.text()).toBe("")
})

