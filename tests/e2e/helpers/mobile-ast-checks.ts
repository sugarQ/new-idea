import ts from 'typescript';

const INTERACTIVE_TAGS = new Set([
  'Pressable',
  'TouchableOpacity',
  'TouchableHighlight',
  'TouchableWithoutFeedback',
  'TextInput',
]);

const OUTBOX_REQUIRED_STATUSES = ['flushing', 'pending', 'dead_letter'] as const;
export type OutboxStatusLiteral = (typeof OUTBOX_REQUIRED_STATUSES)[number];

const BACKOFF_SECONDS_SCHEDULE = [2, 4, 8, 16, 32, 60];
const BACKOFF_MS_SCHEDULE = [2000, 4000, 8000, 16000, 32000, 60000];

function scriptKindForFile(fileName: string, defaultKind: ts.ScriptKind): ts.ScriptKind {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('.ts')) return ts.ScriptKind.TS;
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return ts.ScriptKind.JS;
  }
  return defaultKind;
}

function unwrapExpr(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (
    ts.isAsExpression(cur) ||
    ts.isSatisfiesExpression(cur) ||
    ts.isParenthesizedExpression(cur) ||
    ts.isTypeAssertionExpression(cur) ||
    ts.isNonNullExpression(cur)
  ) {
    cur = cur.expression;
  }
  return cur;
}

function getPropertyKeyText(name: ts.PropertyName): string | null {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name) ||
    ts.isNumericLiteral(name)
  ) {
    return name.text;
  }
  if (ts.isComputedPropertyName(name)) {
    const inner = unwrapExpr(name.expression);
    if (ts.isStringLiteralLike(inner) || ts.isNumericLiteral(inner)) {
      return inner.text;
    }
  }
  return null;
}

function readLiteralNumber(expr: ts.Expression): number | null {
  const node = unwrapExpr(expr);
  if (ts.isNumericLiteral(node)) {
    const val = Number(node.text.replace(/_/g, ''));
    return Number.isFinite(val) ? val : null;
  }
  if (
    ts.isPrefixUnaryExpression(node) &&
    (node.operator === ts.SyntaxKind.MinusToken || node.operator === ts.SyntaxKind.PlusToken) &&
    ts.isNumericLiteral(node.operand)
  ) {
    const val = Number(node.operand.text.replace(/_/g, ''));
    if (!Number.isFinite(val)) return null;
    return node.operator === ts.SyntaxKind.MinusToken ? -val : val;
  }
  return null;
}

type MemberNumberLookup = (prop: ts.PropertyAccessExpression) => number | null;

function evalConstNumber(
  expr: ts.Expression,
  numbers: ReadonlyMap<string, number>,
  memberLookup?: MemberNumberLookup
): number | null {
  const node = unwrapExpr(expr);
  const direct = readLiteralNumber(node);
  if (direct !== null) return direct;

  if (ts.isIdentifier(node)) {
    return numbers.has(node.text) ? (numbers.get(node.text) ?? null) : null;
  }
  if (ts.isPropertyAccessExpression(node) && memberLookup) {
    return memberLookup(node);
  }
  if (ts.isPrefixUnaryExpression(node)) {
    const inner = evalConstNumber(node.operand, numbers, memberLookup);
    if (inner === null) return null;
    if (node.operator === ts.SyntaxKind.MinusToken) return -inner;
    if (node.operator === ts.SyntaxKind.PlusToken) return inner;
    return null;
  }
  if (ts.isBinaryExpression(node)) {
    const left = evalConstNumber(node.left, numbers, memberLookup);
    const right = evalConstNumber(node.right, numbers, memberLookup);
    if (left === null || right === null) return null;
    switch (node.operatorToken.kind) {
      case ts.SyntaxKind.PlusToken:
        return left + right;
      case ts.SyntaxKind.MinusToken:
        return left - right;
      case ts.SyntaxKind.AsteriskToken:
        return left * right;
      case ts.SyntaxKind.SlashToken:
        return right === 0 ? null : left / right;
      case ts.SyntaxKind.AsteriskAsteriskToken:
        return left ** right;
      case ts.SyntaxKind.LessThanLessThanToken:
        return left << right;
      default:
        return null;
    }
  }
  return null;
}

function collectBindingIdentifiers(name: ts.BindingName, out: string[]): void {
  if (ts.isIdentifier(name)) {
    out.push(name.text);
    return;
  }
  for (const el of name.elements) {
    if (ts.isBindingElement(el)) {
      collectBindingIdentifiers(el.name, out);
    }
  }
}

function deleteShadowedNames(
  names: ReadonlyArray<string>,
  ...containers: Array<Map<string, unknown> | Set<string>>
): void {
  for (const name of names) {
    for (const c of containers) {
      c.delete(name);
    }
  }
}

interface ScopedStyleMap {
  entries: Map<string, ts.ObjectLiteralExpression>;
  scope: TouchScope;
}

interface ScopedExpr {
  expr: ts.Expression;
  scope: TouchScope;
}

interface TouchScope {
  styleMaps: Map<string, ScopedStyleMap>;
  varExprs: Map<string, ScopedExpr>;
  numVars: Map<string, number>;
}

function cloneTouchScope(scope: TouchScope): TouchScope {
  return {
    styleMaps: new Map(scope.styleMaps),
    varExprs: new Map(scope.varExprs),
    numVars: new Map(scope.numVars),
  };
}

function collectNumericBranches(
  expr: ts.Expression,
  scope: TouchScope,
  visited: Set<ts.Node>
): number[] {
  const node = unwrapExpr(expr);
  const direct = evalConstNumber(node, scope.numVars);
  if (direct !== null) return [direct];

  if (ts.isConditionalExpression(node)) {
    return [
      ...collectNumericBranches(node.whenTrue, scope, new Set(visited)),
      ...collectNumericBranches(node.whenFalse, scope, new Set(visited)),
    ];
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      return collectNumericBranches(node.right, scope, new Set(visited));
    }
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      return [
        ...collectNumericBranches(node.left, scope, new Set(visited)),
        ...collectNumericBranches(node.right, scope, new Set(visited)),
      ];
    }
    return [];
  }
  if (ts.isIdentifier(node)) {
    const bound = scope.varExprs.get(node.text);
    if (bound && !visited.has(bound.expr)) {
      const nextVisited = new Set(visited);
      nextVisited.add(bound.expr);
      return collectNumericBranches(bound.expr, bound.scope, nextVisited);
    }
  }
  return [];
}

interface SizePropState {
  height: number[];
  minHeight: number[];
  hasHeight: boolean;
  hasMinHeight: boolean;
}

function emptySizeState(): SizePropState {
  return { height: [], minHeight: [], hasHeight: false, hasMinHeight: false };
}

function dedupeNumbers(nums: ReadonlyArray<number>): number[] {
  return nums.length <= 1 ? [...nums] : [...new Set(nums)];
}

function mergeSpreadState(base: SizePropState, spread: SizePropState): SizePropState {
  return {
    height: spread.hasHeight
      ? dedupeNumbers(spread.height)
      : dedupeNumbers([...base.height, ...spread.height]),
    minHeight: spread.hasMinHeight
      ? dedupeNumbers(spread.minHeight)
      : dedupeNumbers([...base.minHeight, ...spread.minHeight]),
    hasHeight: base.hasHeight || spread.hasHeight,
    hasMinHeight: base.hasMinHeight || spread.hasMinHeight,
  };
}

