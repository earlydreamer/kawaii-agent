import * as React from 'react';

// 렌더러 패키지 없이 컴포넌트 하나의 상태 전환을 시험하는 최소 훅 실행기다. 자식 컴포넌트는 실행하지 않고 넘긴 props만 본다.
// React가 훅 호출을 넘기는 내부 dispatcher 자리를 쓰므로, 고정된 React 버전을 올리면 이 자리가 그대로인지 확인해야 한다.
const internals = (React as unknown as Record<string, { H: unknown }>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

type Element = React.ReactElement<Record<string, unknown>>;
interface Effect { deps?: readonly unknown[]; create: () => void | (() => void); cleanup?: void | (() => void) }

const changed = (before: readonly unknown[] | undefined, after: readonly unknown[] | undefined) =>
  !before || !after || before.length !== after.length || before.some((value, index) => !Object.is(value, after[index]));

export interface Mounted<P> {
  /** 같은 인스턴스를 새 props로 다시 렌더링한다. */
  update(props: P): void;
  unmount(): void;
  /** 안에서 일어난 상태 변경을 모아 끝난 뒤 한 번만 커밋한다. React가 한 이벤트의 갱신을 묶는 것과 같다. */
  batch(run: () => void): void;
  /** 마지막으로 커밋한 트리에서 조건에 맞는 요소들. */
  find(match: (props: Record<string, unknown>) => boolean): Element[];
  /** 지금까지 커밋한 트리. 렌더 중에 버려진 결과는 들어 있지 않다. */
  commits: React.ReactNode[];
}

export function mount<P>(component: (props: P) => React.ReactNode, initial: P): Mounted<P> {
  const slots: unknown[] = [];
  let props = initial;
  let cursor = 0;
  let rendering = false;
  let again = false;
  let batching = false;
  let dirty = false;
  let mounted = true;
  let pending: [number, Effect][] = [];
  const storeCleanups = new Map<number, { subscribe: (onChange: () => void) => () => void; read: () => unknown; value: unknown; unsubscribe: () => void }>();
  const commits: React.ReactNode[] = [];

  const slot = <T>(create: () => T): [T, number] => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = create();
    return [slots[index] as T, index];
  };
  const dispatcher = {
    useState<T>(first: T | (() => T)) {
      const [cell] = slot(() => {
        const state = { value: typeof first === 'function' ? (first as () => T)() : first, set: (_next: T | ((previous: T) => T)) => {} };
        state.set = next => {
          if (!mounted) return;
          const value = typeof next === 'function' ? (next as (previous: T) => T)(state.value) : next;
          if (Object.is(value, state.value)) return;
          state.value = value;
          if (rendering) again = true; else if (batching) dirty = true; else render();
        };
        return state;
      });
      return [cell.value, cell.set];
    },
    useRef: <T>(first: T) => slot(() => ({ current: first }))[0],
    useMemo<T>(create: () => T, deps?: readonly unknown[]) {
      const index = cursor++;
      const previous = slots[index] as { value: T; deps?: readonly unknown[] } | undefined;
      if (!previous || changed(previous.deps, deps)) {
        const next = { value: create(), deps };
        slots[index] = next;
        return next.value;
      }
      return previous.value;
    },
    useCallback<T extends (...args: never[]) => unknown>(fn: T, deps?: readonly unknown[]) {
      const index = cursor++;
      const previous = slots[index] as { fn: T; deps?: readonly unknown[] } | undefined;
      if (!previous || changed(previous.deps, deps)) {
        slots[index] = { fn, deps };
        return fn;
      }
      return previous.fn;
    },
    useSyncExternalStore<T>(subscribe: (onChange: () => void) => () => void, read: () => T) {
      const index = cursor++;
      const value = read();
      const existing = storeCleanups.get(index);
      if (!existing || existing.subscribe !== subscribe) {
        existing?.unsubscribe();
        const entry = {
          subscribe,
          read,
          value,
          unsubscribe: () => {},
        };
        entry.unsubscribe = subscribe(() => {
          if (!mounted) return;
          const next = entry.read();
          if (Object.is(next, entry.value)) return;
          entry.value = next;
          if (rendering) again = true; else if (batching) dirty = true; else render();
        });
        storeCleanups.set(index, entry);
      } else {
        existing.read = read;
        existing.value = value;
      }
      return value;
    },
    useEffect(create: Effect['create'], deps?: readonly unknown[]) {
      const index = cursor++;
      const previous = slots[index] as Effect | undefined;
      if (!previous || changed(previous.deps, deps)) pending.push([index, { create, deps, cleanup: previous?.cleanup }]);
    },
  };

  function render() {
    if (!mounted) return;
    const outer = internals.H;
    let output: React.ReactNode;
    let passes = 0;
    do {
      if (++passes > 25) throw new Error('Too many re-renders');
      again = false;
      cursor = 0;
      pending = [];
      rendering = true;
      internals.H = dispatcher;
      try { output = component(props); } finally { internals.H = outer; rendering = false; }
    } while (again);
    commits.push(output);
    for (const [index, effect] of pending.splice(0)) {
      effect.cleanup?.();
      slots[index] = effect;
      effect.cleanup = effect.create();
    }
  }

  const walk = (node: React.ReactNode, visit: (element: Element) => void): void => {
    if (Array.isArray(node)) { for (const child of node) walk(child, visit); return; }
    if (!React.isValidElement(node)) return;
    visit(node as Element);
    walk((node as Element).props.children as React.ReactNode, visit);
  };

  render();
  return {
    commits,
    update(next) { props = next; render(); },
    unmount() {
      if (!mounted) return;
      mounted = false;
      for (const entry of storeCleanups.values()) entry.unsubscribe();
      storeCleanups.clear();
      for (const cell of slots) (cell as Effect | undefined)?.cleanup?.();
    },
    batch(run) {
      batching = true;
      try { run(); } finally { batching = false; }
      if (dirty) { dirty = false; render(); }
    },
    find(match) {
      const found: Element[] = [];
      walk(commits.at(-1), element => { if (match(element.props)) found.push(element); });
      return found;
    },
  };
}
