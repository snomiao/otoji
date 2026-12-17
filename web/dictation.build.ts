import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Connect, Plugin } from "vite";

const root = fileURLToPath(new URL("../tab-dictation/", import.meta.url));
const out = fileURLToPath(new URL("./dist/dictation/", import.meta.url));
const production = "https://otoji.org/dictation";
const source = (name: string) => readFileSync(join(root, name), "utf8");

// Fail the build if a template changed. Replacement text may itself contain JS
// replacement patterns, so always return it from a function.
function inject(text: string, marker: string | RegExp, value: string) {
  let found = false;
  const result = text.replace(marker, () => {
    found = true;
    return value;
  });
  if (!found) throw new Error(`Dictation template is missing ${marker}`);
  return result;
}

const updatedAt = Date.now();
function dashboard() {
  const version = source("client.user.js").match(/^\/\/ @version\s+([\d.]+)/m)?.[1];
  const app = '<script defer src="./app.js"></script>';
  const html = inject(source("public/index.html"), "<html ", '<html data-browser="true" data-version="' + version + '" data-updated-at="' + updatedAt + '" ');
  const linked = inject(html, "</header>", '  <a class="graph-link" href="/graph/">Graph</a>\n  </header>');
  return inject(linked, app, `<script defer src="./engine.js"></script>\n  ${app}`);
}

function home(html: string) {
  // /graph/:room also matches script filenames on Pages. Resolve legacy
  // invitations before any microphone scripts run, with no extra request.
  const legacy = readFileSync(new URL("./graph-legacy.js", import.meta.url), "utf8");
  return inject(html, "<head>", '<head>\n  <base href="/dictation/">\n  <script>' + legacy + '</script>');
}
const browserHome = "|| (location.origin + '/dictation' === HUB && ['/', '/index.html'].includes(location.pathname))";

const normalize = (file: string) => resolve(file).replaceAll("\\", "/");
const web = fileURLToPath(new URL("./", import.meta.url));
const bridge = normalize(join(web, "dictation.hot.js"));
const watchFiles = new Map<string, string>();
for (const name of [
  "client.user.js", "loader.js", "edition.js", "wake-client.js", "reading-client.js", "public/identity.js", "public/locations.js", "public/latency.js", "public/speaker-api.js", "common-words.bloom",
  "browser/engine.js", "browser/relay.js", "browser/worker.js", "browser/speaker-worker.ts",
  "public/index.html", "public/app.js", "public/meter.js", "public/polish.js", "public/reading.js", "public/reading.css", "public/screen.js", "public/screen.css", "public/style.css",
]) watchFiles.set(normalize(join(root, name)), name);

// The worker is built by esbuild, outside Vite's normal module graph. A change
// to a shared recognizer input invalidates the worker as a single unit.
for (const input of [
  "providers/stt/sensevoice.ts", "providers/stt/sensevoice-models.ts",
  "lib/fbank.ts", "lib/onnx-meta.ts", "lib/backoff.ts", "lib/mic-vad.ts",
]) watchFiles.set(normalize(join(web, "src", input)), "browser/worker.js");

for (const name of [
  "qwen.js", "smart-turn.js", "turn-features.mjs", "vad.ts", "silero/silero_vad.onnx", "silero/LICENSE",
  "vad-webrtc.ts", "libfvad/libfvad.wasm", "libfvad/LICENSE", "libfvad/PATENTS",
]) {
  watchFiles.set(normalize(join(root, "browser", name)), "browser/worker.js");
}

// Badge modules are inlined into the userscript, so refresh its installer.
for (const name of ["badge-panel.js", "badge-data.js"]) watchFiles.set(normalize(join(root, name)), "client.user.js");
watchFiles.set(bridge, "dictation.hot.js");
for (const name of ["public/install.js", "public/manifest.webmanifest", "public/icon-192.png", "public/icon-512.png"]) {
  watchFiles.set(normalize(join(root, name)), name);
}

for (const name of ["extractor", "features", "fbank", "ort", "types"]) {
  watchFiles.set(normalize(join(web, "../packages/voiceprint-web/src", name + ".ts")), "browser/speaker-worker.ts");
}

