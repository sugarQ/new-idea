import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url)).replace(
  /[\\/]+$/,
  ''
);

export function repoPath(...segments: string[]): string {
  return join(REPO_ROOT, ...segments);
}

export function toRepoRelativeSegments(absPath: string): string[] {
  const rel = relative(REPO_ROOT, absPath);
  if (!rel || rel.startsWith('..')) {
    throw new Error(`Path "${absPath}" is outside REPO_ROOT "${REPO_ROOT}"`);
  }
  return rel.split(sep);
}

export function repoFileExists(...segments: string[]): boolean {
  return existsSync(repoPath(...segments));
}

export function readRepoText(...segments: string[]): string {
  return readFileSync(repoPath(...segments), 'utf8');
}

export function readRepoFileByAbsPath(absPath: string): string {
  return readRepoText(...toRepoRelativeSegments(absPath));
}

export function readRepoJson<T = unknown>(...segments: string[]): T {
  return JSON.parse(readRepoText(...segments)) as T;
}

export function listFilesRecursive(dirAbsolutePath: string): string[] {
  if (!existsSync(dirAbsolutePath)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of readdirSync(dirAbsolutePath, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.expo') {
      continue;
    }
    const full = join(dirAbsolutePath, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function inferScriptKind(source: string, fileName?: string): ts.ScriptKind {
  if (fileName) {
    const lower = fileName.toLowerCase();
    if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
    if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
    if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
      return ts.ScriptKind.JS;
    }
    return ts.ScriptKind.TS;
  }
  return /<>[\s\S]*<\/>|<\/[A-Za-z][A-Za-z0-9.]*\s*>|<[A-Z][A-Za-z0-9.]*[^>]*\/>/.test(source)
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
}

interface TextSpan {
  pos: number;
  end: number;
  replaceWith?: string;
}

function collectCommentRanges(
  source: string,
  sf: ts.SourceFile,
  extraSpans?: (node: ts.Node, out: TextSpan[]) => void
): TextSpan[] {
  const seen = new Set<string>();
  const spans: TextSpan[] = [];

  const pushRanges = (ranges: ReadonlyArray<ts.CommentRange> | undefined) => {
    if (!ranges) return;
    for (const r of ranges) {
      const key = `${r.pos}:${r.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const commentText = source.slice(r.pos, r.end);
      const newlines = commentText.match(/\n/g)?.join('') ?? '';
      spans.push({ pos: r.pos, end: r.end, replaceWith: newlines });
    }
  };

  const visit = (node: ts.Node): void => {
    if (
      node.kind !== ts.SyntaxKind.JsxText &&
      node.kind !== ts.SyntaxKind.JsxTextAllWhiteSpaces
    ) {
      pushRanges(ts.getLeadingCommentRanges(source, node.pos));
      pushRanges(ts.getTrailingCommentRanges(source, node.end));
    }
    if (extraSpans) {
      extraSpans(node, spans);
    }
    const children = node.getChildren(sf);
    for (const child of children) {
      visit(child);
    }
  };

  visit(sf);
  return spans;
}

function applyTextSpans(source: string, spans: ReadonlyArray<TextSpan>): string {
  if (spans.length === 0) return source;
  const sorted = [...spans].sort((a, b) => a.pos - b.pos || b.end - a.end);
  let out = '';
  let cursor = 0;
  for (const span of sorted) {
    if (span.pos < cursor) continue;
    out += source.slice(cursor, span.pos);
    out += span.replaceWith ?? '';
    cursor = span.end;
  }
  out += source.slice(cursor);
  return out;
}

/**
 * Strip JS/TS/TSX single-line (`// ...`) and block (`/* ... *\/`) comments using
 * TypeScript's real parser so regex literals, nested `${ { ... } }` template
 * expressions, JSX text URLs, and string literals are preserved accurately.
 */
export function stripCodeComments(source: string, fileName?: string): string {
  const kind = inferScriptKind(source, fileName);
  const name = fileName ?? (kind === ts.ScriptKind.TSX ? 'file.tsx' : 'file.ts');
  const sf = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, kind);
  const spans = collectCommentRanges(source, sf);
  return applyTextSpans(source, spans);
}

/**
 * Strip both comments AND string/template literal text payloads via TypeScript AST
 * so numeric/algorithmic assertions cannot be spoofed by documentation strings.
 */
export function stripCommentsAndStringLiterals(source: string, fileName?: string): string {
  const kind = inferScriptKind(source, fileName);
  const name = fileName ?? (kind === ts.ScriptKind.TSX ? 'file.tsx' : 'file.ts');
  const sf = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, kind);
  const spans = collectCommentRanges(source, sf, (node, out) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node)
    ) {
      out.push({ pos: node.getStart(sf), end: node.end, replaceWith: '""' });
    } else if (ts.isTemplateHead(node)) {
      out.push({ pos: node.getStart(sf), end: node.end, replaceWith: '`${' });
    } else if (ts.isTemplateMiddle(node)) {
      out.push({ pos: node.getStart(sf), end: node.end, replaceWith: '}${' });
    } else if (ts.isTemplateTail(node)) {
      out.push({ pos: node.getStart(sf), end: node.end, replaceWith: '}`' });
    } else if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      out.push({ pos: node.getStart(sf), end: node.end, replaceWith: '/(?:)/' });
    } else if (node.kind === ts.SyntaxKind.JsxText) {
      out.push({ pos: node.getStart(sf), end: node.end, replaceWith: '' });
    }
  });
  return applyTextSpans(source, spans);
}

