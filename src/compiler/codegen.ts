import type {
  AttributeValuePart,
  BindAttribute,
  CodeBlock,
  DirectiveAttribute,
  ElementNode,
  EventAttribute,
  ForNode,
  IfNode,
  JazorDocument,
  NormalAttribute,
  SwitchNode,
  TemplateNode,
} from './ast.ts';
import { createScopeId, scopeCss } from './css.ts';
import {
  parseExpressionAst,
  rewriteExpression,
  transformCodeBlock,
  type BindingInfo,
} from './script.ts';

export interface CompileOptions {
  filename?: string;
  runtimeImport?: string;
}

export interface CompileResult {
  code: string;
  css: string;
  scopeId: string | null;
}

/**
 * Code the compiler cannot produce (unlike a parse error, this is found after parsing).
 * Carries file and line in the same format, so the tooling treats both alike.
 */
export class JazorCompileError extends Error {
  line: number;
  filename: string;

  constructor(message: string, line: number, filename: string) {
    super(`[Jazor Compile Error] ${filename}:${line} — ${message}`);
    this.name = 'JazorCompileError';
    this.line = line;
    this.filename = filename;
  }
}

/** The file line of an offset inside the combined source of the @code blocks (they are joined with a newline). */
function lineOfCodeOffset(blocks: CodeBlock[], offset: number): number {
  let remaining = offset;
  for (const block of blocks) {
    if (remaining <= block.content.length) {
      let newlines = 0;
      for (let i = 0; i < remaining; i++) if (block.content.charCodeAt(i) === 10) newlines++;
      return block.loc.line + newlines; // content starts right after the `{` on the line of `@code`
    }
    remaining -= block.content.length + 1;
  }
  return blocks.length > 0 ? blocks[blocks.length - 1].loc.line : 1;
}