function unionSizeStates(a: SizePropState, b: SizePropState): SizePropState {
  return {
    height: dedupeNumbers([...a.height, ...b.height]),
    minHeight: dedupeNumbers([...a.minHeight, ...b.minHeight]),
    hasHeight: a.hasHeight && b.hasHeight,
    hasMinHeight: a.hasMinHeight && b.hasMinHeight,
  };
}

function isNullishExpr(expr: ts.Expression): boolean {
  const node = unwrapExpr(expr);
  return (
    node.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(node) && node.text === 'undefined')
  );
}

function resolveSpreadSizeState(
  expr: ts.Expression,
  scope: TouchScope,
  visited: Set<ts.Node>
): SizePropState {
  const node = unwrapExpr(expr);
  if (ts.isObjectLiteralExpression(node)) {
    return resolveObjectSizeState(node, scope, visited);
  }
  if (ts.isConditionalExpression(node)) {
    const t = resolveSpreadSizeState(node.whenTrue, scope, new Set(visited));
    const f = resolveSpreadSizeState(node.whenFalse, scope, new Set(visited));
    return unionSizeStates(t, f);
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      const r = resolveSpreadSizeState(node.right, scope, new Set(visited));
      return {
        height: r.height,
        minHeight: r.minHeight,
        hasHeight: false, // Conditional spread may not apply at runtime.
        hasMinHeight: false,
      };
    }
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
      const l = resolveSpreadSizeState(node.left, scope, new Set(visited));
      const r = resolveSpreadSizeState(node.right, scope, new Set(visited));
      return unionSizeStates(l, r);
    }
    return emptySizeState();
  }
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const targetMap = scope.styleMaps.get(node.expression.text);
    const target = targetMap?.entries.get(node.name.text);
    if (!targetMap || !target || visited.has(target)) return emptySizeState();
    const next = new Set(visited);
    next.add(target);
    return resolveObjectSizeState(target, targetMap.scope, next);
  }
  if (
    ts.isElementAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    ts.isStringLiteralLike(node.argumentExpression)
  ) {
    const targetMap = scope.styleMaps.get(node.expression.text);
    const target = targetMap?.entries.get(node.argumentExpression.text);
    if (!targetMap || !target || visited.has(target)) return emptySizeState();
    const next = new Set(visited);
    next.add(target);
    return resolveObjectSizeState(target, targetMap.scope, next);
  }
  if (ts.isIdentifier(node)) {
    const target = scope.varExprs.get(node.text);
    if (!target || visited.has(target.expr)) return emptySizeState();
    const next = new Set(visited);
    next.add(target.expr);
    return resolveSpreadSizeState(target.expr, target.scope, next);
  }
  return emptySizeState();
}

function resolveObjectSizeState(
  obj: ts.ObjectLiteralExpression,
  scope: TouchScope,
  visited: Set<ts.Node>
): SizePropState {
  let state = emptySizeState();
  for (const member of obj.properties) {
    if (ts.isSpreadAssignment(member)) {
      const spreadExpr = unwrapExpr(member.expression);
      if (
        ts.isBinaryExpression(spreadExpr) &&
        spreadExpr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      ) {
        const right = resolveSpreadSizeState(spreadExpr.right, scope, new Set(visited));
        state = {
          height: dedupeNumbers([...state.height, ...right.height]),
          minHeight: dedupeNumbers([...state.minHeight, ...right.minHeight]),
          hasHeight: state.hasHeight,
          hasMinHeight: state.hasMinHeight,
        };
      } else if (ts.isConditionalExpression(spreadExpr)) {
        const t = mergeSpreadState(
          state,
          resolveSpreadSizeState(spreadExpr.whenTrue, scope, new Set(visited))
        );
        const f = mergeSpreadState(
          state,
          resolveSpreadSizeState(spreadExpr.whenFalse, scope, new Set(visited))
        );
        state = unionSizeStates(t, f);
      } else if (
        ts.isBinaryExpression(spreadExpr) &&
        (spreadExpr.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
          spreadExpr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
      ) {
        const l = mergeSpreadState(
          state,
          resolveSpreadSizeState(spreadExpr.left, scope, new Set(visited))
        );
        const r = mergeSpreadState(
          state,
          resolveSpreadSizeState(spreadExpr.right, scope, new Set(visited))
        );
        state = unionSizeStates(l, r);
      } else {
        const spreadState = resolveSpreadSizeState(spreadExpr, scope, new Set(visited));
        state = mergeSpreadState(state, spreadState);
      }
      continue;
    }

    if (ts.isShorthandPropertyAssignment(member)) {
      const key = member.name.text;
      if (key !== 'height' && key !== 'minHeight') continue;
      const vals = collectNumericBranches(member.name, scope, new Set());
      if (key === 'height') {
        state.height = vals;
        state.hasHeight = true;
      } else {
        state.minHeight = vals;
        state.hasMinHeight = true;
      }
      continue;
    }

    if (!ts.isPropertyAssignment(member)) continue;
    const key = getPropertyKeyText(member.name);
    if (key !== 'height' && key !== 'minHeight') continue;
    if (isNullishExpr(member.initializer)) continue;
    const vals = collectNumericBranches(member.initializer, scope, new Set());
    if (key === 'height') {
      state.height = vals;
      state.hasHeight = true;
    } else {
      state.minHeight = vals;
      state.hasMinHeight = true;
    }
  }
  return state;
}

function isStyleSheetCreateCall(expr: ts.Expression): ts.ObjectLiteralExpression | null {
  const node = unwrapExpr(expr);
  if (!ts.isCallExpression(node)) return null;
  if (
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'StyleSheet' &&
    node.expression.name.text === 'create' &&
    node.arguments.length >= 1
  ) {
    const arg0 = unwrapExpr(node.arguments[0]!);
    if (ts.isObjectLiteralExpression(arg0)) {
      return arg0;
    }
  }
  return null;
}

function registerStyleMap(
  varName: string,
  obj: ts.ObjectLiteralExpression,
  scope: TouchScope
): void {
  const entries = new Map<string, ts.ObjectLiteralExpression>();
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = getPropertyKeyText(prop.name);
    if (!key) continue;
    const init = unwrapExpr(prop.initializer);
    if (ts.isObjectLiteralExpression(init)) {
      entries.set(key, init);
    }
  }
  if (entries.size > 0) {
    scope.styleMaps.set(varName, { entries, scope });
  }
}

function registerTouchVarBinding(decl: ts.VariableDeclaration, scope: TouchScope): void {
  if (!ts.isIdentifier(decl.name)) {
    const bound: string[] = [];
    collectBindingIdentifiers(decl.name, bound);
    deleteShadowedNames(bound, scope.styleMaps, scope.varExprs, scope.numVars);
    return;
  }
  const name = decl.name.text;
  scope.styleMaps.delete(name);
  scope.varExprs.delete(name);
  scope.numVars.delete(name);
  if (!decl.initializer) return;

  const init = unwrapExpr(decl.initializer);
  const sheetObj = isStyleSheetCreateCall(init);
  if (sheetObj) {
    registerStyleMap(name, sheetObj, scope);
    return;
  }
  if (ts.isObjectLiteralExpression(init)) {
    registerStyleMap(name, init, scope);
    scope.varExprs.set(name, { expr: init, scope });
    return;
  }
  const numVal = evalConstNumber(init, scope.numVars);
  if (numVal !== null) {
    scope.numVars.set(name, numVal);
    return;
  }
  if (
    ts.isArrayLiteralExpression(init) ||
    ts.isArrowFunction(init) ||
    ts.isFunctionExpression(init) ||
    ts.isIdentifier(init) ||
    ts.isPropertyAccessExpression(init) ||
    ts.isElementAccessExpression(init) ||
    ts.isConditionalExpression(init) ||
    ts.isBinaryExpression(init)
  ) {
    scope.varExprs.set(name, { expr: init, scope });
  }
}

