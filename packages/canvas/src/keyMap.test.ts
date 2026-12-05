// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  buildKeyBindingIndex,
  disposeActionMap,
  findAndExecuteAction,
  findKeyBindingsForAction,
  formatKeyBinding,
  makeActionMap,
  shouldIgnoreKeyEvent,
  type KeyMap
} from './keyMap';
import { AbstractAction, ActionCriteria, type ActionContext } from './action';
import { EventEmitter } from '@diagram-craft/utils/event';
import type { ModelStateEvents } from './modelState';
import { $tStr } from '@diagram-craft/utils/localize';

describe('formatKeyBinding', () => {
  it('returns empty string for undefined input', () => {
    const result = formatKeyBinding(undefined, 'Windows');
    expect(result).toBe('');
  });

  it('formats key binding for Windows platform', () => {
    const result = formatKeyBinding('C-S-KeyA', 'Windows');
    expect(result).toBe('Ctrl+Shift+A');
  });

  it('formats key binding for Mac platform', () => {
    const result = formatKeyBinding('C-S-KeyA', 'Mac');
    expect(result).toBe('⌃⇧A');
  });

  it('formats key binding for Linux platform', () => {
    const result = formatKeyBinding('C-S-KeyA', 'Linux');
    expect(result).toBe('Ctrl+Shift+A');
  });

  it('formats key binding without modifiers', () => {
    const result = formatKeyBinding('KeyA', 'Windows');
    expect(result).toBe('A');
  });

  it('formats key binding with digit key', () => {
    const result = formatKeyBinding('Digit1', 'Windows');
    expect(result).toBe('1');
  });

  it('formats key binding with all modifiers', () => {
    const result = formatKeyBinding('A-C-M-S-KeyA', 'Mac');
    expect(result).toBe('⌥⌃⌘⇧A');
  });

  it('formats punctuation and arrow keys', () => {
    expect(formatKeyBinding('M-Equal', 'Mac')).toBe('⌘=');
    expect(formatKeyBinding('M-Minus', 'Mac')).toBe('⌘-');
    expect(formatKeyBinding('M-Slash', 'Mac')).toBe('⌘/');
    expect(formatKeyBinding('BracketLeft', 'Mac')).toBe('[');
    expect(formatKeyBinding('BracketRight', 'Mac')).toBe(']');
    expect(formatKeyBinding('ArrowUp', 'Mac')).toBe('↑');
    expect(formatKeyBinding('ArrowDown', 'Mac')).toBe('↓');
    expect(formatKeyBinding('ArrowLeft', 'Mac')).toBe('←');
    expect(formatKeyBinding('ArrowRight', 'Mac')).toBe('→');
  });
});

describe('findKeyBindingsForAction', () => {
  it('returns an empty array when no key bindings match the action', () => {
    const keyMap = { 'C-S-KeyA': 'someAction' };
    const result = findKeyBindingsForAction('anotherAction', keyMap);
    expect(result).toEqual([]);
  });

  it('returns the correct key binding for a single match', () => {
    const keyMap = { 'C-S-KeyA': 'someAction' };
    const result = findKeyBindingsForAction('someAction', keyMap);
    expect(result).toEqual(['C-S-KeyA']);
  });

  it('returns all key bindings that match the action', () => {
    const keyMap = { 'C-S-KeyA': 'someAction', 'A-C-KeyB': 'someAction' };
    const result = findKeyBindingsForAction('someAction', keyMap);
    expect(result).toEqual(['C-S-KeyA', 'A-C-KeyB']);
  });

  it('handles an empty key map', () => {
    const keyMap = {};
    const result = findKeyBindingsForAction('someAction', keyMap);
    expect(result).toEqual([]);
  });

  it('returns an empty array when action is not in key map', () => {
    const keyMap = { 'C-S-KeyA': 'someAction' };
    const result = findKeyBindingsForAction('nonExistentAction', keyMap);
    expect(result).toEqual([]);
  });
});

describe('buildKeyBindingIndex', () => {
  it('groups bindings by action preserving order', () => {
    const keyMap = {
      'C-S-KeyA': 'one',
      KeyB: 'two',
      'A-C-KeyB': 'one'
    } as KeyMap;
    const index = buildKeyBindingIndex(keyMap);
    expect(index.get('one')).toEqual(['C-S-KeyA', 'A-C-KeyB']);
    expect(index.get('two')).toEqual(['KeyB']);
    expect(index.get('three')).toBeUndefined();
  });
});

const keyEvent = (init: KeyboardEventInit, target?: EventTarget) => {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  if (target) Object.defineProperty(e, 'target', { value: target });
  return e;
};