/**
 * Strip XML comments while preserving raw `<![CDATA[...]]>` sections verbatim.
 */
export function stripXmlComments(xml: string): string {
  return xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->/g, (match) =>
    match.startsWith('<![CDATA[') ? match : ''
  );
}

/**
 * Strip both XML comments and `<![CDATA[...]]>` sections for strict compliance checks
 * so CDATA payloads cannot spoof plist/XML keys.
 */
export function stripXmlCommentsAndCdata(xml: string): string {
  return xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, '');
}

export interface PlistTopLevelEntry {
  key: string;
  valueTag: string;
  rawValue: string;
}

export interface PlistAccessedApiTypeEntry {
  apiType: string;
  reasons: string[];
}

type XmlToken =
  | { kind: 'open'; tag: string; selfClosing: boolean; start: number; end: number }
  | { kind: 'close'; tag: string; start: number; end: number }
  | { kind: 'text'; text: string }
  | { kind: 'cdata' };

interface PlistXmlNode {
  tag: string;
  start: number;
  end: number;
  raw: string;
  selfClosing: boolean;
  children: PlistXmlNode[];
  textParts: string[];
  hasCdata: boolean;
}

export function decodeXmlEntities(raw: string): string {
  return raw.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|amp|apos|quot);/g,
    (full, entity: string) => {
      switch (entity) {
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'amp':
          return '&';
        case 'apos':
          return "'";
        case 'quot':
          return '"';
        default: {
          const isHex = entity.startsWith('#x');
          const code = Number.parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
          const isValidXmlChar =
            code === 0x9 ||
            code === 0xa ||
            code === 0xd ||
            (code >= 0x20 && code <= 0xd7ff) ||
            (code >= 0xe000 && code <= 0xfffd) ||
            (code >= 0x10000 && code <= 0x10ffff);
          if (!Number.isInteger(code) || !isValidXmlChar) {
            return full;
          }
          return String.fromCodePoint(code);
        }
      }
    }
  );
}

