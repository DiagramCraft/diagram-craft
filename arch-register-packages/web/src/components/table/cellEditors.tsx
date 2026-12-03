import { useRef, useState, type ComponentType, type KeyboardEvent } from 'react';
import { decodeDurationText, encodeDurationText } from '../../utils/durationFormat';
import styles from './CellEditor.module.css';
import type { EditNav } from './useCellEditing';

export type EditorOption = { value: string; label: string };

// What an editor reports when the user finishes: a parsed value, or a parse error (e.g. "abc" in a
// number editor). Validation of the parsed value against the column's `validate` happens outside.
export type EditResult<V = unknown> = { value: V } | { error: string };

export type CellEditorProps<V = unknown> = {
  // Committed value of the cell
  value: V;
  // Set when editing started by typing a character; replaces the current content
  seed?: string;
  options?: EditorOption[];
  // Validation error from the last commit attempt
  error?: string | null;
  onCommit: (result: EditResult<V>, nav: EditNav) => void;
  onCancel: () => void;
};

export type CellEditor<V = unknown> = {
  Editor: ComponentType<CellEditorProps<V>>;
  // Turns pasted text into a value (or a parse error) without opening the editor. Editors without
  // `parse` cannot receive pasted values.
  parse?: (raw: string, context: { options?: EditorOption[]; value: V }) => EditResult<V>;
};

const nav = (ev: KeyboardEvent): EditNav =>
  ev.key === 'Enter' ? (ev.shiftKey ? 'up' : 'down') : ev.shiftKey ? 'left' : 'right';

// Shared by the text-like editors: a bare <input> holding a string draft that is parsed on commit.
// Enter/Tab commit and move, Escape cancels, blur commits.
const createInputEditor = <V,>(config: {
  type?: string;
  inputMode?: 'decimal';
  format: (value: V) => string;
  parse: (raw: string) => EditResult<V>;
}): CellEditor<V> => ({
  parse: raw => config.parse(raw),
  Editor: ({ value, seed, error, onCommit, onCancel }) => {
    const [draft, setDraft] = useState(seed ?? config.format(value));
    const ref = useRef<HTMLInputElement>(null);
    return (
      <input
        ref={ref}
        autoFocus
        className={styles.input}
        type={config.type ?? 'text'}
        inputMode={config.inputMode}
        value={draft}
        aria-invalid={error ? true : undefined}
        title={error ?? undefined}
        onChange={ev => setDraft(ev.target.value)}
        onFocus={ev => {
          // Seeded edits continue after the typed character; others place the caret at the end
          const end = ev.target.value.length;
          ev.target.setSelectionRange(end, end);
        }}
        onBlur={() => onCommit(config.parse(draft), 'blur')}
        onKeyDown={ev => {
          if (ev.key === 'Enter' || ev.key === 'Tab') {
            ev.preventDefault();
            onCommit(config.parse(draft), nav(ev));
          } else if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            onCancel();
          }
        }}
      />
    );
  }
});

const text = createInputEditor<string | null>({
  format: v => v ?? '',
  parse: raw => ({ value: raw })
});

const number = createInputEditor<number | null>({
  inputMode: 'decimal',
  format: v => (v === null || v === undefined ? '' : String(v)),
  parse: raw => {
    const trimmed = raw.trim();
    if (trimmed === '') return { value: null };
    const n = Number(trimmed);
    return Number.isFinite(n) ? { value: n } : { error: 'Not a number' };
  }
});

const date = createInputEditor<string | null>({
  type: 'date',
  format: v => v ?? '',
  parse: raw => ({ value: raw === '' ? null : raw })
});

// Commits on selection, like picking from a dropdown in a spreadsheet
const matchOption = (raw: string, options: EditorOption[] = []): EditorOption | undefined => {
  const needle = raw.trim().toLowerCase();
  return options.find(
    o => o.value.toLowerCase() === needle || o.label.trim().toLowerCase() === needle
  );
};

const select: CellEditor<string | null> = {
  parse: (raw, { options }) => {
    if (raw.trim() === '') return { value: null };
    const match = matchOption(raw, options);
    return match ? { value: match.value } : { error: `'${raw.trim()}' is not a valid option` };
  },
  Editor: ({ value, options = [], onCommit, onCancel }) => (
    <select
      autoFocus
      className={styles.input}
      value={value ?? ''}
      onChange={ev => onCommit({ value: ev.target.value === '' ? null : ev.target.value }, 'none')}
      onBlur={() => onCancel()}
      onKeyDown={ev => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          ev.stopPropagation();
          onCancel();
        } else if (ev.key === 'Tab') {
          ev.preventDefault();
          onCommit({ value: value ?? null }, nav(ev));
        }
      }}
    >
      <option value="" />
      {options.map(o => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
};

const TRUE_WORDS = new Set(['true', 'yes', 'y', '1', 'x', '✓']);
const FALSE_WORDS = new Set(['false', 'no', 'n', '0']);

const boolean: CellEditor<boolean | null> = {
  parse: raw => {
    const word = raw.trim().toLowerCase();
    if (word === '') return { value: null };
    if (TRUE_WORDS.has(word)) return { value: true };
    if (FALSE_WORDS.has(word)) return { value: false };
    return { error: 'Not a yes/no value' };
  },
  Editor: ({ value, onCommit, onCancel }) => (
    <input
      autoFocus
      type="checkbox"
      className={styles.checkbox}
      checked={value === true}
      onChange={ev => onCommit({ value: ev.target.checked }, 'none')}
      onBlur={() => onCancel()}
      onKeyDown={ev => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          ev.stopPropagation();
          onCancel();
        } else if (ev.key === 'Enter' || ev.key === 'Tab') {
          ev.preventDefault();
          onCommit({ value: value === true }, nav(ev));
        }
      }}
    />
  )
};

