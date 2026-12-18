// The fake DOM the sidebar and Work dialog tests draw into: a plain tree in place of OpenTUI's nodes.
import type { Dom } from "./sidebar";

export interface Node {
  tag?: string;
  text?: string;
  props: Record<string, unknown>;
  children: Node[];
}

export const dom: Dom = {
  createElement: (tag) => ({ tag, props: {}, children: [] }),
  createTextNode: (text) => ({ text, props: {}, children: [] }),
  insertNode: (parent, node) => (parent as Node).children.push(node as Node),
  setProp: (node, name, value) => ((node as Node).props[name] = value),
};

export const flat = (node: Node): string =>
  node.text !== undefined ? node.text : node.children.map(flat).join("");
