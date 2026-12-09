# Jazor — 用 Razor 语法写响应式 Web UI（JS · Vite · Signals）

> 同一套 Razor 语法 + Signals 响应式模型：Web 端是 **Jazor**（`.jazor` / JS），桌面端是 **Arazor**（`.arazor` / C#）。
> 两个项目各自独立成库：本仓库是 Web 端 Jazor，桌面端 Arazor 在 <https://github.com/lesliebeijing/Arazor>。

![Jazor Playground](artifacts/jazor-playground.png)

一个 `.jazor` 文件由 Vite 插件**在构建期**直接变成 DOM 操作代码。
没有虚拟 DOM、没有 diff、没有运行时模板引擎——生成的就是 `createElement`、属性赋值和少量 effect：

```js
// 由下面的 Small.jazor 生成（原样输出，没有删减）
import { _frag, signal as _signal, _el, _append, _attr, _on, _text, _insert } from "jazor/runtime";

export default function Small(__props = {}, __slots = {}) {
  const __s_count = _signal(0);
  function reset() { __s_count.value = 0; }

  const _root = _frag();
  const _el_0 = _el("button");
  _attr(_el_0, "disabled", () => (__s_count.value === 0));
  _on(_el_0, "click", (e) => (reset)?.(e));
  _append(_el_0, _text("重置"));
  _append(_root, _el_0);
  const _el_1 = _el("p");
  _insert(_el_1, () => (__s_count.value));
  _append(_root, _el_1);
  return _root;
}
```

```razor
<button disabled="@(count === 0)" @onclick="reset">重置</button>
<p>@count</p>

@code {
    let count = $state(0);
    function reset() { count = 0; }
}
```

`@code` 里的 `let count = $state(0)` 变成一个 `Signal`，之后每一处 `count` 都被改写成 `__s_count.value`。
所以模板里的 `@count` 编译出来就是一个取值函数：只有它读过的信号变了，才更新它对应的那一个文本节点，别处一律不动。
写错了会得到指向 `.jazor` 行列的错误，例如
`[Jazor Parse Error] App.jazor:3:26 — Mismatched closing tag: expected </li>, got </span>`。

---

## 一个完整的组件

```razor
<form class="add" @onsubmit:preventDefault="add">
    <input @bind="draft" placeholder="新增待办，按回车添加…" @ref="inputEl" />
    <button type="submit" disabled="@(!draft.trim())">添加</button>
</form>

<p class="summary">剩余 <strong>@remaining</strong> 项 / 共 @items.length 项</p>

@if (items.length === 0) {
    <p class="empty">暂无任务</p>
} else {
    <ul class="list">
        @for (const item of items) {
            <li @key="item.id" class="@(item.done ? 'done' : '')">
                <label>
                    <input type="checkbox" @bind="item.done" />
                    <span>@item.title</span>
                </label>
                <button class="remove" @onclick="() => remove(item.id)">删除</button>
            </li>
        }
    </ul>
}

@code {
    let inputEl;
    let draft = $state("");
    let items = $state([
        { id: 1, title: "读一遍 README", done: true },
        { id: 2, title: "跑起来 playground", done: false },
    ]);

    const remaining = $derived(items.filter((x) => !x.done).length);

    function add() {
        const text = draft.trim();
        if (!text) return;
        items.push({ id: Date.now(), title: text, done: false });
        draft = "";
        inputEl?.focus();
    }

    function remove(id) {
        const index = items.findIndex((x) => x.id === id);
        if (index !== -1) items.splice(index, 1);
    }
}
```

## 快速开始

需要 Node.js 和 npm（依赖的要求：Vite 6 支持 Node 18 / 20 / 22+，测试用的 happy-dom 要 20+；
本机验证环境：macOS arm64，Node 24.14.1，npm 11.11.0，Vite 6.4.6，vitest 3.2.7）。

```bash
git clone https://github.com/lesliebeijing/Jazor.git
cd Jazor
npm install

npm run dev        # 打开 http://localhost:5173
npm test           # 17 个测试：8 个响应式核心 + 3 个解析器 + 6 个编译 + DOM
npm run typecheck  # tsc --noEmit
npm run build      # 把 playground 打包到 dist/
```

| 产物（Vite 生产构建） | 大小 |
|---|---|
| playground（上面截图里的页面） | 25.39 kB，gzip 8.39 kB |
| 只有一个 `.jazor` 文件的最小应用（运行时 + 组件） | 6.69 kB，gzip 2.66 kB |

