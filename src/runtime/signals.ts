// Fine-grained Signal reactivity core + Ownership disposal + Deep Reactive Proxy

export type Cleanup = () => void;

export interface Owner {
  parent: Owner | null;
  cleanups: Cleanup[];
  children: Set<Owner>;
  disposed: boolean;
}

interface Source {
  version: number;
  subscribers: Set<Subscriber>;
  refresh(): void;
}

interface Subscriber {
  deps: Map<Source, number>;
  notify(): void;
}

let currentOwner: Owner | null = null;
let currentSubscriber: Subscriber | null = null;
let batchDepth = 0;
const pendingEffects = new Set<EffectImpl>();

function createOwner(parent: Owner | null): Owner {
  const owner: Owner = {
    parent,
    cleanups: [],
    children: new Set(),
    disposed: false,
  };
  if (parent && !parent.disposed) {
    parent.children.add(owner);
  }
  return owner;
}

export function disposeOwner(owner: Owner): void {
  if (owner.disposed) return;
  owner.disposed = true;
  if (owner.parent) {
    owner.parent.children.delete(owner);
  }
  // Dispose children in reverse creation order
  for (const child of Array.from(owner.children).reverse()) {
    disposeOwner(child);
  }
  owner.children.clear();
  for (let i = owner.cleanups.length - 1; i >= 0; i--) {
    try {
      owner.cleanups[i]();
    } catch (err) {
      console.error('[Jazor] Error during cleanup:', err);
    }
  }
  owner.cleanups.length = 0;
}

export function createRoot<T>(fn: (dispose: () => void) => T): T {
  const owner = createOwner(null);
  const prevOwner = currentOwner;
  const prevSub = currentSubscriber;
  currentOwner = owner;
  currentSubscriber = null;
  try {
    return fn(() => disposeOwner(owner));
  } finally {
    currentOwner = prevOwner;
    currentSubscriber = prevSub;
  }
}

export function getOwner(): Owner | null {
  return currentOwner;
}

export function runWithOwner<T>(owner: Owner | null, fn: () => T): T {
  const prevOwner = currentOwner;
  currentOwner = owner;
  try {
    return fn();
  } finally {
    currentOwner = prevOwner;
  }
}

export function onCleanup(fn: Cleanup): void {
  if (currentOwner && !currentOwner.disposed) {
    currentOwner.cleanups.push(fn);
  }
}

export function untrack<T>(fn: () => T): T {
  const prevSub = currentSubscriber;
  currentSubscriber = null;
  try {
    return fn();
  } finally {
    currentSubscriber = prevSub;
  }
}

export function batch<T>(fn: () => T): T {
  batchDepth++;
  try {
    return fn();
  } finally {
    batchDepth--;
    if (batchDepth === 0) {
      flushEffects();
    }
  }
}

let flushing = false;

function flushEffects(): void {
  // An effect that schedules another one gets here again through `batch` while the loop below is still
  // running: leave the work to that loop. Its round counter then also covers those effects, and an
  // effect that triggers itself is reported by the guard instead of recursing until the stack overflows.
  if (flushing) return;
  flushing = true;
  let guard = 0;
  let firstError: unknown;
  let failed = false;
  try {
    while (pendingEffects.size > 0) {
      if (++guard > 1000) {
        pendingEffects.clear();
        throw new Error('[Jazor] Infinite reactive effect loop detected.');
      }
      const queue = Array.from(pendingEffects);
      pendingEffects.clear();
      // One effect that throws must not keep the rest of the round from running: they all run, and the
      // first error is raised once the queue is empty.
      for (const eff of queue) {
        if (eff.disposed) continue;
        try {
          eff.runIfNeeded();
        } catch (error) {
          if (!failed) {
            failed = true;
            firstError = error;
          }
        }
      }
    }
  } finally {
    flushing = false;
  }
  if (failed) throw firstError;
}

function trackSource(source: Source): void {
  if (!currentSubscriber) return;
  if (!currentSubscriber.deps.has(source)) {
    currentSubscriber.deps.set(source, source.version);
    source.subscribers.add(currentSubscriber);
  }
}

function cleanupSubscriberDeps(sub: Subscriber): void {
  for (const src of sub.deps.keys()) {
    src.subscribers.delete(sub);
  }
  sub.deps.clear();
}

export interface Signal<T> {
  value: T;
  peek(): T;
}

class SignalImpl<T> implements Signal<T>, Source {
  private _value: T;
  version = 0;
  subscribers = new Set<Subscriber>();