function skipQuotedDeclaration(xml: string, start: number, allowInternalSubset: boolean): number {
  let j = start;
  let quote: "'" | '"' | null = null;
  let bracketDepth = 0;

  while (j < xml.length) {
    if (quote === null && xml.startsWith('<!--', j)) {
      const commentEnd = xml.indexOf('-->', j + 4);
      if (commentEnd === -1) {
        throw new Error('Unclosed XML comment inside declaration');
      }
      j = commentEnd + 3;
      continue;
    }
    const ch = xml[j]!;
    if (quote !== null) {
      if (ch === quote) quote = null;
      j += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (allowInternalSubset && ch === '[') {
      bracketDepth += 1;
    } else if (allowInternalSubset && ch === ']' && bracketDepth > 0) {
      bracketDepth -= 1;
    } else if (ch === '>' && bracketDepth === 0) {
      return j + 1;
    }
    j += 1;
  }
  throw new Error('Unclosed XML declaration');
}

function tokenizeXml(xml: string): XmlToken[] {
  const tokens: XmlToken[] = [];
  let i = 0;
  const len = xml.length;

  while (i < len) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) {
      tokens.push({ kind: 'text', text: xml.slice(i) });
      break;
    }
    if (lt > i) {
      tokens.push({ kind: 'text', text: xml.slice(i, lt) });
    }

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) {
        throw new Error('Unclosed XML comment');
      }
      i = end + 3;
      continue;
    }

    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) {
        throw new Error('Unclosed XML CDATA section');
      }
      tokens.push({ kind: 'cdata' });
      i = end + 3;
      continue;
    }

    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) {
        throw new Error('Unclosed XML processing instruction');
      }
      i = end + 2;
      continue;
    }

    if (xml.startsWith('<!DOCTYPE', lt) && /^[\s[>]/.test(xml[lt + 9] ?? '')) {
      i = skipQuotedDeclaration(xml, lt + 9, true);
      continue;
    }

    if (xml.startsWith('<!', lt)) {
      i = skipQuotedDeclaration(xml, lt + 2, true);
      continue;
    }

    if (xml.startsWith('</', lt)) {
      let j = lt + 2;
      const nameStart = j;
      while (j < len && /[A-Za-z0-9:._-]/.test(xml[j]!)) j += 1;
      const tag = xml.slice(nameStart, j);
      if (!tag) {
        throw new Error(`Malformed XML closing tag at offset ${lt}`);
      }
      while (j < len && /\s/.test(xml[j]!)) j += 1;
      if (xml[j] !== '>') {
        throw new Error(`Unclosed XML closing tag </${tag}> at offset ${lt}`);
      }
      tokens.push({ kind: 'close', tag, start: lt, end: j + 1 });
      i = j + 1;
      continue;
    }

    let j = lt + 1;
    const nameStart = j;
    if (!/[A-Za-z_:]/.test(xml[j] ?? '')) {
      throw new Error(`Malformed XML tag start at offset ${lt}`);
    }
    while (j < len && /[A-Za-z0-9:._-]/.test(xml[j]!)) j += 1;
    const tag = xml.slice(nameStart, j);
    if (j < len && !/[\s/>]/.test(xml[j]!)) {
      throw new Error(`Malformed XML tag name <${tag}> at offset ${lt}`);
    }

    let quote: "'" | '"' | null = null;
    let lastNonWs = '';
    while (j < len) {
      const ch = xml[j]!;
      if (quote !== null) {
        if (ch === quote) quote = null;
        j += 1;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        lastNonWs = ch;
        j += 1;
        continue;
      }
      if (ch === '>') {
        const selfClosing = lastNonWs === '/';
        tokens.push({ kind: 'open', tag, selfClosing, start: lt, end: j + 1 });
        i = j + 1;
        break;
      }
      if (!/\s/.test(ch)) {
        lastNonWs = ch;
      }
      j += 1;
    }
    if (j >= len) {
      throw new Error(`Unclosed XML opening tag <${tag}> at offset ${lt}`);
    }
  }

  return tokens;
}

function parsePlistRoots(xml: string): PlistXmlNode[] {
  const tokens = tokenizeXml(xml);
  const stack: PlistXmlNode[] = [];
  const roots: PlistXmlNode[] = [];

  for (const tok of tokens) {
    if (tok.kind === 'open') {
      const node: PlistXmlNode = {
        tag: tok.tag,
        start: tok.start,
        end: tok.end,
        raw: xml.slice(tok.start, tok.end),
        selfClosing: tok.selfClosing,
        children: [],
        textParts: [],
        hasCdata: false,
      };
      const parent = stack[stack.length - 1];
      if (parent) parent.children.push(node);
      else roots.push(node);
      if (!tok.selfClosing) stack.push(node);
    } else if (tok.kind === 'close') {
      const top = stack.pop();
      if (!top || top.tag !== tok.tag) {
        throw new Error(
          `Mismatched XML closing tag </${tok.tag}> (expected </${top?.tag ?? 'EOF'}>)`
        );
      }
      top.end = tok.end;
      top.raw = xml.slice(top.start, top.end);
    } else if (tok.kind === 'text') {
      const top = stack[stack.length - 1];
      if (top) top.textParts.push(tok.text);
    } else if (tok.kind === 'cdata') {
      const top = stack[stack.length - 1];
      if (top) top.hasCdata = true;
    }
  }

  if (stack.length > 0) {
    throw new Error(`Unclosed XML element <${stack[stack.length - 1]!.tag}>`);
  }

  return roots;
}

function getPlistRootDict(xml: string): PlistXmlNode | null {
  const roots = parsePlistRoots(xml);
  const plists = roots.filter((r) => r.tag === 'plist');
  if (plists.length === 0) return null;
  if (plists.length > 1) {
    throw new Error('Invalid plist: multiple <plist> root elements');
  }
  const plistNode = plists[0]!;
  if (plistNode.hasCdata || plistNode.textParts.some((t) => t.trim().length > 0)) {
    throw new Error('Invalid plist: unexpected text or CDATA directly under <plist>');
  }
  const topChildren = plistNode.children;
  if (topChildren.length > 1) {
    throw new Error('Invalid plist: multiple top-level elements under <plist>');
  }
  const rootDict = topChildren[0];
  if (!rootDict || rootDict.tag !== 'dict' || rootDict.selfClosing) {
    return null;
  }
  return rootDict;
}

