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
    watcher: { add: (paths) => { watched = paths; } },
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

test("development dashboard uses the native Vite client and a loopback-only loader", async () => {
  const { get, watched } = requests();
  assert.ok(watched.some((name) => name.endsWith("/tab-dictation/client.user.js")));
  assert.ok(watched.some((name) => name.endsWith("/web/src/providers/stt/sensevoice.ts")));
  assert.ok(!watched.some((name) => /(?:\.env|models\/|\.run\/|node_modules\/)/.test(name)));
  const redirect = await get("/dictation?test=1");
  assert.equal(redirect.statusCode, 301);
  assert.equal(redirect.headers.Location, "/dictation/?test=1");
  const { body } = await get("/dictation/");
  for (const marker of ['data-browser="true"', 'data-dev="true"', 'src="/@vite/client"', 'src="/dictation.hot.js"']) {
    assert.ok(body.includes(marker));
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
    "dictation/index.html", "dictation/install.js", "dictation/manifest.webmanifest", "dictation/meter.js",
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

test("Vite routes JS, worker and HTML changes through the hot module without full reload", async (t) => {
  // A no-op watcher and unbound HTTP server exercise Vite's change pipeline in memory.
  const server = await createServer({
    root: file("./"), configFile: false, envFile: false, logLevel: "silent", publicDir: false,
    plugins: [dictationPages], appType: "custom", optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: { server: httpServer() }, watch: null },
  });
  t.after(() => server.close());
  const module = await server.transformRequest("/dictation.hot.js");
  assert.match(module.code, /@vite\/client/);
  const messages = [];
  server.ws.send = (data) => { messages.push(data); };
  for (const [input, expected] of [
    ["../tab-dictation/client.user.js", "client.user.js"],
    ["../tab-dictation/browser/relay.js", "browser/relay.js"],
    ["../tab-dictation/public/polish.js", "public/polish.js"],
    ["../tab-dictation/browser/qwen.js", "browser/worker.js"],
    ["./src/providers/stt/sensevoice.ts", "browser/worker.js"],
    ["../tab-dictation/public/index.html", "public/index.html"],
  ]) {
    const before = messages.length;
    server.watcher.emit("change", file(input));
    await new Promise((resolve) => setImmediate(resolve));
    const events = messages.slice(before).filter((event) => event.type === "custom");
    assert.equal(events.length, 1, input);
    assert.equal(events[0].event, "tab-dictation:update");
    assert.match(events[0].data.revision, /^\d+$/);
    assert.deepEqual(events[0].data.files, [expected]);
    assert.ok(messages.every((event) => event.type !== "full-reload"));
  }
  const revisions = messages.filter((event) => event.type === "custom").map((event) => event.data.revision);
  assert.equal(new Set(revisions).size, revisions.length);
  const count = messages.length;
  server.watcher.emit("change", file("../tab-dictation/.run/dev.log"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(messages.length, count);
});

test("the development bridge forwards revision metadata only", () => {
  let receive;
  const events = [];
  const hot = { accept() {}, on(name, fn) { assert.equal(name, "tab-dictation:update"); receive = fn; } };
  const document = { dispatchEvent: (event) => events.push(event) };
  const source = readFileSync(file("./dictation.hot.js"), "utf8");
  runInNewContext(source.replaceAll("import.meta.hot", "hot"), { hot, document, CustomEvent });
  const data = { revision: "1234", files: ["client.user.js"] };
  receive({ ...data, code: "ignored", origin: "ignored" });
  receive({ ...data, revision: "not code" });
  receive({ ...data, files: ["../secret.js"] });
  receive({ ...data, files: ["https://example.test/client.user.js"] });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "tab-dictation:update");
  assert.deepEqual(JSON.parse(events[0].detail), data);
});