function revisions() {
  const started = Date.now();
  return { started, revision: started, files: {} as Record<string, number> };
}

function devDashboard(dev: ReturnType<typeof revisions>) {
  const html = inject(dashboard(), "<html ", '<html data-dev="true" ');
  // The dashboard and its bridge are both served before Vite transforms them.
  return inject(html, "</head>", `  <script defer src="./dictation.hot.js" data-started="${dev.started}" data-revision="${dev.revision}"></script>
</head>`);
}

function devLoader(hub: string) {
  const loader = inject(inject(inject(source("loader.js"), "/*__browser_home__*/", browserHome.replace("HUB", "base")), "/*__TD_EDITION__*/", source("edition.js")), "__TAB_DICTATION_BASE__", hub);
  const version = JSON.parse(source("package.json")).version;
  if (!/^\d+(?:\.\d+){1,3}$/.test(version)) throw new Error("Invalid dictation loader version");
  return `// ==UserScript==
// @name         Otoji 随页听写 · Browser [Dev]
// @namespace    ${hub}/
// @version      ${version}
// @description  开发版 · 可与正式版同时启用。加载成功后自动暂停本页正式版，首次加载失败时继续使用正式版。最近更新: 2026-12-15 · 静音时自动热更新，保留页面和草稿。
// @match        https://*/*
// @match        http://*/*
// @run-at       document-start
// @inject-into  content
// @sandbox      DOM
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_deleteValue
// @grant        window.close
// @grant        GM_openInTab
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      ${new URL(hub).hostname}
// ==/UserScript==

(() => {
  'use strict'
${loader}
})()
`;
}

function installer(hub: string) {
  if (hub !== production && !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?\/dictation$/.test(hub)) {
    throw new Error("Expected the production or a loopback dictation URL");
  }
  const filter = readFileSync(join(root, "common-words.bloom"));
  if (filter.length !== 256 * 1024) throw new Error("Invalid dictation word filter");
  let client = inject(source("client.user.js"), "/*__browser_home__*/", browserHome);
  client = inject(client, "/*__edition__*/", source("edition.js"));
  client = inject(client, "/*__badge-panel__*/", source("badge-panel.js"));
  client = inject(client, "/*__badge-data__*/", source("badge-data.js"));
  client = inject(client, "/*__wake-client__*/", source("wake-client.js"));
  client = inject(client, "/*__reading-client__*/", source("reading-client.js"));
  client = inject(client, /^\/\/[ \t]+@name[ \t]+[^\r\n]+/m, "// @name         Otoji 随页听写 · Browser");
  client = inject(client, /^\/\/[ \t]+@namespace[ \t]+[^\r\n]+/m, `// @namespace    ${hub}/`);
  client = inject(client, /^\/\/[ \t]+@connect[ \t]+[^\r\n]+\r?\n/m, "");
  client = inject(client, "// @connect      otoji.org\n", "");
  const extra = ["GM_deleteValue", "GM_removeValueChangeListener"]
    .filter((api) => !new RegExp("^//[ \\t]+@grant[ \\t]+" + api + "\\b", "m").test(client))
    .map((api) => "// @grant        " + api + "\n").join("");
  client = inject(client, /^\/\/[ \t]+@grant[ \t]+GM_xmlhttpRequest[ \t]*\r?\n/m, extra);
  client = inject(client, "const HUB = 'http://127.0.0.1:17860'", `const HUB = '${hub}'`);
  client = inject(client, "const relay = null", `const relay = (\n${source("browser/relay.js")}\n)(local, () => session, id)`);
  return inject(client, "__COMMON_WORDS_BLOOM__", filter.toString("base64"));
}

// Keep both VAD engines in the existing worker asset for offline use and
// the private allowlist. Never bundle an unverified model or WASM module.
function vadAssets() {
  function pinned(name: string, length: number, digest: string) {
    const bytes = readFileSync(join(root, "browser", name));
    if (bytes.length !== length || createHash("sha256").update(bytes).digest("hex") !== digest) {
      throw new Error("Unexpected VAD asset " + name);
    }
    return JSON.stringify(bytes.toString("base64"));
  }
  return {
    define: {
      __SILERO_V4_BASE64__: pinned("silero/silero_vad.onnx", 643854,
        "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6"),
      __LIBFVAD_BASE64__: pinned("libfvad/libfvad.wasm", 15331,
        "3fadafc9c5c1c3117d0178ae631484c6dabc72e0f8742b95c370cd39f46cf171"),
    },
    banner: { js: [
      "/*! Silero VAD v4", source("browser/silero/LICENSE"),
      "WebRTC VAD", source("browser/libfvad/LICENSE"), source("browser/libfvad/PATENTS"), "*/"
    ].join("\n") },
  };
}