运行时没有任何依赖，也不需要序列化或 hydration；编译器只依赖 `acorn` 和 `magic-string`，只在构建期运行，不进产物。

### 接入自己的项目

Jazor 还没有发到 npm，先从 git 安装：

```bash
npm install git+https://github.com/lesliebeijing/Jazor.git
npm install -D vite @types/node typescript
```

`vite.config.ts`：

```ts
import { defineConfig } from 'vite';
import { jazor } from 'jazor/vite-plugin';

export default defineConfig({
  plugins: [jazor()],
});
```

`package.json` 里的脚本要带上 `--configLoader runner`（需要 Vite 6.1 以上）：

```json
{
  "type": "module",
  "scripts": {
    "dev": "vite --configLoader runner",
    "build": "vite build --configLoader runner",
    "preview": "vite preview --configLoader runner"
  }
}
```

原因是 Jazor 目前只发布 TypeScript 源码，而 Node 不允许对 `node_modules` 里的 `.ts` 做类型剥离：
Vite 默认的配置加载方式会在加载插件时失败（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），
`runner` 用 Vite 自己的转换来加载配置，就没有这个问题。

`tsconfig.json`：

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable"]
  },
  "include": ["src", "vite.config.ts"]
}
```

`moduleResolution: "Bundler"` 和 `allowImportingTsExtensions` 是因为包的入口直接指向 `.ts` 源文件；
`@types/node` 是因为 `tsc` 检查 `vite.config.ts` 时会顺着 import 检查到插件的源码。

剩下的就是一个普通的 Vite 项目：

```html
<!-- index.html -->
<div id="app"></div>
<script type="module" src="/src/main.ts"></script>
```

```ts
// src/main.ts
import { mount } from 'jazor/runtime';
import App from './App.jazor';

mount(App, '#app');
```

```ts
// src/jazor.d.ts —— 让 TypeScript 认识 .jazor 模块
declare module '*.jazor' {
  import type { JazorComponent } from 'jazor/runtime';
  const component: JazorComponent<any>;
  export default component;
}
```

```razor
<!-- src/App.jazor -->
<p>@greeting，@count</p>
<button @onclick="() => count++">+1</button>

@code {
    let greeting = "你好";
    let count = $state(0);
}
```

HTML 注释不会出现在页面里，所以第一行那种注释可以直接写在模板里。

### 目录

```
src/compiler/   parser.ts 解析 · script.ts 改写 @code 和表达式 · codegen.ts 生成 JS · css.ts 作用域样式 · ast.ts
src/runtime/    signals.ts Signal / Computed / Effect / 深层响应式 · dom.ts DOM 辅助、控制流、组件与挂载
src/vite-plugin/index.ts
playground/     本文截图里的演示
tests/          vitest，跑在 happy-dom 上
```

---

## 语法

### 文件结构

```razor
@import Card from './Card.jazor'

<main class="page">
    <Card title="标题">
        <p>正文</p>
    </Card>
</main>

@code {
    // 组件函数体里的普通 JS
}

<style scoped>
    .page {
        max-width: 960px;
    }
</style>
```

- `@import` 写在文件顶部，可以导入其它 `.jazor` 组件，也可以是普通的 JS / TS 模块。
- 模板可以有多个根节点；`@code` 和 `<style>` 都是可选的，顺序不限，也可以出现多次。
- `@@` 转义字面量 `@`；`@* … *@` 是 Razor 注释；HTML 注释 `<!-- -->` 同样不会出现在页面里；HTML 实体（`&lt;` `&amp;` …）会被解码。

### 响应式状态（写在 `@code` 里）

| 写法 | 含义 |
|---|---|
| `let count = $state(0);` | 响应式状态。**名字和读写方式都不变**，实现在幕后是一个 `Signal`。对象和数组是深层响应式的：`items.push(…)`、`item.done = true` 都会触发更新。 |
| `const doubled = $derived(count * 2);` | 派生值：惰性求值并缓存，只有它读过的信号真的变了才重算。 |
| `const total = $derived.by(() => a + b);` | 同上，函数体写法，适合多行的计算。 |
| `let { title, count = 0, ...rest } = $props();` | 组件入参：解构出来直接用，`= 默认值`，`...rest` 收集其余属性。`let p = $props();` 拿到整个对象。 |
| `$effect(() => { console.log(count); });` | 副作用：立即执行一次，之后每次它读过的信号变化就再执行。返回的函数在下一次执行前和组件卸载时调用。 |
| `onMount(() => { … });` | 首次渲染完成后执行一次，不登记依赖，可以返回清理函数。 |
| `onUnmount(() => { … });` | 组件卸载时执行。 |

```razor
<p>@label：@count，两倍 @doubled，四倍 @quadrupled</p>
<button @onclick="() => batch(() => { count++; count++; })">一次更新两项</button>