  constructor(initial: T, deep = true) {
    this._value = deep ? deepReactive(initial) : initial;
  }

  get value(): T {
    trackSource(this);
    return this._value;
  }

  set value(next: T) {
    const wrapped = deepReactive(next);
    if (Object.is(this._value, wrapped)) return;
    this._value = wrapped;
    this.version++;
    this.propagate();
  }

  peek(): T {
    return this._value;
  }

  refresh(): void {
    // Base signal is always up to date
  }

  propagate(): void {
    batch(() => {
      for (const sub of Array.from(this.subscribers)) {
        sub.notify();
      }
    });
  }
}

class VersionTrigger implements Source {
  version = 0;
  subscribers = new Set<Subscriber>();

  track(): void {
    trackSource(this);
  }

  trigger(): void {
    this.version++;
    batch(() => {
      for (const sub of Array.from(this.subscribers)) {
        sub.notify();
      }
    });
  }

  refresh(): void {
    // Always fresh
  }
}

export interface ReadonlySignal<T> {
  readonly value: T;
  peek(): T;
}

class ComputedImpl<T> implements ReadonlySignal<T>, Source, Subscriber {
  private _fn: () => T;
  private _value!: T;
  private _initialized = false;
  private _dirty = true;
  private _computing = false;
  version = 0;
  deps = new Map<Source, number>();
  subscribers = new Set<Subscriber>();

  constructor(fn: () => T) {
    this._fn = fn;
  }

  get value(): T {
    this.refresh();
    trackSource(this);
    return this._value;
  }

  peek(): T {
    this.refresh();
    return this._value;
  }

  notify(): void {
    if (this._dirty) return;
    this._dirty = true;
    for (const sub of Array.from(this.subscribers)) {
      sub.notify();
    }
  }

  refresh(): void {
    if (!this._dirty) return;
    if (this._computing) {
      throw new Error('[Jazor] Circular dependency detected in $derived.');
    }

    if (this._initialized) {
      let changed = false;
      for (const [src, recordedVersion] of this.deps) {
        src.refresh();
        if (src.version !== recordedVersion) {
          changed = true;
          break;
        }
      }
      if (!changed) {
        this._dirty = false;
        return;
      }
    }

    cleanupSubscriberDeps(this);
    const prevSub = currentSubscriber;
    currentSubscriber = this;
    this._computing = true;
    try {
      const next = this._fn();
      if (!this._initialized || !Object.is(this._value, next)) {
        this._value = next;
        this.version++;
      }
      this._initialized = true;
      this._dirty = false;
    } finally {
      this._computing = false;
      currentSubscriber = prevSub;
    }
  }
}

class EffectImpl implements Subscriber {
  private _fn: () => void | Cleanup;
  private _userCleanup: Cleanup | void = undefined;
  private _childOwner: Owner | null = null;
  private _parentOwner: Owner | null;
  deps = new Map<Source, number>();
  disposed = false;

  constructor(fn: () => void | Cleanup) {
    this._fn = fn;
    this._parentOwner = currentOwner;
    if (currentOwner && !currentOwner.disposed) {
      currentOwner.cleanups.push(() => this.dispose());
    }
    this.execute();
  }

  notify(): void {
    if (this.disposed) return;
    pendingEffects.add(this);
    if (batchDepth === 0) {
      flushEffects();
    }
  }

  runIfNeeded(): void {
    if (this.disposed) return;
    let changed = false;
    for (const [src, recordedVersion] of this.deps) {
      src.refresh();
      if (src.version !== recordedVersion) {
        changed = true;
        break;
      }
    }
    if (changed) {
      this.execute();
    }
  }

  private runCleanup(): void {
    if (typeof this._userCleanup === 'function') {
      const fn = this._userCleanup;
      this._userCleanup = undefined;
      fn();
    }
    if (this._childOwner) {
      disposeOwner(this._childOwner);
      this._childOwner = null;
    }
  }

