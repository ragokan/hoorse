// The fake DOM the sidebar and Work tests draw into: a plain tree in place of OpenTUI's nodes.
import type { Dom } from "./sidebar";

export interface Node {
  tag?: string;
  text?: string;
  props: Record<string, unknown>;
  children: Node[];
}

function isNode(value: object): value is Node {
  return "props" in value && "children" in value;
}

export const dom: Dom = {
  createElement: (tag) => ({ tag, props: {}, children: [] }),
  createTextNode: (text) => ({ text, props: {}, children: [] }),
  insertNode: (parent, node) => {
    if (!isNode(parent) || !isNode(node))
      throw new TypeError("The fake DOM holds only its own nodes");
    parent.children.push(node);
  },
  setProp: (node, name, value) => {
    if (!isNode(node)) throw new TypeError("The fake DOM holds only its own nodes");
    return (node.props[name] = value);
  },
};

export const flat = (node: Node): string =>
  node.text !== undefined ? node.text : node.children.map(flat).join("");
