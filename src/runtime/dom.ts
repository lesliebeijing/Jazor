import {
  computed,
  createRoot,
  effect,
  getOwner,
  onCleanup,
  runWithOwner,
  shallowSignal,
  untrack,
  type Cleanup,
  type Signal,
} from './signals.ts';

export type RenderFragment = () => Node;
export type Slots = Record<string, RenderFragment> & { default?: RenderFragment };
export type JazorComponent<P = Record<string, any>> = (
  props?: P,
  slots?: Slots
) => Node;

const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set([
  'svg',
  'path',
  'circle',
  'rect',
  'line',
  'polyline',
  'polygon',
  'ellipse',
  'g',
  'defs',
  'use',
  'text',
  'tspan',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'mask',
]);

const BOOLEAN_PROPS = new Set([
  'disabled',
  'checked',
  'selected',
  'readOnly',
  'readonly',
  'multiple',
  'hidden',
  'open',
  'required',
  'autofocus',
  'indeterminate',
]);

// --- Lifecycle Queue (onMount / onUnmount) ---

type MountCallback = () => void | Cleanup;
let mountQueue: Array<{ fn: MountCallback; owner: ReturnType<typeof getOwner> }> | null = null;

function flushMountQueue(
  queue: Array<{ fn: MountCallback; owner: ReturnType<typeof getOwner> }>
): void {
  for (const entry of queue) {
    if (entry.owner?.disposed) continue;
    runWithOwner(entry.owner, () => {
      const cleanup = untrack(() => entry.fn());
      if (typeof cleanup === 'function') {
        onCleanup(cleanup);
      }
    });
  }
}

function renderWithMounts<T>(fn: () => T): { result: T; flush: () => void } {
  const prevQueue = mountQueue;
  const queue: Array<{ fn: MountCallback; owner: ReturnType<typeof getOwner> }> = [];
  mountQueue = queue;
  let result: T;
  try {
    result = fn();
  } finally {
    mountQueue = prevQueue;
  }
  return {
    result,
    flush: () => {
      if (prevQueue) {
        prevQueue.push(...queue);
      } else {
        flushMountQueue(queue);
      }
    },
  };
}

export function onMount(fn: MountCallback): void {
  const owner = getOwner();
  if (mountQueue) {
    mountQueue.push({ fn, owner });
  } else {
    queueMicrotask(() => {
      if (owner?.disposed) return;
      runWithOwner(owner, () => {
        const cleanup = untrack(() => fn());
        if (typeof cleanup === 'function') onCleanup(cleanup);
      });
    });
  }
}

export function onUnmount(fn: Cleanup): void {
  onCleanup(fn);
}

// --- Node Helpers ---

function extractNodes(node: Node): Node[] {
  if (node.nodeType === 11 /* DOCUMENT_FRAGMENT_NODE */) {
    return Array.from(node.childNodes);
  }
  return [node];
}

function removeNodes(nodes: Node[]): void {
  for (const n of nodes) {
    if (n.parentNode) {
      n.parentNode.removeChild(n);
    }
  }
}

export function _frag(): DocumentFragment {
  return document.createDocumentFragment();
}

export function _el(tag: string, scopeId?: string): Element {
  const el = SVG_TAGS.has(tag)
    ? document.createElementNS(SVG_NS, tag)
    : document.createElement(tag);
  if (scopeId) {
    el.setAttribute(scopeId, '');
  }
  return el;
}

export function _text(content = ''): Text {
  return document.createTextNode(content);
}

export function _append(parent: Node, child: Node | null | undefined): void {
  if (child) parent.appendChild(child);
}

