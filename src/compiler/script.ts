import * as acorn from 'acorn';
import MagicString from 'magic-string';

export type BindingInfo =
  | { kind: 'state'; internalName: string }
  | { kind: 'derived'; internalName: string }
  | { kind: 'prop'; propKey: string; defaultCode: string | null }
  | { kind: 'loopVar'; getterName: string }
  | { kind: 'builtin'; replacement: string };

/** A `$state` / `$derived` / `$props` call the compiler does not transform. */
export interface MisusedMacro {
  name: string;
  /** Position inside the combined source of the @code blocks. */
  offset: number;
  /** The top-level statement it appears in. */
  snippet: string;
}

export interface TransformedScript {
  hoistedImports: string[];
  bodyCode: string;
  bindings: Map<string, BindingInfo>;
  misusedMacros: MisusedMacro[];
  usesSignal: boolean;
  usesComputed: boolean;
  usesEffect: boolean;
  usesOnMount: boolean;
  usesOnUnmount: boolean;
}

type AstNode = acorn.AnyNode & Record<string, any>;

function parseModule(code: string): AstNode {
  return acorn.parse(code, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    allowReturnOutsideFunction: true,
  }) as AstNode;
}

export function parseExpressionAst(expr: string): AstNode {
  return acorn.parseExpressionAt(expr, 0, {
    ecmaVersion: 'latest',
  }) as AstNode;
}

function collectPatternIdentifiers(pattern: AstNode | null | undefined, out: Set<string>): void {
  if (!pattern) return;
  switch (pattern.type) {
    case 'Identifier':
      out.add(pattern.name);
      break;
    case 'AssignmentPattern':
      collectPatternIdentifiers(pattern.left, out);
      break;
    case 'RestElement':
      collectPatternIdentifiers(pattern.argument, out);
      break;
    case 'ArrayPattern':
      for (const el of pattern.elements) {
        if (el) collectPatternIdentifiers(el, out);
      }
      break;
    case 'ObjectPattern':
      for (const prop of pattern.properties) {
        if (prop.type === 'RestElement') {
          collectPatternIdentifiers(prop.argument, out);
        } else {
          collectPatternIdentifiers(prop.value, out);
        }
      }
      break;
  }
}

function getReplacement(binding: BindingInfo): string {
  switch (binding.kind) {
    case 'state':
      return `${binding.internalName}.value`;
    case 'derived':
      return `${binding.internalName}.value`;
    case 'prop':
      if (binding.defaultCode !== null) {
        return `(__props.${binding.propKey} !== undefined ? __props.${binding.propKey} : (${binding.defaultCode}))`;
      }
      return `__props.${binding.propKey}`;
    case 'loopVar':
      return `${binding.getterName}()`;
    case 'builtin':
      return binding.replacement;
  }
}

/**
 * `$state`, `$derived`, `$derived.by` and `$props` are compile-time macros: the generated module never defines them,
 * so a call that is not transformed would reach the browser as an undefined global.
 */
function macroCallName(callee: AstNode): string | null {
  if (callee.type === 'Identifier' && ['$state', '$derived', '$props'].includes(callee.name)) {
    return callee.name;
  }
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    callee.object.name === '$derived' &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'by'
  ) {
    return '$derived.by';
  }
  return null;
}

/** Every macro call below `node`, in source order. */
function macroCallsIn(node: AstNode | null | undefined, out: AstNode[] = []): AstNode[] {
  if (!node || typeof node !== 'object') return out;
  if (node.type === 'CallExpression' && macroCallName(node.callee)) out.push(node);
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc') continue;
    const val = node[key];
    if (Array.isArray(val)) {
      for (const item of val) {
        if (item && typeof item === 'object' && typeof item.type === 'string') macroCallsIn(item, out);
      }
    } else if (val && typeof val === 'object' && typeof val.type === 'string') {
      macroCallsIn(val, out);
    }
  }
  return out;
}

interface RewriteHooks {
  onEffectCall?: () => void;
  onMountRef?: () => void;
  onUnmountRef?: () => void;
}