  private execute(): void {
    if (this.disposed) return;
    this.runCleanup();
    cleanupSubscriberDeps(this);

    const childOwner = createOwner(null);
    this._childOwner = childOwner;

    const prevSub = currentSubscriber;
    const prevOwner = currentOwner;
    currentSubscriber = this;
    currentOwner = childOwner;
    try {
      this._userCleanup = this._fn();
    } finally {
      currentSubscriber = prevSub;
      currentOwner = prevOwner;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    pendingEffects.delete(this);
    this.runCleanup();
    cleanupSubscriberDeps(this);
  }
}

export function signal<T>(initialValue: T): Signal<T> {
  return new SignalImpl(initialValue, true);
}

export function shallowSignal<T>(initialValue: T): Signal<T> {
  return new SignalImpl(initialValue, false);
}

export function computed<T>(fn: () => T): ReadonlySignal<T> {
  return new ComputedImpl(fn);
}

export function effect(fn: () => void | Cleanup): Cleanup {
  const eff = new EffectImpl(fn);
  return () => eff.dispose();
}

// --- Deep Reactive Proxy for plain objects & arrays stored inside $state(...) ---

const RAW_SYMBOL = Symbol('jazor.raw');
const ITERATE_KEY = Symbol('jazor.iterate');
const rawToProxy = new WeakMap<object, object>();
const proxyToRaw = new WeakMap<object, object>();

const ARRAY_MUTATORS = new Set<PropertyKey>([
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'sort',
  'reverse',
  'fill',
  'copyWithin',
]);

function isPlainReactiveCandidate(val: unknown): val is Record<PropertyKey, unknown> {
  if (typeof val !== 'object' || val === null) return false;
  if (Array.isArray(val)) return true;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

export function toRaw<T>(val: T): T {
  if (typeof val === 'object' && val !== null) {
    const raw = proxyToRaw.get(val as object);
    if (raw) return raw as T;
  }
  return val;
}

export function deepReactive<T>(value: T): T {
  if (!isPlainReactiveCandidate(value)) return value;
  if (proxyToRaw.has(value)) return value;
  const existing = rawToProxy.get(value);
  if (existing) return existing as T;

  const triggers = new Map<PropertyKey, VersionTrigger>();
  const getTrigger = (key: PropertyKey): VersionTrigger => {
    let t = triggers.get(key);
    if (!t) {
      t = new VersionTrigger();
      triggers.set(key, t);
    }
    return t;
  };

  const proxy = new Proxy(value, {
    get(target, prop, receiver) {
      if (prop === RAW_SYMBOL) return target;

      // Batch array mutators so multi-step operations fire effects once
      if (Array.isArray(target) && ARRAY_MUTATORS.has(prop)) {
        const origMethod = Reflect.get(target, prop, target) as (...args: unknown[]) => unknown;
        return (...args: unknown[]) => {
          return batch(() => {
            // The native method reads `length` and the indices through this proxy: that must not
            // subscribe the running effect to the very array it is changing.
            const res = untrack(() => origMethod.apply(receiver, args));
            getTrigger('length').trigger();
            getTrigger(ITERATE_KEY).trigger();
            return res;
          });
        };
      }

      if (prop === Symbol.iterator || prop === 'length') {
        getTrigger(ITERATE_KEY).track();
      }
      if (typeof prop !== 'symbol' || prop === Symbol.iterator) {
        getTrigger(prop).track();
      }

      const res = Reflect.get(target, prop, receiver);
      return isPlainReactiveCandidate(res) ? deepReactive(res) : res;
    },

    set(target, prop, newVal, receiver) {
      const rawNew = toRaw(newVal);
      const hadKey = Object.prototype.hasOwnProperty.call(target, prop);
      const oldVal = Reflect.get(target, prop, target);
      const oldLen = Array.isArray(target) ? target.length : 0;

      const ok = Reflect.set(target, prop, rawNew, receiver);
      if (!ok) return false;

      if (!hadKey) {
        batch(() => {
          getTrigger(prop).trigger();
          getTrigger(ITERATE_KEY).trigger();
          if (Array.isArray(target)) getTrigger('length').trigger();
        });
      } else if (!Object.is(oldVal, rawNew)) {
        batch(() => {
          getTrigger(prop).trigger();
          if (Array.isArray(target) && target.length !== oldLen) {
            getTrigger('length').trigger();
            getTrigger(ITERATE_KEY).trigger();
          }
        });
      }
      return true;
    },

    deleteProperty(target, prop) {
      const hadKey = Object.prototype.hasOwnProperty.call(target, prop);
      const ok = Reflect.deleteProperty(target, prop);
      if (ok && hadKey) {
        batch(() => {
          getTrigger(prop).trigger();
          getTrigger(ITERATE_KEY).trigger();
          if (Array.isArray(target)) getTrigger('length').trigger();
        });
      }
      return ok;
    },

    ownKeys(target) {
      getTrigger(ITERATE_KEY).track();
      return Reflect.ownKeys(target);
    },

    has(target, prop) {
      getTrigger(prop).track();
      return Reflect.has(target, prop);
    },
  });

  rawToProxy.set(value, proxy);
  proxyToRaw.set(proxy, value);
  return proxy as T;
}