// Handles dynamic expressions in child position:
// primitives update a single Text node in place;
// RenderFragment functions (slots/@children) or DOM Nodes mount & auto-dispose cleanly.
export function _insert(parent: Node, getter: () => unknown): void {
  const anchor = document.createTextNode('');
  parent.appendChild(anchor);

  effect(() => {
    const val = getter();
    if (val === null || val === undefined || val === false) {
      anchor.data = '';
      return;
    }

    if (typeof val === 'function') {
      anchor.data = '';
      const { result: rendered, flush } = renderWithMounts(() =>
        untrack(() => (val as RenderFragment)())
      );
      if (rendered instanceof Node) {
        const nodes = extractNodes(rendered);
        const p = anchor.parentNode;
        if (p) {
          for (const n of nodes) p.insertBefore(n, anchor);
        }
        flush();
        onCleanup(() => removeNodes(nodes));
      }
      return;
    }

    if (val instanceof Node) {
      anchor.data = '';
      const nodes = extractNodes(val);
      const p = anchor.parentNode;
      if (p) {
        for (const n of nodes) p.insertBefore(n, anchor);
      }
      onCleanup(() => removeNodes(nodes));
      return;
    }

    anchor.data = String(val);
  });
}

// --- Attribute / Property Binding ---

function normalizeClass(val: unknown): string {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) return val.map(normalizeClass).filter(Boolean).join(' ');
  if (typeof val === 'object') {
    return Object.entries(val as Record<string, unknown>)
      .filter(([, active]) => Boolean(active))
      .map(([name]) => name)
      .join(' ');
  }
  return String(val);
}

export function _setAttr(el: Element, name: string, val: unknown): void {
  if (name === 'class') {
    const cls = normalizeClass(val);
    if (el instanceof SVGElement) {
      el.setAttribute('class', cls);
    } else {
      (el as HTMLElement).className = cls;
    }
    return;
  }

  if (name === 'style') {
    const htmlEl = el as HTMLElement;
    if (val == null || val === false) {
      htmlEl.removeAttribute('style');
    } else if (typeof val === 'string') {
      htmlEl.style.cssText = val;
    } else if (typeof val === 'object') {
      htmlEl.style.cssText = '';
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (v != null && v !== false) {
          if (k.startsWith('--')) {
            htmlEl.style.setProperty(k, String(v));
          } else {
            (htmlEl.style as unknown as Record<string, string>)[k] = String(v);
          }
        }
      }
    }
    return;
  }

  if (name === 'value' && ('value' in el)) {
    const str = val == null ? '' : String(val);
    if ((el as HTMLInputElement).value !== str) {
      (el as HTMLInputElement).value = str;
    }
    return;
  }

  if (BOOLEAN_PROPS.has(name)) {
    const propName = name === 'readonly' ? 'readOnly' : name;
    const boolVal = Boolean(val);
    if (propName in el) {
      (el as unknown as Record<string, unknown>)[propName] = boolVal;
    }
    if (boolVal) {
      el.setAttribute(name.toLowerCase(), '');
    } else {
      el.removeAttribute(name.toLowerCase());
    }
    return;
  }

  if (val === null || val === undefined || val === false) {
    el.removeAttribute(name);
  } else if (val === true) {
    el.setAttribute(name, '');
  } else {
    el.setAttribute(name, String(val));
  }
}

export function _attr(el: Element, name: string, getter: () => unknown): void {
  effect(() => {
    _setAttr(el, name, getter());
  });
}

// --- Event Binding (@on*) ---

export interface EventModifiers {
  prevent?: boolean;
  stop?: boolean;
  once?: boolean;
  self?: boolean;
}

export function _on(
  el: EventTarget,
  eventName: string,
  handler: ((e: Event) => void) | null | undefined,
  modifiers?: EventModifiers
): void {
  if (!handler) return;
  const listener = (e: Event) => {
    if (modifiers?.self && e.target !== e.currentTarget) return;
    if (modifiers?.prevent) e.preventDefault();
    if (modifiers?.stop) e.stopPropagation();
    handler(e);
  };
  el.addEventListener(eventName, listener, { once: modifiers?.once });
  onCleanup(() => el.removeEventListener(eventName, listener));
}

// --- Two-Way Binding (@bind) ---