/**
 * Walk a TSX/JSX file with TypeScript's AST to find interactive elements
 * (`Pressable`, `TouchableOpacity`, `TouchableHighlight`, `TouchableWithoutFeedback`,
 * `TextInput`) whose resolved top-level `height` or `minHeight` is `< minHeightPt`.
 *
 * Inspects ALL `style` attributes per element, supports inline objects, arrays,
 * callback arrow/function returns (with block-local `const` bindings), conditionals,
 * logical fallbacks (`??`/`||`/`&&`), spreads (preserving override order and retaining
 * uncertain conditional spread values), shorthand and computed literal keys
 * (`['minHeight']`, `` [`height`] ``), numeric `const` indirection (preserving lexical
 * declaration scope across `styles.<name>` and variable references), and `styles.<name>`
 * references, while ignoring nested object properties such as
 * `shadowOffset: { width: 0, height: 2 }`.
 */
export function findTouchTargetViolations(
  source: string,
  fileName: string,
  minHeightPt = 44
): string[] {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForFile(fileName, ts.ScriptKind.TSX)
  );
  const violations = new Set<string>();

  // Pass 1: collect module-scope bindings (numbers in a fixed-point pass first).
  const moduleScope: TouchScope = {
    styleMaps: new Map(),
    varExprs: new Map(),
    numVars: new Map(),
  };

  const moduleDecls: ts.VariableDeclaration[] = [];
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      moduleDecls.push(decl);
    }
  }
  for (let pass = 0; pass < 8; pass++) {
    let added = false;
    for (const decl of moduleDecls) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      if (moduleScope.numVars.has(decl.name.text)) continue;
      const val = evalConstNumber(decl.initializer, moduleScope.numVars);
      if (val !== null) {
        moduleScope.numVars.set(decl.name.text, val);
        added = true;
      }
    }
    if (!added) break;
  }
  for (const decl of moduleDecls) {
    registerTouchVarBinding(decl, moduleScope);
  }

  const inspectCallbackBlock = (
    block: ts.Block,
    label: string,
    scope: TouchScope,
    visited: Set<ts.Node>
  ): void => {
    const curScope = cloneTouchScope(scope);

    const walkStmt = (n: ts.Node, s: TouchScope): void => {
      if (
        ts.isArrowFunction(n) ||
        ts.isFunctionExpression(n) ||
        ts.isFunctionDeclaration(n) ||
        ts.isMethodDeclaration(n)
      ) {
        return;
      }
      if (ts.isVariableStatement(n)) {
        for (const decl of n.declarationList.declarations) {
          registerTouchVarBinding(decl, s);
        }
        return;
      }
      if (ts.isReturnStatement(n) && n.expression) {
        inspectStyleExpr(n.expression, label, s, new Set(visited));
        return;
      }
      if (ts.isBlock(n)) {
        const innerScope = cloneTouchScope(s);
        for (const stmt of n.statements) {
          walkStmt(stmt, innerScope);
        }
        return;
      }
      ts.forEachChild(n, (child) => walkStmt(child, s));
    };

    for (const stmt of block.statements) {
      walkStmt(stmt, curScope);
    }
  };

  const inspectStyleExpr = (
    expr: ts.Expression,
    label: string,
    scope: TouchScope,
    visited: Set<ts.Node>
  ): void => {
    const node = unwrapExpr(expr);
    if (ts.isObjectLiteralExpression(node)) {
      const state = resolveObjectSizeState(node, scope, visited);
      for (const value of state.height) {
        if (value < minHeightPt) {
          violations.add(`${fileName} ${label}.height=${value} (< ${minHeightPt}pt)`);
        }
      }
      for (const value of state.minHeight) {
        if (value < minHeightPt) {
          violations.add(`${fileName} ${label}.minHeight=${value} (< ${minHeightPt}pt)`);
        }
      }
      return;
    }
    if (ts.isArrayLiteralExpression(node)) {
      for (const elem of node.elements) {
        if (ts.isSpreadElement(elem)) {
          inspectStyleExpr(elem.expression, label, scope, new Set(visited));
        } else {
          inspectStyleExpr(elem, label, scope, new Set(visited));
        }
      }
      return;
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      const fnScope = cloneTouchScope(scope);
      const paramNames: string[] = [];
      for (const p of node.parameters) {
        collectBindingIdentifiers(p.name, paramNames);
      }
      deleteShadowedNames(paramNames, fnScope.styleMaps, fnScope.varExprs, fnScope.numVars);
      if (!ts.isBlock(node.body)) {
        inspectStyleExpr(node.body, label, fnScope, visited);
      } else {
        inspectCallbackBlock(node.body, label, fnScope, visited);
      }
      return;
    }
    if (ts.isConditionalExpression(node)) {
      inspectStyleExpr(node.whenTrue, label, scope, new Set(visited));
      inspectStyleExpr(node.whenFalse, label, scope, new Set(visited));
      return;
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
        inspectStyleExpr(node.right, label, scope, new Set(visited));
      } else if (
        op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.QuestionQuestionToken
      ) {
        inspectStyleExpr(node.left, label, scope, new Set(visited));
        inspectStyleExpr(node.right, label, scope, new Set(visited));
      }
      return;
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const objName = node.expression.text;
      const key = node.name.text;
      const targetMap = scope.styleMaps.get(objName);
      const target = targetMap?.entries.get(key);
      if (targetMap && target && !visited.has(target)) {
        const nextVisited = new Set(visited);
        nextVisited.add(target);
        inspectStyleExpr(target, `${objName}.${key}`, targetMap.scope, nextVisited);
      }
      return;
    }
    if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ts.isStringLiteralLike(node.argumentExpression)
    ) {
      const objName = node.expression.text;
      const key = node.argumentExpression.text;
      const targetMap = scope.styleMaps.get(objName);
      const target = targetMap?.entries.get(key);
      if (targetMap && target && !visited.has(target)) {
        const nextVisited = new Set(visited);
        nextVisited.add(target);
        inspectStyleExpr(target, `${objName}.${key}`, targetMap.scope, nextVisited);
      }
      return;
    }
    if (ts.isIdentifier(node)) {
      const target = scope.varExprs.get(node.text);
      if (target && !visited.has(target.expr)) {
        const nextVisited = new Set(visited);
        nextVisited.add(target.expr);
        inspectStyleExpr(target.expr, node.text, target.scope, nextVisited);
      }
    }
  };

  // Pass 2: scoped AST walk inspecting ALL `style` attrs on interactive JSX elements.
  const visit = (node: ts.Node, scope: TouchScope): void => {
    let curScope = scope;

    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node)
    ) {
      const paramNames: string[] = [];
      for (const p of node.parameters) {
        collectBindingIdentifiers(p.name, paramNames);
      }
      if (paramNames.length > 0) {
        curScope = cloneTouchScope(scope);
        deleteShadowedNames(paramNames, curScope.styleMaps, curScope.varExprs, curScope.numVars);
      }
    }

    if (ts.isBlock(node)) {
      let cloned = false;
      for (const stmt of node.statements) {
        if (!ts.isVariableStatement(stmt)) continue;
        if (!cloned) {
          curScope = cloneTouchScope(curScope);
          cloned = true;
        }
        for (const decl of stmt.declarationList.declarations) {
          registerTouchVarBinding(decl, curScope);
        }
      }
    }

    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (ts.isIdentifier(node.tagName) && INTERACTIVE_TAGS.has(node.tagName.text)) {
        for (const attr of node.attributes.properties) {
          if (
            ts.isJsxAttribute(attr) &&
            ts.isIdentifier(attr.name) &&
            attr.name.text === 'style' &&
            attr.initializer &&
            ts.isJsxExpression(attr.initializer) &&
            attr.initializer.expression
          ) {
            inspectStyleExpr(attr.initializer.expression, 'inline style', curScope, new Set());
          }
        }
      }
    }

    ts.forEachChild(node, (child) => visit(child, curScope));
  };

  visit(sf, moduleScope);
  return [...violations];
}