async function worker(entry: string) {
  const result = await build({
    ...(entry === "browser/worker.js" ? vadAssets() : {}),
    entryPoints: [join(root, entry)],
    nodePaths: [join(web, "node_modules")],
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    conditions: ["onnxruntime-web-use-extern-wasm"],
    // Only dictation uses the local CPU runtime. Leave graph providers unchanged.
    plugins: [{
      name: "dictation-offline-ort",
      setup(builder) {
        builder.onLoad({filter:/[\\/]stt[\\/]sensevoice\.ts$/}, ({path}) => {
          const cpu = readFileSync(path,"utf8").replaceAll('import("onnxruntime-web")','import("onnxruntime-web/wasm")');
          return {loader:"ts",contents:inject(cpu,/ort\.env\.wasm\.wasmPaths = [^;]+;/,
            'ort.env.wasm.wasmPaths = new URL("./", self.location.href).href;')};
        });
      },
    }],
    minify: true,
    write: false,
  });
  return result.outputFiles[0].text;
}

// Production and preview share this allowlist. Only the loopback development
// middleware can add the hot module and privileged development installer.
// The WebGPU runtime exceeds the Pages per-file limit uncompressed.
const runtimeFiles = {
  "ort-wasm-simd-threaded.mjs": () => readFileSync(join(web,"node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs"),"utf8"),
  "ort-wasm-simd-threaded.wasm": () => readFileSync(join(web,"node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm")),
  "ort-wasm-simd-threaded.asyncify.mjs": () => readFileSync(join(web,"node_modules/ort-qwen/dist/ort-wasm-simd-threaded.asyncify.mjs"),"utf8"),
  "qwen-runtime.bin": () => gzipSync(readFileSync(join(web,"node_modules/ort-qwen/dist/ort-wasm-simd-threaded.asyncify.wasm")),{level:3}),
};

const assets: Record<string, (hub: string) => string | Buffer | Promise<string>> = {
  "index.html": dashboard,
  "manifest.webmanifest": () => source("public/manifest.webmanifest"),
  "install.js": () => source("public/install.js"),
  "icon-192.png": () => readFileSync(join(root, "public/icon-192.png")),
  "icon-512.png": () => readFileSync(join(root, "public/icon-512.png")),
  "latency.js": () => source("public/latency.js"),
  "locations.js": () => source("public/locations.js"),
  "identity.js": () => source("public/identity.js"),
  "app.js": () => source("public/app.js"),
  "polish.js": () => source("public/polish.js"),
  "meter.js": () => source("public/meter.js"),
  "reading.css": () => source("public/reading.css"),
  "reading.js": () => source("public/reading.js"),
  "screen.css": () => source("public/screen.css"),
  "screen.js": () => source("public/screen.js"),
  "style.css": () => source("public/style.css"),
  "engine.js": () => source("browser/engine.js"),
  "worker.js": () => worker("browser/worker.js"),
  "speaker-api.js": () => source("public/speaker-api.js"),
  "speaker-worker.js": () => worker("browser/speaker-worker.ts"),
  "offline-model.js": () => source("public/offline-model.js"),
  ...runtimeFiles,
  "tab-dictation.user.js": installer,
};

// Run from web/ when publishing an updated private Rust dashboard. Emit
// only fixed, non-personal assets. Publish the revision marker last.
export async function buildPrivateOffline(destination: string) {
  mkdirSync(destination,{recursive:true});
  for (const name of ["offline-model.js","engine.js","worker.js","speaker-worker.js","speaker-api.js",...Object.keys(runtimeFiles)]) {
    writeFileSync(join(destination,name),await assets[name](production));
  }
  const html = dashboard().replace("<html ", '<html data-offline-jr="true" ')
    .replace('<a class="graph-link" href="/graph/">Graph</a>','<span>离线 · 浏览器识别</span>');
  writeFileSync(join(destination,"offline.html"),html);
  writeFileSync(join(destination,"dictation-sw.js"),serviceWorker());
}

