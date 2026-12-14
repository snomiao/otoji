// Legacy invite and graph links only. Run synchronously before dictation boots.
// No listeners: later history and hash changes must never navigate a live mic.
(() => {
  if (document.readyState !== "loading") return;
  const { pathname, search, hash } = location;
  const room = /^\/([a-z0-9]{2,}(?:-[a-z0-9]{2,}){2,3})\/?$/.exec(pathname);
  const query = new URLSearchParams(search);
  // Some static hosts return the root shell for a deep link. Reach the
  // physical Graph index, then restore the path before joining the room.
  const deep = /^\/graph\/([a-z0-9]{2,}(?:-[a-z0-9]{2,}){2,3})\/?$/.exec(pathname);
  if (deep) {
    query.set("joinPath", deep[1]);
    location.replace("/graph/?" + query + hash);
    return;
  }
  const graph = ["local", "graph", "direct", "mesh", "simple", "classic"].some(key => query.has(key));
  if (room || ((pathname === "/" || pathname === "/index.html") && (graph || hash.startsWith("#g=")))) {
    location.replace("/graph/" + (room?.[1] || "") + search + hash);
  }
})();
