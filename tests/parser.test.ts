import { describe, expect, it } from 'vitest';
import { parseJazor, scopeCss } from '../src/compiler/index.ts';

describe('Jazor Parser', () => {
  it('parses directives, markup, @code with complex JS literals, and scoped styles', () => {
    const src = `
@import Card from './Card.jazor';
@* Razor comment should be stripped *@
<div class="box @(active ? 'on' : 'off')">
    <p>Hello @name! Contact: dev@jazor.org, literal @@at</p>
    <input type="text" @bind="name" @bind:event="change" />
    <button @onclick:preventDefault:stopPropagation="() => save()">Save</button>
</div>

@code {
    let name = $state("world");
    // braces inside strings, template literals, and regex must not break @code scanning
    const tpl = \`hello \${"}"}\`;
    const re = /a}b/g;
    function save() {
        const obj = { a: "}" };
        return obj;
    }
}

<style scoped>
    .box { color: red; }
    .box:hover { color: blue; }
    @media (max-width: 600px) {
        .box { padding: 4px; }
    }
</style>
`;

    const doc = parseJazor(src, 'Sample.jazor');
    expect(doc.imports).toHaveLength(1);
    expect(doc.imports[0].raw).toBe("import Card from './Card.jazor';");
    expect(doc.codeBlocks).toHaveLength(1);
    expect(doc.codeBlocks[0].content).toContain('const re = /a}b/g;');
    expect(doc.styles).toHaveLength(1);
    expect(doc.styles[0].scoped).toBe(true);

    expect(doc.template).toHaveLength(1);
    const div = doc.template[0];
    expect(div.type).toBe('Element');
    if (div.type === 'Element') {
      const p = div.children[0];
      expect(p.type).toBe('Element');
      if (p.type === 'Element') {
        expect(p.children.map((c) => (c.type === 'Text' ? c.value : `@(${c.type === 'Expression' ? c.expression : ''})`))).toEqual([
          'Hello ',
          '@(name)',
          '! Contact: dev@jazor.org, literal @at',
        ]);
      }

      const input = div.children[1];
      if (input.type === 'Element') {
        const bind = input.attributes.find((a) => a.type === 'BindAttribute');
        expect(bind).toMatchObject({
          type: 'BindAttribute',
          property: null,
          eventOverride: 'change',
          expression: 'name',
        });
      }

      const btn = div.children[2];
      if (btn.type === 'Element') {
        const ev = btn.attributes.find((a) => a.type === 'EventAttribute');
        expect(ev).toMatchObject({
          type: 'EventAttribute',
          event: 'click',
          modifiers: ['preventDefault', 'stopPropagation'],
          expression: '() => save()',
        });
      }
    }
  });

  it('parses nested @if / else if / else, @for with @key, and @switch', () => {
    const src = `
@if (a) {
    <p>A</p>
} else if (b) {
    @for (const item, idx of list) {
        <li @key="item.id">@idx: @item.name</li>
    }
} else {
    @switch (mode) {
        case 'x':
        case 'y':
            <span>XY</span>
            break;
        default:
            <span>OTHER</span>
            break;
    }
}
`;
    const doc = parseJazor(src, 'ControlFlow.jazor');
    expect(doc.template).toHaveLength(1);
    const ifNode = doc.template[0];
    expect(ifNode.type).toBe('If');
    if (ifNode.type === 'If') {
      expect(ifNode.branches).toHaveLength(3);
      expect(ifNode.branches[0].condition).toBe('a');
      expect(ifNode.branches[1].condition).toBe('b');
      expect(ifNode.branches[2].condition).toBeNull();

      const forNode = ifNode.branches[1].children[0];
      expect(forNode.type).toBe('For');
      if (forNode.type === 'For') {
        expect(forNode.itemBinding).toBe('item');
        expect(forNode.indexBinding).toBe('idx');
        expect(forNode.iterable).toBe('list');
        expect(forNode.keyExpression).toBe('item.id');
      }

      const swNode = ifNode.branches[2].children[0];
      expect(swNode.type).toBe('Switch');
      if (swNode.type === 'Switch') {
        expect(swNode.discriminant).toBe('mode');
        expect(swNode.cases).toHaveLength(2);
        expect(swNode.cases[0].tests).toEqual(["'x'", "'y'"]);
        expect(swNode.cases[1].isDefault).toBe(true);
      }
    }
  });

  it('scopes CSS selectors while preserving @media and @keyframes', () => {
    const out = scopeCss(
      `.btn, .link:hover { color: red; } @keyframes spin { from { opacity: 0; } to { opacity: 1; } }`,
      'data-jz-abc123'
    );
    expect(out).toContain('.btn[data-jz-abc123], .link[data-jz-abc123]:hover');
    expect(out).toContain('@keyframes spin { from { opacity: 0; } to { opacity: 1; } }');
  });
});
