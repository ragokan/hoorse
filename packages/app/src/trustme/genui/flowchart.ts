// A Mermaid flowchart ("flowchart" or "graph") read and laid out in layers. Pure: the drawing is in diagram.tsx. Only
// what a household answer needs is read: nodes with a shape and text, chains of links with a label and a line style, and
// "A & B --> C". Subgraphs are flattened and styling lines are skipped. Anything else (another diagram type, a line it
// can't read, too many nodes) returns null, and the card shows the source as before.

export type FlowShape = "rect" | "round" | "diamond";
export type FlowLine = "normal" | "dotted" | "thick";
export type FlowDirection = "TD" | "BT" | "LR" | "RL";

export interface FlowNode {
  id: string;
  label: string;
  shape: FlowShape;
}

export interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  line: FlowLine;
  /** An arrowhead at "to". */
  arrow: boolean;
  /** An arrowhead at "from" too ("<-->"). */
  both: boolean;
}

export interface Flowchart {
  direction: FlowDirection;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export const FLOW_MAX_NODES = 40;
export const FLOW_MAX_EDGES = 80;

const SKIPPED = /^(?:subgraph\b|end$|classDef\b|class\b|style\b|linkStyle\b|click\b|direction\b|accTitle\b|accDescr\b)/;
/** Brackets that open a node's text, longest first: the closing bracket and the shape. */
const SHAPES: readonly (readonly [string, string, FlowShape])[] = [
  ["[[", "]]", "rect"],
  ["[(", ")]", "rect"],
  ["([", "])", "round"],
  ["((", "))", "round"],
  ["{{", "}}", "rect"],
  ["[/", "/]", "rect"],
  ["[\\", "\\]", "rect"],
  ["[", "]", "rect"],
  ["(", ")", "round"],
  ["{", "}", "diamond"],
];
const NODE_ID = /^[\p{L}\p{N}_]+/u;
const LABELED = /^(<)?(--|==|-\.)\s+([^|]*?)\s+(-{2,}|={2,}|\.+-)(>|(?:x|o)(?=\s|$))?/;
const PLAIN = /^(<)?(-{2,}|={2,}|-\.+-)(>|(?:x|o)(?=\s|$))?/;

interface Cursor {
  text: string;
  at: number;
}

const skipSpaces = (c: Cursor) => {
  while (c.text[c.at] === " " || c.text[c.at] === "\t") c.at++;
};

const clean = (text: string): string =>
  text
    .replace(/^"(.*)"$/s, "$1")
    .replace(/<br\s*\/?>/gi, "\n")
    .trim();

/** One node: its id, and the text and shape when it carries them ("A[Order]"); null when there is none here or its text never closes. */
function readNode(c: Cursor): { id: string; label?: string; shape?: FlowShape } | null {
  const id = NODE_ID.exec(c.text.slice(c.at))?.[0];
  if (!id) return null;
  c.at += id.length;
  for (const [open, close, shape] of SHAPES) {
    if (!c.text.startsWith(open, c.at)) continue;
    const from = c.at + open.length;
    let end: number;
    if (c.text[from] === '"') {
      const quote = c.text.indexOf('"', from + 1);
      end = quote < 0 ? -1 : c.text.indexOf(close, quote + 1);
    } else end = c.text.indexOf(close, from);
    if (end < 0) return null;
    c.at = end + close.length;
    return { id, label: clean(c.text.slice(from, end)), shape };
  }
  return { id };
}

function readEdge(c: Cursor): { line: FlowLine; arrow: boolean; both: boolean; label?: string } | null {
  const rest = c.text.slice(c.at);
  const labeled = LABELED.exec(rest);
  const found = labeled ?? PLAIN.exec(rest);
  if (!found) return null;
  c.at += found[0].length;
  const opener = labeled ? labeled[2]! : found[2]!;
  const line: FlowLine = opener.startsWith("=") ? "thick" : opener.startsWith("-.") ? "dotted" : "normal";
  const head = labeled ? labeled[5] : found[3];
  const edge: { line: FlowLine; arrow: boolean; both: boolean; label?: string } = {
    line,
    arrow: head !== undefined,
    both: found[1] !== undefined,
  };
  if (labeled) edge.label = clean(labeled[3]!);
  skipSpaces(c);
  if (c.text[c.at] === "|") {
    const end = c.text.indexOf("|", c.at + 1);
    if (end > 0) {
      edge.label = clean(c.text.slice(c.at + 1, end));
      c.at = end + 1;
    }
  }
  return edge;
}

/** The statements of a source: lines, or pieces of a line cut at ";" outside quotes. */
function statements(source: string): string[] {
  const found: string[] = [];
  for (const raw of source.replace(/\r/g, "").split("\n")) {
    const line = raw.replace(/%%.*$/, "");
    let start = 0;
    let quoted = false;
    for (let at = 0; at <= line.length; at++) {
      if (line[at] === '"') quoted = !quoted;
      if (at === line.length || (line[at] === ";" && !quoted)) {
        const piece = line.slice(start, at).trim();
        if (piece !== "") found.push(piece);
        start = at + 1;
      }
    }
  }
  return found;
}

/** The flowchart a Mermaid source describes, or null when it isn't one this reader draws. */
export function parseFlowchart(source: string): Flowchart | null {
  const lines = statements(source);
  const head = /^(?:flowchart|graph)(?:\s+(TD|TB|BT|LR|RL))?$/i.exec(lines[0] ?? "");
  if (!head) return null;
  const word = (head[1] ?? "TD").toUpperCase();
  const direction = (word === "TB" ? "TD" : word) as FlowDirection;
  const nodes = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];

