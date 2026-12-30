import { describe, it, expect } from "vitest";
import { generateRoomCode, isRoomCode, joinUrl, roomFromPath, ROOM_CODE_RE } from "../lib/roomcode";

describe("room codes (Google-Meet style)", () => {
  it("generates xxx-xxxx-xxx lowercase codes", () => {
    for (let i = 0; i < 50; i++) {
      const c = generateRoomCode();
      expect(c).toMatch(ROOM_CODE_RE);
      expect(isRoomCode(c)).toBe(true);
    }
  });
  it("accepts word-based and legacy codes, rejects others", () => {
    expect(isRoomCode("123456")).toBe(false);
    expect(isRoomCode("swift-otter")).toBe(false); // only two groups
    expect(isRoomCode("ABC-defg-hij")).toBe(false); // uppercase
    expect(isRoomCode("kru-dfmq-atg")).toBe(true); // legacy meet-style
    expect(isRoomCode("swift-otter-falcon")).toBe(true); // word-based
  });
  it("strips the graph prefix without changing signaling room IDs", () => {
    expect(roomFromPath("/graph/kru-dfmq-atg")).toBe("kru-dfmq-atg");
    expect(roomFromPath("/graph/kru-dfmq-atg/")).toBe("kru-dfmq-atg");
    expect(roomFromPath("/kru-dfmq-atg")).toBe("kru-dfmq-atg");
    for (const path of ["/", "/graph/", "/graph/index.html", "/graph/room/child", "/editor/", "/dictation/"]) {
      expect(roomFromPath(path)).toBe("");
    }
  });
  it("builds a path-style join URL", () => {
    expect(joinUrl("kru-dfmq-atg", "https://otoji.org")).toBe("https://otoji.org/graph/kru-dfmq-atg");
  });
});
