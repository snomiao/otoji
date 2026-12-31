import { useLayoutEffect, useMemo, useRef, type MutableRefObject } from "react";

// Editor state keeps the old React Flow payload. rgui works on its own copy.
export type EditorNode = {
  id: string;
  type?: string;
  position: { x: number; y: number };
  data: Record<string, any>;
  selected?: boolean;
};
export type EditorEdge = {
  id: string;
  source: string;
  sourceHandle?: string;
  target: string;
  targetHandle?: string;
  selected?: boolean;
};

// Edits replace the node array, sometimes before React gets to render. Key the
// index on the current array so stable canvas callbacks also see those changes.
export function createNodeLookup(nodes: MutableRefObject<EditorNode[]>) {
  let indexed: EditorNode[] | undefined;
  const byId = new Map<string, EditorNode>();
  return (id: string) => {
    if (indexed !== nodes.current) {
      indexed = nodes.current;
      byId.clear();
      for (const n of indexed) byId.set(n.id, n);
    }
    return byId.get(id);
  };
}

export function indexInputs(edges: EditorEdge[]) {
  const inputs = new Map<string, { handles: string[]; modelSource?: string }>();
  for (const edge of edges) {
    let entry = inputs.get(edge.target);
    if (!entry) {
      entry = { handles: [] };
      inputs.set(edge.target, entry);
    }
    const handle = edge.targetHandle ?? "in";
    entry.handles.push(handle);
    if (handle === "model") entry.modelSource ??= edge.source;
  }
  return inputs;
}

type Resize = { w: number; h: number; scale: number; x?: number; y?: number };
type Edit = { position?: EditorNode["position"]; resize?: Resize };

// Group drags, snap and auto-arrange report each moved or resized node in a
// synchronous loop. Commit the final geometry once before the next event.
export function useLayoutBatch(
  nodes: MutableRefObject<EditorNode[]>,
  edges: MutableRefObject<EditorEdge[]>,
  setNodes: (next: EditorNode[]) => void,
  broadcast: (ns: EditorNode[], es: EditorEdge[]) => void,
) {
  const pending = useRef<Map<string, Edit> | null>(null);
  useLayoutEffect(() => {
    pending.current = new Map();
    return () => { pending.current = null; };
  }, []);

  return useMemo(() => {
    const flush = (batch: Map<string, Edit>) => {
      if (pending.current !== batch) return; // remote replacement or unmount
      pending.current = new Map();
      let changed = false;
      const next = nodes.current.map((node) => {
        const edit = batch.get(node.id);
        if (!edit) return node;
        changed = true;
        const { position = node.position, resize } = edit;
        if (!resize) return { ...node, position };
        const { w, h, scale } = resize;
        return {
          ...node,
          position,
          data: { ...node.data, size: { w, h }, scale: scale === 1 ? undefined : scale },
        };
      });
      if (!changed) return; // deleted nodes or read-only federation mirrors
      nodes.current = next;
      setNodes(next);
      broadcast(next, edges.current);
    };

    function enqueue(id: string, update: Edit) {
      const batch = pending.current;
      if (!batch) return;
      if (!batch.size) queueMicrotask(() => flush(batch));
      batch.set(id, { ...batch.get(id), ...update });
    }

    return {
      cancel() {
        if (pending.current) pending.current = new Map();
      },
      onNodeMoveEnd(id: string, { x, y }: EditorNode["position"]) {
        enqueue(id, { position: { x, y } });
      },
      onNodeResizeEnd(id: string, { w, h, scale, x, y }: Resize) {
        const edit: Edit = { resize: { w, h, scale } };
        if (x != null && y != null) edit.position = { x, y };
        enqueue(id, edit);
      },
    };
  }, [nodes, edges, setNodes, broadcast]);
}
