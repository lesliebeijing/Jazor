import { describe, expect, it, vi } from 'vitest';
import { batch, computed, createRoot, effect, onCleanup, signal } from '../src/runtime/signals.ts';

describe('Jazor Signals Runtime', () => {
  it('tracks signal reads and re-runs effects synchronously', () => {
    const count = signal(0);
    const seen: number[] = [];

    const dispose = createRoot((d) => {
      effect(() => {
        seen.push(count.value);
      });
      return d;
    });

    expect(seen).toEqual([0]);
    count.value = 1;
    count.value = 1; // identical value should not re-trigger
    count.value = 2;
    expect(seen).toEqual([0, 1, 2]);

    dispose();
    count.value = 3;
    expect(seen).toEqual([0, 1, 2]);
  });

  it('computes lazy glitch-free derived values without diamond double-execution', () => {
    const a = signal(2);
    const doubled = computed(() => a.value * 2);
    const tripled = computed(() => a.value * 3);
    const sum = computed(() => doubled.value + tripled.value);

    const log: number[] = [];
    const dispose = createRoot((d) => {
      effect(() => {
        log.push(sum.value);
      });
      return d;
    });

    expect(log).toEqual([10]);
    a.value = 4;
    expect(log).toEqual([10, 20]); // ran ONCE, no intermediate glitch!

    dispose();
  });

  it('skips downstream effects when computed value is unchanged', () => {
    const count = signal(1);
    const isPositive = computed(() => count.value > 0);
    const runs = vi.fn();

    const dispose = createRoot((d) => {
      effect(() => {
        runs(isPositive.value);
      });
      return d;
    });

    expect(runs).toHaveBeenCalledTimes(1);
    count.value = 2;
    count.value = 99;
    expect(runs).toHaveBeenCalledTimes(1); // still positive -> skipped!
    count.value = -1;
    expect(runs).toHaveBeenCalledTimes(2);

    dispose();
  });

  it('supports batching multiple mutations into one effect run', () => {
    const first = signal('Ada');
    const last = signal('Lovelace');
    const seen: string[] = [];

    const dispose = createRoot((d) => {
      effect(() => {
        seen.push(`${first.value} ${last.value}`);
      });
      return d;
    });

    batch(() => {
      first.value = 'Grace';
      last.value = 'Hopper';
    });

    expect(seen).toEqual(['Ada Lovelace', 'Grace Hopper']);
    dispose();
  });

  it('supports deep reactive arrays & objects inside signal()', () => {
    const items = signal([
      { id: 1, title: 'A', done: false },
      { id: 2, title: 'B', done: true },
    ]);
    const remaining = computed(() => items.value.filter((x) => !x.done).length);
    const seen: number[] = [];

    const dispose = createRoot((d) => {
      effect(() => {
        seen.push(remaining.value);
      });
      return d;
    });

    expect(seen).toEqual([1]);

    // Mutate nested property
    items.value[0].done = true;
    expect(seen).toEqual([1, 0]);

    // Array push
    items.value.push({ id: 3, title: 'C', done: false });
    expect(seen).toEqual([1, 0, 1]);

    // Array splice
    items.value.splice(2, 1);
    expect(seen).toEqual([1, 0, 1, 0]);

    dispose();
  });

  it('disposes nested owners and runs cleanup callbacks on re-run and root disposal', () => {
    const toggle = signal(true);
    const cleanups: string[] = [];

    const dispose = createRoot((d) => {
      effect(() => {
        const v = toggle.value;
        onCleanup(() => cleanups.push(`owner-${v}`));
        return () => cleanups.push(`ret-${v}`);
      });
      return d;
    });

    toggle.value = false;
    expect(cleanups).toEqual(['ret-true', 'owner-true']);

    dispose();
    expect(cleanups).toEqual(['ret-true', 'owner-true', 'ret-false', 'owner-false']);
  });
});
