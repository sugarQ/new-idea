import ts from 'typescript';

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export function parseHexColor(hex: string): RgbColor {
  const clean = hex.trim().replace(/^#/, '');
  let normalized: string;
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    normalized = `${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`;
  } else if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    normalized = clean;
  } else {
    throw new Error(`Expected 3- or 6-digit hex color, got "${hex}"`);
  }
  return {
    r: Number.parseInt(normalized.slice(0, 2), 16),
    g: Number.parseInt(normalized.slice(2, 4), 16),
    b: Number.parseInt(normalized.slice(4, 6), 16),
  };
}

function linearizeChannel(channel255: number): number {
  const s = channel255 / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const { r, g, b } = parseHexColor(hex);
  return (
    0.2126 * linearizeChannel(r) +
    0.7152 * linearizeChannel(g) +
    0.0722 * linearizeChannel(b)
  );
}

export function contrastRatio(foregroundHex: string, backgroundHex: string): number {
  const l1 = relativeLuminance(foregroundHex);
  const l2 = relativeLuminance(backgroundHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Alpha-composite a foreground hex color at opacity alpha (0..1) over an opaque background hex color.
 */
export function compositeHexOver(fgHex: string, alpha: number, bgHex: string): string {
  if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
    throw new RangeError(`Expected finite alpha in [0, 1], got ${alpha}`);
  }
  const fg = parseHexColor(fgHex);
  const bg = parseHexColor(bgHex);
  const blend = (f: number, b: number) => Math.round(f * alpha + b * (1 - alpha));
  const toHex = (v: number) =>
    Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0').toUpperCase();
  return `#${toHex(blend(fg.r, bg.r))}${toHex(blend(fg.g, bg.g))}${toHex(blend(fg.b, bg.b))}`;
}

function extractTopLevelStringProps(obj: ts.ObjectLiteralExpression): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key =
      ts.isIdentifier(prop.name) ||
      ts.isStringLiteral(prop.name) ||
      ts.isNumericLiteral(prop.name)
        ? prop.name.text
        : null;
    if (!key) continue;
    const init = unwrapTsExpression(prop.initializer);
    if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) {
      tokens[key] = init.text;
    }
  }
  return tokens;
}

function unwrapTsExpression(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (
    ts.isAsExpression(cur) ||
    ts.isSatisfiesExpression(cur) ||
    ts.isParenthesizedExpression(cur) ||
    ts.isTypeAssertionExpression(cur)
  ) {
    cur = cur.expression;
  }
  return cur;
}

export function parseTokenObjectFromSource(
  sourceText: string,
  exportName: string
): Record<string, string> {
  const sf = ts.createSourceFile(
    'tokens.ts',
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );

  let targetObj: ts.ObjectLiteralExpression | null = null;
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    const isExported =
      stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
    if (!isExported) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === exportName && decl.initializer) {
        const unwrapped = unwrapTsExpression(decl.initializer);
        if (ts.isObjectLiteralExpression(unwrapped)) {
          targetObj = unwrapped;
        }
      }
    }
  }

  if (!targetObj) {
    throw new Error(`Could not locate "${exportName}" object literal in tokens.ts`);
  }

  return extractTopLevelStringProps(targetObj);
}
