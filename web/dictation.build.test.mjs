// Run with node --import tsx --test dictation.build.test.mjs from web/.
// No real microphone, model download, source edits or open network port.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer as httpServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Script, runInNewContext } from "node:vm";
import { createServer } from "vite";
import { dictationPages } from "./dictation.build.ts";

const file = (path) => fileURLToPath(new URL(path, import.meta.url));

function requests(preview = false) {
  let route, watched;
  const configure = preview ? dictationPages.configurePreviewServer : dictationPages.configureServer;
  configure({
    config: { server: {}, preview: {} },
    watcher: { on() {}, add: (paths) => { watched = paths; } },
    middlewares: { use: (fn) => { route = fn; } },
  });
  const get = async (url, host = "127.0.0.1:5173") => {
    const response = {
      writeHead(status, headers) { this.statusCode = status; this.headers = headers; },
      end(body) { this.body = body; },
    };
    await route({ url, host, method: "GET", headers: { host } }, response, (err) => {
      if (err) throw err;
      response.next = true;
    });
    return response;
  };
  return { get, watched };
}

test("development dashboard uses a raw bridge and a loopback-only loader", async () => {
  const { get, watched } = requests();
  assert.ok(watched.some((name) => name.endsWith("/tab-dictation/client.user.js")));
  assert.ok(watched.some((name) => name.endsWith("/web/src/providers/stt/sensevoice.ts")));
  assert.ok(!watched.some((name) => /(?:\.env|models\/|\.run\/|node_modules\/)/.test(name)));
  const redirect = await get("/dictation?test=1");
  assert.equal(redirect.statusCode, 301);
  assert.equal(redirect.headers.Location, "/dictation/?test=1");
  const { body } = await get("/dictation/");
  for (const marker of ['data-browser="true"', 'data-dev="true"', 'src="./dictation.hot.js"']) {
    assert.ok(body.includes(marker));
  }
  assert.doesNotMatch(body, /@vite\/client/);
  for (const name of ["dictation.hot.js", "revisions.json"]) {
    const path = "/dictation/" + name;
    assert.equal((await get(path)).headers["Cache-Control"], "no-store");
    assert.equal((await get(path, "elsewhere.test")).statusCode, 403);
    assert.equal((await requests(true).get(path)).statusCode, 404);
  }
  const url = "/dictation/tab-dictation.dev.user.js";
  const installer = await get(url);
  new Script(installer.body);
  const version = installer.body.match(/@version\s+([\d.]+)/)[1];
  assert.ok(installer.body.includes("tabDictationLoaderVersion = '" + version + "'"));
  assert.ok((await get("/dictation/app.js")).body.includes("latestLoader = '" + version + "'"));
  assert.equal(installer.headers["Cache-Control"], "no-store");
  assert.match(installer.body, /@grant\s+GM_unregisterMenuCommand/);
  assert.equal(installer.body.includes("__TAB_DICTATION_BASE__"), false);
  assert.ok(installer.body.includes("http://127.0.0.1:5173/dictation"));
  assert.deepEqual(installer.body.match(/^\/\/ @connect\s+.+$/gm), ["// @connect      127.0.0.1"]);
  assert.ok((await get(url, "localhost:5151")).body.includes("@connect      localhost"));
  assert.equal((await get(url, "elsewhere.test")).statusCode, 403);
  assert.equal((await requests(true).get(url)).statusCode, 404);
  assert.equal((await get("/dictation/.env")).statusCode, 404);
  assert.ok((await get("/editor/")).next);
});

