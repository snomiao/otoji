// Serve raw, outside Vite's module graph. The Vite client can navigate on a
// full reload or reconnect, either of which would destroy a live microphone.
(() => {
  const sources = new Set([
    "client.user.js", "edition.js", "wake-client.js", "reading-client.js", "common-words.bloom",
    "browser/engine.js", "browser/relay.js", "browser/worker.js",
    "public/index.html", "public/app.js", "public/meter.js", "public/polish.js", "public/style.css",
    "public/reading.js", "public/reading.css", "public/screen.js", "public/screen.css",
  ]);
  const { started, revision } = document.currentScript.dataset;
  let since = Number(revision);
  let notified = false;
  function manual() {
    if (notified) return;
    notified = true;
    document.dispatchEvent(new Event("tab-dictation:refresh-required"));
  }
  // Latest revision per file covers changes made while the tab was suspended.
  // A new server has no such history. Leave the active session untouched.
  async function check() {
    try {
      const response = await fetch("./revisions.json", {
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (String(data.started) !== started || !Number.isSafeInteger(data.revision) ||
          data.revision < since) return manual();
      if (data.revision > since) {
        const files = [];
        for (const [file, stamp] of Object.entries(data.files)) {
          if (!Number.isSafeInteger(stamp) || stamp > data.revision) return manual();
          if (stamp <= since) continue;
          if (!sources.has(file)) return manual();
          files.push(file);
        }
        if (!files.length) return manual();
        since = data.revision;
        const detail = JSON.stringify({ revision: String(since), files });
        document.dispatchEvent(new CustomEvent("tab-dictation:update", { detail }));
      }
    } catch {
      manual();
    }
    setTimeout(check, 1000);
  }
  void check();
})();
