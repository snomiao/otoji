// Run with node --import tsx --test dictation.build.test.mjs from web/.
// No real microphone, model download, source edits or open network port.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer as httpServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Script, runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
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
  assert.ok((await get("/")).body.includes('<base href="/dictation/">'));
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
    "dictation-sw.js", "dictation/app.js", "dictation/engine.js", "dictation/icon-192.png", "dictation/icon-512.png",
    "dictation/identity.js", "dictation/index.html", "dictation/install.js", "dictation/latency.js", "dictation/locations.js", "dictation/manifest.webmanifest", "dictation/meter.js",
    "dictation/offline-model.js", "dictation/ort-wasm-simd-threaded.asyncify.mjs", "dictation/ort-wasm-simd-threaded.mjs", "dictation/ort-wasm-simd-threaded.wasm",
    "dictation/polish.js", "dictation/qwen-runtime.bin", "dictation/reading.css", "dictation/reading.js", "dictation/screen.css", "dictation/screen.js", "dictation/speaker-api.js", "dictation/speaker-worker.js", "dictation/style.css", "dictation/tab-dictation.user.js", "dictation/worker.js",
    "index.html",
  ]);
  assert.doesNotMatch(assets["dictation/index.html"], /data-dev=|@vite\/client|dictation\.hot\.js/);
  assert.doesNotMatch(assets["dictation-sw.js"], /__OTOJI_/);
  assert.doesNotMatch(assets["dictation/worker.js"], /cdn\.jsdelivr\.net\/npm\/onnxruntime|ort-wasm-simd-threaded\.jsep/);
  for (const path of ["silero/silero_vad.onnx", "libfvad/libfvad.wasm"]) {
    const vad = readFileSync(file("../tab-dictation/browser/" + path)).toString("base64");
    assert.ok(assets["dictation/worker.js"].includes(vad));
    assert.ok(!assets["dictation/speaker-worker.js"].includes(vad));
  }
  assert.ok(assets["dictation/worker.js"].includes("The WebRTC project authors"));
  assert.ok(assets["dictation/worker.js"].includes("Silero Team"));
  assert.ok(assets["dictation/qwen-runtime.bin"].length < 25*1024*1024);
  const page = assets["dictation/index.html"];
  assert.ok(assets["index.html"].includes('<base href="/dictation/">'));
  assert.ok(assets["index.html"].includes('href="/graph/"'));
  assert.match(assets["index.html"], /<script>[^]*?location\.replace\([^]*?<\/script>/);
  assert.ok(!assets["index.html"].includes('src="/graph/legacy.js"'));
  assert.ok(assets["index.html"].includes('data-browser="true"'));
  assert.match(page, /id="speaker-model"[\s\S]*?id="speaker-record"[\s\S]*?aria-controls="speaker-dialog"/);
  assert.match(page, /id="provider-consent" autocomplete="off">/);
  assert.match(assets["dictation/locations.js"], /model-trigger/);
  assert.match(assets["dictation/screen.css"], /\.model-menu/);
  assert.match(page, /class="brand">.*>OTOJI\.org<\/h1>/);
  assert.match(page, /可直接开麦记录/);
  assert.match(assets["dictation/app.js"], /tab-dictation:prefix/);
  assert.match(assets["dictation/tab-dictation.user.js"], /tab-dictation:prefix-result/);
  const asrConfig = page.match(/<dialog id="words-dialog"[^>]*>([\s\S]*?)<\/dialog>/)?.[1];
  assert.match(asrConfig, /id="speaker-filter"[^>]*>声纹筛选[\s\S]*id="speaker-model"[\s\S]*id="speaker-record"/);
  assert.equal(page.match(/id="speaker-filter"/g)?.length, 1);
  const stages = ["wake-filter","asr-enabled","polish-enabled","polish-range","auto-input","local-polish"];
  let previous = -1;
  for (const id of stages) {
    const pos = page.indexOf('id="' + id + '"');
    assert.ok(pos > previous, "missing or misplaced dictation step " + id);
    previous = pos;
  }
  assert.match(page, /id="asr-enabled"[^>]*\bchecked\b/);
  assert.doesNotMatch(page, /id="asr-enabled"[^>]*\bdisabled\b/);
  assert.match(page, /id="auto-input"[^>]*\bchecked\b/);
  assert.match(page, /id="endpoint-ms"[^>]*value="200"/);
  assert.match(page, /id="send-delay"[^>]*value="1500"/);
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
  assert.match(page, /id="phrase-send" checked/);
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


test("optional CAM++ worker and WASM are separate, local assets below the Pages limit", async () => {
  const { get } = requests();
  const page = (await get("/dictation/")).body;
  assert.doesNotMatch(page, /<[^>]*(?:speaker-worker|ort-wasm|campplus)/i);
  for (const [name, mime] of [
    ["speaker-worker.js", "text/javascript"],
    ["ort-wasm-simd-threaded.mjs", "text/javascript"],
    ["ort-wasm-simd-threaded.wasm", "application/wasm"],
  ]) {
    const result = await get("/dictation/" + name);
    assert.equal(result.statusCode, 200);
    assert.equal(result.headers["Content-Type"].split(";")[0], mime);
    assert.ok(Buffer.byteLength(result.body) < 25 * 1024 * 1024);
    if (name.endsWith(".wasm")) assert.equal(result.body.subarray(0,4).toString("hex"), "0061736d");
  }
});

// Exercise the worker protocol with synthetic PCM and normalized test vectors.
// The actual downloaded model and any real microphone are deliberately absent.
function speakerWorker() {
  const input = readFileSync(file("../tab-dictation/browser/speaker-worker.ts"), "utf8");
  const { code } = transformSync(input, { loader: "ts", format: "cjs", target: "es2022" });
  const replies = [], requests = [];
  let busy = false;
  const self = { location: { href: "https://otoji.org/dictation/speaker-worker.js?v=1" },
    postMessage: value => replies.push(structuredClone(value)) };
  function createVoiceprintExtractor(options, deps) {
    assert.equal(options.wasmBaseUrl, "https://otoji.org/dictation/");
    assert.equal(options.model.bytes, 28281164);
    assert.equal(options.model.sha256, "aa3cfc16963a10586a9393f5035d6d6b57e98d358b347f80c2a30bf4f00ceba2");
    return {
      async warm(consent) {
        assert.equal(consent, true);
        await deps.fetch(options.model.url, {});
      },
      async extract(samples) {
        assert.equal(busy, false);
        busy = true;
        await Promise.resolve();
        busy = false;
        const embedding = new Float32Array(192);
        embedding[samples[0] > 0 ? 0 : 1] = 1;
        return { embedding };
      },
      async dispose() {},
    };
  }
  runInNewContext(code, {
    self, URL, Float32Array, exports: {}, module: {},
    require: () => ({ createVoiceprintExtractor }),
    fetch: (url, init) => { requests.push({ url, init }); },
  });
  const send = data => self.onmessage({ data });
  return { requests, replies, send };
}

test("speaker verification waits for opt-in, keeps vectors private and rejects bad audio", async () => {
  const { requests, replies, send } = speakerWorker();
  const settle = () => new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 0);
  send({ type:"warm" });
  await settle();
  assert.equal(requests.length, 1);
  const { url, init } = requests[0];
  assert.match(url, /^https:\/\/huggingface\.co\/Luigi\/campplus-zh-en-onnx\/resolve\/[0-9a-f]{40}\/campplus_zh_en_fp32\.onnx$/);
  assert.equal(init.credentials, "omit");
  assert.equal(init.referrerPolicy, "no-referrer");
  assert.equal(init.body, undefined);
  const pcm = n => Float32Array.from({ length:n }, (_, i) => (0.1 + 0.08 * Math.sin(i/700)) * Math.cos(i/5));
  const enrollment = pcm(96000);
  send({ type:"enroll", samples:enrollment });
  const tests = [pcm(16000), pcm(16000).map(x => -x), pcm(15999), new Float32Array(32000),
    new Float32Array(32000).fill(0.5), pcm(16000).fill(NaN, 0, 1), pcm(480001),
    pcm(16000).map((_,i) => 0.1 * Math.cos(i/5)), pcm(16000).fill(1, 0, 400),
    pcm(16000).map((x,i) => i%2 ? -x : x), pcm(16000).map(x => x * .001)];
  tests.forEach((samples,id) => send({ type:"verify", id, samples }));
  await settle();
  assert.deepEqual(replies, [{ type:"ready" }, { type:"enrolled" },
    ...tests.map((_,id) => ({ type:"verified", id, ok:id === 0 }))]);
  assert.equal(requests.length, 1);
  for (const samples of [enrollment, ...tests]) assert.ok(samples.every(x => x === 0));
  for (const samples of [pcm(95999), new Float32Array(96000)]) {
    const failing = speakerWorker();
    failing.send({ type:"warm" });
    failing.send({ type:"enroll", samples });
    failing.send({ type:"verify", samples:pcm(16000), id:1 });
    await settle();
    assert.deepEqual(failing.replies, [{ type:"ready" }, { type:"error" }]);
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
    ["../tab-dictation/browser/vad.ts", "browser/worker.js"],
    ["../tab-dictation/browser/vad-webrtc.ts", "browser/worker.js"],
    ["../tab-dictation/browser/libfvad/libfvad.wasm", "browser/worker.js"],
    ["../tab-dictation/browser/silero/silero_vad.onnx", "browser/worker.js"],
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
