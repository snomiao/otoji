import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createNodeLookup, indexInputs, useLayoutBatch, type EditorNode, type EditorEdge } from "../ui/graph-edits";

function node(id: string): EditorNode {
  return { id, position: { x: 0, y: 0 }, data: { voiceType: "textarea", config: { text: id } } };
}

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  unmount = undefined;
});

function mount(initial = [node("a"), node("b")]) {
  const nodes = { current: initial };
  const edges = { current: [] as EditorEdge[] };
  const setNodes = vi.fn();
  const broadcast = vi.fn((next: EditorNode[], currentEdges: EditorEdge[]) => {
    expect(nodes.current).toBe(next);
    expect(edges.current).toBe(currentEdges);
  });
  let batch!: ReturnType<typeof useLayoutBatch>;
  function Editor() {
    batch = useLayoutBatch(nodes, edges, setNodes, broadcast);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  flushSync(() => root.render(<React.StrictMode><Editor /></React.StrictMode>));
  unmount = () => root.unmount();
  return { nodes, edges, batch, setNodes, broadcast };
}

describe("rgui layout commits", () => {
  it("broadcasts one complete graph per synchronous group of move callbacks", async () => {
    const initial = Array.from({ length: 256 }, (_, i) => node(String(i)));
    const { nodes, batch, setNodes, broadcast } = mount(initial);
    initial.forEach(({ id }, i) => batch.onNodeMoveEnd(id, { x: i, y: 64 }));
    expect(broadcast).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(setNodes).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(nodes.current.map((n) => n.position)).toEqual(initial.map((_, x) => ({ x, y: 64 })));
    batch.onNodeMoveEnd("1", { x: 8, y: 12 });
    await Promise.resolve();
    expect(broadcast).toHaveBeenCalledTimes(2);
    expect(nodes.current[1].position).toEqual({ x: 8, y: 12 });
    expect(initial[1].position).toEqual({ x: 0, y: 0 });
  });

  it("merges move and resize in order, retaining unrelated data and the latest edges", async () => {
    const { nodes, edges, batch, broadcast } = mount();
    batch.onNodeMoveEnd("a", { x: 1, y: 2 });
    batch.onNodeResizeEnd("a", { w: 100, h: 80, scale: 2 });
    batch.onNodeResizeEnd("b", { w: 10, h: 10, scale: 2, x: 4, y: 5 });
    batch.onNodeMoveEnd("b", { x: 7, y: 9 });
    batch.onNodeResizeEnd("b", { w: 30, h: 20, scale: 1 });
    nodes.current = nodes.current.map((n) => ({ ...n, selected: true }));
    edges.current = [{ id: "e", source: "a", target: "b" }];
    await Promise.resolve();
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(nodes.current[0]).toMatchObject({ position: { x: 1, y: 2 }, selected: true,
      data: { config: { text: "a" }, size: { w: 100, h: 80 }, scale: 2 } });
    expect(nodes.current[1]).toMatchObject({ position: { x: 7, y: 9 }, data: { size: { w: 30, h: 20 }, scale: undefined } });
    batch.onNodeResizeEnd("a", { w: 80, h: 60, scale: 1, x: 11, y: 12 });
    await Promise.resolve();
    expect(nodes.current[0].position).toEqual({ x: 11, y: 12 });
    expect(nodes.current[0].data.scale).toBeUndefined();
  });

  it("never restores deleted nodes or broadcasts changes for remote mirrors", async () => {
    const { nodes, batch, setNodes, broadcast } = mount();
    batch.onNodeMoveEnd("a", { x: 1, y: 2 });
    batch.onNodeMoveEnd("mirror", { x: 3, y: 4 });
    nodes.current = nodes.current.slice(1);
    await Promise.resolve();
    expect(setNodes).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
    expect(nodes.current).toEqual([node("b")]);
  });

  it("drops pending edits when a remote graph replaces the same IDs", async () => {
    const { nodes, batch, broadcast } = mount();
    batch.onNodeMoveEnd("a", { x: 1, y: 2 });
    batch.cancel();
    nodes.current = [node("a"), node("b")];
    batch.onNodeMoveEnd("b", { x: 3, y: 4 });
    await Promise.resolve();
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(nodes.current[0]).toEqual(node("a"));
    expect(nodes.current[1].position).toEqual({ x: 3, y: 4 });
  });

  it("ignores pending and late animation callbacks after unmount", async () => {
    const { batch, setNodes, broadcast } = mount();
    batch.onNodeMoveEnd("a", { x: 1, y: 2 });
    unmount!();
    unmount = undefined;
    batch.onNodeMoveEnd("b", { x: 3, y: 4 });
    await Promise.resolve();
    expect(setNodes).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });
});

describe("editor lookups", () => {
  it("sees array replacements synchronously, even before React renders", () => {
    const nodes = { current: [node("a"), node("b")] };
    const findNode = createNodeLookup(nodes);
    expect(findNode("a")).toBe(nodes.current[0]);
    nodes.current = [node("b")];
    expect(findNode("a")).toBeUndefined();
    expect(findNode("b")).toBe(nodes.current[0]);
  });

  it("preserves input order, the default handle and the first matching model source", () => {
    const inputs = indexInputs([
      { id: "1", source: "a", target: "b" },
      { id: "2", source: "c", target: "b", targetHandle: "model" },
      { id: "3", source: "b", target: "d", targetHandle: "text" },
      { id: "4", source: "e", target: "b", targetHandle: "model" },
    ]);
    expect(inputs.get("b")).toEqual({ handles: ["in", "model", "model"], modelSource: "c" });
    expect(inputs.get("d")).toEqual({ handles: ["text"] });
    expect(inputs.has("a")).toBe(false);
  });
});