  const declare = (found: { id: string; label?: string; shape?: FlowShape }) => {
    const known = nodes.get(found.id);
    if (!known) nodes.set(found.id, { id: found.id, label: found.label ?? found.id, shape: found.shape ?? "rect" });
    else if (found.label !== undefined) {
      known.label = found.label;
      known.shape = found.shape ?? known.shape;
    }
  };
  /** "A & B": the nodes joined by &; undefined when one is missing or unreadable. */
  const readGroup = (c: Cursor): string[] | undefined => {
    const ids: string[] = [];
    for (;;) {
      skipSpaces(c);
      const node = readNode(c);
      if (!node) return undefined;
      declare(node);
      ids.push(node.id);
      skipSpaces(c);
      if (c.text[c.at] !== "&") return ids;
      c.at++;
    }
  };

  for (const line of lines.slice(1)) {
    if (SKIPPED.test(line)) continue;
    const c: Cursor = { text: line, at: 0 };
    let from = readGroup(c);
    if (!from) return null;
    for (;;) {
      skipSpaces(c);
      if (c.at >= line.length) break;
      const edge = readEdge(c);
      if (!edge) return null;
      skipSpaces(c);
      const to = readGroup(c);
      if (!to) return null;
      for (const a of from) for (const b of to) edges.push({ from: a, to: b, ...edge });
      from = to;
    }
  }
  if (nodes.size === 0 || nodes.size > FLOW_MAX_NODES || edges.length > FLOW_MAX_EDGES) return null;
  return { direction, nodes: [...nodes.values()], edges };
}

// ---- Layout -----------------------------------------------------------------------------------------------------

export const FLOW_FONT = { charWidth: 7, lineHeight: 16 } as const;
const WRAP_AT = 22;
const NODE_GAP = 32;
const LAYER_GAP = 48;
const LABELED_LAYER_GAP = 68;
const PADDING = 8;
const DUMMY = 12;
const LABEL_HEIGHT = 20;

export interface PlacedNode {
  node: FlowNode;
  x: number;
  y: number;
  width: number;
  height: number;
  /** The label, wrapped at spaces to fit the node. */
  text: string;
}

export interface PlacedEdge {
  edge: FlowEdge;
  /** The points the link passes, from "from" to "to", in the drawing's own coordinates. */
  points: [number, number][];
  label?: { text: string; x: number; y: number; width: number; height: number };
}

export interface FlowLayout {
  width: number;
  height: number;
  direction: FlowDirection;
  nodes: PlacedNode[];
  edges: PlacedEdge[];
}

/** The label broken at spaces into lines of at most about 22 characters. */
export function wrapLabel(label: string): string[] {
  const lines: string[] = [];
  for (const paragraph of label.split("\n")) {
    let current = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (current !== "" && current.length + 1 + word.length > WRAP_AT) {
        lines.push(current);
        current = word;
      } else current = current === "" ? word : current + " " + word;
    }
    lines.push(current);
  }
  return lines;
}