@code {
    import { batch, untrack } from 'jazor/runtime';

    let count = $state(0);
    const label = untrack(() => "计数");

    const doubled = $derived(count * 2);
    const quadrupled = $derived.by(() => doubled * 2);

    $effect(() => {
        console.log("count 变成", count);
        return () => console.log("上一次的清理");
    });

    onMount(() => {
        console.log("DOM 已经就绪");
    });
}
```

- `$state` / `$derived` / `$props` 是**编译期宏**：只能作为 `@code` 顶层、一条语句只声明一个变量时的初始值。
  `let a = $state(1), b = $state(2)`、写在函数里、当作参数传，都会得到编译错误。
- `@code` 里可以写 `import`，会被提升到模块顶部；`onMount` / `onUnmount` / `$effect` 不用导入。
  需要更细的控制时，从 `jazor/runtime` 导入 `signal`、`computed`、`effect`、`batch`、`untrack` 等（见[架构](#运行时约-1200-行无依赖)）。
- 解构出来的 prop 是**只读**的：子组件要改值，就调用父组件传进来的回调（见[组件、插槽、回调](#组件插槽回调)）。

### 文本与表达式

```razor
<p>共 @count 项，合计 @(price * count) 元，邮箱 dev@jazor.org，符号 @@</p>
<p>第一项：@items[0].title，可选链：@user?.name</p>
<p>共 @(items.filter((x) => x.done).length) 项完成</p>
@code {
    let count = $state(2);
    let items = $state([{ title: "甲", done: true }]);
    let user = $state(null);
    const price = 3;
}
```

- 隐式表达式以标识符开头，可以一路链下去（`@item.title`、`@items[0].done`、`@user?.name`），遇到空白就结束。
- 其它表达式加括号：`@(a + b)`。`@` 后面不是标识符时就是普通字符，所以 `dev@jazor.org` 是字面量，`@2` 也不是表达式（要写 `@(2)`）。
- `null` / `undefined` / `false` 渲染成空字符串；表达式的结果一律按文本插入，不会当成 HTML 解析。

### 属性、事件、绑定

| 写法 | 行为 |
|---|---|
| `class="card primary"`、`disabled`、`step="2"` | **静态属性**。只有属性名没有值时按布尔属性处理。 |
| `class="card @(done ? 'done' : '')"`、`title="@tip"`、`src="@url"`、`data-id=@(item.id)` | **动态属性**：带表达式的属性编译成一个 effect，值变了只更新这一个属性。`null` / `undefined` / `false` 会移除属性。 |
| `class="@cls"`、`style="@styles"` | `class` 接受字符串、数组或对象（`{ done: item.done, static: true }`）；`style` 接受字符串或对象（`{ display: 'flex', '--gap': '8px' }`）。数组和对象要求整个属性值就是这一个表达式。 |
| `<Comp step="@(2)" />`、`<Comp disabled />` | 组件上的静态属性永远是字符串；要传数字、布尔、对象就写表达式，只有属性名没有值时传 `true`。 |
| `@onclick="inc"` | **事件**，方法名：调用时传入事件对象。事件名不区分大小写（`@onClick` 等于 `@onclick`）。 |
| `@onclick="() => count++"`、`@onclick="(e) => alert(e.target.value)"` | Lambda 或函数表达式：原样使用。要用 `await` 就写 `async () => { … }`。 |
| `@onclick="count++"`、`@onclick="count++; save()"`、`@onclick="if (count > 0) count--"` | 语句：编译成 `() => { … }`，里面的状态照常改写。 |
| `@onsubmit:preventDefault="add"`<br>`@onclick:stop="pick"`<br>`@onclick:self="close"`<br>`@onclick:once="init"` | **修饰符**：`preventDefault`（简写 `prevent`）、`stopPropagation`（简写 `stop`）、`self`（事件目标是元素自己才触发）、`once`（只触发一次）。可以连写：`@onclick:prevent:stop`。 |
| `<input @bind="draft" />` | **双向绑定**，按元素类型选事件：文本框和 `textarea` 用 `input`；`type="checkbox"` 用 `change`（布尔值）；`type="number"` 和 `range` 用 `input`（转成数字）；`<select>` 用 `change`。`@bind:event="change"` 可以改事件。 |
| `<Field @bind-Value="name" />` | **组件双向绑定**：等价于 `Value="@name"` 加一个 `ValueChanged` 回调。`@bind="x"` 对应 `value` / `valueChanged`。 |
| `@ref="inputEl"` | 把 DOM 元素赋给 `@code` 里的变量。 |
| `@key="item.id"` | `@for` 的 key，写在循环体的根元素上。 |

### 控制流

```razor
@if (count < 0) {
    <p class="negative">负数</p>
} else if (count === 0) {
    <p>零</p>
} else {
    <p>正数</p>
}