test("Dictation installs within its own URL prefix with local PNGs", async () => {
  const { get } = requests();
  const result = await get("/dictation/manifest.webmanifest");
  assert.equal(result.statusCode, 200);
  assert.match(result.headers["Content-Type"], /^application\/manifest\+json/);
  const manifest = JSON.parse(result.body);
  assert.equal(manifest.display, "standalone");
  for (const path of ["/", "/dictation/", "/preview/dictation/"]) {
    const base = new URL(path, "https://example.test/");
    const url = new URL("manifest.webmanifest", base);
    assert.equal(new URL(manifest.start_url, url).href, base.href);
    assert.equal(new URL(manifest.scope, url).href, base.href);
  }
  assert.deepEqual(manifest.icons.map(icon => icon.sizes), ["192x192", "512x512"]);
  for (const icon of manifest.icons) {
    const path = new URL(icon.src, "https://example.test/dictation/manifest.webmanifest").pathname;
    const { headers, body } = await get(path);
    assert.equal(headers["Content-Type"], "image/png");
    assert.equal(body.subarray(0,8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(body.readUInt32BE(16) + "x" + body.readUInt32BE(20), icon.sizes);
  }
});

test("install prompt is single-use, survives markup replacement and hides in standalone mode", async () => {
  const { get } = requests();
  const { body } = await get("/dictation/install.js");
  const listeners = {};
  const addEventListener = (name, fn) => { listeners[name] = fn; };
  let button = { hidden: true };
  let helped = 0, prompted = 0;
  const dialog = { showModal() { helped++; } };
  const display = { matches: false, addEventListener };
  runInNewContext(body, {
    window: { addEventListener },
    document: { addEventListener, getElementById: id => id === "install-app" ? button : dialog },
    navigator: {}, isSecureContext: true, matchMedia: () => display,
  });
  assert.equal(button.hidden, false);
  listeners.beforeinstallprompt({ preventDefault() {}, async prompt() { prompted++; } });
  button = { hidden: true };
  listeners["tab-dictation:updated"]();
  assert.equal(button.hidden, false);
  await listeners.click({ target: button, isTrusted: false });
  assert.equal(prompted, 0);
  await listeners.click({ target: button, isTrusted: true });
  assert.equal(prompted, 1);
  assert.equal(helped, 0);
  await listeners.click({ target: button, isTrusted: true });
  assert.equal(helped, 1);
  display.matches = true;
  listeners.change();
  assert.equal(button.hidden, true);
  display.matches = false;
  listeners.appinstalled();
  assert.equal(button.hidden, true);
});

test("production emits only the static allowlist, with no development grants or loader", async () => {
  const assets = {};
  await dictationPages.generateBundle.call({ emitFile: ({ fileName, source }) => { assets[fileName] = source; } });
  assert.deepEqual(Object.keys(assets).sort(), [
    "dictation/app.js", "dictation/engine.js", "dictation/icon-192.png", "dictation/icon-512.png",
    "dictation/identity.js", "dictation/index.html", "dictation/install.js", "dictation/manifest.webmanifest", "dictation/meter.js",
    "dictation/polish.js", "dictation/reading.css", "dictation/reading.js", "dictation/screen.css", "dictation/screen.js", "dictation/style.css", "dictation/tab-dictation.user.js", "dictation/worker.js",
  ]);
  assert.doesNotMatch(assets["dictation/index.html"], /data-dev=|@vite\/client|dictation\.hot\.js/);
  const page = assets["dictation/index.html"];
  assert.ok(page.includes('rel="manifest" href="./manifest.webmanifest"'));
  assert.ok(page.includes('src="./install.js"'));
  assert.match(page, /<script defer src="\.\/polish\.js"><\/script>/);
  // Keep the shipped consent controls separate from the enabled vocabulary
  // preference. An old installer must not silently enable a new send mode.
  assert.match(page, /<input\b[^>]*\bid="context"[^>]*\bchecked\b/);
  assert.match(page, /<option\b[^>]*\bvalue="site"[^>]*\bselected\b/);
  const local = page.match(/<input\b[^>]*\bid="local-polish"[^>]*>/)?.[0];
  assert.ok(local);
  assert.match(local, /\bautocomplete="off"/);
  assert.doesNotMatch(local, /\bchecked\b/);
  assert.match(page, /id="send-state" role="status"/);
  new Script(assets["dictation/polish.js"]);
  assert.doesNotMatch(assets["dictation/polish.js"], /POLISH_TOKEN|env\.AI|CLOUDFLARE_API_TOKEN/);
  for (const id of ["log-list", "log-count", "log-clear", "wake-chat", "wake-send", "resource-note", "route-sound", "adapter-settings", "adapter-code"]) assert.ok(page.includes('id="' + id + '"'));
  const script = assets["dictation/tab-dictation.user.js"];
  const version = script.match(/@version\s+([\d.]+)/)[1];
  assert.ok(script.includes("tabDictationVersion = '" + version + "'"));
  assert.ok(assets["dictation/app.js"].includes("latestClient = '" + version + "'"));
  assert.match(script, /tabDictationProtocol = '2'/);
  assert.match(script, /tabDictationAuto = '1'/);
  // The installed script and dashboard can upgrade independently.
  const capacity = script.match(/tabDictationWords = '(\d+)'/)?.[1];
  const control = page.match(/<input\b[^>]*\bid="top"[^>]*>/)?.[0];
  assert.equal(capacity, "128");
  assert.ok(control?.includes('value="' + capacity + '"') && control.includes('max="' + capacity + '"'));
  assert.match(assets["dictation/app.js"], /tabDictationWords/);
  assert.match(assets["dictation/app.js"], /tabDictationAuto/);
  new Script(script);
  assert.match(script, /const HUB = 'https:\/\/otoji.org\/dictation'/);
  assert.doesNotMatch(script, /@connect|@grant\s+GM_xmlhttpRequest|new Function\(|__COMMON_WORDS_BLOOM__/);
  // Dev takeover removes the production menu as well as its listeners.
  assert.match(script, /tab-dictation:dev-probe/);
  for (const grant of ["GM_deleteValue", "GM_removeValueChangeListener", "GM_unregisterMenuCommand"]) {
    assert.equal(script.match(new RegExp("@grant\\s+" + grant + "\\b", "g"))?.length, 1);
  }
});

test("the public installer omits routing metadata when masking a protected editor", async () => {
  const assets = {};
  await dictationPages.generateBundle.call({ emitFile: ({ fileName, source }) => { assets[fileName] = source; } });
  const body = assets["dictation/tab-dictation.user.js"];
  const source = body.match(/^([ \t]*)function headersFor\(slice, stamp\) \{[\s\S]*?^\1\}/m)?.[0];
  assert.ok(source);
  const labels = [];
  const headers = runInNewContext(source + "\nheadersFor", {
    announceTitle: (slice) => labels.push(slice.id),
    tabId: "fixture-tab", location: { hostname: "private.invalid" },
  });
  const target = { id: "opaque", start: 10, version: 0, page: "fixture-page", field: "textarea" };
  assert.equal(headers(target, 20)["X-TD-Site"], "private.invalid");
  for (const mode of ["sensitive", "paused"]) {
    const result = headers({ ...target, mode, written: 1, length: 13, reason: "written" }, 20);
    assert.deepEqual({ ...result }, {
      "X-TD-Target": "opaque", "X-TD-Start": "10", "X-TD-At": "20", "X-TD-Version": "0", "X-TD-Mode": mode,
    });
  }
  assert.deepEqual(labels, ["opaque"]);
});

test("Vite exposes only watched file revisions without injecting a reload client", async (t) => {
  // A no-op watcher and unbound HTTP server exercise Vite's change pipeline in memory.
  const server = await createServer({
    root: file("./"), configFile: false, envFile: false, logLevel: "silent", publicDir: false,
    plugins: [dictationPages], appType: "custom", optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: { server: httpServer() }, watch: null },
  });
  t.after(() => server.close());
  // Exercise the actual middleware chain, including Vite's fallback, with no port.
  const request = (url) => new Promise((resolve, reject) => {
    const req = { url, method: "GET", headers: { host: "localhost:5173" } };
    server.middlewares(req, { writeHead() {}, end: resolve }, reject);
  });
  const snapshot = async () => JSON.parse(await request("/dictation/revisions.json"));
  const html = await request("/dictation/");
  assert.doesNotMatch(html, /@vite\/client/);
  assert.equal(await request("/dictation/dictation.hot.js"), readFileSync(file("./dictation.hot.js"), "utf8"));
  const initial = await snapshot();
  assert.ok(html.includes('data-started="' + initial.started + '"'));
  assert.ok(html.includes('data-revision="' + initial.revision + '"'));
  let previous = initial;
  for (const [input, expected] of [
    ["../tab-dictation/client.user.js", "client.user.js"],
    ["../tab-dictation/badge-panel.js", "client.user.js"],
    ["../tab-dictation/browser/relay.js", "browser/relay.js"],
    ["../tab-dictation/public/polish.js", "public/polish.js"],
    ["../tab-dictation/browser/qwen.js", "browser/worker.js"],
    ["./src/providers/stt/sensevoice.ts", "browser/worker.js"],
    ["../tab-dictation/public/index.html", "public/index.html"],
    ["./dictation.hot.js", "dictation.hot.js"],
  ]) {
    server.watcher.emit("change", file(input));
    await new Promise((resolve) => setImmediate(resolve));
    const next = await snapshot();
    assert.ok(next.revision > previous.revision, input);
    assert.deepEqual(next.files, { ...previous.files, [expected]: next.revision });
    previous = next;
  }
  server.watcher.emit("change", file("../tab-dictation/.run/dev.log"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await snapshot(), previous);
});

async function bridge(first) {
  const events = [];
  const document = {
    currentScript: { dataset: { started: "10", revision: "20" } },
    dispatchEvent: event => events.push(event),
  };
  let next, packet = first;
  const fetch = async url => {
    assert.equal(url, "./revisions.json");
    if (!packet) throw new Error("disconnected");
    return { ok: true, json: async () => packet };
  };
  const source = readFileSync(file("./dictation.hot.js"), "utf8");
  assert.doesNotMatch(source, /@vite\/client|import\.meta\.hot|location\b|\.reload\(/);
  runInNewContext(source, { document, Event, CustomEvent, AbortSignal, fetch, setTimeout(fn) { next = fn; } });
  await new Promise(resolve => setImmediate(resolve));
  return { events, async poll(data) { packet = data; await next(); } };
}

test("the raw bridge combines missed updates and forwards only fresh revision metadata", async () => {
  const data = { started: 10, revision: 23, files: {
    "client.user.js": 23, "public/screen.js": 22, "public/index.html": 19,
  }, code: "ignored" };
  const { events, poll } = await bridge(data);
  await poll(data);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "tab-dictation:update");
  assert.deepEqual(JSON.parse(events[0].detail), {
    revision: "23", files: ["client.user.js", "public/screen.js"],
  });
});

test("restart, disconnect, invalid or unsafe changes request a manual refresh only", async () => {
  const base = { started: 10, revision: 21, files: { "public/app.js": 21 } };
  for (const data of [
    null, { ...base, started: 11 }, { ...base, revision: 19 }, { ...base, revision: "bad" },
    { ...base, files: { "../secret.js": 21 } }, { ...base, files: { "dictation.hot.js": 21 } },
    { ...base, files: { "public/identity.js": 21 } }, { ...base, files: { "public/app.js": 22 } },
  ]) {
    const { events } = await bridge(data);
    assert.deepEqual(events.map(event => event.type), ["tab-dictation:refresh-required"]);
  }
  const { events, poll } = await bridge(null);
  await poll(null);
  await poll(base);
  assert.deepEqual(events.map(event => event.type), ["tab-dictation:refresh-required", "tab-dictation:update"]);
});