function sizeOf(node: FlowNode): { text: string; width: number; height: number } {
  const lines = wrapLabel(node.label);
  const textWidth = Math.max(...lines.map((line) => line.length)) * FLOW_FONT.charWidth;
  const textHeight = lines.length * FLOW_FONT.lineHeight;
  if (node.shape === "diamond")
    return { text: lines.join("\n"), width: Math.max(88, Math.round(textWidth * 1.6 + 24)), height: Math.max(60, textHeight * 2 + 16) };
  return { text: lines.join("\n"), width: Math.max(56, textWidth + 24), height: Math.max(36, textHeight + 16) };
}

interface Slot {
  /** A node's id, or "~<link>:<layer>" for the point a long link passes in a layer. */
  id: string;
  layer: number;
  /** Extent across the layers. */
  cross: number;
  /** Extent along the layers. */
  thick: number;
  center: number;
}

export function layoutFlowchart(chart: Flowchart): FlowLayout {
  const horizontal = chart.direction === "LR" || chart.direction === "RL";
  const sizes = new Map(chart.nodes.map((node) => [node.id, sizeOf(node)] as const));
  const crossOf = (id: string) => (horizontal ? sizes.get(id)!.height : sizes.get(id)!.width);
  const thickOf = (id: string) => (horizontal ? sizes.get(id)!.width : sizes.get(id)!.height);
  const real = chart.edges.filter((edge) => edge.from !== edge.to);

  // Break cycles: a link back to a node still being visited is routed the other way round.
  const out = new Map<string, number[]>(chart.nodes.map((node) => [node.id, []]));
  real.forEach((edge, index) => out.get(edge.from)!.push(index));
  const state = new Map<string, 1 | 2>();
  const reversed = new Set<number>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const index of out.get(id)!) {
      const to = real[index]!.to;
      if (state.get(to) === 1) reversed.add(index);
      else if (!state.has(to)) visit(to);
    }
    state.set(id, 2);
  };
  for (const node of chart.nodes) if (!state.has(node.id)) visit(node.id);
  const ends = real.map((edge, index) => (reversed.has(index) ? { from: edge.to, to: edge.from } : { from: edge.from, to: edge.to }));

  // Layers by the longest path from a start.
  const layerOf = new Map<string, number>(chart.nodes.map((node) => [node.id, 0]));
  const indegree = new Map<string, number>(chart.nodes.map((node) => [node.id, 0]));
  for (const end of ends) indegree.set(end.to, indegree.get(end.to)! + 1);
  const queue = chart.nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id);
  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const end of ends)
      if (end.from === id) {
        layerOf.set(end.to, Math.max(layerOf.get(end.to)!, layerOf.get(id)! + 1));
        indegree.set(end.to, indegree.get(end.to)! - 1);
        if (indegree.get(end.to) === 0) queue.push(end.to);
      }
  }

  // Slots: each node, and a small one in every layer a long link crosses.
  const slots = new Map<string, Slot>();
  for (const node of chart.nodes)
    slots.set(node.id, { id: node.id, layer: layerOf.get(node.id)!, cross: crossOf(node.id), thick: thickOf(node.id), center: 0 });
  const chains: string[][] = [];
  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  const link = (a: string, b: string) => {
    (succs.get(a) ?? succs.set(a, []).get(a)!).push(b);
    (preds.get(b) ?? preds.set(b, []).get(b)!).push(a);
  };
  ends.forEach((end, index) => {
    const chain = [end.from];
    for (let layer = layerOf.get(end.from)! + 1; layer < layerOf.get(end.to)!; layer++) {
      const id = "~" + index + ":" + layer;
      slots.set(id, { id, layer, cross: DUMMY, thick: 0, center: 0 });
      chain.push(id);
    }
    chain.push(end.to);
    for (let k = 0; k + 1 < chain.length; k++) link(chain[k]!, chain[k + 1]!);
    chains.push(chain);
  });

  const layerCount = Math.max(...[...slots.values()].map((slot) => slot.layer)) + 1;
  const layers: string[][] = Array.from({ length: layerCount }, () => []);
  for (const id of [...chart.nodes.map((node) => node.id), ...[...slots.keys()].filter((id) => id.startsWith("~"))])
    layers[slots.get(id)!.layer]!.push(id);

  // Order inside layers: sweeps by the mean place of the neighbours.
  const sweep = (neighbours: Map<string, string[]>, layer: string[]) => {
    const place = new Map<string, number>();
    for (const [index, id] of layer.entries()) {
      const near = neighbours.get(id) ?? [];
      place.set(id, near.length === 0 ? index : near.reduce((sum, other) => sum + layers[slots.get(other)!.layer]!.indexOf(other), 0) / near.length);
    }
    layer.sort((a, b) => place.get(a)! - place.get(b)!);
  };
  for (let round = 0; round < 4; round++) {
    for (let l = 1; l < layerCount; l++) sweep(preds, layers[l]!);
    for (let l = layerCount - 2; l >= 0; l--) sweep(succs, layers[l]!);
  }

  // Places across the layers: packed, then drawn toward the neighbours without overlapping.
  const separation = (a: string, b: string) => (slots.get(a)!.cross + slots.get(b)!.cross) / 2 + NODE_GAP;
  for (const layer of layers) {
    let at = 0;
    for (const [index, id] of layer.entries()) {
      at += index === 0 ? 0 : separation(layer[index - 1]!, id);
      slots.get(id)!.center = at;
    }
    const middle = layer.length === 0 ? 0 : slots.get(layer[layer.length - 1]!)!.center / 2;
    for (const id of layer) slots.get(id)!.center -= middle;
  }
  const settle = (neighbours: Map<string, string[]>, layer: string[]) => {
    const wanted = layer.map((id) => {
      const near = neighbours.get(id) ?? [];
      return near.length === 0 ? slots.get(id)!.center : near.reduce((sum, other) => sum + slots.get(other)!.center, 0) / near.length;
    });
    const placed = [...wanted];
    for (let index = 1; index < layer.length; index++)
      placed[index] = Math.max(placed[index]!, placed[index - 1]! + separation(layer[index - 1]!, layer[index]!));
    const shift = placed.length === 0 ? 0 : placed.reduce((sum, value, index) => sum + wanted[index]! - value, 0) / placed.length;
    layer.forEach((id, index) => (slots.get(id)!.center = placed[index]! + shift));
  };
  for (let round = 0; round < 6; round++) {
    for (let l = 1; l < layerCount; l++) settle(preds, layers[l]!);
    for (let l = layerCount - 2; l >= 0; l--) settle(succs, layers[l]!);
  }
  const lowest = Math.min(...[...slots.values()].map((slot) => slot.center - slot.cross / 2));
  for (const slot of slots.values()) slot.center += PADDING - lowest;

  // Places along the layers: a gap with a labelled link in it is wider.
  const labeledGap = new Set<number>();
  ends.forEach((end, index) => {
    if (real[index]!.label) labeledGap.add(layerOf.get(end.from)!);
  });
  const gapAfter = (l: number) => (labeledGap.has(l) ? LABELED_LAYER_GAP : LAYER_GAP);
  const layerThick = layers.map((layer) => Math.max(0, ...layer.map((id) => slots.get(id)!.thick)));
  const layerStart: number[] = [];
  let along = PADDING;
  for (let l = 0; l < layerCount; l++) {
    layerStart.push(along);
    along += layerThick[l]! + (l === layerCount - 1 ? 0 : gapAfter(l));
  }
  const alongSize = along + PADDING;
  const alongOf = (slot: Slot) => layerStart[slot.layer]! + layerThick[slot.layer]! / 2;
  const crossSize = Math.max(...[...slots.values()].map((slot) => slot.center + slot.cross / 2)) + PADDING;

  /** A point in (along, across) as the drawing's (x, y), by the direction. */
  const mapPoint = (a: number, c: number): [number, number] => {
    switch (chart.direction) {
      case "TD":
        return [c, a];
      case "BT":
        return [c, alongSize - a];
      case "LR":
        return [a, c];
      case "RL":
        return [alongSize - a, c];
    }
  };

  const nodes: PlacedNode[] = chart.nodes.map((node) => {
    const slot = slots.get(node.id)!;
    const size = sizes.get(node.id)!;
    const [x, y] = mapPoint(alongOf(slot), slot.center);
    return { node, x: x - size.width / 2, y: y - size.height / 2, width: size.width, height: size.height, text: size.text };
  });

  const placedEdges: PlacedEdge[] = [];
  let realIndex = 0;
  for (const edge of chart.edges) {
    if (edge.from === edge.to) continue;
    const chain = chains[realIndex]!;
    const flipped = reversed.has(realIndex);
    realIndex++;
    const points: [number, number][] = chain.map((id, k) => {
      const slot = slots.get(id)!;
      // A real node is left at its far side and entered at its near side; a pass-through point is where it is.
      const reach = slot.thick / 2;
      const a = alongOf(slot) + (k === 0 ? reach : k === chain.length - 1 ? -reach : 0);
      return mapPoint(a, slot.center);
    });
    if (flipped) points.reverse();
    const placed: PlacedEdge = { edge, points };
    if (edge.label) {
      const middle = Math.floor((points.length - 1) / 2);
      const a = points[middle]!;
      const b = points[middle + 1]!;
      const width = Math.max(...edge.label.split("\n").map((line) => line.length)) * FLOW_FONT.charWidth + 12;
      placed.label = { text: edge.label, x: (a[0] + b[0]) / 2 - width / 2, y: (a[1] + b[1]) / 2 - LABEL_HEIGHT / 2, width, height: LABEL_HEIGHT };
    }
    placedEdges.push(placed);
  }

  const [width, height] = horizontal ? [alongSize, crossSize] : [crossSize, alongSize];
  // A link's label can reach past the nodes.
  const right = Math.max(width, ...placedEdges.map((placed) => (placed.label ? placed.label.x + placed.label.width + PADDING : 0)));
  const bottom = Math.max(height, ...placedEdges.map((placed) => (placed.label ? placed.label.y + placed.label.height + PADDING : 0)));
  return { width: Math.ceil(right), height: Math.ceil(bottom), direction: chart.direction, nodes, edges: placedEdges };
}

