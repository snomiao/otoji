// Vite imports its hot client when this module is requested in development.
// Forward only known filenames and a revision number, never code or script URLs.
const sources = new Set([
  "client.user.js", "loader.js", "common-words.bloom",
  "browser/engine.js", "browser/relay.js", "browser/worker.js",
  "public/index.html", "public/app.js", "public/meter.js", "public/polish.js", "public/style.css",
]);

if (import.meta.hot) {
  import.meta.hot.accept();
  import.meta.hot.on("tab-dictation:update", (data) => {
    if (typeof data?.revision !== "string" || !/^\d{1,20}$/.test(data.revision)) return;
    if (!Array.isArray(data.files) || !data.files.length || !data.files.every((file) => sources.has(file))) return;
    const detail = JSON.stringify({ revision: data.revision, files: data.files });
    document.dispatchEvent(new CustomEvent("tab-dictation:update", { detail }));
  });
}