/**
 * Scope-aware AST identifier rewriter for both `@code` bodies and template expressions.
 * Properly skips shadowed variables, non-computed member keys, object keys, and handles
 * object shorthand properties (`{ count }` -> `{ count: __s_count.value }`).
 */
function walkAndRewrite(
  node: AstNode | null | undefined,
  ms: MagicString,
  bindings: Map<string, BindingInfo>,
  scopes: Set<string>[],
  hooks?: RewriteHooks,
  offset = 0
): void {
  if (!node || typeof node !== 'object') return;

  const isShadowed = (name: string): boolean => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      if (scopes[i].has(name)) return true;
    }
    return false;
  };

  const rewriteIdent = (ident: AstNode, shorthandProp = false): void => {
    const name: string = ident.name;
    if (isShadowed(name)) return;

    if (name === '$effect') {
      hooks?.onEffectCall?.();
      ms.overwrite(ident.start - offset, ident.end - offset, '_effect');
      return;
    }
    if (name === 'onMount') {
      hooks?.onMountRef?.();
    }
    if (name === 'onUnmount') {
      hooks?.onUnmountRef?.();
    }

    const info = bindings.get(name);
    if (!info) return;
    const replacement = getReplacement(info);
    if (shorthandProp) {
      ms.overwrite(ident.start - offset, ident.end - offset, `${name}: ${replacement}`);
    } else {
      ms.overwrite(ident.start - offset, ident.end - offset, replacement);
    }
  };

  switch (node.type) {
    case 'Identifier':
      rewriteIdent(node);
      return;

    case 'Program':
    case 'BlockStatement': {
      const blockScope = new Set<string>();
      for (const stmt of node.body) {
        if (stmt.type === 'VariableDeclaration') {
          for (const decl of stmt.declarations) {
            // Only shadow inner block declarations (Program level is handled by bindings map)
            if (node.type === 'BlockStatement') {
              collectPatternIdentifiers(decl.id, blockScope);
            }
          }
        } else if (stmt.type === 'FunctionDeclaration' && stmt.id && node.type === 'BlockStatement') {
          blockScope.add(stmt.id.name);
        } else if (stmt.type === 'ClassDeclaration' && stmt.id && node.type === 'BlockStatement') {
          blockScope.add(stmt.id.name);
        }
      }
      if (blockScope.size > 0) scopes.push(blockScope);
      for (const stmt of node.body) {
        walkAndRewrite(stmt, ms, bindings, scopes, hooks, offset);
      }
      if (blockScope.size > 0) scopes.pop();
      return;
    }

    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression': {
      const fnScope = new Set<string>();
      if (node.id && node.type === 'FunctionExpression') {
        fnScope.add(node.id.name);
      }
      for (const param of node.params) {
        // Default values in params can reference outer bindings, so walk default expressions before shadowing!
        if (param.type === 'AssignmentPattern') {
          walkAndRewrite(param.right, ms, bindings, scopes, hooks, offset);
        }
        collectPatternIdentifiers(param, fnScope);
      }
      scopes.push(fnScope);
      walkAndRewrite(node.body, ms, bindings, scopes, hooks, offset);
      scopes.pop();
      return;
    }

    case 'CatchClause': {
      const catchScope = new Set<string>();
      if (node.param) collectPatternIdentifiers(node.param, catchScope);
      scopes.push(catchScope);
      walkAndRewrite(node.body, ms, bindings, scopes, hooks, offset);
      scopes.pop();
      return;
    }

    case 'ForStatement': {
      const forScope = new Set<string>();
      if (node.init?.type === 'VariableDeclaration') {
        for (const decl of node.init.declarations) {
          walkAndRewrite(decl.init, ms, bindings, scopes, hooks, offset);
          collectPatternIdentifiers(decl.id, forScope);
        }
      } else {
        walkAndRewrite(node.init, ms, bindings, scopes, hooks, offset);
      }
      scopes.push(forScope);
      walkAndRewrite(node.test, ms, bindings, scopes, hooks, offset);
      walkAndRewrite(node.update, ms, bindings, scopes, hooks, offset);
      walkAndRewrite(node.body, ms, bindings, scopes, hooks, offset);
      scopes.pop();
      return;
    }

    case 'ForInStatement':
    case 'ForOfStatement': {
      walkAndRewrite(node.right, ms, bindings, scopes, hooks, offset);
      const forScope = new Set<string>();
      if (node.left?.type === 'VariableDeclaration') {
        for (const decl of node.left.declarations) {
          collectPatternIdentifiers(decl.id, forScope);
        }
      } else {
        walkAndRewrite(node.left, ms, bindings, scopes, hooks, offset);
      }
      scopes.push(forScope);
      walkAndRewrite(node.body, ms, bindings, scopes, hooks, offset);
      scopes.pop();
      return;
    }

    case 'VariableDeclaration': {
      for (const decl of node.declarations) {
        // Walk only initializer (never rewrite declared variable name itself)
        walkAndRewrite(decl.init, ms, bindings, scopes, hooks, offset);
      }
      return;
    }

    case 'MemberExpression': {
      walkAndRewrite(node.object, ms, bindings, scopes, hooks, offset);
      if (node.computed) {
        walkAndRewrite(node.property, ms, bindings, scopes, hooks, offset);
      }
      return;
    }

    case 'Property': {
      if (node.computed) {
        walkAndRewrite(node.key, ms, bindings, scopes, hooks, offset);
      }
      if (node.shorthand && node.value.type === 'Identifier') {
        rewriteIdent(node.value, true);
      } else {
        walkAndRewrite(node.value, ms, bindings, scopes, hooks, offset);
      }
      return;
    }

    case 'MethodDefinition':
    case 'PropertyDefinition': {
      if (node.computed) {
        walkAndRewrite(node.key, ms, bindings, scopes, hooks, offset);
      }
      walkAndRewrite(node.value, ms, bindings, scopes, hooks, offset);
      return;
    }

    case 'LabeledStatement':
      walkAndRewrite(node.body, ms, bindings, scopes, hooks, offset);
      return;

    case 'BreakStatement':
    case 'ContinueStatement':
    case 'ImportDeclaration':
    case 'Literal':
    case 'ThisExpression':
    case 'Super':
    case 'MetaProperty':
      return;

    default: {
      for (const key of Object.keys(node)) {
        if (key === 'type' || key === 'start' || key === 'end' || key === 'loc') continue;
        const val = node[key];
        if (Array.isArray(val)) {
          for (const item of val) {
            if (item && typeof item === 'object' && typeof item.type === 'string') {
              walkAndRewrite(item, ms, bindings, scopes, hooks, offset);
            }
          }
        } else if (val && typeof val === 'object' && typeof val.type === 'string') {
          walkAndRewrite(val, ms, bindings, scopes, hooks, offset);
        }
      }
    }
  }
}

