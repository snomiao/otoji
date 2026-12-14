import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const legacy = readFileSync("public/graph/legacy.js", "utf8");
function replacement(input: string, readyState = "loading") {
  const { pathname, search, hash } = new URL(input, "https://otoji.org");
  let destination;
  runInNewContext(legacy, {
    URLSearchParams,
    document: { readyState },
    location: { pathname, search, hash, replace(url: string) { destination = url; } },
  });
  return destination;
}

describe("old graph bookmarks", () => {
  it("keeps room keys, tracker arguments, SDP and graph fragments", () => {
    expect(replacement("/kru-dfmq-atg?tr=abc")).toBe("/graph/kru-dfmq-atg?tr=abc");
    expect(replacement("/?direct#o=abc")).toBe("/graph/?direct#o=abc");
    expect(replacement("/#g=abc")).toBe("/graph/#g=abc");
    expect(replacement("/?local#g=abc")).toBe("/graph/?local#g=abc");
  });
  it("rescues room links when a static host serves the microphone shell", () => {
    expect(replacement("/graph/kru-dfmq-atg?tr=abc#k")).toBe("/graph/?tr=abc&joinPath=kru-dfmq-atg#k");
    expect(replacement("/graph/kru-dfmq-atg/")).toBe("/graph/?joinPath=kru-dfmq-atg");
    expect(replacement("/graph/?joinPath=kru-dfmq-atg")).toBeUndefined();
    expect(replacement("/graph/legacy.js")).toBeUndefined();
    expect(replacement("/graph/kru-dfmq-atg", "complete")).toBeUndefined();
  });
  it("leaves the microphone, unrelated routes and loaded pages alone", () => {
    for (const path of ["/", "/?foo=local", "/editor/", "/dictation/", "/graph/?direct", "/blog/?mesh"]) {
      expect(replacement(path)).toBeUndefined();
    }
    expect(replacement("/?graph", "complete")).toBeUndefined();
    expect(replacement("/?graph", "interactive")).toBeUndefined();
  });
});
