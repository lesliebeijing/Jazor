import type {
  AttributeValuePart,
  BindAttribute,
  CodeBlock,
  DirectiveAttribute,
  ElementAttribute,
  ElementNode,
  EventAttribute,
  ExpressionNode,
  ForNode,
  IfBranchNode,
  IfNode,
  ImportDirective,
  JazorDocument,
  NormalAttribute,
  SourceLocation,
  StyleBlock,
  SwitchCaseNode,
  SwitchNode,
  TemplateNode,
  TextNode,
} from './ast.ts';

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const PRESERVE_WHITESPACE_TAGS = new Set(['pre', 'code', 'textarea']);

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'new',
  'else',
  'yield',
  'await',
]);

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      return String.fromCodePoint(parseInt(body.slice(2), 16));
    }
    if (body.startsWith('#')) {
      return String.fromCodePoint(parseInt(body.slice(1), 10));
    }
    return HTML_ENTITIES[body] ?? full;
  });
}

export class JazorParseError extends Error {
  line: number;
  column: number;
  filename: string;

  constructor(message: string, line: number, column: number, filename: string) {
    super(`[Jazor Parse Error] ${filename}:${line}:${column} — ${message}`);
    this.name = 'JazorParseError';
    this.line = line;
    this.column = column;
    this.filename = filename;
  }
}

export function parseJazor(source: string, filename = 'anonymous.jazor'): JazorDocument {
  const parser = new Parser(source, filename);
  return parser.parseDocument();
}

class Parser {
  private src: string;
  private len: number;
  private pos = 0;
  private filename: string;
  private lineStarts: number[] = [0];

  constructor(source: string, filename: string) {
    this.src = source;
    this.len = source.length;
    this.filename = filename;
    for (let i = 0; i < source.length; i++) {
      if (source[i] === '\n') this.lineStarts.push(i + 1);
    }
  }

