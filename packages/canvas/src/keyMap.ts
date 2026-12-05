import {
  AbstractAction,
  Action,
  ActionContext,
  ActionEvents,
  BaseActionArgs,
  ToggleAction
} from './action';
import { EventEmitter } from '@diagram-craft/utils/event';
import type { ActionMap } from '@diagram-craft/canvas/action';

type Alt = 'A-' | '';
type Control = 'C-' | '';
type Meta = 'M-' | '';
type Shift = 'S-' | '';
type KeyCode =
  | `Key${Uppercase<string>}`
  | 'Space'
  | 'Backspace'
  | 'Equal'
  | 'Minus'
  | 'Slash'
  | 'ArrowLeft'
  | 'ArrowRight'
  | 'ArrowUp'
  | 'ArrowDown'
  | 'BracketLeft'
  | 'BracketRight'
  | `Digit${number}`;

type KeyBinding = `${Alt}${Control}${Meta}${Shift}${KeyCode}` | KeyCode;

const ALT = 'A-';
const CTRL = 'C-';
const META = 'M-';
const SHIFT = 'S-';

export type KeyMap = Partial<Record<KeyBinding, keyof ActionMap>>;

declare global {
  namespace DiagramCraft {
    interface ActionMapExtensions
      // biome-ignore lint/suspicious/noExplicitAny: false positive
      extends Record<string, (Action<any> | ToggleAction<any>) & EventEmitter<ActionEvents>> {}
  }
}

export type Actions = {
  actionMap: Partial<ActionMap>;
  keyMap: KeyMap;
};

export type ActionMapFactory<A extends ActionContext = ActionContext> = (
  context: A
) => Partial<ActionMap>;

export type ActionName = keyof ActionMap & string;

/**
 * Combines factories into one. When several factories define the same action name, later
 * factories overwrite earlier ones. Each call of the returned function creates new actions that
 * subscribe to model events; dispose a replaced map with {@link disposeActionMap}.
 */
export const makeActionMap = <K extends ActionContext>(
  ...factories: ActionMapFactory<K>[]
): ActionMapFactory<K> => {
  return (context: K) => {
    const actions: Partial<ActionMap> = {};
    for (const factory of factories) {
      Object.assign(actions, factory(context));
    }

    Object.values(actions).forEach(action => {
      if (action instanceof AbstractAction) {
        action.bindCriteria();
      }
    });

    return actions;
  };
};

/**
 * Disposes all actions in an action map that hold subscriptions. Call this before discarding a
 * map created by {@link makeActionMap}.
 */
export const disposeActionMap = (actionMap: Partial<ActionMap>) => {
  for (const action of Object.values(actionMap)) {
    if (action instanceof AbstractAction) action.dispose();
  }
};

/**
 * Returns true if a keyboard event should be left alone by canvas keyboard handling: already
 * handled events, IME composition, events from form controls, content-editable elements and the
 * in-canvas text editor. The hidden clipboard textarea is deliberately not ignored.
 */
export const shouldIgnoreKeyEvent = (e: KeyboardEvent): boolean => {
  if (e.defaultPrevented || e.isComposing) return true;

  const target = e.target;
  if (!(target instanceof Element)) return true;

  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'select') return true;
  if (tag === 'textarea' && target.id !== 'clipboard') return true;

  if (target instanceof HTMLElement && target.isContentEditable) return true;
  if (target.closest('[contenteditable=""], [contenteditable="true"]')) return true;

  return target.classList.contains('svg-node__text');
};

/**
 * Looks up the action bound to a key event. Matching uses the physical `KeyboardEvent.code`, and
 * modifiers are prefixed in the order Alt, Control, Meta, Shift (e.g. `A-C-M-S-KeyB`).
 */