export function _bind(
  el: Element,
  getter: () => unknown,
  setter: (value: any) => void,
  eventOverride?: string
): void {
  const tag = el.tagName.toLowerCase();
  const inputType = tag === 'input' ? (el as HTMLInputElement).type.toLowerCase() : '';

  if (tag === 'input' && inputType === 'checkbox') {
    const input = el as HTMLInputElement;
    effect(() => {
      input.checked = Boolean(getter());
    });
    const ev = eventOverride || 'change';
    const onChange = () => setter(input.checked);
    input.addEventListener(ev, onChange);
    onCleanup(() => input.removeEventListener(ev, onChange));
    return;
  }

  if (tag === 'input' && (inputType === 'number' || inputType === 'range')) {
    const input = el as HTMLInputElement;
    effect(() => {
      const val = getter();
      const str = val == null ? '' : String(val);
      if (input.value !== str) input.value = str;
    });
    const ev = eventOverride || 'input';
    const onInput = () => {
      const raw = input.value;
      setter(raw === '' ? '' : Number(raw));
    };
    input.addEventListener(ev, onInput);
    onCleanup(() => input.removeEventListener(ev, onInput));
    return;
  }

  if (tag === 'select') {
    const select = el as HTMLSelectElement;
    effect(() => {
      const val = getter();
      const str = val == null ? '' : String(val);
      if (select.value !== str) select.value = str;
    });
    const ev = eventOverride || 'change';
    const onChange = () => setter(select.value);
    select.addEventListener(ev, onChange);
    onCleanup(() => select.removeEventListener(ev, onChange));
    return;
  }

  // Default: text input, textarea, etc.
  const input = el as HTMLInputElement | HTMLTextAreaElement;
  effect(() => {
    const val = getter();
    const str = val == null ? '' : String(val);
    if (input.value !== str) input.value = str;
  });
  const ev = eventOverride || 'input';
  const onInput = () => setter(input.value);
  input.addEventListener(ev, onInput);
  onCleanup(() => input.removeEventListener(ev, onInput));
}

// --- Control Flow: @if / @else if / @else ---

export interface IfBranch {
  cond: () => unknown;
  render: RenderFragment;
}

export function _if(parent: Node, branches: IfBranch[]): void {
  const anchor = document.createComment('if');
  parent.appendChild(anchor);

  const activeIndex = computed(() => {
    for (let i = 0; i < branches.length; i++) {
      if (branches[i].cond()) return i;
    }
    return -1;
  });

  effect(() => {
    const idx = activeIndex.value;
    if (idx < 0) return;

    const { result: rendered, flush } = renderWithMounts(() =>
      untrack(() => branches[idx].render())
    );
    const nodes = extractNodes(rendered);
    const p = anchor.parentNode;
    if (p) {
      for (const n of nodes) p.insertBefore(n, anchor);
    }
    flush();
    onCleanup(() => removeNodes(nodes));
  });
}

// --- Control Flow: @switch ---

export interface SwitchCase {
  tests?: Array<() => unknown>;
  isDefault?: boolean;
  render: RenderFragment;
}

export function _switch(
  parent: Node,
  discriminant: () => unknown,
  cases: SwitchCase[]
): void {
  const anchor = document.createComment('switch');
  parent.appendChild(anchor);

  const activeIndex = computed(() => {
    const val = discriminant();
    let defaultIdx = -1;
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      if (c.isDefault) {
        defaultIdx = i;
        continue;
      }
      if (c.tests) {
        for (const t of c.tests) {
          if (Object.is(val, t())) return i;
        }
      }
    }
    return defaultIdx;
  });

  effect(() => {
    const idx = activeIndex.value;
    if (idx < 0) return;

    const { result: rendered, flush } = renderWithMounts(() =>
      untrack(() => cases[idx].render())
    );
    const nodes = extractNodes(rendered);
    const p = anchor.parentNode;
    if (p) {
      for (const n of nodes) p.insertBefore(n, anchor);
    }
    flush();
    onCleanup(() => removeNodes(nodes));
  });
}

// --- Control Flow: @for (Keyed Reconciliation) ---

interface ForRow {
  key: unknown;
  itemSig: Signal<any>;
  indexSig: Signal<number>;
  nodes: Node[];
  dispose: Cleanup;
}