export async function buildDictation({ hub = production } = {}) {
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out,"../dictation-sw.js"),serviceWorker());
  for (const [name, render] of Object.entries(assets)) {
    writeFileSync(join(out, name), await render(hub));
  }
}

function serve(secure: boolean, dev?: ReturnType<typeof revisions>): Connect.NextHandleFunction {
  const preview = !dev;
  return async (req, res, next) => {
    const url = req.url ?? "";
    const path = url.split("?")[0];
    if (path === "/dictation") {
      res.writeHead(301, { Location: "/dictation/" + url.slice(path.length) });
      return res.end();
    }
    const rootPage = path === "/" || path === "/index.html";
    if (!rootPage && !path.startsWith("/dictation/")) return next();
    const file = path.slice("/dictation/".length) || "index.html";
    const devLoaderRequest = !preview && file === "tab-dictation.dev.user.js";
    const devAsset = dev && (file === "dictation.hot.js" || file === "revisions.json");
    if (!devLoaderRequest && !devAsset && !Object.hasOwn(assets, file)) {
      res.statusCode = 404;
      return res.end();
    }
    if (preview && file !== "tab-dictation.user.js") return next();
    const host = req.headers.host;
    if (!host || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host)) {
      if (preview) return next();
      res.statusCode = 403;
      return res.end();
    }
    const hub = `${secure ? "https" : "http"}://${host}/dictation`;
    try {
      let body: string | Buffer;
      if (preview) body = readFileSync(join(out, file), "utf8").replaceAll(production, hub);
      else if (devLoaderRequest) body = devLoader(hub);
      else if (file === "dictation.hot.js") body = readFileSync(bridge, "utf8");
      else if (file === "revisions.json") body = JSON.stringify(dev);
      else if (file === "index.html") body = rootPage ? home(devDashboard(dev)) : devDashboard(dev);
      else body = await assets[file](hub);
      const mime = file.endsWith(".bin") ? "application/octet-stream" : file.endsWith(".wasm") ? "application/wasm" : file === "revisions.json" ? "application/json" : file.endsWith(".png") ? "image/png" :
        file.endsWith(".webmanifest") ? "application/manifest+json" :
        file.endsWith(".html") ? "text/html" : file.endsWith(".css") ? "text/css" : "text/javascript";
      const contentType = typeof body === "string" ? mime + "; charset=utf-8" : mime;
      res.writeHead(200, { "Content-Type": contentType, "Cache-Control": "no-store" });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch (error) {
      next(error);
    }
  };
}

function serviceWorker() {
  const hash = createHash("sha256");
  for (const render of Object.values(runtimeFiles)) hash.update(render());
  return source("public/dictation-sw.js")
    .replaceAll("__OTOJI_RUNTIME_REVISION__",hash.digest("hex").slice(0,20))
    .replaceAll("__OTOJI_REVISION__",String(updatedAt));
}

export const dictationPages: Plugin = {
  name: "dictation-pages",
  async generateBundle() {
    this.emitFile({ type: "asset", fileName: "dictation-sw.js", source: serviceWorker() });
    this.emitFile({ type: "asset", fileName: "index.html", source: home(dashboard()) });
    for (const [name, render] of Object.entries(assets)) {
      this.emitFile({ type: "asset", fileName: "dictation/" + name, source: await render(production) });
    }
  },
  configureServer(server) {
    const dev = revisions();
    server.watcher.add([...watchFiles.keys()]);
    server.watcher.on("change", (file) => {
      const name = watchFiles.get(normalize(file));
      if (!name) return;
      dev.revision = Math.max(Date.now(), dev.revision + 1);
      dev.files[name] = dev.revision;
    });
    server.middlewares.use(serve(!!server.config.server.https, dev));
  },
  configurePreviewServer(server) {
    server.middlewares.use(serve(!!server.config.preview.https));
  },
};