  private getLineCol(offset: number): { line: number; column: number } {
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.lineStarts[mid] <= offset) lo = mid + 1;
      else hi = mid - 1;
    }
    const lineIdx = Math.max(0, hi);
    return {
      line: lineIdx + 1,
      column: offset - this.lineStarts[lineIdx] + 1,
    };
  }

  private loc(start: number, end = this.pos): SourceLocation {
    const { line, column } = this.getLineCol(start);
    return { start, end, line, column };
  }

  private error(message: string, offset = this.pos): never {
    const { line, column } = this.getLineCol(offset);
    throw new JazorParseError(message, line, column, this.filename);
  }

  private peek(offset = 0): string {
    return this.src[this.pos + offset] ?? '';
  }

  private startsWith(str: string): boolean {
    return this.src.startsWith(str, this.pos);
  }

  private skipWs(): void {
    while (this.pos < this.len && /\s/.test(this.src[this.pos])) {
      this.pos++;
    }
  }

  private isIdentStart(ch: string): boolean {
    return /[A-Za-z_$]/.test(ch);
  }

  private isIdentPart(ch: string): boolean {
    return /[A-Za-z0-9_$]/.test(ch);
  }

  private matchKeywordAt(keyword: string, offset = this.pos): boolean {
    if (!this.src.startsWith(keyword, offset)) return false;
    const after = this.src[offset + keyword.length] ?? '';
    return !this.isIdentPart(after);
  }

  // --- JS-Lexical-Aware Scanners ---

  /**
   * Scans from an opening delimiter (`(` or `{` or `[`) to its matching closer,
   * properly ignoring JS strings, template literals (`${...}`), comments, and regex literals.
   * Returns the inner text (excluding outer delimiters).
   */
  private readBalancedJs(open: '(' | '{' | '[', close: ')' | '}' | ']'): string {
    const startPos = this.pos;
    if (this.peek() !== open) {
      this.error(`Expected '${open}'`);
    }
    this.pos++; // consume open
    const contentStart = this.pos;
    let depth = 1;
    let lastNonWsToken: string = open;

    while (this.pos < this.len && depth > 0) {
      const ch = this.src[this.pos];

      // Line comment
      if (ch === '/' && this.src[this.pos + 1] === '/') {
        this.pos += 2;
        while (this.pos < this.len && this.src[this.pos] !== '\n') this.pos++;
        continue;
      }

      // Block comment
      if (ch === '/' && this.src[this.pos + 1] === '*') {
        this.pos += 2;
        while (this.pos < this.len && !(this.src[this.pos] === '*' && this.src[this.pos + 1] === '/')) {
          this.pos++;
        }
        if (this.pos >= this.len) this.error('Unterminated block comment');
        this.pos += 2;
        continue;
      }

      // Single or double quoted string
      if (ch === "'" || ch === '"') {
        this.skipJsString(ch);
        lastNonWsToken = 'STRING';
        continue;
      }

      // Template literal (may contain nested ${...})
      if (ch === '`') {
        this.skipJsTemplateLiteral();
        lastNonWsToken = 'STRING';
        continue;
      }

      // Regex literal heuristic
      if (ch === '/' && this.canStartRegex(lastNonWsToken)) {
        this.skipJsRegex();
        lastNonWsToken = 'REGEX';
        continue;
      }

      if (ch === open) {
        depth++;
        lastNonWsToken = ch;
        this.pos++;
        continue;
      }

      if (ch === close) {
        depth--;
        if (depth === 0) {
          const inner = this.src.slice(contentStart, this.pos);
          this.pos++; // consume close
          return inner;
        }
        lastNonWsToken = ch;
        this.pos++;
        continue;
      }

      if (/\s/.test(ch)) {
        this.pos++;
        continue;
      }

      if (this.isIdentStart(ch)) {
        const idStart = this.pos;
        this.pos++;
        while (this.pos < this.len && this.isIdentPart(this.src[this.pos])) this.pos++;
        lastNonWsToken = this.src.slice(idStart, this.pos);
        continue;
      }

      lastNonWsToken = ch;
      this.pos++;
    }

    this.error(`Unterminated '${open}...${close}' block`, startPos);
  }

  private canStartRegex(prevToken: string): boolean {
    if (!prevToken) return true;
    if (REGEX_PRECEDING_KEYWORDS.has(prevToken)) return true;
    if (prevToken.length === 1) {
      return '([{,;: =!&|?+-*%^~<>'.includes(prevToken);
    }
    return false;
  }

  private skipJsString(quote: "'" | '"'): void {
    const start = this.pos;
    this.pos++; // consume quote
    while (this.pos < this.len) {
      const ch = this.src[this.pos];
      if (ch === '\\') {
        this.pos += 2;
        continue;
      }
      if (ch === quote) {
        this.pos++;
        return;
      }
      this.pos++;
    }
    this.error(`Unterminated string literal`, start);
  }

  private skipJsTemplateLiteral(): void {
    const start = this.pos;
    this.pos++; // consume `
    while (this.pos < this.len) {
      const ch = this.src[this.pos];
      if (ch === '\\') {
        this.pos += 2;
        continue;
      }
      if (ch === '`') {
        this.pos++;
        return;
      }
      if (ch === '$' && this.src[this.pos + 1] === '{') {
        this.pos++; // move to '{'
        this.readBalancedJs('{', '}');
        continue;
      }
      this.pos++;
    }
    this.error('Unterminated template literal', start);
  }

  private skipJsRegex(): void {
    const start = this.pos;
    this.pos++; // consume /
    let inClass = false;
    while (this.pos < this.len) {
      const ch = this.src[this.pos];
      if (ch === '\\') {
        this.pos += 2;
        continue;
      }
      if (ch === '[') {
        inClass = true;
        this.pos++;
        continue;
      }
      if (ch === ']') {
        inClass = false;
        this.pos++;
        continue;
      }
      if (ch === '/' && !inClass) {
        this.pos++;
        while (this.pos < this.len && /[a-z]/i.test(this.src[this.pos])) this.pos++;
        return;
      }
      if (ch === '\n') {
        // Fallback: wasn't a regex
        return;
      }
      this.pos++;
    }
    this.error('Unterminated regular expression literal', start);
  }

  // --- Document Parsing ---

  parseDocument(): JazorDocument {
    const imports: ImportDirective[] = [];
    const codeBlocks: CodeBlock[] = [];
    const styles: StyleBlock[] = [];
    const template: TemplateNode[] = [];

    while (this.pos < this.len) {
      // Razor comment
      if (this.startsWith('@*')) {
        this.skipRazorComment();
        continue;
      }

      // HTML comment
      if (this.startsWith('<!--')) {
        this.skipHtmlComment();
        continue;
      }

      // Top-level @import directive
      if (this.peek() === '@' && this.matchKeywordAt('import', this.pos + 1)) {
        imports.push(this.parseImportDirective());
        continue;
      }

      // Top-level @code { ... }
      if (this.peek() === '@' && this.matchKeywordAt('code', this.pos + 1)) {
        codeBlocks.push(this.parseCodeBlock());
        continue;
      }

      // Top-level <style> / <style scoped>
      if (this.startsWith('<style') && /[\s>]/.test(this.peek(6))) {
        styles.push(this.parseStyleBlock());
        continue;
      }

      // Parse normal template node
      const node = this.parseTemplateNode(false, false);
      if (node) template.push(node);
    }

    return {
      imports,
      template: this.normalizeWhitespace(template, false),
      codeBlocks,
      styles,
    };
  }

  private skipRazorComment(): void {
    const start = this.pos;
    this.pos += 2; // '@*'
    while (this.pos < this.len && !this.startsWith('*@')) {
      this.pos++;
    }
    if (!this.startsWith('*@')) {
      this.error('Unterminated Razor comment `@* ... *@`', start);
    }
    this.pos += 2;
  }

  private skipHtmlComment(): void {
    const start = this.pos;
    this.pos += 4; // '<!--'
    while (this.pos < this.len && !this.startsWith('-->')) {
      this.pos++;
    }
    if (!this.startsWith('-->')) {
      this.error('Unterminated HTML comment', start);
    }
    this.pos += 3;
  }

  private parseImportDirective(): ImportDirective {
    const start = this.pos;
    this.pos++; // skip '@'
    const stmtStart = this.pos;
    let sawString = false;

    while (this.pos < this.len) {
      const ch = this.src[this.pos];
      if (ch === "'" || ch === '"') {
        this.skipJsString(ch);
        sawString = true;
        // Consume optional semicolon and trailing horizontal whitespace
        while (this.pos < this.len && (this.src[this.pos] === ' ' || this.src[this.pos] === '\t')) {
          this.pos++;
        }
        if (this.peek() === ';') {
          this.pos++;
        }
        break;
      }
      if (ch === ';') {
        this.pos++;
        break;
      }
      if (ch === '\n' && sawString) {
        break;
      }
      this.pos++;
    }

    let raw = this.src.slice(stmtStart, this.pos).trim();
    if (!raw.endsWith(';')) raw += ';';
    return {
      type: 'ImportDirective',
      raw,
      loc: this.loc(start),
    };
  }

  private parseCodeBlock(): CodeBlock {
    const start = this.pos;
    this.pos += 5; // '@code'
    this.skipWs();
    if (this.peek() !== '{') {
      this.error("Expected '{' after '@code'");
    }
    const content = this.readBalancedJs('{', '}');
    return {
      type: 'CodeBlock',
      content,
      loc: this.loc(start),
    };
  }

  private parseStyleBlock(): StyleBlock {
    const start = this.pos;
    this.pos += 6; // '<style'
    let scoped = false;

    while (this.pos < this.len && this.peek() !== '>') {
      this.skipWs();
      if (this.peek() === '>') break;
      const attrStart = this.pos;
      while (this.pos < this.len && !/[\s=>]/.test(this.peek())) this.pos++;
      const attrName = this.src.slice(attrStart, this.pos);
      if (attrName === 'scoped') scoped = true;
      this.skipWs();
      if (this.peek() === '=') {
        this.pos++;
        this.skipWs();
        const q = this.peek();
        if (q === '"' || q === "'") this.skipJsString(q);
      }
    }

    if (this.peek() !== '>') {
      this.error('Expected `>` closing `<style>` tag', start);
    }
    this.pos++; // '>'

    const contentStart = this.pos;
    const closeIdx = this.src.indexOf('</style>', this.pos);
    if (closeIdx === -1) {
      this.error('Unterminated `<style>` block', start);
    }
    const content = this.src.slice(contentStart, closeIdx);
    this.pos = closeIdx + '</style>'.length;

    return {
      type: 'StyleBlock',
      content,
      scoped,
      loc: this.loc(start),
    };
  }

  // --- Template Nodes ---

  private parseChildren(stopCondition: () => boolean, preserveWs: boolean): TemplateNode[] {
    const nodes: TemplateNode[] = [];
    while (this.pos < this.len && !stopCondition()) {
      if (this.startsWith('@*')) {
        this.skipRazorComment();
        continue;
      }
      if (this.startsWith('<!--')) {
        this.skipHtmlComment();
        continue;
      }
      const node = this.parseTemplateNode(stopCondition === null ? false : true, preserveWs);
      if (node) nodes.push(node);
      else break;
    }
    return this.normalizeWhitespace(nodes, preserveWs);
  }

  private parseTemplateNode(inBlock: boolean, preserveWs: boolean): TemplateNode | null {
    if (this.pos >= this.len) return null;

    // Razor control flow or expression
    if (this.peek() === '@') {
      if (this.startsWith('@@')) {
        const start = this.pos;
        this.pos += 2;
        return { type: 'Text', value: '@', loc: this.loc(start) };
      }
      if (this.matchKeywordAt('if', this.pos + 1)) {
        return this.parseIfNode();
      }
      if (this.matchKeywordAt('for', this.pos + 1)) {
        return this.parseForNode();
      }
      if (this.matchKeywordAt('switch', this.pos + 1)) {
        return this.parseSwitchNode();
      }
      if (this.peek(1) === '(') {
        return this.parseExplicitExpression();
      }
      if (this.isIdentStart(this.peek(1))) {
        return this.parseImplicitExpression();
      }
    }

    // Element opening tag
    if (this.peek() === '<' && this.isIdentStart(this.peek(1))) {
      return this.parseElement(preserveWs);
    }

    // Unexpected closing tag when inside block stops caller
    if (this.startsWith('</')) {
      return null;
    }

    // Text node
    return this.parseTextNode(inBlock);
  }

  private parseTextNode(stopAtBrace: boolean): TextNode | null {
    const start = this.pos;
    let value = '';

    while (this.pos < this.len) {
      const ch = this.src[this.pos];

      if (ch === '<') {
        if (this.startsWith('<!--') || this.startsWith('</') || this.isIdentStart(this.peek(1))) {
          break;
        }
      }

      if (stopAtBrace && ch === '}') {
        break;
      }

      if (ch === '@') {
        if (this.startsWith('@@')) {
          value += '@';
          this.pos += 2;
          continue;
        }
        if (this.startsWith('@*')) {
          break;
        }
        // Email heuristic: if preceded by alphanumeric char, treat '@' as literal text
        const prev = this.pos > 0 ? this.src[this.pos - 1] : '';
        const isEmailLike = /[A-Za-z0-9_]/.test(prev) && /[A-Za-z0-9]/.test(this.peek(1));
        if (!isEmailLike && (this.peek(1) === '(' || this.isIdentStart(this.peek(1)))) {
          break;
        }
      }

      value += ch;
      this.pos++;
    }

    if (this.pos === start) return null;
    return {
      type: 'Text',
      value: decodeHtmlEntities(value),
      loc: this.loc(start),
    };
  }

  private parseExplicitExpression(): ExpressionNode {
    const start = this.pos;
    this.pos++; // '@'
    const expression = this.readBalancedJs('(', ')').trim();
    if (!expression) {
      this.error('Empty Razor expression `@()`', start);
    }
    return {
      type: 'Expression',
      expression,
      loc: this.loc(start),
    };
  }

  private parseImplicitExpression(): ExpressionNode {
    const start = this.pos;
    this.pos++; // '@'
    const exprStart = this.pos;

    // Leading identifier
    while (this.pos < this.len && this.isIdentPart(this.src[this.pos])) {
      this.pos++;
    }

    // Postfix chain: .prop, ?.prop, [idx], (args), ?.[idx], ?.(args)
    while (this.pos < this.len) {
      if (this.peek() === '.' && this.isIdentStart(this.peek(1))) {
        this.pos++; // '.'
        while (this.pos < this.len && this.isIdentPart(this.src[this.pos])) this.pos++;
        continue;
      }
      if (this.startsWith('?.')) {
        if (this.isIdentStart(this.peek(2))) {
          this.pos += 2;
          while (this.pos < this.len && this.isIdentPart(this.src[this.pos])) this.pos++;
          continue;
        }
        if (this.peek(2) === '[') {
          this.pos += 2;
          this.readBalancedJs('[', ']');
          continue;
        }
        if (this.peek(2) === '(') {
          this.pos += 2;
          this.readBalancedJs('(', ')');
          continue;
        }
      }
      if (this.peek() === '[') {
        this.readBalancedJs('[', ']');
        continue;
      }
      if (this.peek() === '(') {
        this.readBalancedJs('(', ')');
        continue;
      }
      break;
    }

    return {
      type: 'Expression',
      expression: this.src.slice(exprStart, this.pos),
      loc: this.loc(start),
    };
  }

  // --- Elements & Attributes ---

  private parseElement(parentPreserveWs: boolean): ElementNode {
    const start = this.pos;
    this.pos++; // '<'

    const tagStart = this.pos;
    while (this.pos < this.len && /[A-Za-z0-9_.-]/.test(this.src[this.pos])) {
      this.pos++;
    }
    const tag = this.src.slice(tagStart, this.pos);
    if (!tag) this.error('Expected tag name', start);

    const isComponent = /^[A-Z]/.test(tag);
    const rawAttributes = this.parseAttributes();

    // Merge `@bind:event` into its sibling `@bind`
    const attributes = this.mergeBindModifiers(rawAttributes);

    let selfClosing = false;
    if (this.startsWith('/>')) {
      selfClosing = true;
      this.pos += 2;
    } else if (this.peek() === '>') {
      this.pos++;
    } else {
      this.error(`Expected '>' or '/>' for <${tag}>`, this.pos);
    }

    const isVoid = !isComponent && VOID_ELEMENTS.has(tag.toLowerCase());
    if (selfClosing || isVoid) {
      return {
        type: 'Element',
        tag,
        isComponent,
        attributes,
        children: [],
        loc: this.loc(start),
      };
    }

    const preserveWs = parentPreserveWs || PRESERVE_WHITESPACE_TAGS.has(tag.toLowerCase());
    const children = this.parseChildren(() => this.startsWith('</'), preserveWs);

    // Match closing tag
    if (!this.startsWith('</')) {
      this.error(`Unclosed tag <${tag}>`, start);
    }
    this.pos += 2; // '</'
    const closeTagStart = this.pos;
    while (this.pos < this.len && /[A-Za-z0-9_.-]/.test(this.src[this.pos])) {
      this.pos++;
    }
    const closeTag = this.src.slice(closeTagStart, this.pos);
    this.skipWs();
    if (this.peek() !== '>') {
      this.error(`Expected '>' in closing tag </${closeTag}>`);
    }
    this.pos++; // '>'

    if (closeTag !== tag) {
      this.error(`Mismatched closing tag: expected </${tag}>, got </${closeTag}>`, closeTagStart);
    }

    return {
      type: 'Element',
      tag,
      isComponent,
      attributes,
      children,
      loc: this.loc(start),
    };
  }

  private parseAttributes(): Array<ElementAttribute | { type: 'BindEventModifier'; event: string; loc: SourceLocation }> {
    const attrs: Array<ElementAttribute | { type: 'BindEventModifier'; event: string; loc: SourceLocation }> = [];

    while (this.pos < this.len) {
      this.skipWs();
      if (this.peek() === '>' || this.startsWith('/>') || this.pos >= this.len) {
        break;
      }

      const attrStart = this.pos;
      const nameStart = this.pos;
      while (this.pos < this.len && !/[\s=/>]/.test(this.src[this.pos])) {
        this.pos++;
      }
      const rawName = this.src.slice(nameStart, this.pos);
      if (!rawName) this.error('Expected attribute name', attrStart);

      this.skipWs();
      let hasValue = false;
      let rawValue = '';
      let isQuoted = false;

      if (this.peek() === '=') {
        hasValue = true;
        this.pos++; // '='
        this.skipWs();
        const q = this.peek();
        if (q === '"' || q === "'") {
          isQuoted = true;
          this.pos++;
          const valStart = this.pos;
          while (this.pos < this.len && this.src[this.pos] !== q) {
            if (this.src[this.pos] === '\\' && this.pos + 1 < this.len) {
              this.pos += 2;
              continue;
            }
            this.pos++;
          }
          if (this.pos >= this.len) this.error(`Unterminated attribute value for ${rawName}`, attrStart);
          rawValue = this.src.slice(valStart, this.pos);
          this.pos++; // closing quote
        } else if (this.peek() === '@') {
          // Unquoted Razor expression attribute, e.g. disabled=@(!ok)
          const exprNode = this.peek(1) === '(' ? this.parseExplicitExpression() : this.parseImplicitExpression();
          rawValue = `@(${exprNode.expression})`;
        } else {
          const valStart = this.pos;
          while (this.pos < this.len && !/[\s/>]/.test(this.src[this.pos])) this.pos++;
          rawValue = this.src.slice(valStart, this.pos);
        }
      }

      const attrLoc = this.loc(attrStart);

      // Classify Razor directive attributes starting with '@'
      if (rawName.startsWith('@')) {
        if (rawName === '@bind:event') {
          attrs.push({ type: 'BindEventModifier', event: rawValue.trim(), loc: attrLoc });
          continue;
        }

        if (rawName === '@bind' || rawName.startsWith('@bind-')) {
          const prop = rawName === '@bind' ? null : rawName.slice('@bind-'.length);
          const expr = this.unwrapRazorExpr(rawValue.trim());
          attrs.push({
            type: 'BindAttribute',
            property: prop,
            eventOverride: null,
            expression: expr,
            loc: attrLoc,
          } satisfies BindAttribute);
          continue;
        }

        if (rawName.startsWith('@on')) {
          const rest = rawName.slice(3); // after '@on'
          const [eventName, ...modifiers] = rest.split(':');
          if (!eventName) this.error(`Invalid event attribute '${rawName}'`, attrStart);
          attrs.push({
            type: 'EventAttribute',
            event: eventName,
            modifiers,
            expression: this.unwrapRazorExpr(rawValue.trim()),
            loc: attrLoc,
          } satisfies EventAttribute);
          continue;
        }

        if (rawName === '@key' || rawName === '@ref' || rawName === '@slot') {
          const dirName = rawName.slice(1) as 'key' | 'ref' | 'slot';
          attrs.push({
            type: 'DirectiveAttribute',
            name: dirName,
            value: dirName === 'slot' ? rawValue.trim() : this.unwrapRazorExpr(rawValue.trim()),
            loc: attrLoc,
          } satisfies DirectiveAttribute);
          continue;
        }

        this.error(`Unknown Razor directive attribute '${rawName}'`, attrStart);
      }

      // Normal attribute
      if (!hasValue) {
        attrs.push({
          type: 'Attribute',
          name: rawName,
          parts: null,
          loc: attrLoc,
        } satisfies NormalAttribute);
      } else {
        const parts = isQuoted
          ? this.parseAttributeParts(rawValue)
          : rawValue.startsWith('@(') && rawValue.endsWith(')')
          ? [{ type: 'expr' as const, expression: rawValue.slice(2, -1) }]
          : [{ type: 'text' as const, value: rawValue }];
        attrs.push({
          type: 'Attribute',
          name: rawName,
          parts,
          loc: attrLoc,
        } satisfies NormalAttribute);
      }
    }

    return attrs;
  }

  private mergeBindModifiers(
    raw: Array<ElementAttribute | { type: 'BindEventModifier'; event: string; loc: SourceLocation }>
  ): ElementAttribute[] {
    let eventOverride: string | null = null;
    const out: ElementAttribute[] = [];
    for (const a of raw) {
      if (a.type === 'BindEventModifier') {
        eventOverride = a.event;
      } else {
        out.push(a);
      }
    }
    if (eventOverride) {
      const bindAttr = out.find((a): a is BindAttribute => a.type === 'BindAttribute');
      if (bindAttr) bindAttr.eventOverride = eventOverride;
    }
    return out;
  }

  /** Allows writing either `@onclick="inc"` or `@onclick="@inc"` / `@onclick="@(() => count++)"` */
  private unwrapRazorExpr(val: string): string {
    if (val.startsWith('@(') && val.endsWith(')')) {
      return val.slice(2, -1).trim();
    }
    if (val.startsWith('@') && !val.startsWith('@@')) {
      return val.slice(1).trim();
    }
    return val;
  }

  private parseAttributeParts(raw: string): AttributeValuePart[] {
    if (!raw.includes('@')) {
      return [{ type: 'text', value: decodeHtmlEntities(raw) }];
    }

    const parts: AttributeValuePart[] = [];
    const sub = new Parser(raw, this.filename);
    let textBuf = '';

    const flushText = () => {
      if (textBuf) {
        parts.push({ type: 'text', value: decodeHtmlEntities(textBuf) });
        textBuf = '';
      }
    };

    while (sub.pos < sub.len) {
      const ch = sub.src[sub.pos];
      if (ch === '@') {
        if (sub.startsWith('@@')) {
          textBuf += '@';
          sub.pos += 2;
          continue;
        }
        const prev = sub.pos > 0 ? sub.src[sub.pos - 1] : '';
        const isEmailLike = /[A-Za-z0-9_]/.test(prev) && /[A-Za-z0-9]/.test(sub.peek(1));
        if (!isEmailLike && sub.peek(1) === '(') {
          flushText();
          const expr = sub.parseExplicitExpression();
          parts.push({ type: 'expr', expression: expr.expression });
          continue;
        }
        if (!isEmailLike && sub.isIdentStart(sub.peek(1))) {
          flushText();
          const expr = sub.parseImplicitExpression();
          parts.push({ type: 'expr', expression: expr.expression });
          continue;
        }
      }
      textBuf += ch;
      sub.pos++;
    }
    flushText();

    return parts.length > 0 ? parts : [{ type: 'text', value: '' }];
  }

  // --- Control Flow: @if / @else if / @else ---

  private parseIfNode(): IfNode {
    const start = this.pos;
    const branches: IfBranchNode[] = [];

    // First `@if (cond) { ... }`
    this.pos += 3; // '@if'
    this.skipWs();
    const cond = this.readBalancedJs('(', ')').trim();
    this.skipWs();
    const children = this.parseTemplateBlock();
    branches.push({ condition: cond, children, loc: this.loc(start) });

    // Optional `else if (...) { ... }` / `else { ... }`
    while (true) {
      const saved = this.pos;
      this.skipWs();
      // Tolerate optional `@else` as well as standard Razor `else`
      if (this.peek() === '@' && this.matchKeywordAt('else', this.pos + 1)) {
        this.pos++;
      }
      if (!this.matchKeywordAt('else', this.pos)) {
        this.pos = saved;
        break;
      }
      const branchStart = this.pos;
      this.pos += 4; // 'else'
      this.skipWs();
      if (this.matchKeywordAt('if', this.pos)) {
        this.pos += 2; // 'if'
        this.skipWs();
        const elseIfCond = this.readBalancedJs('(', ')').trim();
        this.skipWs();
        const elseIfChildren = this.parseTemplateBlock();
        branches.push({ condition: elseIfCond, children: elseIfChildren, loc: this.loc(branchStart) });
      } else {
        const elseChildren = this.parseTemplateBlock();
        branches.push({ condition: null, children: elseChildren, loc: this.loc(branchStart) });
        break;
      }
    }

    return { type: 'If', branches, loc: this.loc(start) };
  }

  private parseTemplateBlock(): TemplateNode[] {
    if (this.peek() !== '{') {
      this.error("Expected '{' to start template block");
    }
    this.pos++; // '{'
    const children = this.parseChildren(() => this.peek() === '}', false);
    if (this.peek() !== '}') {
      this.error("Expected '}' to close template block");
    }
    this.pos++; // '}'
    return children;
  }

  // --- Control Flow: @for ---

  private parseForNode(): ForNode {
    const start = this.pos;
    this.pos += 4; // '@for'
    this.skipWs();
    const header = this.readBalancedJs('(', ')').trim();
    const { itemBinding, indexBinding, iterable } = this.parseForHeader(header, start);

    this.skipWs();
    const children = this.parseTemplateBlock();

    // Extract `@key` from the single root element (if present)
    let keyExpression: string | null = null;
    const meaningful = children.filter(
      (n) => !(n.type === 'Text' && n.value.trim() === '')
    );
    if (meaningful.length === 1 && meaningful[0].type === 'Element') {
      const rootEl = meaningful[0];
      const keyIdx = rootEl.attributes.findIndex(
        (a) => a.type === 'DirectiveAttribute' && a.name === 'key'
      );
      if (keyIdx !== -1) {
        keyExpression = (rootEl.attributes[keyIdx] as DirectiveAttribute).value;
        rootEl.attributes.splice(keyIdx, 1);
      }
    }

    return {
      type: 'For',
      itemBinding,
      indexBinding,
      iterable,
      keyExpression,
      children,
      loc: this.loc(start),
    };
  }

  private parseForHeader(
    header: string,
    offset: number
  ): { itemBinding: string; indexBinding: string | null; iterable: string } {
    // Strip optional leading const / let / var
    const cleaned = header.replace(/^(const|let|var)\s+/, '').trim();

    // Find top-level `of` keyword outside parens/brackets/braces
    let depth = 0;
    let ofIdx = -1;
    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth--;
      if (
        depth === 0 &&
        /\s/.test(cleaned[i - 1] ?? '') &&
        cleaned.startsWith('of', i) &&
        /\s/.test(cleaned[i + 2] ?? '')
      ) {
        ofIdx = i;
        break;
      }
    }

    if (ofIdx === -1) {
      this.error(
        `Invalid @for syntax '${header}'. Expected '@for (const item of items)' or '@for (const item, i of items)'.`,
        offset
      );
    }

    const lhs = cleaned.slice(0, ofIdx).trim();
    const rhs = cleaned.slice(ofIdx + 2).trim();

    // Support `@for (const [i, item] of items.entries())`
    const entriesMatch = lhs.match(/^\[\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\]$/);
    if (entriesMatch && rhs.endsWith('.entries()')) {
      return {
        indexBinding: entriesMatch[1],
        itemBinding: entriesMatch[2],
        iterable: rhs.slice(0, -'.entries()'.length).trim(),
      };
    }

    // Support convenience `@for (const item, index of items)`
    const commaMatch = lhs.match(/^([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)$/);
    if (commaMatch) {
      return {
        itemBinding: commaMatch[1],
        indexBinding: commaMatch[2],
        iterable: rhs,
      };
    }

    if (!/^[A-Za-z_$][\w$]*$/.test(lhs)) {
      this.error(`Unsupported @for binding '${lhs}'. Use a simple identifier or 'item, index'.`, offset);
    }

    return {
      itemBinding: lhs,
      indexBinding: null,
      iterable: rhs,
    };
  }

  // --- Control Flow: @switch ---

  private parseSwitchNode(): SwitchNode {
    const start = this.pos;
    this.pos += 7; // '@switch'
    this.skipWs();
    const discriminant = this.readBalancedJs('(', ')').trim();
    this.skipWs();
    if (this.peek() !== '{') {
      this.error("Expected '{' after '@switch (...)'");
    }
    this.pos++; // '{'

    const cases: SwitchCaseNode[] = [];
    let pendingTests: string[] = [];
    let pendingDefault = false;

    while (this.pos < this.len) {
      this.skipWs();
      if (this.startsWith('@*')) {
        this.skipRazorComment();
        continue;
      }
      if (this.peek() === '}') {
        this.pos++;
        break;
      }

      const caseStart = this.pos;
      if (this.matchKeywordAt('case', this.pos)) {
        this.pos += 4;
        this.skipWs();
        const testExpr = this.readSwitchCaseExpression();
        pendingTests.push(testExpr);
        this.skipWs();
        // Check stacked fallthrough `case 'a': case 'b':`
        if (this.matchKeywordAt('case', this.pos) || this.matchKeywordAt('default', this.pos)) {
          continue;
        }
      } else if (this.matchKeywordAt('default', this.pos)) {
        this.pos += 7;
        this.skipWs();
        if (this.peek() !== ':') this.error("Expected ':' after 'default'");
        this.pos++;
        pendingDefault = true;
      } else {
        this.error("Expected 'case', 'default', or '}' inside @switch");
      }

      const children = this.parseSwitchCaseBody();
      cases.push({
        tests: pendingTests,
        isDefault: pendingDefault,
        children,
        loc: this.loc(caseStart),
      });
      pendingTests = [];
      pendingDefault = false;
    }

    return { type: 'Switch', discriminant, cases, loc: this.loc(start) };
  }

  private readSwitchCaseExpression(): string {
    const start = this.pos;
    let depth = 0;
    while (this.pos < this.len) {
      const ch = this.src[this.pos];
      if (ch === "'" || ch === '"') {
        this.skipJsString(ch);
        continue;
      }
      if (ch === '`') {
        this.skipJsTemplateLiteral();
        continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth--;
      if (ch === ':' && depth === 0) {
        const expr = this.src.slice(start, this.pos).trim();
        this.pos++; // ':'
        return expr;
      }
      this.pos++;
    }
    this.error("Expected ':' after 'case' expression", start);
  }

  private parseSwitchCaseBody(): TemplateNode[] {
    const nodes: TemplateNode[] = [];
    while (this.pos < this.len) {
      const saved = this.pos;
      this.skipWs();
      if (this.startsWith('@*')) {
        this.skipRazorComment();
        continue;
      }
      if (this.startsWith('<!--')) {
        this.skipHtmlComment();
        continue;
      }
      if (this.peek() === '}') {
        break;
      }
      if (this.matchKeywordAt('case', this.pos) || this.matchKeywordAt('default', this.pos)) {
        break;
      }
      if (this.matchKeywordAt('break', this.pos)) {
        this.pos += 5;
        this.skipWs();
        if (this.peek() === ';') this.pos++;
        break;
      }
      // Restore whitespace if we are reading inline text
      this.pos = saved;
      const node = this.parseTemplateNode(true, false);
      if (node) {
        // Stop text right before `break` / `case` / `default` if present on a new line
        if (node.type === 'Text') {
          const cutIdx = node.value.search(/(?:^|\n)\s*(?:break\b|case\b|default\b)/);
          if (cutIdx !== -1) {
            const before = node.value.slice(0, cutIdx);
            this.pos = node.loc.start + cutIdx;
            if (before.trim()) {
              nodes.push({ type: 'Text', value: before, loc: node.loc });
            }
            continue;
          }
        }
        nodes.push(node);
      } else {
        break;
      }
    }
    return this.normalizeWhitespace(nodes, false);
  }

  // --- Whitespace Normalization ---

  private normalizeWhitespace(nodes: TemplateNode[], preserveWs: boolean): TemplateNode[] {
    if (preserveWs) return nodes;
    const result: TemplateNode[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.type !== 'Text') {
        result.push(node);
        continue;
      }

      let val = node.value;
      // Drop indentation-only whitespace containing newlines between block nodes
      if (/^\s*$/.test(val) && val.includes('\n')) {
        continue;
      }
      // Collapse multi-line whitespace runs into single space
      val = val.replace(/\s*\n\s*/g, ' ');
      if (i === 0) val = val.replace(/^\s+/, '');
      if (i === nodes.length - 1) val = val.replace(/\s+$/, '');
      if (val.length > 0) {
        result.push({ ...node, value: val });
      }
    }
    return result;
  }
}