@switch (level) {
    case "low":
    case "medium":
        <span>还在可控范围</span>
        break;
    default:
        <span>偏高</span>
        break;
}

@for (const item of items) {
    <li @key="item.id">@item.title</li>
}
@code {
    let count = $state(0);
    let level = $state("low");
    let items = $state([{ id: 1, title: "甲" }]);
}
```

`@for` 拿下标有两种写法：

```razor
<ul>
    @for (const item, i of items) {
        <li>@(i + 1). @item.title</li>
    }
    @for (const [i, item] of items.entries()) {
        <li>@(i + 1). @item.title</li>
    }
</ul>
@code {
    let items = $state([{ title: "甲" }, { title: "乙" }]);
}
```

- `@if`：只重建真正切换的那个分支，分支里的 effect、组件和清理函数随分支一起创建和释放。
- `@switch`：用 `Object.is` 比较，多个 `case` 可以共用一段模板，`default` 可以省略（没有匹配就不渲染）。
- `@for`：**键控协调**。集合变化时按 `@key` 找回已有的行（DOM 节点不动），就地新增、删除、重排；不带 `@key` 时按下标对齐。
  循环体里的 `item` 和下标是响应式的，行被复用时它们跟着更新。

### 组件、插槽、回调

大写开头的标签就是 Jazor 组件，先在文件顶部 `@import`：

```razor
@import Card from './Card.jazor'
@import Field from './Field.jazor'

<Card title="静态标题">
    <p>没有写 @slot 的内容进入默认插槽</p>
</Card>

<Card title="@('动态标题 ' + count)">
    <div @slot="header"><b>具名插槽 header</b></div>
    <p>body</p>
</Card>

<Field label="名字" @bind-Value="name" />
<Card @onclick="log('点了卡片')" />

@code {
    let count = $state(1);
    let name = $state("");
    function log(message) { console.log(message); }
}
```

子组件一侧（`Card.jazor`，带作用域样式）：

```razor
<section class="card">
    <header>
        @if (slots.header) {
            @slots.header
        } else {
            <h3>@title</h3>
        }
    </header>
    <div class="card-body">@children</div>
</section>

@code {
    let { title = "卡片" } = $props();
}

<style scoped>
    .card {
        border: 1px solid #334155;
        border-radius: 12px;
    }
    .card-body {
        padding: 18px;
    }
</style>
```

`Field.jazor`：用回调把值交还给父组件。

```razor
<label>
    <span>@label</span>
    <input value="@Value" @oninput="(e) => ValueChanged?.(e.target.value)" />
</label>

@code {
    let { label = "", Value = "", ValueChanged } = $props();
}
```

- **动态属性是取值器**：子组件读 `@title` 时直接读父组件的信号，父组件更新时子组件原地更新。
- `@onXxx` 变成名为 `onXxx` 的 prop；`@bind-Value` 变成 `Value` 加 `ValueChanged`，所以回调的名字是固定的：`值的名字 + Changed`。
- `@children` 是默认插槽，`@slots.header` 是具名插槽；`slots.header` 可以直接放进 `@if` 判断有没有传。
- 插槽内容用的是**父组件**的状态和样式作用域。
- 没有 `@import` 的组件标签编译时不会报错，要到运行时才抛 `ReferenceError`。

### 样式

```razor
<div class="card">
    <span class="title">标题</span>
</div>

<style scoped>
    .card { padding: 8px; }
    .card:hover .title { color: red; }
    :global(.reset) button { color: blue; }
    :root { --brand: rebeccapurple; }
    @media (max-width: 600px) { .card { padding: 4px; } }
    @keyframes pulse { from { opacity: 0.4; } to { opacity: 1; } }