/**
 * Statements rather than one expression, e.g. an event handler body like `count++; save()`.
 * Parsed as a block so that declarations inside shadow component state the same way they do in `@code`.
 */
function rewriteStatements(code: string, bindings: Map<string, BindingInfo>): string {
  let ast: AstNode;
  try {
    ast = parseModule(`{\n${code}\n}`);
  } catch {
    return code;
  }
  const ms = new MagicString(code);
  walkAndRewrite(ast.body[0], ms, bindings, [], undefined, 2); // 2 = the `{` and the newline in front of the block
  return ms.toString();
}

export function rewriteExpression(
  expr: string,
  bindings: Map<string, BindingInfo>,
  extraBindings?: Map<string, BindingInfo>
): string {
  const trimmed = expr.trim();
  if (!trimmed) return 'undefined';

  const merged = extraBindings && extraBindings.size > 0
    ? new Map<string, BindingInfo>([...bindings, ...extraBindings])
    : bindings;

  // Wrap in parens so object literals `{ a: 1 }` parse as expressions
  const wrapped = `(${trimmed})`;
  let ast: AstNode;
  try {
    ast = parseExpressionAst(wrapped);
  } catch {
    // Not one expression: statements, which event handlers accept. Left as written, their references to
    // `$state` would reach the browser as undefined identifiers.
    return rewriteStatements(trimmed, merged);
  }

  const ms = new MagicString(trimmed);
  walkAndRewrite(ast, ms, merged, [], undefined, 1);
  return ms.toString();
}

