import { describe, expect, it } from 'vitest';
import { compileJazor, JazorCompileError } from '../src/compiler/index.ts';
import { mount } from '../src/runtime/index.ts';
import App from '../playground/App.jazor';
import CounterDemo from '../playground/components/CounterDemo.jazor';
import TodoDemo from '../playground/components/TodoDemo.jazor';
import StatementHandlers from './fixtures/StatementHandlers.jazor';

describe('Jazor Compiler + DOM E2E (via vite-plugin-jazor)', () => {
  it('renders CounterDemo, updates fine-grained text, @if branches, and @switch', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const unmount = mount(CounterDemo, host);

    const big = host.querySelector('.big')!;
    const sub = host.querySelector('.sub')!;
    const buttons = host.querySelectorAll('button');
    const decBtn = buttons[0] as HTMLButtonElement;
    const incBtn = buttons[1] as HTMLButtonElement;
    const resetBtn = buttons[2] as HTMLButtonElement;

    expect(big.textContent).toBe('0');
    expect(sub.textContent).toContain('0');
    expect(resetBtn.disabled).toBe(true);
    expect(host.querySelector('.switch-demo strong')?.textContent).toBe('Zero');

    // Click +1 once -> Low (1~5)
    incBtn.click();
    expect(big.textContent).toBe('1');
    expect(sub.textContent).toContain('2');
    expect(resetBtn.disabled).toBe(false);
    expect(host.querySelector('.badge')?.textContent).toContain('正常范围');
    expect(host.querySelector('.switch-demo strong')?.textContent).toBe('Low (1~5)');

    // Click +1 five more times -> 6 (>5)
    for (let i = 0; i < 5; i++) incBtn.click();
    expect(big.textContent).toBe('6');
    expect(host.querySelector('.badge')?.textContent).toContain('数值大于 5');
    expect(host.querySelector('.switch-demo strong')?.textContent).toBe('High (>5)');

    // Reset back to 0, then decrement below 0
    resetBtn.click();
    expect(big.textContent).toBe('0');
    decBtn.click();
    expect(big.textContent).toBe('-1');
    expect(host.querySelector('.badge')?.textContent).toContain('当前为负数 (-1)');

    unmount();
    expect(host.innerHTML).toBe('');
    host.remove();
  });

  it('renders TodoDemo with @for + @key DOM reuse, @bind input & checkbox, and $derived remaining', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const unmount = mount(TodoDemo, host);

    const input = host.querySelector('.add-row input') as HTMLInputElement;
    const addBtn = host.querySelector('.add-row button') as HTMLButtonElement;
    const form = host.querySelector('form') as HTMLFormElement;

    expect(addBtn.disabled).toBe(true);
    expect(host.querySelectorAll('ul.list li')).toHaveLength(3);
    expect(host.querySelector('.toolbar strong')?.textContent).toBe('1');

    // Capture existing DOM node reference to prove @key preserves DOM identity!
    const existingThirdLi = host.querySelectorAll('ul.list li')[2];

    // Type a new todo via @bind
    input.value = '编写自动化测试';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(addBtn.disabled).toBe(false);

    // Submit form (@onsubmit:preventDefault)
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(input.value).toBe('');
    expect(host.querySelectorAll('ul.list li')).toHaveLength(4);
    expect(host.querySelector('.toolbar strong')?.textContent).toBe('2');
    // The 3rd <li> DOM node must be the exact same DOM element instance
    expect(host.querySelectorAll('ul.list li')[2]).toBe(existingThirdLi);

    // Toggle checkbox on newly added 4th item (@bind="item.done")
    const fourthCheckbox = host.querySelectorAll('ul.list li input[type="checkbox"]')[3] as HTMLInputElement;
    expect(fourthCheckbox.checked).toBe(false);
    fourthCheckbox.checked = true;
    fourthCheckbox.dispatchEvent(new Event('change', { bubbles: true }));

    expect(host.querySelector('.toolbar strong')?.textContent).toBe('1');
    expect(host.querySelectorAll('ul.list li')[3].className).toContain('done');

    // Filter to 'active' -> only 1 item shown, and it's still the exact same reused DOM node!
    const filterButtons = host.querySelectorAll('.filters button');
    (filterButtons[1] as HTMLButtonElement).click();
    expect(host.querySelectorAll('ul.list li')).toHaveLength(1);
    expect(host.querySelectorAll('ul.list li')[0]).toBe(existingThirdLi);

    // Delete that remaining active item -> shows empty state
    (host.querySelector('ul.list li .del') as HTMLButtonElement).click();
    expect(host.querySelectorAll('ul.list li')).toHaveLength(0);
    expect(host.querySelector('.empty')?.textContent).toContain('暂无任务');

    unmount();
    host.remove();
  });

  it('renders full App with reactive component props, named @slot, @children, @bind-Value, and onMount', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const unmount = mount(App, host);

    // Verify onMount updated mountedStatus synchronously after mount
    expect(host.querySelector('.tag')?.textContent).toBe('Mounted: 已挂载 ✓');

    // Verify named slots & default @children rendered inside Card
    expect(host.querySelector('.custom-header strong')?.textContent).toBe('2. 具名插槽 & 组件双向绑定');
    expect(host.querySelector('.card-footer')?.textContent).toContain('@slot="header"');
    expect(host.querySelector('.hint')?.textContent).toContain('dev@jazor.org');

    // Verify @bind-Value two-way binding across CustomInput <-> App
    const heroStrong = host.querySelector('.hero strong')!;
    expect(heroStrong.textContent).toBe('Leslie');

    const customInput = host.querySelector('.field input') as HTMLInputElement;
    expect(customInput.value).toBe('Leslie');

    customInput.value = 'JazorDev';
    customInput.dispatchEvent(new Event('input', { bubbles: true }));

    expect(heroStrong.textContent).toBe('JazorDev');
    expect(host.querySelector('.hint')?.textContent).toContain('你好，JazorDev！');

    // Verify scoped styles injected into document.head
    const styles = document.head.querySelectorAll('style[data-jazor-style]');
    expect(styles.length).toBeGreaterThan(0);

    unmount();
    host.remove();
  });

  it('compiles @code with lexical shadowing, object shorthand, and $effect cleanly', () => {
    const { code } = compileJazor(
      `
<p>@count - @summary</p>
@code {
    let count = $state(1);
    const summary = $derived(count * 10);
    $effect(() => {
        const snapshot = { count, summary };
        void snapshot;
    });
    function shadowed(count) {
        return count + 1;
    }
}
`,
      { filename: 'ScopeCheck.jazor' }
    );

    expect(code).toContain('const __s_count = _signal(1);');
    expect(code).toContain('const __d_summary = _computed(() => (__s_count.value * 10));');
    expect(code).toContain('const snapshot = { count: __s_count.value, summary: __d_summary.value };');
    expect(code).toContain('_effect(() => {');
    // Parameter `count` inside `shadowed(count)` MUST NOT be rewritten to `__s_count.value`
    expect(code).toMatch(/function shadowed\(count\)\s*\{\s*return count \+ 1;\s*\}/);
  });

  it('rejects $state / $derived / $props outside a single top-level declaration, with file and line', () => {
    const compileError = (source: string): JazorCompileError => {
      try {
        compileJazor(source, { filename: 'Bad.jazor' });
      } catch (e) {
        return e as JazorCompileError;
      }
      throw new Error('expected a compile error');
    };

    // several declarators in one statement: none of them would be transformed
    const error = compileError('<p>@a</p>\n@code {\n    let a = $state(1), b = $state(2);\n}');
    expect(error).toBeInstanceOf(JazorCompileError);
    expect(error.message).toBe(
      '[Jazor Compile Error] Bad.jazor:3 — `$state` is only supported as the initializer of one top-level ' +
        'declaration per statement, e.g. `let count = $state(0)`, `const doubled = $derived(count * 2)`, ' +
        '`let { title } = $props()`. Found: `let a = $state(1), b = $state(2);`'
    );

    // inside a function, as an argument, and with the other macros
    expect(compileError('@code {\n    function init() {\n        let x = $state(1);\n    }\n}').message).toMatch(
      /Bad\.jazor:3 — `\$state`/
    );
    expect(compileError('@code {\n    run($state(1));\n}').message).toMatch(/Bad\.jazor:2 — `\$state`/);
    expect(compileError('@code {\n    let a = $derived(1), b = $derived.by(() => 2);\n}').message).toMatch(
      /Bad\.jazor:2 — `\$derived`/
    );
    expect(compileError('@code {\n    let [a] = $props();\n}').message).toMatch(/Bad\.jazor:2 — `\$props`/);

    // the supported forms still compile, also across several @code blocks
    expect(() =>
      compileJazor('@code {\n    let a = $state(1);\n}\n<p>@a</p>\n@code {\n    const b = $derived(a + 1);\n}')
    ).not.toThrow();
  });

  it('rewrites $state references inside statement-form event handlers', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const unmount = mount(StatementHandlers, host);

    const text = (selector: string) => host.querySelector(selector)?.textContent;
    const click = (selector: string) => (host.querySelector(selector) as HTMLElement).click();

    click('.expr');
    click('.semicolon');
    click('.two');
    expect(text('.count')).toBe('3');
    expect(text('.trail')).toBe('3');

    click('.if'); // count > 0
    expect(text('.count')).toBe('2');
    click('.comment');
    expect(text('.count')).toBe('0');
    click('.if'); // count === 0: the statement must not run
    expect(text('.count')).toBe('0');

    click('.multi');
    expect(text('.count')).toBe('1');

    click('.shadow'); // a handler-local `count` shadows the state of the same name
    expect(text('.count')).toBe('1');
    expect(text('.local')).toBe('5');

    click('.send'); // component callback, also written as statements
    expect(text('.log')).toBe('sent|twice');

    unmount();
    host.remove();
  });
});