// Searchable single choice from `options` (references, principals). Typing filters the list; Enter
// or a click commits the highlighted option; an empty draft clears the value.
const reference: CellEditor<string | null> = {
  parse: (raw, { options }) => {
    if (raw.trim() === '') return { value: null };
    const match = matchOption(raw, options);
    return match ? { value: match.value } : { error: `'${raw.trim()}' was not found` };
  },
  Editor: ({ value, seed, options = [], error, onCommit, onCancel }) => {
    const current = options.find(o => o.value === value);
    const [draft, setDraft] = useState(seed ?? current?.label ?? value ?? '');
    const [searching, setSearching] = useState(seed !== undefined);
    const [active, setActive] = useState<number | null>(null);
    const needle = searching ? draft.trim().toLowerCase() : '';
    const filtered = options.filter(o => o.label.toLowerCase().includes(needle)).slice(0, 50);
    const highlighted = active ?? (searching ? -1 : filtered.findIndex(o => o.value === value));
    const commitDraft = (navigation: EditNav) => {
      const selected = active === null ? undefined : filtered[active];
      if (selected) return onCommit({ value: selected.value }, navigation);
      if (!searching) return onCommit({ value }, navigation);
      if (draft.trim() === '') return onCommit({ value: null }, navigation);
      const choice =
        matchOption(draft, options) ?? (filtered.length === 1 ? filtered[0] : undefined);
      if (choice) return onCommit({ value: choice.value }, navigation);
      onCommit(
        {
          error:
            filtered.length > 1 ? 'Choose a matching option' : `'${draft.trim()}' was not found`
        },
        navigation
      );
    };
    return (
      <div className={styles.popoverHost}>
        <input
          autoFocus
          className={styles.input}
          role="combobox"
          aria-expanded
          aria-invalid={error ? true : undefined}
          title={error ?? undefined}
          value={draft}
          onChange={ev => {
            setDraft(ev.target.value);
            setSearching(true);
            setActive(null);
          }}
          onFocus={ev => {
            const end = ev.target.value.length;
            ev.target.setSelectionRange(end, end);
          }}
          onBlur={() => onCancel()}
          onKeyDown={ev => {
            if (ev.key === 'ArrowDown') {
              ev.preventDefault();
              setActive(Math.min(highlighted + 1, filtered.length - 1));
            } else if (ev.key === 'ArrowUp') {
              ev.preventDefault();
              setActive(Math.max(highlighted - 1, 0));
            } else if (ev.key === 'Enter' || ev.key === 'Tab') {
              ev.preventDefault();
              commitDraft(nav(ev));
            } else if (ev.key === 'Escape') {
              ev.preventDefault();
              ev.stopPropagation();
              onCancel();
            }
          }}
        />
        <div className={styles.popover} role="listbox" tabIndex={-1}>
          {filtered.length === 0 && <div className={styles.popoverEmpty}>No matches</div>}
          {filtered.map((o, i) => (
            <div
              key={o.value}
              role="option"
              tabIndex={-1}
              aria-selected={i === highlighted}
              data-active={i === highlighted ? '' : undefined}
              className={styles.popoverItem}
              // mousedown (not click) so the input's blur does not discard the choice first
              onMouseDown={ev => {
                ev.preventDefault();
                onCommit({ value: o.value }, 'none');
              }}
            >
              {o.label}
            </div>
          ))}
        </div>
      </div>
    );
  }
};

const splitList = (raw: string) =>
  raw
    .split(/[,;\n]/)
    .map(part => part.trim())
    .filter(Boolean);