const findAction = (
  e: KeyboardEvent,
  keyMap: KeyMap,
  actionMap: Partial<ActionMap>
): Action<unknown> | undefined => {
  const actionKey: KeyBinding = `${e.altKey ? ALT : ''}${e.ctrlKey ? CTRL : ''}${e.metaKey ? META : ''}${
    e.shiftKey ? SHIFT : ''
  }${e.code as KeyCode}`;

  if (!Object.hasOwn(keyMap, actionKey)) return undefined;
  const name = keyMap[actionKey] as ActionName | undefined;
  if (name === undefined || !Object.hasOwn(actionMap, name)) return undefined;

  return actionMap[name];
};

/**
 * Executes the action bound to the key event, if any.
 *
 * @returns true if an action was enabled and executed (the event is then cancelled). Returns
 *   false, leaving the event untouched, if the event is ignored, no action is bound, or the
 *   action is disabled.
 */
export const findAndExecuteAction = (
  e: KeyboardEvent,
  actionArg: Pick<BaseActionArgs, 'point'>,
  keyMap: KeyMap,
  actionMap: Partial<ActionMap>
): boolean => {
  if (shouldIgnoreKeyEvent(e)) return false;

  const action = findAction(e, keyMap, actionMap);
  if (action === undefined) return false;

  const arg = { ...actionArg, source: 'keyboard' as const };
  if (!action.isEnabled(arg)) return false;

  action.execute(arg);

  e.preventDefault();

  return true;
};

/**
 * Returns all bindings for an action, in keymap declaration order. Callers display the first.
 */
export const findKeyBindingsForAction = (action: keyof ActionMap, keyMap: KeyMap): KeyBinding[] => {
  return Object.entries(keyMap)
    .filter(([, a]) => a === action)
    .map(([k]) => k as KeyBinding);
};

/**
 * Builds a reverse index from action name to bindings in a single pass, preserving keymap
 * declaration order (so the first entry is the one to display).
 */
export const buildKeyBindingIndex = (keyMap: KeyMap): Map<string, KeyBinding[]> => {
  const index = new Map<string, KeyBinding[]>();
  for (const [binding, action] of Object.entries(keyMap)) {
    if (!action) continue;
    const name = String(action);
    const list = index.get(name);
    if (list) list.push(binding as KeyBinding);
    else index.set(name, [binding as KeyBinding]);
  }
  return index;
};

type FormattingConfig = Record<typeof ALT | typeof CTRL | typeof META | typeof SHIFT, string>;

const FORMATTING_MAC: FormattingConfig = { [ALT]: '⌥', [CTRL]: '⌃', [META]: '⌘', [SHIFT]: '⇧' };

const FORMATTING_LINUX: FormattingConfig = {
  [ALT]: 'Alt+',
  [CTRL]: 'Ctrl+',
  [META]: 'Meta+',
  [SHIFT]: 'Shift+'
};

const FORMATTING_WINDOWS: FormattingConfig = {
  [ALT]: 'Alt+',
  [CTRL]: 'Ctrl+',
  [META]: 'Win+',
  [SHIFT]: 'Shift+'
};

const KEY_LABELS: Record<string, string> = {
  BracketRight: ']',
  BracketLeft: '[',
  Equal: '=',
  Minus: '-',
  Slash: '/',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→'
};

export const formatKeyBinding = (
  s: KeyBinding | undefined,
  platform = window.navigator.platform
) => {
  if (!s) return '';

  let formattingConfig = FORMATTING_WINDOWS;
  if (platform.indexOf('Mac') !== -1) {
    formattingConfig = FORMATTING_MAC;
  } else if (platform.indexOf('Linux') !== -1) {
    formattingConfig = FORMATTING_LINUX;
  }

  let rest: string = s;
  let modifiers = '';
  for (const m of [ALT, CTRL, META, SHIFT] as const) {
    if (rest.startsWith(m)) {
      modifiers += formattingConfig[m];
      rest = rest.slice(m.length);
    }
  }

  const label = KEY_LABELS[rest] ?? rest.replace(/^(Key|Digit)/, '');
  return modifiers + label;
};