type ScheduleUnit = 'sec' | 'ms';

function classifyBackoffScheduleLiteral(expr: ts.Expression): ScheduleUnit | null {
  const node = unwrapExpr(expr);
  if (!ts.isArrayLiteralExpression(node)) return null;
  const nums: number[] = [];
  for (const el of node.elements) {
    if (ts.isSpreadElement(el)) return null;
    const val = readLiteralNumber(el);
    if (val === null) return null;
    nums.push(val);
  }
  const matchesSeq = (seq: ReadonlyArray<number>): boolean => {
    if (nums.length < seq.length) return false;
    for (let i = 0; i <= nums.length - seq.length; i++) {
      let ok = true;
      for (let j = 0; j < seq.length; j++) {
        if (nums[i + j] !== seq[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
    }
    return false;
  };
  if (matchesSeq(BACKOFF_MS_SCHEDULE)) return 'ms';
  if (matchesSeq(BACKOFF_SECONDS_SCHEDULE)) return 'sec';
  return null;
}

function hasDynamicSubExpr(
  expr: ts.Expression,
  numbers: ReadonlyMap<string, number>,
  memberLookup: MemberNumberLookup
): boolean {
  const root = unwrapExpr(expr);
  if (evalConstNumber(root, numbers, memberLookup) !== null) return false;
  let found = false;
  const walk = (n: ts.Node): void => {
    if (found) return;
    const cur = ts.isExpression(n) ? unwrapExpr(n) : n;
    if (ts.isExpression(cur) && evalConstNumber(cur, numbers, memberLookup) !== null) {
      return;
    }
    if (ts.isIdentifier(cur)) {
      if (!numbers.has(cur.text)) {
        found = true;
      }
      return;
    }
    if (ts.isPropertyAccessExpression(cur)) {
      if (memberLookup(cur) === null) {
        found = true;
      }
      return;
    }
    if (ts.isCallExpression(cur)) {
      found = true;
      return;
    }
    ts.forEachChild(cur, walk);
  };
  walk(root);
  return found;
}

function isMathMemberCall(node: ts.CallExpression, methodName: string): boolean {
  return (
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'Math' &&
    node.expression.name.text === methodName
  );
}

function isConsoleCall(call: ts.CallExpression): boolean {
  const target = unwrapExpr(call.expression);
  if (ts.isPropertyAccessExpression(target)) {
    const obj = unwrapExpr(target.expression);
    return ts.isIdentifier(obj) && obj.text === 'console';
  }
  if (ts.isElementAccessExpression(target)) {
    const obj = unwrapExpr(target.expression);
    return ts.isIdentifier(obj) && obj.text === 'console';
  }
  return false;
}

function isWrapperExpression(node: ts.Node): boolean {
  return (
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node)
  );
}

function isInsideConsoleCallArg(node: ts.Node): boolean {
  let cur: ts.Node = node;
  let parent: ts.Node | undefined = cur.parent;
  while (parent) {
    if (
      ts.isCallExpression(parent) &&
      parent.arguments.includes(cur as ts.Expression) &&
      isConsoleCall(parent)
    ) {
      return true;
    }
    cur = parent;
    parent = cur.parent;
  }
  return false;
}

function isSetOrMapConstructor(node: ts.NewExpression): boolean {
  const target = unwrapExpr(node.expression);
  return ts.isIdentifier(target) && (target.text === 'Set' || target.text === 'Map');
}

function isDateNowCall(expr: ts.Expression): boolean {
  const node = unwrapExpr(expr);
  return (
    ts.isCallExpression(node) &&
    !node.questionDotToken &&
    node.arguments.length === 0 &&
    ts.isPropertyAccessExpression(node.expression) &&
    !node.expression.questionDotToken &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'Date' &&
    node.expression.name.text === 'now'
  );
}

function isCorruptingOuterArithmetic(node: ts.Node, stopAt: ts.Node | null): boolean {
  let cur: ts.Node = node;
  let allowedDateNow = false;
  while (cur.parent && cur !== stopAt) {
    const parent = cur.parent;
    if (isWrapperExpression(parent)) {
      cur = parent;
      continue;
    }
    if (ts.isBinaryExpression(parent)) {
      const op = parent.operatorToken.kind;
      if (op === ts.SyntaxKind.PlusToken && !allowedDateNow) {
        const other = parent.left === cur ? parent.right : parent.left;
        if (isDateNowCall(other)) {
          allowedDateNow = true;
          cur = parent;
          continue;
        }
      }
      if (
        op === ts.SyntaxKind.AsteriskToken ||
        op === ts.SyntaxKind.SlashToken ||
        op === ts.SyntaxKind.PercentToken ||
        op === ts.SyntaxKind.PlusToken ||
        op === ts.SyntaxKind.MinusToken ||
        op === ts.SyntaxKind.AsteriskAsteriskToken ||
        op === ts.SyntaxKind.LessThanLessThanToken ||
        op === ts.SyntaxKind.GreaterThanGreaterThanToken ||
        op === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken
      ) {
        return true;
      }
    }
    break;
  }
  return false;
}

function hasOuterMulBy1000(
  node: ts.Node,
  stopAt: ts.Node | null,
  numbers: ReadonlyMap<string, number>,
  memberLookup: MemberNumberLookup,
  allowOuterArithmetic = false
): boolean {
  let cur: ts.Node = node;
  while (cur.parent && cur !== stopAt) {
    const parent = cur.parent;
    if (isWrapperExpression(parent)) {
      cur = parent;
      continue;
    }
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.AsteriskToken
    ) {
      const other = parent.left === cur ? parent.right : parent.left;
      if (evalConstNumber(other, numbers, memberLookup) === 1000) {
        if (allowOuterArithmetic) return true;
        return !isCorruptingOuterArithmetic(parent, stopAt);
      }
      return false;
    }
    if (
      ts.isBinaryExpression(parent) &&
      ((parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
        parent.right === cur) ||
        parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        parent.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    ) {
      cur = parent;
      continue;
    }
    if (
      ts.isConditionalExpression(parent) &&
      (parent.whenTrue === cur || parent.whenFalse === cur)
    ) {
      cur = parent;
      continue;
    }
    break;
  }
  return false;
}

function isOutboxStatusLiteral(text: string): text is OutboxStatusLiteral {
  return text === 'flushing' || text === 'pending' || text === 'dead_letter';
}

function isFunctionLikeWithBody(
  node: ts.Node
): node is
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration {
  return (
    (ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node)) &&
    node.body !== undefined
  );
}

function isDirectNonTypeExecutableStatusContext(literalNode: ts.StringLiteralLike): boolean {
  if (isInsideConsoleCallArg(literalNode)) return false;

  let cur: ts.Node = literalNode;
  let parent = cur.parent;
  while (parent && isWrapperExpression(parent)) {
    cur = parent;
    parent = cur.parent;
  }
  if (!parent) return false;
  if (ts.isEnumMember(parent) && parent.initializer === cur) return true;
  if (ts.isBinaryExpression(parent)) return true;
  if (ts.isReturnStatement(parent)) return true;
  if (ts.isArrowFunction(parent) && parent.body === cur) return true;
  if (ts.isCaseClause(parent) && parent.expression === cur) return true;
  if (
    ts.isConditionalExpression(parent) &&
    (parent.whenTrue === cur || parent.whenFalse === cur)
  ) {
    return true;
  }
  if (ts.isCallExpression(parent) && parent.arguments.includes(cur as ts.Expression)) {
    return !isConsoleCall(parent);
  }
  if (ts.isArrayLiteralExpression(parent) || ts.isPropertyAssignment(parent)) {
    // Climb through nested array/object literals and Set/Map constructors to inspect the owner.
    // VariableDeclaration initializers are deferred until the variable is read in non-console code.
    let container: ts.Node = parent;
    while (container.parent) {
      const p = container.parent;
      if (
        isWrapperExpression(p) ||
        ts.isArrayLiteralExpression(p) ||
        ts.isPropertyAssignment(p) ||
        ts.isObjectLiteralExpression(p) ||
        (ts.isNewExpression(p) &&
          isSetOrMapConstructor(p) &&
          p.arguments?.[0] === container)
      ) {
        container = p;
        continue;
      }
      break;
    }
    const owner = container.parent;
    if (!owner) return false;
    if (ts.isReturnStatement(owner)) return true;
    if (ts.isArrowFunction(owner) && owner.body === container) return true;
    if (ts.isCallExpression(owner) && owner.arguments.includes(container as ts.Expression)) {
      return !isConsoleCall(owner);
    }
    if (ts.isPropertyAccessExpression(owner) && owner.expression === container) {
      return true;
    }
    if (ts.isForOfStatement(owner) && owner.expression === container) {
      return true;
    }
    return false;
  }
  return false;
}

function isExecutableTypeReference(typeRef: ts.TypeReferenceNode): boolean {
  let cur: ts.Node = typeRef;
  while (cur.parent) {
    const p = cur.parent;
    if (
      ts.isArrayTypeNode(p) ||
      ts.isOptionalTypeNode(p) ||
      ts.isUnionTypeNode(p) ||
      ts.isIntersectionTypeNode(p) ||
      ts.isTupleTypeNode(p) ||
      ts.isParenthesizedTypeNode(p) ||
      ts.isTypeReferenceNode(p) ||
      ts.isTypeOperatorNode(p)
    ) {
      cur = p;
      continue;
    }
    if (ts.isVariableDeclaration(p) && p.type === cur) return true;
    if (ts.isPropertyDeclaration(p) && p.type === cur) return true;
    if (
      ts.isParameter(p) &&
      p.type === cur &&
      p.parent &&
      isFunctionLikeWithBody(p.parent)
    ) {
      return true;
    }
    if (isFunctionLikeWithBody(p) && p.type === cur) return true;
    if (
      (ts.isAsExpression(p) || ts.isSatisfiesExpression(p) || ts.isTypeAssertionExpression(p)) &&
      p.type === cur
    ) {
      return true;
    }
    return false;
  }
  return false;
}

function collectStatusLiteralsInTypeNode(
  typeNode: ts.TypeNode,
  out: Set<OutboxStatusLiteral>
): void {
  const walk = (n: ts.Node): void => {
    if (ts.isLiteralTypeNode(n) && ts.isStringLiteralLike(n.literal)) {
      if (isOutboxStatusLiteral(n.literal.text)) {
        out.add(n.literal.text);
      }
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(typeNode);
}

function collectStatusLiteralsInExpr(
  expr: ts.Expression,
  out: Set<OutboxStatusLiteral>
): void {
  const walk = (n: ts.Node): void => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      if (isOutboxStatusLiteral(n.text)) {
        out.add(n.text);
      }
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(expr);
}

function extractDeferredStatusesFromInit(init: ts.Expression): Set<OutboxStatusLiteral> {
  const node = unwrapExpr(init);
  const statuses = new Set<OutboxStatusLiteral>();
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    if (isOutboxStatusLiteral(node.text)) {
      statuses.add(node.text);
    }
    return statuses;
  }
  if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) {
    collectStatusLiteralsInExpr(node, statuses);
    return statuses;
  }
  if (ts.isNewExpression(node) && isSetOrMapConstructor(node)) {
    const arg0 = node.arguments?.[0];
    if (arg0) {
      const unwrappedArg = unwrapExpr(arg0);
      if (ts.isArrayLiteralExpression(unwrappedArg)) {
        collectStatusLiteralsInExpr(unwrappedArg, statuses);
      }
    }
    return statuses;
  }
  return statuses;
}

function isExecutableIdentifierRef(id: ts.Identifier): boolean {
  if (isInsideConsoleCallArg(id)) return false;
  const parent = id.parent;
  if (!parent) return false;
  if (ts.isVariableDeclaration(parent) && parent.name === id) return false;
  if (
    ts.isTypeReferenceNode(parent) ||
    ts.isTypeAliasDeclaration(parent) ||
    ts.isInterfaceDeclaration(parent) ||
    ts.isTypeQueryNode(parent)
  ) {
    return false;
  }
  if (ts.isPropertyAssignment(parent) && parent.name === id) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === id) return false;
  if (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.left === id
  ) {
    return false;
  }
  return true;
}