export function transformCodeBlock(rawCode: string): TransformedScript {
  const bindings = new Map<string, BindingInfo>();
  const hoistedImports: string[] = [];
  let usesSignal = false;
  let usesComputed = false;
  let usesEffect = false;
  let usesOnMount = false;
  let usesOnUnmount = false;

  if (!rawCode.trim()) {
    return {
      hoistedImports,
      bodyCode: '',
      bindings,
      misusedMacros: [],
      usesSignal,
      usesComputed,
      usesEffect,
      usesOnMount,
      usesOnUnmount,
    };
  }

  const ast = parseModule(rawCode);
  const ms = new MagicString(rawCode);
  const declaredImports = new Set<string>();
  const misusedMacros: MisusedMacro[] = [];

  // Pass 1: Discover top-level imports & reactive macro declarations ($state / $derived / $props)
  const macroStatements = new Set<AstNode>();
  const deferredDerivedRewrites: Array<{
    stmt: AstNode;
    internalName: string;
    argNode: AstNode;
    isBy: boolean;
  }> = [];
  const deferredStateRewrites: Array<{
    stmt: AstNode;
    internalName: string;
    argNode: AstNode | null;
  }> = [];

  // A macro anywhere else (`let a = $state(1), b = $state(2)`, inside a function, as an argument) is not
  // transformed: report it at compile time instead of leaving an undefined global for the browser.
  const reportMisusedMacros = (stmt: AstNode) => {
    for (const call of macroCallsIn(stmt)) {
      misusedMacros.push({
        name: macroCallName(call.callee)!,
        offset: call.start,
        snippet: rawCode.slice(stmt.start, stmt.end).trim(),
      });
    }
  };

  for (const stmt of ast.body as AstNode[]) {
    if (stmt.type === 'ImportDeclaration') {
      hoistedImports.push(rawCode.slice(stmt.start, stmt.end));
      for (const spec of stmt.specifiers ?? []) {
        if (spec.local?.name) declaredImports.add(spec.local.name);
      }
      ms.remove(stmt.start, stmt.end);
      macroStatements.add(stmt);
      continue;
    }

    if (stmt.type !== 'VariableDeclaration') {
      reportMisusedMacros(stmt);
      continue;
    }

    // Handle single-declarator macro declarations (`let x = $state(...)`, `const y = $derived(...)`, `let { a } = $props()`)
    if (stmt.declarations.length === 1) {
      const decl = stmt.declarations[0];
      const init = decl.init;
      if (init?.type === 'CallExpression') {
        // $state(init)
        if (init.callee.type === 'Identifier' && init.callee.name === '$state' && decl.id.type === 'Identifier') {
          const name: string = decl.id.name;
          const internalName = `__s_${name}`;
          bindings.set(name, { kind: 'state', internalName });
          usesSignal = true;
          macroStatements.add(stmt);
          deferredStateRewrites.push({
            stmt,
            internalName,
            argNode: init.arguments[0] ?? null,
          });
          continue;
        }

        // $derived(expr) or $derived.by(fn)
        const isDerivedDirect =
          init.callee.type === 'Identifier' && init.callee.name === '$derived';
        const isDerivedBy =
          init.callee.type === 'MemberExpression' &&
          !init.callee.computed &&
          init.callee.object.type === 'Identifier' &&
          init.callee.object.name === '$derived' &&
          init.callee.property.type === 'Identifier' &&
          init.callee.property.name === 'by';

        if ((isDerivedDirect || isDerivedBy) && decl.id.type === 'Identifier') {
          const name: string = decl.id.name;
          const internalName = `__d_${name}`;
          bindings.set(name, { kind: 'derived', internalName });
          usesComputed = true;
          macroStatements.add(stmt);
          deferredDerivedRewrites.push({
            stmt,
            internalName,
            argNode: init.arguments[0],
            isBy: isDerivedBy,
          });
          continue;
        }

        // $props(): the whole object, or an object pattern; other patterns are reported as misused
        if (
          init.callee.type === 'Identifier' &&
          init.callee.name === '$props' &&
          (decl.id.type === 'Identifier' || decl.id.type === 'ObjectPattern')
        ) {
          macroStatements.add(stmt);
          if (decl.id.type === 'Identifier') {
            ms.overwrite(stmt.start, stmt.end, `const ${decl.id.name} = __props;`);
          } else if (decl.id.type === 'ObjectPattern') {
            const consumedKeys: string[] = [];
            let restName: string | null = null;

            for (const prop of decl.id.properties) {
              if (prop.type === 'RestElement' && prop.argument.type === 'Identifier') {
                restName = prop.argument.name;
                continue;
              }
              if (prop.type !== 'Property') continue;
              const propKey: string =
                prop.key.type === 'Identifier'
                  ? prop.key.name
                  : prop.key.type === 'Literal'
                  ? String(prop.key.value)
                  : '';
              consumedKeys.push(propKey);

              if (prop.value.type === 'Identifier') {
                bindings.set(prop.value.name, {
                  kind: 'prop',
                  propKey,
                  defaultCode: null,
                });
              } else if (
                prop.value.type === 'AssignmentPattern' &&
                prop.value.left.type === 'Identifier'
              ) {
                const defaultRaw = rawCode.slice(prop.value.right.start, prop.value.right.end);
                bindings.set(prop.value.left.name, {
                  kind: 'prop',
                  propKey,
                  defaultCode: defaultRaw,
                });
              }
            }

            if (restName) {
              const excluded = JSON.stringify(consumedKeys);
              ms.overwrite(
                stmt.start,
                stmt.end,
                `const ${restName} = Object.fromEntries(Object.entries(__props).filter(([k]) => !${excluded}.includes(k)));`
              );
            } else {
              ms.remove(stmt.start, stmt.end);
            }
          }
          continue;
        }
      }
    }
    reportMisusedMacros(stmt);
  }

  const hooks: RewriteHooks = {
    onEffectCall: () => {
      usesEffect = true;
    },
    onMountRef: () => {
      if (!declaredImports.has('onMount')) usesOnMount = true;
    },
    onUnmountRef: () => {
      if (!declaredImports.has('onUnmount')) usesOnUnmount = true;
    },
  };

  // Pass 2: Rewrite $state initializers and $derived expressions using the discovered bindings
  for (const item of deferredStateRewrites) {
    const initCode = item.argNode
      ? rewriteExpression(rawCode.slice(item.argNode.start, item.argNode.end), bindings)
      : 'undefined';
    ms.overwrite(item.stmt.start, item.stmt.end, `const ${item.internalName} = _signal(${initCode});`);
  }

  for (const item of deferredDerivedRewrites) {
    const argRaw = item.argNode ? rawCode.slice(item.argNode.start, item.argNode.end) : 'undefined';
    const rewrittenArg = rewriteExpression(argRaw, bindings);
    if (item.isBy) {
      ms.overwrite(
        item.stmt.start,
        item.stmt.end,
        `const ${item.internalName} = _computed(${rewrittenArg});`
      );
    } else {
      ms.overwrite(
        item.stmt.start,
        item.stmt.end,
        `const ${item.internalName} = _computed(() => (${rewrittenArg}));`
      );
    }
  }

  // Pass 3: Rewrite all non-macro statements in @code
  for (const stmt of ast.body as AstNode[]) {
    if (macroStatements.has(stmt)) continue;
    walkAndRewrite(stmt, ms, bindings, [], hooks, 0);
  }

  return {
    hoistedImports,
    bodyCode: ms.toString().trim(),
    bindings,
    misusedMacros,
    usesSignal,
    usesComputed,
    usesEffect,
    usesOnMount,
    usesOnUnmount,
  };
}