</style>
```

- `<style scoped>`：文件里的每个元素加上 `data-jz-xxxxxx`（文件名的哈希），选择器里最右边的复合选择器带上这个属性，
  `.card:hover .title` 变成 `.card:hover .title[data-jz-xxxxxx]`。
- 含 `:global(...)` 的选择器**整条**不加作用域；单独出现的 `:root` / `html` / `body` 也不加；`@keyframes` 的名字不会被改写。
- 不带 `scoped` 的 `<style>` 是全局样式。
- 放在组件旁边的 `Card.jazor.css` 会自动当作 `Card.jazor` 的作用域样式引入（Blazor 风格的 CSS 隔离）。
- 样式在组件第一次被导入时注入成一个 `<style data-jazor-style>`，同一个文件只注入一次。

### 错误信息

```text
[Jazor Parse Error] App.jazor:3:26 — Mismatched closing tag: expected </li>, got </span>
[Jazor Parse Error] App.jazor:2:5 — Expected '('
[Jazor Parse Error] App.jazor:1:5 — Unterminated '(...)' block
[Jazor Compile Error] App.jazor:4 — `$state` is only supported as the initializer of one top-level declaration per statement, e.g. `let count = $state(0)`, `const doubled = $derived(count * 2)`, `let { title } = $props()`. Found: `let a = $state(1), b = $state(2);`
```

| 阶段 | 会报错的情况 |
|---|---|
| 解析（`[Jazor Parse Error] 文件:行:列`） | 标签没闭合或闭合标签不匹配、没写完的 `@(...)` / `{ … }` / 注释、`@if` / `@for` / `@switch` 的写法不对、空的 `@()`、不认识的指令属性（`@foo`） |
| 编译（`[Jazor Compile Error] 文件:行`） | `$state` / `$derived` / `$props` 用在了不被转换的位置 |
| 之后（打包或运行时） | 引用了不存在的变量或组件、`@key` / `@slot` 的位置不对、给 prop 赋值、`@code` 里的 JS 语法错误（由 acorn 报出，带行列） |

修饰符拼错不会报错，只会被忽略（`@onclick:foo` 等于没有修饰符）。

---

## 架构

```
.jazor 文件
   │  ① 解析：Razor 标记 → 语法树（模板、@code、<style>、@import）
   ▼
语法树 ──② 改写：$state / $derived / $props → Signal / Computed / props；@code 和模板表达式里的引用一并改写
   │
   ▼
   ③ 生成 ES 模块：export default function 组件，函数体里是直接创建 DOM 的语句
   │
   ▼