interface ClassMemberInfo {
  instanceNumbers: Map<string, number>;
  instanceSchedules: Map<string, ScheduleUnit>;
  staticNumbers: Map<string, number>;
  staticSchedules: Map<string, ScheduleUnit>;
}

interface LocalInitRecord {
  pos: number;
  expr: ts.Expression;
  conditional: boolean;
}

export interface OutboxAstAnalysis {
  hasExecutableFunction: boolean;
  foundStatuses: OutboxStatusLiteral[];
  missingStatuses: OutboxStatusLiteral[];
  hasCappedExponentialBackoff: boolean;
}

/**
 * Analyze an outbox queue module purely with TypeScript's AST (immune to comments,
 * regex literals, JsxText, dead doc arrays, `console.*` logs, and unreferenced unions).
 */
export function analyzeOutboxQueueSource(source: string, fileName: string): OutboxAstAnalysis {
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKindForFile(fileName, ts.ScriptKind.TS)
  );

  let hasExecutableFunction = false;
  const foundStatusSet = new Set<OutboxStatusLiteral>();
  const moduleNumbers = new Map<string, number>();
  const moduleSchedules = new Map<string, ScheduleUnit>();
  const classInfoByNode = new Map<ts.ClassLikeDeclaration, ClassMemberInfo>();
  const moduleStaticInfo = new Map<string, ClassMemberInfo>();

  const typeAliasStatuses = new Map<string, Set<OutboxStatusLiteral>>();
  const moduleDeferredStatusVars = new Map<string, Set<OutboxStatusLiteral>>();

  const makeMemberLookup = (
    activeClass: ClassMemberInfo | undefined,
    staticInfo: ReadonlyMap<string, ClassMemberInfo>
  ): MemberNumberLookup => {
    return (prop: ts.PropertyAccessExpression): number | null => {
      const obj = unwrapExpr(prop.expression);
      const key = prop.name.text;
      if (obj.kind === ts.SyntaxKind.ThisKeyword && activeClass) {
        return activeClass.instanceNumbers.get(key) ?? activeClass.staticNumbers.get(key) ?? null;
      }
      if (ts.isIdentifier(obj)) {
        const cls = staticInfo.get(obj.text);
        if (cls && cls.staticNumbers.has(key)) {
          return cls.staticNumbers.get(key) ?? null;
        }
      }
      return null;
    };
  };

  const makeScheduleMemberLookup = (
    activeClass: ClassMemberInfo | undefined,
    staticInfo: ReadonlyMap<string, ClassMemberInfo>
  ): ((prop: ts.PropertyAccessExpression) => ScheduleUnit | null) => {
    return (prop: ts.PropertyAccessExpression): ScheduleUnit | null => {
      const obj = unwrapExpr(prop.expression);
      const key = prop.name.text;
      if (obj.kind === ts.SyntaxKind.ThisKeyword && activeClass) {
        return (
          activeClass.instanceSchedules.get(key) ??
          activeClass.staticSchedules.get(key) ??
          null
        );
      }
      if (ts.isIdentifier(obj)) {
        const cls = staticInfo.get(obj.text);
        if (cls && cls.staticSchedules.has(key)) {
          return cls.staticSchedules.get(key) ?? null;
        }
      }
      return null;
    };
  };

  const moduleMemberLookup = makeMemberLookup(undefined, moduleStaticInfo);

  const registerScopeDecl = (
    decl: ts.VariableDeclaration,
    nums: Map<string, number>,
    schedules: Map<string, ScheduleUnit>,
    memberLookup: MemberNumberLookup,
    staticInfo: Map<string, ClassMemberInfo>,
    inits?: Map<string, LocalInitRecord[]>
  ): void => {
    if (!ts.isIdentifier(decl.name)) {
      const names: string[] = [];
      collectBindingIdentifiers(decl.name, names);
      deleteShadowedNames(names, nums, schedules, staticInfo);
      if (inits) deleteShadowedNames(names, inits);
      return;
    }
    const name = decl.name.text;
    // Clear inherited bindings first so local shadowing always takes effect.
    nums.delete(name);
    schedules.delete(name);
    staticInfo.delete(name);
    if (!decl.initializer) {
      if (inits) inits.set(name, []);
      return;
    }
    const init = unwrapExpr(decl.initializer);
    if (ts.isClassExpression(init)) {
      const info = classInfoByNode.get(init);
      if (info) {
        staticInfo.set(name, info);
      }
    }
    if (inits) {
      inits.set(name, [{ pos: decl.pos, expr: init, conditional: false }]);
    }
    const schedKind = classifyBackoffScheduleLiteral(init);
    if (schedKind !== null) {
      schedules.set(name, schedKind);
    }
    const val = evalConstNumber(init, nums, memberLookup);
    if (val !== null) {
      nums.set(name, val);
    }
  };

  // Pass 1A: module-scope variable declarations (fixed-point numbers) & top-level classes only.
  const moduleDecls: ts.VariableDeclaration[] = [];
  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        moduleDecls.push(decl);
      }
    } else if (ts.isTypeAliasDeclaration(stmt)) {
      const collected = new Set<OutboxStatusLiteral>();
      collectStatusLiteralsInTypeNode(stmt.type, collected);
      if (collected.size > 0) {
        typeAliasStatuses.set(stmt.name.text, collected);
      }
    }
  }

  for (let pass = 0; pass < 8; pass++) {
    let added = false;
    for (const decl of moduleDecls) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      if (moduleNumbers.has(decl.name.text)) continue;
      const val = evalConstNumber(decl.initializer, moduleNumbers, moduleMemberLookup);
      if (val !== null) {
        moduleNumbers.set(decl.name.text, val);
        added = true;
      }
    }
    if (!added) break;
  }

  const registerClassLike = (
    cls: ts.ClassLikeDeclaration,
    targetStaticInfo: Map<string, ClassMemberInfo>,
    boundName?: string
  ): ClassMemberInfo => {
    const existing = classInfoByNode.get(cls);
    if (existing) {
      if (ts.isClassDeclaration(cls) && cls.name) targetStaticInfo.set(cls.name.text, existing);
      if (boundName) targetStaticInfo.set(boundName, existing);
      return existing;
    }
    const lookup = makeMemberLookup(undefined, targetStaticInfo);
    const info: ClassMemberInfo = {
      instanceNumbers: new Map(),
      instanceSchedules: new Map(),
      staticNumbers: new Map(),
      staticSchedules: new Map(),
    };
    const isStaticMember = (member: ts.PropertyDeclaration): boolean =>
      member.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword) ?? false;

    for (const member of cls.members) {
      if (!ts.isPropertyDeclaration(member) || !member.initializer) continue;
      const propName = getPropertyKeyText(member.name);
      if (!propName) continue;
      const sched = classifyBackoffScheduleLiteral(member.initializer);
      if (sched !== null) {
        if (isStaticMember(member)) info.staticSchedules.set(propName, sched);
        else info.instanceSchedules.set(propName, sched);
      }
      const val = evalConstNumber(member.initializer, moduleNumbers, lookup);
      if (val !== null) {
        if (isStaticMember(member)) info.staticNumbers.set(propName, val);
        else info.instanceNumbers.set(propName, val);
      }
    }
    classInfoByNode.set(cls, info);
    if (ts.isClassDeclaration(cls) && cls.name) targetStaticInfo.set(cls.name.text, info);
    if (boundName) targetStaticInfo.set(boundName, info);
    return info;
  };

  for (const stmt of sf.statements) {
    if (ts.isClassDeclaration(stmt)) {
      registerClassLike(stmt, moduleStaticInfo, stmt.name?.text);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!decl.initializer) continue;
        const init = unwrapExpr(decl.initializer);
        if (ts.isClassExpression(init)) {
          const boundName = ts.isIdentifier(decl.name) ? decl.name.text : undefined;
          registerClassLike(init, moduleStaticInfo, boundName);
        }
      }
    }
  }

  for (const decl of moduleDecls) {
    registerScopeDecl(
      decl,
      moduleNumbers,
      moduleSchedules,
      moduleMemberLookup,
      moduleStaticInfo
    );
    if (ts.isIdentifier(decl.name) && decl.initializer) {
      const statuses = extractDeferredStatusesFromInit(decl.initializer);
      if (statuses.size > 0) {
        moduleDeferredStatusVars.set(decl.name.text, statuses);
      }
    }
  }

  const containsExponentialBackoff = (
    expr: ts.Expression,
    stopAt: ts.Node | null,
    localInits: ReadonlyMap<string, LocalInitRecord[]>,
    schedules: ReadonlyMap<string, ScheduleUnit>,
    numbers: ReadonlyMap<string, number>,
    memberLookup: MemberNumberLookup,
    scheduleMemberLookup: (prop: ts.PropertyAccessExpression) => ScheduleUnit | null,
    inheritedScaledBy1000: boolean,
    refPos: number,
    visited: Set<string>
  ): boolean => {
    let matched = false;
    const resolveEffectiveInits = (name: string): ts.Expression[] => {
      const records = localInits.get(name);
      if (!records || records.length === 0) return [];
      const prior = records.filter((r) => r.pos <= refPos);
      if (prior.length === 0) return [];
      let lastUncondIdx = -1;
      for (let i = prior.length - 1; i >= 0; i--) {
        if (!prior[i]!.conditional) {
          lastUncondIdx = i;
          break;
        }
      }
      const slice = lastUncondIdx >= 0 ? prior.slice(lastUncondIdx) : prior;
      return slice.map((r) => r.expr);
    };

    const walk = (n: ts.Node): void => {
      if (matched) return;
      if (ts.isBinaryExpression(n)) {
        const op = n.operatorToken.kind;
        if (
          op === ts.SyntaxKind.AsteriskAsteriskToken &&
          evalConstNumber(n.left, numbers, memberLookup) === 2 &&
          hasDynamicSubExpr(n.right, numbers, memberLookup)
        ) {
          matched = true;
          return;
        }
        if (
          op === ts.SyntaxKind.LessThanLessThanToken &&
          evalConstNumber(n.left, numbers, memberLookup) === 1 &&
          hasDynamicSubExpr(n.right, numbers, memberLookup)
        ) {
          matched = true;
          return;
        }
      } else if (ts.isCallExpression(n)) {
        if (
          isMathMemberCall(n, 'pow') &&
          n.arguments.length >= 2 &&
          evalConstNumber(n.arguments[0]!, numbers, memberLookup) === 2 &&
          hasDynamicSubExpr(n.arguments[1]!, numbers, memberLookup)
        ) {
          matched = true;
          return;
        }
      } else if (ts.isElementAccessExpression(n)) {
        if (!hasDynamicSubExpr(n.argumentExpression, numbers, memberLookup)) {
          return;
        }
        const target = unwrapExpr(n.expression);
        let unit: ScheduleUnit | null = classifyBackoffScheduleLiteral(target);
        if (unit === null && ts.isIdentifier(target)) {
          if (schedules.has(target.text)) {
            unit = schedules.get(target.text) ?? null;
          } else if (!visited.has(target.text)) {
            for (const init of resolveEffectiveInits(target.text)) {
              const inferred = classifyBackoffScheduleLiteral(init);
              if (inferred !== null) {
                unit = inferred;
                break;
              }
            }
          }
        }
        if (unit === null && ts.isPropertyAccessExpression(target)) {
          unit = scheduleMemberLookup(target);
        }
        if (unit === 'ms') {
          matched = true;
          return;
        }
        if (unit === 'sec') {
          const scaled =
            inheritedScaledBy1000 ||
            hasOuterMulBy1000(n, stopAt, numbers, memberLookup);
          if (scaled) {
            matched = true;
            return;
          }
        }
      } else if (ts.isIdentifier(n)) {
        if (!visited.has(n.text)) {
          const initExprs = resolveEffectiveInits(n.text);
          if (initExprs.length > 0) {
            const scaled =
              inheritedScaledBy1000 ||
              hasOuterMulBy1000(n, stopAt, numbers, memberLookup);
            const nextVisited = new Set(visited);
            nextVisited.add(n.text);
            for (const initExpr of initExprs) {
              if (
                containsExponentialBackoff(
                  initExpr,
                  null,
                  localInits,
                  schedules,
                  numbers,
                  memberLookup,
                  scheduleMemberLookup,
                  scaled,
                  refPos,
                  nextVisited
                )
              ) {
                matched = true;
                return;
              }
            }
          }
        }
      }
      ts.forEachChild(n, walk);
    };
    walk(expr);
    return matched;
  };

  let hasCappedExponentialBackoff = false;

  const inspectFunctionBody = (
    fn:
      | ts.FunctionDeclaration
      | ts.FunctionExpression
      | ts.ArrowFunction
      | ts.MethodDeclaration
      | ts.ConstructorDeclaration,
    activeClass: ClassMemberInfo | undefined,
    enclosingStaticInfo: ReadonlyMap<string, ClassMemberInfo>
  ): void => {
    const body = fn.body!;

    const rootNumbers = new Map(moduleNumbers);
    const rootSchedules = new Map(moduleSchedules);
    const rootStaticInfo = new Map(enclosingStaticInfo);
    const rootInits = new Map<string, LocalInitRecord[]>();

    const paramNames: string[] = [];
    for (const p of fn.parameters) {
      collectBindingIdentifiers(p.name, paramNames);
    }
    deleteShadowedNames(paramNames, rootNumbers, rootSchedules, rootStaticInfo);

    const checkMathMinCall = (
      call: ts.CallExpression,
      inits: ReadonlyMap<string, LocalInitRecord[]>,
      nums: ReadonlyMap<string, number>,
      scheds: ReadonlyMap<string, ScheduleUnit>,
      memberLookup: MemberNumberLookup,
      scheduleMemberLookup: (prop: ts.PropertyAccessExpression) => ScheduleUnit | null
    ): void => {
      if (hasCappedExponentialBackoff) return;
      if (call.arguments.length !== 2) return;

      const arg0 = call.arguments[0]!;
      const arg1 = call.arguments[1]!;
      const val0 = evalConstNumber(arg0, nums, memberLookup);
      const val1 = evalConstNumber(arg1, nums, memberLookup);

      let capVal: number | null = null;
      let candidateArg: ts.Expression | null = null;
      if (val0 === 60_000 || val0 === 60) {
        capVal = val0;
        candidateArg = arg1;
      } else if (val1 === 60_000 || val1 === 60) {
        capVal = val1;
        candidateArg = arg0;
      }
      if (capVal === null || candidateArg === null) return;

      if (capVal === 60_000 && hasOuterMulBy1000(call, null, nums, memberLookup, true)) {
        return;
      }
      const outerScaled =
        capVal === 60 && hasOuterMulBy1000(call, null, nums, memberLookup, false);
      if (capVal === 60 && !outerScaled) return;

      if (
        containsExponentialBackoff(
          candidateArg,
          call,
          inits,
          scheds,
          nums,
          memberLookup,
          scheduleMemberLookup,
          capVal === 60 && outerScaled,
          call.pos,
          new Set()
        )
      ) {
        hasCappedExponentialBackoff = true;
      }
    };

    const walkScope = (
      node: ts.Node,
      nums: Map<string, number>,
      scheds: Map<string, ScheduleUnit>,
      staticInfo: Map<string, ClassMemberInfo>,
      inits: Map<string, LocalInitRecord[]>,
      inConditional: boolean
    ): void => {
      if (hasCappedExponentialBackoff) return;
      if (node !== body && isFunctionLikeWithBody(node)) {
        return; // Nested functions are analyzed separately by walkAll.
      }
      const memberLookup = makeMemberLookup(activeClass, staticInfo);
      const scheduleMemberLookup = makeScheduleMemberLookup(activeClass, staticInfo);

      if (ts.isBlock(node)) {
        const bNums = new Map(nums);
        const bScheds = new Map(scheds);
        const bStaticInfo = new Map(staticInfo);
        const bInits = new Map<string, LocalInitRecord[]>();
        for (const [k, v] of inits) bInits.set(k, [...v]);
        for (const stmt of node.statements) {
          if (ts.isClassDeclaration(stmt)) {
            registerClassLike(stmt, bStaticInfo, stmt.name?.text);
          }
        }
        for (const stmt of node.statements) {
          walkScope(stmt, bNums, bScheds, bStaticInfo, bInits, inConditional);
        }
        return;
      }
      const nextCond =
        inConditional ||
        ts.isIfStatement(node) ||
        ts.isSwitchStatement(node) ||
        ts.isForStatement(node) ||
        ts.isForOfStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isWhileStatement(node) ||
        ts.isDoStatement(node) ||
        ts.isConditionalExpression(node);

      if (ts.isVariableDeclaration(node)) {
        if (node.initializer) {
          const unwrappedInit = unwrapExpr(node.initializer);
          if (ts.isClassExpression(unwrappedInit)) {
            const boundName = ts.isIdentifier(node.name) ? node.name.text : undefined;
            registerClassLike(unwrappedInit, staticInfo, boundName);
          }
          walkScope(node.initializer, nums, scheds, staticInfo, inits, nextCond);
        }
        registerScopeDecl(node, nums, scheds, memberLookup, staticInfo, inits);
        return;
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(node.left)
      ) {
        const name = node.left.text;
        walkScope(node.right, nums, scheds, staticInfo, inits, nextCond);
        const list = inits.get(name) ?? [];
        list.push({ pos: node.pos, expr: unwrapExpr(node.right), conditional: nextCond });
        inits.set(name, list);
        if (!nextCond) {
          nums.delete(name);
          scheds.delete(name);
          const sched = classifyBackoffScheduleLiteral(node.right);
          if (sched !== null) scheds.set(name, sched);
          const val = evalConstNumber(node.right, nums, memberLookup);
          if (val !== null) nums.set(name, val);
        } else {
          // Conditional reassignment makes the static constant uncertain.
          nums.delete(name);
        }
        return;
      }
      if (ts.isCallExpression(node) && isMathMemberCall(node, 'min')) {
        checkMathMinCall(node, inits, nums, scheds, memberLookup, scheduleMemberLookup);
      }
      ts.forEachChild(node, (child) =>
        walkScope(child, nums, scheds, staticInfo, inits, nextCond)
      );
    };

    walkScope(body, rootNumbers, rootSchedules, rootStaticInfo, rootInits, false);
  };

  const walkAll = (
    node: ts.Node,
    activeClass: ClassMemberInfo | undefined,
    deferred: Map<string, Set<OutboxStatusLiteral>>,
    staticInfo: Map<string, ClassMemberInfo>
  ): void => {
    let nextStaticInfo = staticInfo;
    let nextDeferred = deferred;
    let nextClass = activeClass;

    if (ts.isClassLike(node)) {
      const existing = classInfoByNode.get(node);
      if (existing) {
        nextClass = existing;
      } else {
        nextStaticInfo = new Map(staticInfo);
        nextClass = registerClassLike(node, nextStaticInfo);
      }
      if (ts.isClassExpression(node) && node.name) {
        nextStaticInfo = new Map(nextStaticInfo);
        nextStaticInfo.set(node.name.text, nextClass);
      }
    }

    if (isFunctionLikeWithBody(node)) {
      hasExecutableFunction = true;
      const paramNames: string[] = [];
      for (const p of node.parameters) {
        collectBindingIdentifiers(p.name, paramNames);
      }
      if (paramNames.length > 0) {
        nextDeferred = new Map(deferred);
        nextStaticInfo = new Map(staticInfo);
        deleteShadowedNames(paramNames, nextDeferred, nextStaticInfo);
      }
      if (!hasCappedExponentialBackoff) {
        inspectFunctionBody(node, nextClass, nextStaticInfo);
      }
    }

    if (ts.isBlock(node)) {
      nextDeferred = new Map(nextDeferred);
      nextStaticInfo = new Map(nextStaticInfo);
      for (const stmt of node.statements) {
        if (ts.isClassDeclaration(stmt)) {
          registerClassLike(stmt, nextStaticInfo, stmt.name?.text);
          if (stmt.name) nextDeferred.delete(stmt.name.text);
        } else if (ts.isVariableStatement(stmt)) {
          for (const decl of stmt.declarationList.declarations) {
            if (!ts.isIdentifier(decl.name)) {
              const names: string[] = [];
              collectBindingIdentifiers(decl.name, names);
              deleteShadowedNames(names, nextDeferred, nextStaticInfo);
              continue;
            }
            const name = decl.name.text;
            nextDeferred.delete(name);
            nextStaticInfo.delete(name);
            if (decl.initializer) {
              const unwrappedInit = unwrapExpr(decl.initializer);
              if (ts.isClassExpression(unwrappedInit)) {
                registerClassLike(unwrappedInit, nextStaticInfo, name);
              }
              const extracted = extractDeferredStatusesFromInit(decl.initializer);
              if (extracted.size > 0) {
                nextDeferred.set(name, extracted);
              }
            }
          }
        }
      }
    }

    if (ts.isCatchClause(node) && node.variableDeclaration) {
      const names: string[] = [];
      collectBindingIdentifiers(node.variableDeclaration.name, names);
      if (names.length > 0) {
        nextDeferred = new Map(nextDeferred);
        nextStaticInfo = new Map(nextStaticInfo);
        deleteShadowedNames(names, nextDeferred, nextStaticInfo);
      }
    }

    if (
      (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
      ts.isVariableDeclarationList(node.initializer)
    ) {
      const names: string[] = [];
      for (const decl of node.initializer.declarations) {
        collectBindingIdentifiers(decl.name, names);
      }
      walkAll(node.expression, nextClass, nextDeferred, nextStaticInfo);
      if (names.length > 0) {
        nextDeferred = new Map(nextDeferred);
        nextStaticInfo = new Map(nextStaticInfo);
        deleteShadowedNames(names, nextDeferred, nextStaticInfo);
      }
      walkAll(node.initializer, nextClass, nextDeferred, nextStaticInfo);
      walkAll(node.statement, nextClass, nextDeferred, nextStaticInfo);
      return;
    }

    if (
      ts.isForStatement(node) &&
      node.initializer &&
      ts.isVariableDeclarationList(node.initializer)
    ) {
      const names: string[] = [];
      for (const decl of node.initializer.declarations) {
        collectBindingIdentifiers(decl.name, names);
      }
      const shadowDeferred = names.length > 0 ? new Map(nextDeferred) : nextDeferred;
      const shadowStaticInfo = names.length > 0 ? new Map(nextStaticInfo) : nextStaticInfo;
      if (names.length > 0) {
        deleteShadowedNames(names, shadowDeferred, shadowStaticInfo);
      }
      walkAll(node.initializer, nextClass, shadowDeferred, shadowStaticInfo);
      if (node.condition) {
        walkAll(node.condition, nextClass, shadowDeferred, shadowStaticInfo);
      }
      if (node.incrementor) {
        walkAll(node.incrementor, nextClass, shadowDeferred, shadowStaticInfo);
      }
      walkAll(node.statement, nextClass, shadowDeferred, shadowStaticInfo);
      return;
    }

    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      isOutboxStatusLiteral(node.text) &&
      isDirectNonTypeExecutableStatusContext(node)
    ) {
      foundStatusSet.add(node.text);
    }
    if (
      ts.isTypeReferenceNode(node) &&
      ts.isIdentifier(node.typeName) &&
      typeAliasStatuses.has(node.typeName.text) &&
      isExecutableTypeReference(node)
    ) {
      for (const s of typeAliasStatuses.get(node.typeName.text)!) {
        foundStatusSet.add(s);
      }
    }
    if (
      ts.isIdentifier(node) &&
      nextDeferred.has(node.text) &&
      isExecutableIdentifierRef(node)
    ) {
      for (const s of nextDeferred.get(node.text)!) {
        foundStatusSet.add(s);
      }
    }
    ts.forEachChild(node, (child) => walkAll(child, nextClass, nextDeferred, nextStaticInfo));
  };

  walkAll(sf, undefined, moduleDeferredStatusVars, moduleStaticInfo);

  const foundStatuses = OUTBOX_REQUIRED_STATUSES.filter((s) => foundStatusSet.has(s));
  const missingStatuses = OUTBOX_REQUIRED_STATUSES.filter((s) => !foundStatusSet.has(s));

  return {
    hasExecutableFunction,
    foundStatuses,
    missingStatuses,
    hasCappedExponentialBackoff,
  };
}