export function generateCode(doc: JazorDocument, options: CompileOptions = {}): CompileResult {
  const filename = options.filename ?? 'Anonymous.jazor';
  const runtimeImport = options.runtimeImport ?? 'jazor/runtime';

  // Combine all @code blocks
  const combinedCode = doc.codeBlocks.map((b) => b.content).join('\n');
  const script = transformCodeBlock(combinedCode);

  if (script.misusedMacros.length > 0) {
    const first = script.misusedMacros[0];
    throw new JazorCompileError(
      `\`${first.name}\` is only supported as the initializer of one top-level declaration per statement, ` +
        `e.g. \`let count = $state(0)\`, \`const doubled = $derived(count * 2)\`, \`let { title } = $props()\`. ` +
        `Found: \`${first.snippet}\``,
      lineOfCodeOffset(doc.codeBlocks, first.offset),
      filename
    );
  }

  // Built-in template bindings (`children`, `slots`) unless shadowed by user declarations
  const templateBindings = new Map<string, BindingInfo>(script.bindings);
  if (!templateBindings.has('children')) {
    templateBindings.set('children', { kind: 'builtin', replacement: '__slots.default' });
  }
  if (!templateBindings.has('slots')) {
    templateBindings.set('slots', { kind: 'builtin', replacement: '__slots' });
  }

  // Scoped CSS processing
  const hasScopedStyle = doc.styles.some((s) => s.scoped);
  const scopeId = hasScopedStyle ? createScopeId(filename) : null;
  let combinedCss = '';
  for (const style of doc.styles) {
    const content = style.content.trim();
    if (!content) continue;
    combinedCss += (style.scoped && scopeId ? scopeCss(content, scopeId) : content) + '\n';
  }

  const runtimeImports = new Set<string>(['_frag']);
  if (script.usesSignal) runtimeImports.add('signal as _signal');
  if (script.usesComputed) runtimeImports.add('computed as _computed');
  if (script.usesEffect) runtimeImports.add('effect as _effect');
  if (script.usesOnMount) runtimeImports.add('onMount');
  if (script.usesOnUnmount) runtimeImports.add('onUnmount');
  if (combinedCss) runtimeImports.add('_injectStyle');

  let uid = 0;
  const nextVar = (prefix: string) => `${prefix}_${uid++}`;

  function emitChildren(
    nodes: TemplateNode[],
    parentVar: string,
    localBindings: Map<string, BindingInfo>,
    indent: string
  ): string {
    let out = '';
    for (const node of nodes) {
      out += emitNode(node, parentVar, localBindings, indent);
    }
    return out;
  }

  function emitNode(
    node: TemplateNode,
    parentVar: string,
    localBindings: Map<string, BindingInfo>,
    indent: string
  ): string {
    switch (node.type) {
      case 'Text': {
        runtimeImports.add('_text');
        runtimeImports.add('_append');
        return `${indent}_append(${parentVar}, _text(${JSON.stringify(node.value)}));\n`;
      }

      case 'Expression': {
        runtimeImports.add('_insert');
        const exprCode = rewriteExpression(node.expression, templateBindings, localBindings);
        return `${indent}_insert(${parentVar}, () => (${exprCode}));\n`;
      }

      case 'Element':
        return node.isComponent
          ? emitComponent(node, parentVar, localBindings, indent)
          : emitElement(node, parentVar, localBindings, indent);

      case 'If':
        return emitIf(node, parentVar, localBindings, indent);

      case 'For':
        return emitFor(node, parentVar, localBindings, indent);

      case 'Switch':
        return emitSwitch(node, parentVar, localBindings, indent);
    }
  }

  function emitElement(
    node: ElementNode,
    parentVar: string,
    localBindings: Map<string, BindingInfo>,
    indent: string
  ): string {
    runtimeImports.add('_el');
    runtimeImports.add('_append');
    const elVar = nextVar('_el');
    const scopeArg = scopeId ? `, ${JSON.stringify(scopeId)}` : '';
    let out = `${indent}const ${elVar} = _el(${JSON.stringify(node.tag)}${scopeArg});\n`;

    // Process attributes (handle `type` before `@bind` so `_bind` sees `<input type="checkbox">`!)
    const sortedAttrs = [...node.attributes].sort((a, b) => {
      const aIsType = a.type === 'Attribute' && a.name === 'type' ? 0 : 1;
      const bIsType = b.type === 'Attribute' && b.name === 'type' ? 0 : 1;
      return aIsType - bIsType;
    });

    for (const attr of sortedAttrs) {
      if (attr.type === 'Attribute') {
        out += emitNormalAttr(attr, elVar, localBindings, indent);
      } else if (attr.type === 'EventAttribute') {
        out += emitEventAttr(attr, elVar, localBindings, indent);
      } else if (attr.type === 'BindAttribute') {
        out += emitElementBind(attr, elVar, localBindings, indent);
      } else if (attr.type === 'DirectiveAttribute') {
        if (attr.name === 'ref') {
          const target = rewriteExpression(attr.value, templateBindings, localBindings);
          out += `${indent}${target} = ${elVar};\n`;
        }
        // @key and @slot are consumed by parent @for / Component
      }
    }

    if (node.children.length > 0) {
      out += emitChildren(node.children, elVar, localBindings, indent);
    }

    out += `${indent}_append(${parentVar}, ${elVar});\n`;
    return out;
  }

  function emitNormalAttr(
    attr: NormalAttribute,
    elVar: string,
    localBindings: Map<string, BindingInfo>,
    indent: string
  ): string {
    if (attr.parts === null) {
      runtimeImports.add('_setAttr');
      return `${indent}_setAttr(${elVar}, ${JSON.stringify(attr.name)}, true);\n`;
    }

    const isStatic = attr.parts.every((p) => p.type === 'text');
    if (isStatic) {
      runtimeImports.add('_setAttr');
      const staticVal = attr.parts.map((p) => (p.type === 'text' ? p.value : '')).join('');
      return `${indent}_setAttr(${elVar}, ${JSON.stringify(attr.name)}, ${JSON.stringify(staticVal)});\n`;
    }

    runtimeImports.add('_attr');
    const exprCode = buildAttrPartsExpression(attr.parts, localBindings);
    return `${indent}_attr(${elVar}, ${JSON.stringify(attr.name)}, () => (${exprCode}));\n`;
  }

  function buildAttrPartsExpression(
    parts: AttributeValuePart[],
    localBindings: Map<string, BindingInfo>
  ): string {
    if (parts.length === 1 && parts[0].type === 'expr') {
      return rewriteExpression(parts[0].expression, templateBindings, localBindings);
    }
    return parts
      .map((p) => {
        if (p.type === 'text') return JSON.stringify(p.value);
        const rewritten = rewriteExpression(p.expression, templateBindings, localBindings);
        return `((${rewritten}) ?? "")`;
      })
      .join(' + ');
  }

  function emitEventHandler(
    rawExpr: string,
    localBindings: Map<string, BindingInfo>,
    indent: string
  ): string {
    const rewritten = rewriteExpression(rawExpr, templateBindings, localBindings);
    try {
      const ast = parseExpressionAst(`(${rawExpr.trim()})`);
      if (ast.type === 'ArrowFunctionExpression' || ast.type === 'FunctionExpression') {
        return rewritten;
      }
      if (ast.type === 'Identifier' || ast.type === 'MemberExpression') {
        return `(e) => (${rewritten})?.(e)`;
      }
    } catch {
      // fall through
    }
    // Statements, on lines of their own: a trailing `// comment` must not swallow the closing brace.
    const body = rewritten.split('\n').map((line) => `${indent}  ${line}`).join('\n');
    return `() => {\n${body}\n${indent}}`;
  }

  function emitEventAttr(
    attr: EventAttribute,
    elVar: string,
    localBindings: Map<string, BindingInfo>,
    indent: string
  ): string {
    runtimeImports.add('_on');
    const handlerCode = emitEventHandler(attr.expression, localBindings, indent);
    const modObj: Record<string, boolean> = {};
    for (const m of attr.modifiers) {
      const low = m.toLowerCase();
      if (low === 'preventdefault' || low === 'prevent') modObj.prevent = true;
      else if (low === 'stoppropagation' || low === 'stop') modObj.stop = true;
      else if (low === 'once') modObj.once = true;
      else if (low === 'self') modObj.self = true;
    }
    const modArg = Object.keys(modObj).length > 0 ? `, ${JSON.stringify(modObj)}` : '';
    return `${indent}_on(${elVar}, ${JSON.stringify(attr.event.toLowerCase())}, ${handlerCode}${modArg});\n`;
  }

  function emitElementBind(
    attr: BindAttribute,
    elVar: string,
    localBindings: Map<string, BindingInfo>,
    indent: string
  ): string {
    runtimeImports.add('_bind');
    const targetExpr = rewriteExpression(attr.expression, templateBindings, localBindings);
    const eventArg = attr.eventOverride ? `, ${JSON.stringify(attr.eventOverride)}` : '';
    return `${indent}_bind(${elVar}, () => (${targetExpr}), (_v) => { ${targetExpr} = _v; }${eventArg});\n`;
  }

  function emitComponent(
    node: ElementNode,
    parentVar: string,
    localBindings: Map<string, BindingInfo>,
    indent: string
  ): string {
    runtimeImports.add('_comp');
    runtimeImports.add('_append');

    const propEntries: string[] = [];

    for (const attr of node.attributes) {
      if (attr.type === 'Attribute') {
        if (attr.parts === null) {
          propEntries.push(`${JSON.stringify(attr.name)}: true`);
        } else if (attr.parts.every((p) => p.type === 'text')) {
          const val = attr.parts.map((p) => (p.type === 'text' ? p.value : '')).join('');
          propEntries.push(`${JSON.stringify(attr.name)}: ${JSON.stringify(val)}`);
        } else {
          // Reactive getter prop — child tracks parent signals directly!
          const exprCode = buildAttrPartsExpression(attr.parts, localBindings);
          propEntries.push(`get ${JSON.stringify(attr.name)}() { return (${exprCode}); }`);
        }
      } else if (attr.type === 'EventAttribute') {
        // Map `@onclick` -> `onclick` AND `onClick`? Preserve exact `on${event}` or camelCase `on${Cap}`
        const propName = `on${attr.event[0].toUpperCase()}${attr.event.slice(1)}`;
        const handlerCode = emitEventHandler(attr.expression, localBindings, indent);
        propEntries.push(`${JSON.stringify(propName)}: ${handlerCode}`);
      } else if (attr.type === 'BindAttribute') {
        const propName = attr.property ?? 'value';
        const changedName = `${propName}Changed`;
        const targetExpr = rewriteExpression(attr.expression, templateBindings, localBindings);
        propEntries.push(`get ${JSON.stringify(propName)}() { return (${targetExpr}); }`);
        propEntries.push(`${JSON.stringify(changedName)}: (_v) => { ${targetExpr} = _v; }`);
      }
    }

    // Partition children into named slots (`@slot="header"`) vs default slot
    const namedSlots = new Map<string, TemplateNode[]>();
    const defaultChildren: TemplateNode[] = [];

    for (const child of node.children) {
      if (child.type === 'Element') {
        const slotIdx = child.attributes.findIndex(
          (a) => a.type === 'DirectiveAttribute' && a.name === 'slot'
        );
        if (slotIdx !== -1) {
          const slotName = (child.attributes[slotIdx] as DirectiveAttribute).value;
          const cleanedChild: ElementNode = {
            ...child,
            attributes: child.attributes.filter((_, i) => i !== slotIdx),
          };
          const bucket = namedSlots.get(slotName) ?? [];
          bucket.push(cleanedChild);
          namedSlots.set(slotName, bucket);
          continue;
        }
      }
      defaultChildren.push(child);
    }

    const slotEntries: string[] = [];
    const emitSlotFn = (slotNodes: TemplateNode[]): string => {
      const fVar = nextVar('_f');
      const body = emitChildren(slotNodes, fVar, localBindings, indent + '    ');
      return `() => {\n${indent}    const ${fVar} = _frag();\n${body}${indent}    return ${fVar};\n${indent}  }`;
    };

    if (defaultChildren.length > 0) {
      slotEntries.push(`default: ${emitSlotFn(defaultChildren)}`);
    }
    for (const [slotName, slotNodes] of namedSlots) {
      slotEntries.push(`${JSON.stringify(slotName)}: ${emitSlotFn(slotNodes)}`);
    }

    const propsCode = `{ ${propEntries.join(', ')} }`;
    const slotsCode = slotEntries.length > 0 ? `{ ${slotEntries.join(', ')} }` : '{}';
    return `${indent}_append(${parentVar}, _comp(${node.tag}, ${propsCode}, ${slotsCode}));\n`;
  }

  function emitIf(
    node: IfNode,
    parentVar: string,
    localBindings: Map<string, BindingInfo>,
    indent: string
  ): string {
    runtimeImports.add('_if');
    const branchesCode = node.branches
      .map((branch) => {
        const condCode =
          branch.condition === null
            ? '() => true'
            : `() => (${rewriteExpression(branch.condition, templateBindings, localBindings)})`;
        const fVar = nextVar('_f');
        const body = emitChildren(branch.children, fVar, localBindings, indent + '      ');
        return `${indent}  {\n${indent}    cond: ${condCode},\n${indent}    render: () => {\n${indent}      const ${fVar} = _frag();\n${body}${indent}      return ${fVar};\n${indent}    }\n${indent}  }`;
      })
      .join(',\n');

    return `${indent}_if(${parentVar}, [\n${branchesCode}\n${indent}]);\n`;
  }

  function emitSwitch(
    node: SwitchNode,
    parentVar: string,
    localBindings: Map<string, BindingInfo>,
    indent: string
  ): string {
    runtimeImports.add('_switch');
    const discCode = rewriteExpression(node.discriminant, templateBindings, localBindings);
    const casesCode = node.cases
      .map((c) => {
        const fVar = nextVar('_f');
        const body = emitChildren(c.children, fVar, localBindings, indent + '      ');
        if (c.isDefault) {
          return `${indent}  {\n${indent}    isDefault: true,\n${indent}    render: () => {\n${indent}      const ${fVar} = _frag();\n${body}${indent}      return ${fVar};\n${indent}    }\n${indent}  }`;
        }
        const tests = c.tests
          .map((t) => `() => (${rewriteExpression(t, templateBindings, localBindings)})`)
          .join(', ');
        return `${indent}  {\n${indent}    tests: [${tests}],\n${indent}    render: () => {\n${indent}      const ${fVar} = _frag();\n${body}${indent}      return ${fVar};\n${indent}    }\n${indent}  }`;
      })
      .join(',\n');

    return `${indent}_switch(${parentVar}, () => (${discCode}), [\n${casesCode}\n${indent}]);\n`;
  }

  function emitFor(
    node: ForNode,
    parentVar: string,
    localBindings: Map<string, BindingInfo>,
    indent: string
  ): string {
    runtimeImports.add('_for');
    const listCode = rewriteExpression(node.iterable, templateBindings, localBindings);
    const itemGetterVar = nextVar('_item');
    const indexGetterVar = nextVar('_idx');

    const keyBindings = new Map<string, BindingInfo>(localBindings);
    keyBindings.set(node.itemBinding, { kind: 'builtin', replacement: '_kItem' });
    if (node.indexBinding) {
      keyBindings.set(node.indexBinding, { kind: 'builtin', replacement: '_kIdx' });
    }
    const keyFnCode = node.keyExpression
      ? `(_kItem, _kIdx) => (${rewriteExpression(node.keyExpression, templateBindings, keyBindings)})`
      : 'null';

    const innerBindings = new Map<string, BindingInfo>(localBindings);
    innerBindings.set(node.itemBinding, { kind: 'loopVar', getterName: itemGetterVar });
    if (node.indexBinding) {
      innerBindings.set(node.indexBinding, { kind: 'loopVar', getterName: indexGetterVar });
    }

    const fVar = nextVar('_f');
    const body = emitChildren(node.children, fVar, innerBindings, indent + '  ');
    return (
      `${indent}_for(${parentVar}, () => (${listCode}), ${keyFnCode}, (${itemGetterVar}, ${indexGetterVar}) => {\n` +
      `${indent}  const ${fVar} = _frag();\n` +
      `${body}` +
      `${indent}  return ${fVar};\n` +
      `${indent}});\n`
    );
  }

  // Emit root template body
  const templateCode = emitChildren(doc.template, '_root', new Map(), '  ');

  // Assemble final ES module
  const lines: string[] = [];
  lines.push(`import { ${Array.from(runtimeImports).join(', ')} } from ${JSON.stringify(runtimeImport)};`);
  for (const imp of doc.imports) {
    lines.push(imp.raw);
  }
  for (const imp of script.hoistedImports) {
    lines.push(imp);
  }
  lines.push('');

  if (combinedCss) {
    const styleId = scopeId ?? createScopeId(filename);
    lines.push(`_injectStyle(${JSON.stringify(styleId)}, ${JSON.stringify(combinedCss)});`);
    lines.push('');
  }

  const componentName = sanitizeComponentName(filename);
  lines.push(`export default function ${componentName}(__props = {}, __slots = {}) {`);
  if (script.bodyCode) {
    lines.push(indentBlock(dedent(script.bodyCode), '  '));
    lines.push('');
  }
  lines.push('  const _root = _frag();');
  if (templateCode) {
    lines.push(templateCode.trimEnd());
  }
  lines.push('  return _root;');
  lines.push('}');

  return {
    code: lines.join('\n') + '\n',
    css: combinedCss,
    scopeId,
  };
}

function dedent(text: string): string {
  const rawLines = text.split('\n');
  let minIndent = Infinity;
  for (let i = 1; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (!line.trim()) continue;
    const match = line.match(/^[ \t]*/);
    if (match) minIndent = Math.min(minIndent, match[0].length);
  }
  if (!Number.isFinite(minIndent) || minIndent === 0) return text;
  return rawLines
    .map((line, idx) => (idx === 0 ? line : line.slice(Math.min(minIndent, line.search(/\S|$/)))))
    .join('\n');
}

function indentBlock(text: string, prefix: string): string {
  return text
    .split('\n')
    .map((l) => (l.trim() ? prefix + l : ''))
    .join('\n');
}

function sanitizeComponentName(filename: string): string {
  const base = filename.split(/[\\/]/).pop()?.replace(/\.jazor$/i, '') ?? 'JazorComponent';
  const cleaned = base.replace(/[^A-Za-z0-9_$]/g, '_');
  return /^[A-Za-z_$]/.test(cleaned) ? cleaned : `Comp_${cleaned}`;
}