Vite ──④ 和其它模块一起打包（生成的代码只依赖 jazor/runtime）──▶ 浏览器里由信号驱动更新
```

### 编译器（约 2800 行）

| 文件 | 作用 |
|---|---|
| `parser.ts` | 手写的 Razor 解析器：标签、属性、`@` 表达式、`@if` / `@for` / `@switch`、`@code`、`<style>`、`@import`。 |
| `script.ts` | 用 acorn 解析 `@code` 和模板里的表达式，按作用域改写标识符（被遮蔽的同名变量不动），把三个宏换成运行时调用。 |
| `codegen.ts` | 生成 ES 模块：模板变成 `_el` / `_append` / `_insert` / `_attr` / `_on` 的调用序列，控制流变成 `_if` / `_switch` / `_for`，组件变成 `_comp`。 |
| `css.ts` | 作用域样式：生成 `data-jz-xxxxxx`，改写选择器。 |
| `vite-plugin/index.ts` | 一个 `enforce: 'pre'` 的 Vite 插件：把 `.jazor` 交给上面的流程，顺带读入旁边的 `.jazor.css`。 |

### 运行时（约 1200 行，无依赖）

| 概念 | 作用 |
|---|---|
| `signal` / `shallowSignal` | 可写值。读它时如果正处于 effect 或派生值中，就登记依赖。`signal` 里的对象和数组是深层响应式的；修改数组不会产生依赖，只有读才会。 |
| `computed` | 惰性、带缓存的派生值（`$derived` 的底座），只在依赖真的变了才重算，从不发布中间值。 |
| `effect` | 依赖变化时重跑的副作用，可以返回清理函数。 |
| `batch` / `untrack` | 合并多次修改为一次更新 / 读而不登记依赖。 |
| `createRoot` / `onCleanup` / `getOwner` / `runWithOwner` | 所有权：effect、派生值和清理函数归当前作用域所有，释放作用域就释放它拥有的一切。 |
| `mount(Component, container, props?)` | 渲染根组件，返回卸载函数。 |
| `_insert` / `_attr` / `_on` / `_bind` | 生成的代码调用的 DOM 辅助函数。 |
| `_if` / `_switch` / `_for` | 模板里的动态区间：一个注释锚点，加一个决定渲染哪一段的 effect。 |
| `_comp` | 调用子组件。 |

没有虚拟 DOM，也没有 diff：每个表达式、每个动态属性就是一个直接写 DOM 的 effect，信号变化时精确地重跑受影响的那几个。

调度是**同步**的：改一个信号，受影响的 effect 在当前调用栈里就跑完，没有微任务队列，也没有中间状态。
`batch(() => { a = 1; b = 2; })` 把中间状态合并成一次更新；一轮更新里 effect 反复触发超过 1000 次还没有稳定下来，
会抛出 `[Jazor] Infinite reactive effect loop detected.`。

`@for` 不做树比较：每一行是一个独立的作用域，持有自己的 `item` 和下标信号。集合变化时按 key 找回已有的行，只更新这两个信号，
再从后往前调整 DOM 位置——顺序没变的节点不会被移出文档。

### 与 Arazor 的对应

| 概念 | Jazor（Web / JS） | Arazor（桌面 / C#） |
|---|---|---|
| 状态 | `let count = $state(0)` | `[State] int _count = 0;` |
| 派生 | `const doubled = $derived(count * 2)` | `[Derived] int Doubled => Count * 2;` |
| 组件入参 | `let { title } = $props()` | `[Param] public string Title { get; set; }` |
| 副作用 | `$effect(() => { … })` | `[Effect] void Log() { … }` |
| 条件 / 分支 / 循环 | `@if` `@switch` `@for` + `@key` | `@if` `@switch` `@foreach` + `@key` |
| 双向绑定 | `@bind` `@bind-Value` `@bind:event` | `@bind` `@bind-Text` `@bind:event` |
| 插槽 | `@slot="name"` / `@children` / `@slots.name` | `@slot="name"` / `ChildContent` |
| 模板转换的时机 | 构建期（Vite 插件） | 编译期（Roslyn 源生成器） |
| 渲染目标 | DOM | Avalonia 控件 |

---

## 已知限制

这些是当前 MVP 的真实边界，不是没写进文档的功能：

- **不是 Blazor**：没有 RenderTree、`ComponentBase`、路由、依赖注入，也不认识 `@page` `@inject` 这类指令（会被当成表达式，到运行时才报错）。
- **`$state` / `$derived` / `$props` 只是编译期宏**：只能写在 `@code` 顶层的单变量声明里，`.jazor` 里没有它们的类型信息，`@code` 也不经过 `tsc` 检查。
- **解构出来的 prop 是只读的**：给它赋值不会得到 Jazor 格式的提示，而是打包时的一个语法错误（`The left-hand side of an assignment expression must be a variable or a property access`）。
- **编译期只检查语法和宏的用法**：引用了不存在的变量或组件、`@key` / `@slot` 的位置不对，都要到打包或运行时才暴露；修饰符拼错会被悄悄忽略。
- **没有 source map**：浏览器里调试时看到的是生成的 JS，不是 `.jazor` 的行。
- **只支持 Vite**；插件没有做 HMR，改了 `.jazor` 后整页刷新。
- **没有 SSR、路由、过渡动画、Teleport**。
- **事件修饰符只有 4 个**；`@bind` 没有 `.lazy` `.number` `.trim` 这类修饰符（用 `@bind:event` 和 `type="number"` 代替）。
- **作用域样式**：含 `:global(...)` 的选择器整条都不加作用域；scoped 样式不会作用到子组件自己的元素上，只作用于插槽里来自父组件的内容。
- **分发方式**：只发布 TypeScript 源码，还没有发到 npm。消费方需要 Vite 6.1 以上并带 `--configLoader runner`、`allowImportingTsExtensions` 和 `@types/node`。
- **验证范围**：自动化测试跑在 happy-dom 上，不是真实浏览器；只在 macOS arm64 + Node 24 上验证过。

## 路线图

1. 发布编译产物（JS + `.d.ts`）到 npm：消费方不再需要 `--configLoader runner` 等设置，随包提供 `*.jazor` 的类型声明。
2. source map 和 HMR。
3. 编译期检查更多错误：没有 `@import` 的组件标签、给 prop 赋值、未知的修饰符、`@key` / `@slot` 的位置。
4. `.jazor` 的类型检查与 IDE 支持（语法高亮、补全）。
5. `@bind` 修饰符、过渡动画、Teleport；在真实浏览器里跑端到端测试。

## 许可证

Apache-2.0