describe('shouldIgnoreKeyEvent', () => {
  const dispatchOn = (el: Element, init: KeyboardEventInit = {}) => {
    document.body.appendChild(el);
    let result = false;
    el.addEventListener('keydown', e => (result = shouldIgnoreKeyEvent(e as KeyboardEvent)), {
      once: true
    });
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    el.remove();
    return result;
  };

  it('ignores input and select but not plain elements', () => {
    expect(dispatchOn(document.createElement('input'))).toBe(true);
    expect(dispatchOn(document.createElement('select'))).toBe(true);
    expect(dispatchOn(document.createElement('div'))).toBe(false);
  });

  it('ignores textarea except the clipboard one', () => {
    expect(dispatchOn(document.createElement('textarea'))).toBe(true);
    const clipboard = document.createElement('textarea');
    clipboard.id = 'clipboard';
    expect(dispatchOn(clipboard)).toBe(false);
  });

  it('ignores content-editable elements and their descendants', () => {
    const outer = document.createElement('div');
    outer.setAttribute('contenteditable', 'true');
    const inner = document.createElement('span');
    outer.appendChild(inner);
    expect(dispatchOn(outer)).toBe(true);
    document.body.appendChild(outer);
    let result = false;
    inner.addEventListener('keydown', e => (result = shouldIgnoreKeyEvent(e as KeyboardEvent)));
    inner.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }));
    outer.remove();
    expect(result).toBe(true);
  });

  it('ignores the in-canvas text editor', () => {
    const el = document.createElement('div');
    el.className = 'svg-node__text';
    expect(dispatchOn(el)).toBe(true);
  });

  it('ignores composing and already-cancelled events', () => {
    expect(dispatchOn(document.createElement('div'), { isComposing: true })).toBe(true);
    const e = keyEvent({ code: 'KeyB' }, document.body);
    e.preventDefault();
    expect(shouldIgnoreKeyEvent(e)).toBe(true);
  });

  it('does not throw for document-targeted events', () => {
    expect(() => shouldIgnoreKeyEvent(keyEvent({ code: 'KeyB' }, document))).not.toThrow();
  });
});

describe('findAndExecuteAction', () => {
  const makeAction = (enabled: boolean) => ({
    execute: vi.fn(),
    isEnabled: vi.fn(() => enabled)
  });
  // biome-ignore lint/suspicious/noExplicitAny: test doubles
  const asMap = (m: Record<string, unknown>) => m as any;

  it('executes enabled action with same args as isEnabled and cancels event', () => {
    const action = makeAction(true);
    const e = keyEvent({ code: 'KeyB', metaKey: true }, document.body);
    const handled = findAndExecuteAction(
      e,
      { point: { x: 1, y: 2 } },
      { 'M-KeyB': 'bold' } as KeyMap,
      asMap({ bold: action })
    );
    expect(handled).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    const arg = { point: { x: 1, y: 2 }, source: 'keyboard' };
    expect(action.isEnabled).toHaveBeenCalledWith(arg);
    expect(action.execute).toHaveBeenCalledWith(arg);
  });

  it('does not execute or cancel for a disabled action', () => {
    const action = makeAction(false);
    const e = keyEvent({ code: 'KeyB', metaKey: true }, document.body);
    const handled = findAndExecuteAction(
      e,
      {},
      { 'M-KeyB': 'bold' } as KeyMap,
      asMap({ bold: action })
    );
    expect(handled).toBe(false);
    expect(e.defaultPrevented).toBe(false);
    expect(action.execute).not.toHaveBeenCalled();
  });

  it('returns false for missing binding and missing action', () => {
    const e = keyEvent({ code: 'KeyB' }, document.body);
    expect(findAndExecuteAction(e, {}, {}, asMap({}))).toBe(false);
    expect(findAndExecuteAction(e, {}, { KeyB: 'missing' } as KeyMap, asMap({}))).toBe(false);
  });

  it('does not run an action registered as "undefined" for an unbound key', () => {
    const action = makeAction(true);
    const e = keyEvent({ code: 'KeyZ' }, document.body);
    expect(findAndExecuteAction(e, {}, {}, asMap({ undefined: action }))).toBe(false);
    expect(action.execute).not.toHaveBeenCalled();
  });

  it('ignores events from focused controls', () => {
    const action = makeAction(true);
    const input = document.createElement('input');
    const e = keyEvent({ code: 'KeyB' }, input);
    expect(findAndExecuteAction(e, {}, { KeyB: 'bold' } as KeyMap, asMap({ bold: action }))).toBe(
      false
    );
    expect(action.execute).not.toHaveBeenCalled();
  });
});

describe('makeActionMap', () => {
  type Ctx = ActionContext & { value: boolean };

  const makeContext = (): Ctx => {
    const model = new EventEmitter<ModelStateEvents>();
    return { model: model as unknown as ActionContext['model'], value: true };
  };

  const evaluations = { count: 0 };

  class ProbeAction extends AbstractAction<undefined, Ctx> {
    name = $tStr('action.NOOP.name', 'probe');
    execute() {}
    getCriteria(context: Ctx) {
      return ActionCriteria.Simple(() => {
        evaluations.count++;
        return context.value;
      });
    }
  }

  it('binds criteria initially', () => {
    evaluations.count = 0;
    const ctx = makeContext();
    makeActionMap<Ctx>(() => ({ probe: new ProbeAction(ctx) }) as never)(ctx);
    expect(evaluations.count).toBe(1);
  });

  it('lets later factories overwrite earlier ones', () => {
    const ctx = makeContext();
    const first = new ProbeAction(ctx);
    const second = new ProbeAction(ctx);
    const map = makeActionMap<Ctx>(
      () => ({ probe: first }) as never,
      () => ({ probe: second }) as never
    )(ctx);
    expect((map as Record<string, unknown>).probe).toBe(second);
  });

  it('stops reacting to model events after disposeActionMap', () => {
    const ctx = makeContext();
    const factory = makeActionMap<Ctx>(() => ({ probe: new ProbeAction(ctx) }) as never);

    evaluations.count = 0;
    const old = factory(ctx);
    expect(evaluations.count).toBe(1);

    disposeActionMap(old);
    factory(ctx);
    evaluations.count = 0;

    // biome-ignore lint/suspicious/noExplicitAny: test emit
    (ctx.model as any).emit('activeDiagramChange', {});
    // Only the new map's action rebinds
    expect(evaluations.count).toBe(1);
  });
});
