export interface SourceLocation {
  start: number;
  end: number;
  line: number;
  column: number;
}

export interface JazorDocument {
  imports: ImportDirective[];
  template: TemplateNode[];
  codeBlocks: CodeBlock[];
  styles: StyleBlock[];
}

export interface ImportDirective {
  type: 'ImportDirective';
  raw: string; // e.g. "import Card from './Card.jazor';"
  loc: SourceLocation;
}

export interface CodeBlock {
  type: 'CodeBlock';
  content: string;
  loc: SourceLocation;
}

export interface StyleBlock {
  type: 'StyleBlock';
  content: string;
  scoped: boolean;
  loc: SourceLocation;
}

export type TemplateNode =
  | ElementNode
  | TextNode
  | ExpressionNode
  | IfNode
  | ForNode
  | SwitchNode;

export interface TextNode {
  type: 'Text';
  value: string;
  loc: SourceLocation;
}

export interface ExpressionNode {
  type: 'Expression';
  expression: string;
  loc: SourceLocation;
}

export type AttributeValuePart =
  | { type: 'text'; value: string }
  | { type: 'expr'; expression: string };

export interface NormalAttribute {
  type: 'Attribute';
  name: string;
  /** null means boolean shorthand like <input disabled> */
  parts: AttributeValuePart[] | null;
  loc: SourceLocation;
}

export interface EventAttribute {
  type: 'EventAttribute';
  /** e.g. 'click', 'input', 'keydown' */
  event: string;
  modifiers: string[];
  expression: string;
  loc: SourceLocation;
}

export interface BindAttribute {
  type: 'BindAttribute';
  /** null for default `@bind`, or property name for `@bind-Value` */
  property: string | null;
  /** e.g. 'change' when `@bind:event="change"` is also present */
  eventOverride: string | null;
  expression: string;
  loc: SourceLocation;
}

export interface DirectiveAttribute {
  type: 'DirectiveAttribute';
  /** 'key' | 'ref' | 'slot' */
  name: 'key' | 'ref' | 'slot';
  value: string;
  loc: SourceLocation;
}

export type ElementAttribute =
  | NormalAttribute
  | EventAttribute
  | BindAttribute
  | DirectiveAttribute;

export interface ElementNode {
  type: 'Element';
  tag: string;
  isComponent: boolean;
  attributes: ElementAttribute[];
  children: TemplateNode[];
  loc: SourceLocation;
}

export interface IfBranchNode {
  /** null for `else` branch */
  condition: string | null;
  children: TemplateNode[];
  loc: SourceLocation;
}

export interface IfNode {
  type: 'If';
  branches: IfBranchNode[];
  loc: SourceLocation;
}

export interface ForNode {
  type: 'For';
  /** e.g. 'item' */
  itemBinding: string;
  /** optional index identifier, e.g. 'i' */
  indexBinding: string | null;
  /** JS expression for the iterable */
  iterable: string;
  /** extracted from child root element's @key attribute if present */
  keyExpression: string | null;
  children: TemplateNode[];
  loc: SourceLocation;
}

export interface SwitchCaseNode {
  /** empty when isDefault === true */
  tests: string[];
  isDefault: boolean;
  children: TemplateNode[];
  loc: SourceLocation;
}

export interface SwitchNode {
  type: 'Switch';
  discriminant: string;
  cases: SwitchCaseNode[];
  loc: SourceLocation;
}
