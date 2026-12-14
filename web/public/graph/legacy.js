// Legacy invite and graph links only. Run synchronously before dictation boots.
// No listeners: later history and hash changes must never navigate a live mic.
(() => {
  if (document.readyState !== "loading") return;
  const { pathname, search, hash } = location;
  const room = /^\/([a-z0-9]{2,}(?:-[a-z0-9]{2,}){2,3})\/?$/.exec(pathname);
  const query = new URLSearchParams(search);
  const graph = ["local", "graph", "direct", "mesh", "simple", "classic"].some(key => query.has(key));
  if (room || ((pathname === "/" || pathname === "/index.html") && (graph || hash.startsWith("#g=")))) {
    location.replace("/graph/" + (room?.[1] || "") + search + hash);
  }
})();
