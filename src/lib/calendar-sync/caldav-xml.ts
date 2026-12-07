// Minimal XML reader for CalDAV / WebDAV multistatus responses (iCloud sync).
//
// Workers have no DOMParser and the repo has no XML dependency, so this is a
// small, dependency-free tokenizer that understands exactly what a WebDAV
// server sends: elements with namespace prefixes, attributes, text, CDATA,
// comments, processing instructions and the five predefined entities plus
// numeric character references. No DTDs or external entities are ever
// resolved (a <!DOCTYPE> is refused), so entity-expansion attacks do not
// apply. Element names are compared by local name (prefix dropped): WebDAV
// (DAV:), CalDAV and Apple's calendarserver namespaces do not share the
// local names we read.

export class CalDavXmlError extends Error {
  constructor() {
    super("CalDAV response is not valid XML");
    this.name = "CalDavXmlError";
  }
}

export interface XmlNode {
  /** Local name, lower case ("multistatus", "href", "calendar-data"). */
  name: string;
  children: XmlNode[];
  /** Concatenated text of this element's direct text/CDATA children. */
  text: string;
  /** Attributes by local name (lower case), entity-decoded. */
  attrs: Record<string, string>;
}

const MAX_DEPTH = 64;

function decodeEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, ref: string) => {
    if (ref === "amp") return "&";
    if (ref === "lt") return "<";
    if (ref === "gt") return ">";
    if (ref === "quot") return '"';
    if (ref === "apos") return "'";
    const code = ref[1] === "x" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) throw new CalDavXmlError();
    return String.fromCodePoint(code);
  });
}

function localName(qname: string): string {
  const colon = qname.indexOf(":");
  return (colon >= 0 ? qname.slice(colon + 1) : qname).toLowerCase();
}

/** Parse a whole document; returns the root element. Throws CalDavXmlError. */
export function parseXml(input: string): XmlNode {
  const root: XmlNode = { name: "#document", children: [], text: "", attrs: {} };
  const stack: XmlNode[] = [root];
  let i = 0;
  const n = input.length;
  while (i < n) {
    const lt = input.indexOf("<", i);
    const textEnd = lt < 0 ? n : lt;
    if (textEnd > i) {
      const top = stack[stack.length - 1];
      if (stack.length > 1) top.text += decodeEntities(input.slice(i, textEnd));
      else if (input.slice(i, textEnd).trim()) throw new CalDavXmlError();
    }
    if (lt < 0) break;
    if (input.startsWith("<!--", lt)) {
      const end = input.indexOf("-->", lt + 4);
      if (end < 0) throw new CalDavXmlError();
      i = end + 3;
      continue;
    }
    if (input.startsWith("<![CDATA[", lt)) {
      const end = input.indexOf("]]>", lt + 9);
      if (end < 0 || stack.length < 2) throw new CalDavXmlError();
      stack[stack.length - 1].text += input.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (input.startsWith("<?", lt)) {
      const end = input.indexOf("?>", lt + 2);
      if (end < 0) throw new CalDavXmlError();
      i = end + 2;
      continue;
    }
    if (input.startsWith("<!", lt)) throw new CalDavXmlError(); // DOCTYPE / entities
    const gt = findTagEnd(input, lt + 1);
    if (gt < 0) throw new CalDavXmlError();
    const inner = input.slice(lt + 1, gt);
    i = gt + 1;
    if (inner.startsWith("/")) {
      const name = localName(inner.slice(1).trim());
      const open = stack.pop();
      if (!open || stack.length === 0 || open.name !== name) throw new CalDavXmlError();
      continue;
    }
    const selfClosing = inner.endsWith("/");
    const body = selfClosing ? inner.slice(0, -1) : inner;
    const m = /^([A-Za-z_][\w.:-]*)/.exec(body.trim());
    if (!m) throw new CalDavXmlError();
    const attrs: Record<string, string> = {};
    const attrRe = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let a: RegExpExecArray | null;
    const rest = body.trim().slice(m[1].length);
    while ((a = attrRe.exec(rest))) {
      if (a[1].startsWith("xmlns")) continue;
      attrs[localName(a[1])] = decodeEntities(a[2] ?? a[3] ?? "");
    }
    const node: XmlNode = { name: localName(m[1]), children: [], text: "", attrs };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      if (stack.length > MAX_DEPTH) throw new CalDavXmlError();
      stack.push(node);
    }
  }
  if (stack.length !== 1 || root.children.length !== 1) throw new CalDavXmlError();
  return root.children[0];
}

/** Index of the ">" closing a tag, skipping quoted attribute values. */
function findTagEnd(input: string, from: number): number {
  let quote: string | null = null;
  for (let j = from; j < input.length; j++) {
    const c = input[j];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return j;
  }
  return -1;
}

export function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node?.children.find((c) => c.name === name);
}

export function childrenNamed(node: XmlNode | undefined, name: string): XmlNode[] {
  return node ? node.children.filter((c) => c.name === name) : [];
}

/** Depth-first search for the first descendant with this local name. */
export function find(node: XmlNode | undefined, name: string): XmlNode | undefined {
  if (!node) return undefined;
  for (const c of node.children) {
    if (c.name === name) return c;
    const deep = find(c, name);
    if (deep) return deep;
  }
  return undefined;
}

export function textOf(node: XmlNode | undefined): string | null {
  if (!node) return null;
  const t = node.text.trim();
  return t ? t : null;
}

export interface DavResponse {
  href: string;
  /** HTTP status of the response element itself (sync-collection deletes: 404). */
  status: number | null;
  /** Properties from 2xx propstat blocks only, by local name. */
  props: Map<string, XmlNode>;
}

function statusCode(node: XmlNode | undefined): number | null {
  const m = /HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(textOf(node) ?? "");
  return m ? Number(m[1]) : null;
}

/** Flatten a <multistatus> into one entry per <response>. */
export function parseMultistatus(xml: string): DavResponse[] {
  const root = parseXml(xml);
  if (root.name !== "multistatus") throw new CalDavXmlError();
  const out: DavResponse[] = [];
  for (const res of childrenNamed(root, "response")) {
    const href = textOf(child(res, "href"));
    if (!href) continue;
    const props = new Map<string, XmlNode>();
    for (const ps of childrenNamed(res, "propstat")) {
      const code = statusCode(child(ps, "status"));
      if (code === null || code < 200 || code >= 300) continue;
      for (const p of child(ps, "prop")?.children ?? []) props.set(p.name, p);
    }
    out.push({ href, status: statusCode(child(res, "status")), props });
  }
  return out;
}

/** Escape text for inclusion in an XML request body. */
export function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