// Several choices from `options`. Arrow keys move, Space toggles, Enter/Tab/blur commit.
const multiselect: CellEditor<string[] | null> = {
  parse: (raw, { options }) => {
    const parts = splitList(raw);
    if (parts.length === 0) return { value: null };
    const values: string[] = [];
    for (const part of parts) {
      const match = matchOption(part, options);
      if (!match) return { error: `'${part}' is not a valid option` };
      if (!values.includes(match.value)) values.push(match.value);
    }
    return { value: values };
  },
  Editor: ({ value, options = [], onCommit, onCancel }) => {
    const [selected, setSelected] = useState<string[]>(value ?? []);
    const [active, setActive] = useState(0);
    const result = (): EditResult<string[] | null> => ({
      value: selected.length === 0 ? null : selected
    });
    const toggle = (optionValue: string) =>
      setSelected(prev =>
        prev.includes(optionValue) ? prev.filter(v => v !== optionValue) : [...prev, optionValue]
      );
    return (
      <div className={styles.popoverHost}>
        <div
          tabIndex={0}
          ref={el => el?.focus()}
          role="listbox"
          aria-multiselectable
          className={styles.input}
          onBlur={() => onCommit(result(), 'blur')}
          onKeyDown={ev => {
            if (ev.key === 'ArrowDown') {
              ev.preventDefault();
              setActive(a => Math.min(a + 1, options.length - 1));
            } else if (ev.key === 'ArrowUp') {
              ev.preventDefault();
              setActive(a => Math.max(a - 1, 0));
            } else if (ev.key === ' ') {
              ev.preventDefault();
              const o = options[active];
              if (o) toggle(o.value);
            } else if (ev.key === 'Enter' || ev.key === 'Tab') {
              ev.preventDefault();
              onCommit(result(), nav(ev));
            } else if (ev.key === 'Escape') {
              ev.preventDefault();
              ev.stopPropagation();
              onCancel();
            }
          }}
        >
          {selected.map(v => options.find(o => o.value === v)?.label ?? v).join(', ')}
        </div>
        <div className={styles.popover} role="listbox" tabIndex={-1} aria-multiselectable>
          {options.map((o, i) => (
            <div
              key={o.value}
              role="option"
              tabIndex={-1}
              aria-selected={selected.includes(o.value)}
              data-active={i === active ? '' : undefined}
              className={styles.popoverItem}
              onMouseDown={ev => {
                ev.preventDefault();
                setActive(i);
                toggle(o.value);
              }}
            >
              <input type="checkbox" readOnly tabIndex={-1} checked={selected.includes(o.value)} />{' '}
              {o.label}
            </div>
          ))}
        </div>
      </div>
    );
  }
};

type CurrencyValue = { amount: number; currency: string } | null;

const parseCurrency = (
  raw: string,
  fallbackCurrency: string | undefined
): EditResult<CurrencyValue> => {
  const trimmed = raw.trim();
  if (trimmed === '') return { value: null };
  const match = /^(-?[\d\s.,]+?)\s*([A-Za-z]{3})?$/.exec(trimmed);
  if (!match) return { error: "Use '<amount> <currency>', e.g. 1200 EUR" };
  const amount = Number(match[1]!.replace(/\s/g, '').replace(',', '.'));
  const currency = (match[2] ?? fallbackCurrency)?.toUpperCase();
  if (!Number.isFinite(amount)) return { error: 'Not a number' };
  if (!currency) return { error: 'Currency is missing' };
  return { value: { amount, currency } };
};

const currency: CellEditor<CurrencyValue> = {
  parse: (raw, { options, value }) => parseCurrency(raw, value?.currency ?? options?.[0]?.value),
  Editor: ({ value, seed, options, error, onCommit, onCancel }) => {
    const [draft, setDraft] = useState(seed ?? (value ? `${value.amount} ${value.currency}` : ''));
    const fallback = value?.currency ?? options?.[0]?.value;
    return (
      <input
        autoFocus
        className={styles.input}
        inputMode="decimal"
        value={draft}
        aria-invalid={error ? true : undefined}
        title={error ?? undefined}
        onChange={ev => setDraft(ev.target.value)}
        onFocus={ev => {
          const end = ev.target.value.length;
          ev.target.setSelectionRange(end, end);
        }}
        onBlur={() => onCommit(parseCurrency(draft, fallback), 'blur')}
        onKeyDown={ev => {
          if (ev.key === 'Enter' || ev.key === 'Tab') {
            ev.preventDefault();
            onCommit(parseCurrency(draft, fallback), nav(ev));
          } else if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            onCancel();
          }
        }}
      />
    );
  }
};

type DurationValue = { amount: number; unit: string } | null;

const duration = createInputEditor<DurationValue>({
  format: v => (v ? encodeDurationText({ amount: v.amount, unit: v.unit as never }) : ''),
  parse: raw => {
    if (raw.trim() === '') return { value: null };
    const decoded = decodeDurationText(raw);
    return decoded ? { value: decoded } : { error: "Use '<amount> <unit>', e.g. 3 months" };
  }
});

// Add editors for new cell types with `registerCellEditor`, or pass a CellEditor object directly as
// a column's `meta.editor`.
// biome-ignore lint/suspicious/noExplicitAny: the registry holds editors for different value types
const registry: Record<string, CellEditor<any>> = {
  text,
  number,
  date,
  select,
  boolean,
  reference,
  principal: reference,
  multiselect,
  currency,
  duration
};

// biome-ignore lint/suspicious/noExplicitAny: see registry
export const registerCellEditor = (type: string, editor: CellEditor<any>) => {
  registry[type] = editor;
};

export const resolveCellEditor = (
  editor: string | CellEditor | undefined
): CellEditor | undefined => (typeof editor === 'string' ? registry[editor] : editor);