function parseDictNodePairs(
  dictNode: PlistXmlNode
): Array<{ key: string; valueNode: PlistXmlNode }> {
  const pairs: Array<{ key: string; valueNode: PlistXmlNode }> = [];
  let i = 0;
  while (i < dictNode.children.length) {
    const keyNode = dictNode.children[i]!;
    const valNode = dictNode.children[i + 1];
    if (keyNode.tag === 'key' && valNode) {
      if (keyNode.selfClosing || keyNode.hasCdata || keyNode.children.length > 0) {
        throw new Error(
          'Invalid plist <key> node: self-closing, CDATA, or nested elements inside <key> are not allowed'
        );
      }
      const key = decodeXmlEntities(keyNode.textParts.join('')).trim();
      pairs.push({ key, valueNode: valNode });
      i += 2;
      continue;
    }
    i += 1;
  }
  return pairs;
}

/**
 * Extract ONLY top-level key/value entries from a plist root `<dict>` via a small
 * quote-aware, DTD-subset-aware XML tokenizer that skips comments/PIs/CDATA,
 * rejects multiple sibling top-level `<dict>`s, and decodes XML character entities
 * inside `<key>` names.
 */
export function extractTopLevelPlistDictEntries(xml: string): PlistTopLevelEntry[] {
  const rootDict = getPlistRootDict(xml);
  if (!rootDict) return [];
  return parseDictNodePairs(rootDict).map(({ key, valueNode }) => ({
    key,
    valueTag: valueNode.tag,
    rawValue: valueNode.raw,
  }));
}

/**
 * Structurally extract top-level `NSPrivacyAccessedAPITypes` `<array><dict>` entries
 * from a PrivacyInfo.xcprivacy plist, decoding XML entities in API types and reasons.
 */
export function extractPlistAccessedApiTypes(xml: string): PlistAccessedApiTypeEntry[] {
  const rootDict = getPlistRootDict(xml);
  if (!rootDict) return [];
  const apiTypePairs = parseDictNodePairs(rootDict).filter(
    (p) => p.key === 'NSPrivacyAccessedAPITypes'
  );
  if (apiTypePairs.length !== 1) return [];
  const arrNode = apiTypePairs[0]!.valueNode;
  if (arrNode.tag !== 'array') return [];

  const entries: PlistAccessedApiTypeEntry[] = [];
  for (const item of arrNode.children) {
    if (item.tag !== 'dict') continue;
    const itemPairs = parseDictNodePairs(item);
    const typeMatches = itemPairs.filter((p) => p.key === 'NSPrivacyAccessedAPIType');
    if (typeMatches.length > 1) {
      throw new Error('Invalid plist: duplicate NSPrivacyAccessedAPIType key in <dict>');
    }
    const typePair = typeMatches[0];
    if (
      !typePair ||
      typePair.valueNode.tag !== 'string' ||
      typePair.valueNode.hasCdata ||
      typePair.valueNode.children.length > 0
    ) {
      continue;
    }
    const apiType = decodeXmlEntities(typePair.valueNode.textParts.join('')).trim();
    const reasonsMatches = itemPairs.filter((p) => p.key === 'NSPrivacyAccessedAPITypeReasons');
    if (reasonsMatches.length > 1) {
      throw new Error('Invalid plist: duplicate NSPrivacyAccessedAPITypeReasons key in <dict>');
    }
    const reasonsPair =
      reasonsMatches[0]?.valueNode.tag === 'array' ? reasonsMatches[0] : undefined;
    const reasons: string[] = [];
    if (reasonsPair) {
      for (const reasonNode of reasonsPair.valueNode.children) {
        if (
          reasonNode.tag === 'string' &&
          !reasonNode.hasCdata &&
          reasonNode.children.length === 0
        ) {
          const text = decodeXmlEntities(reasonNode.textParts.join('')).trim();
          if (text.length > 0) reasons.push(text);
        }
      }
    }
    entries.push({ apiType, reasons });
  }
  return entries;
}

let cachedExpoPublicConfig: Record<string, unknown> | null = null;

export function getExpoPublicConfig(): Record<string, unknown> {
  if (cachedExpoPublicConfig !== null) {
    return cachedExpoPublicConfig;
  }
  const stdout = execFileSync(
    'pnpm',
    ['--filter', '@forgestride/mobile', 'exec', 'expo', 'config', '--type', 'public', '--json'],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 25_000,
      maxBuffer: 4 * 1024 * 1024,
    }
  );
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`expo config --type public --json did not return valid JSON:\n${stdout}`);
  }
  const parsed = JSON.parse(stdout.slice(start, end + 1)) as Record<string, unknown>;
  cachedExpoPublicConfig = parsed;
  return parsed;
}