export function _for<T>(
  parent: Node,
  listGetter: () => Iterable<T> | null | undefined,
  keyFn: ((item: T, index: number) => unknown) | null,
  renderItem: (getItem: () => T, getIndex: () => number) => Node
): void {
  const anchor = document.createComment('for');
  parent.appendChild(anchor);

  let currentRows: ForRow[] = [];

  onCleanup(() => {
    for (const row of currentRows) {
      row.dispose();
      removeNodes(row.nodes);
    }
    currentRows = [];
  });

  effect(() => {
    const iterable = listGetter();
    const items = iterable ? Array.from(iterable) : [];

    untrack(() => {
      const oldByKey = new Map<unknown, ForRow>();
      for (const row of currentRows) {
        oldByKey.set(row.key, row);
      }

      const nextRows: ForRow[] = [];
      const seenKeys = new Set<unknown>();
      const newFlushes: Array<() => void> = [];

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        let key: unknown = keyFn ? keyFn(item, i) : i;
        // Guard against duplicate keys
        if (seenKeys.has(key)) {
          key = Symbol(`dup:${String(key)}:${i}`);
        }
        seenKeys.add(key);

        const existing = oldByKey.get(key);
        if (existing) {
          oldByKey.delete(key);
          existing.itemSig.value = item;
          existing.indexSig.value = i;
          nextRows.push(existing);
        } else {
          const itemSig = shallowSignal(item);
          const indexSig = shallowSignal(i);
          let nodes: Node[] = [];
          const dispose = createRoot((d) => {
            const { result: rendered, flush } = renderWithMounts(() =>
              renderItem(
                () => itemSig.value,
                () => indexSig.value
              )
            );
            nodes = extractNodes(rendered);
            newFlushes.push(flush);
            return d;
          });
          nextRows.push({ key, itemSig, indexSig, nodes, dispose });
        }
      }

      // Dispose and remove deleted rows
      for (const stale of oldByKey.values()) {
        stale.dispose();
        removeNodes(stale.nodes);
      }

      // Reconcile DOM positions back-to-front so in-order nodes never detach
      const p = anchor.parentNode;
      if (p) {
        let nextSibling: Node | null = anchor;
        for (let i = nextRows.length - 1; i >= 0; i--) {
          const row = nextRows[i];
          if (row.nodes.length === 0) continue;
          const last = row.nodes[row.nodes.length - 1];
          if (last.nextSibling !== nextSibling) {
            for (const n of row.nodes) {
              p.insertBefore(n, nextSibling);
            }
          }
          nextSibling = row.nodes[0];
        }
      }

      for (const flush of newFlushes) flush();
      currentRows = nextRows;
    });
  });
}

// --- Components & Scoped Styles ---

export function _comp<P extends Record<string, any>>(
  Comp: JazorComponent<P>,
  props: P,
  slots?: Slots
): Node {
  return untrack(() => Comp(props, slots));
}

const injectedStyles = new Map<string, HTMLStyleElement>();

export function _injectStyle(id: string, css: string): void {
  if (typeof document === 'undefined') return;
  let styleEl = injectedStyles.get(id);
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.setAttribute('data-jazor-style', id);
    document.head.appendChild(styleEl);
    injectedStyles.set(id, styleEl);
  }
  if (styleEl.textContent !== css) {
    styleEl.textContent = css;
  }
}

// --- Top-Level Mount API ---

export function mount<P extends Record<string, any> = Record<string, any>>(
  Component: JazorComponent<P>,
  container: Element | string,
  props?: P
): Cleanup {
  const target =
    typeof container === 'string' ? document.querySelector(container) : container;
  if (!target) {
    throw new Error(`[Jazor] Mount target not found: ${String(container)}`);
  }

  let mountedNodes: Node[] = [];

  const dispose = createRoot((d) => {
    const { result: node, flush } = renderWithMounts(() =>
      Component((props ?? {}) as P, {})
    );
    mountedNodes = extractNodes(node);
    target.textContent = '';
    for (const n of mountedNodes) {
      target.appendChild(n);
    }
    flush();

    onCleanup(() => removeNodes(mountedNodes));
    return d;
  });

  return dispose;
}