// ---- Drawing ----------------------------------------------------------------------------------------------------

/** The links as one SVG data URI (curves and arrowheads, black: the Image tints it), the size of the layout. */
export function edgesSvg(layout: FlowLayout): string {
  const horizontal = layout.direction === "LR" || layout.direction === "RL";
  const f = (n: number) => String(Math.round(n * 10) / 10);
  const arrow = (tip: [number, number], toward: number): string => {
    // toward: +1 or -1 along the layers; the head points that way.
    const [x, y] = tip;
    const base = 9;
    const wing = 5;
    const points = horizontal
      ? [[x, y], [x - toward * base, y - wing], [x - toward * base, y + wing]]
      : [[x, y], [x - wing, y - toward * base], [x + wing, y - toward * base]];
    return '<path d="M' + points.map(([px, py]) => f(px!) + " " + f(py!)).join("L") + 'Z" fill="#000" stroke="none"/>';
  };
  const parts: string[] = [];
  for (const { edge, points } of layout.edges) {
    let d = "M" + f(points[0]![0]) + " " + f(points[0]![1]);
    for (let k = 1; k < points.length; k++) {
      const [px, py] = points[k - 1]!;
      const [qx, qy] = points[k]!;
      d += horizontal
        ? "C" + f((px + qx) / 2) + " " + f(py) + " " + f((px + qx) / 2) + " " + f(qy) + " " + f(qx) + " " + f(qy)
        : "C" + f(px) + " " + f((py + qy) / 2) + " " + f(qx) + " " + f((py + qy) / 2) + " " + f(qx) + " " + f(qy);
    }
    const width = edge.line === "thick" ? 3 : 1.5;
    const dash = edge.line === "dotted" ? ' stroke-dasharray="4 4"' : "";
    parts.push('<path d="' + d + '" stroke-width="' + width + '"' + dash + "/>");
    const along = (a: [number, number], b: [number, number]) => Math.sign(horizontal ? b[0] - a[0] : b[1] - a[1]) || 1;
    const last = points.length - 1;
    if (edge.arrow) parts.push(arrow(points[last]!, along(points[last - 1]!, points[last]!)));
    if (edge.both) parts.push(arrow(points[0]!, -along(points[0]!, points[1]!)));
  }
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + layout.width + '" height="' + layout.height + '" viewBox="0 0 ' + layout.width + " " + layout.height +
    '" fill="none" stroke="#000" stroke-linecap="round" stroke-linejoin="round">' + parts.join("") + "</svg>";
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

/** A diamond's outline, as an SVG data URI of the node's size. */
export function diamondSvg(width: number, height: number): string {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + " " + height +
    '" fill="none" stroke="#000" stroke-width="1.5" stroke-linejoin="round"><path d="M' + width / 2 + " 1L" + (width - 1) + " " + height / 2 + "L" + width / 2 + " " + (height - 1) + "L1 " + height / 2 + 'Z"/></svg>';
  return "data:image/svg+xml," + encodeURIComponent(svg);
}
