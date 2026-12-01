// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import { registerCellEditor, resolveCellEditor, type CellEditor } from './cellEditors';

const props = { onCommit: () => {}, onCancel: () => {} };

describe('cell editor registry', () => {
  test('resolves built-in editors by key', () => {
    for (const key of ['text', 'number', 'date', 'select', 'boolean']) {
      expect(resolveCellEditor(key)).toBeDefined();
    }
    expect(resolveCellEditor('nope')).toBeUndefined();
  });

  test('passes editor objects through and supports registration', () => {
    const custom: CellEditor = { Editor: () => <b>custom</b> };
    expect(resolveCellEditor(custom)).toBe(custom);
    registerCellEditor('custom', custom);
    expect(resolveCellEditor('custom')).toBe(custom);
  });

  test('text editor starts from the value, or the seed when given', () => {
    const { Editor } = resolveCellEditor('text')!;
    expect(renderToStaticMarkup(<Editor value="Ada" {...props} />)).toContain('value="Ada"');
    expect(renderToStaticMarkup(<Editor value="Ada" seed="x" {...props} />)).toContain('value="x"');
  });

  test('number editor formats null as empty and flags errors', () => {
    const { Editor } = resolveCellEditor('number')!;
    expect(renderToStaticMarkup(<Editor value={null} {...props} />)).toContain('value=""');
    expect(renderToStaticMarkup(<Editor value={4} error="Bad" {...props} />)).toContain(
      'aria-invalid="true"'
    );
  });

  test('select editor renders options', () => {
    const { Editor } = resolveCellEditor('select')!;
    const html = renderToStaticMarkup(
      <Editor
        value="b"
        options={[
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' }
        ]}
        {...props}
      />
    );
    expect(html).toContain('>A</option>');
    expect(html).toContain('>B</option>');
  });
});

describe('reference editor keyboard commits', () => {
  test.each([
    { key: 'Tab', value: 'b', seed: undefined, expected: { value: 'b' }, direction: 'right' },
    { key: 'Enter', value: 'b', seed: undefined, expected: { value: 'b' }, direction: 'down' },
    {
      key: 'Tab',
      value: 'unlisted',
      seed: undefined,
      expected: { value: 'unlisted' },
      direction: 'right'
    },
    { key: 'Enter', value: 'a', seed: 'Beta', expected: { value: 'b' }, direction: 'down' }
  ])(
    'commits $expected.value on $key with an initial value of $value',
    ({ key, value, seed, expected, direction }) => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      const host = document.createElement('div');
      document.body.append(host);
      const root = createRoot(host);
      const { Editor } = resolveCellEditor('reference')!;
      const onCommit = vi.fn();
      try {
        act(() =>
          root.render(
            <Editor
              {...props}
              value={value}
              seed={seed}
              options={[
                { value: 'a', label: 'Alpha Beta' },
                { value: 'b', label: 'Beta' }
              ]}
              onCommit={onCommit}
            />
          )
        );
        act(() => {
          host
            .querySelector('input')!
            .dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        });
        expect(onCommit).toHaveBeenCalledWith(expected, direction);
      } finally {
        act(() => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
      }
    }
  );
});

describe('cell editor parse (paste)', () => {
  const options = [
    { value: 'a', label: 'Alpha' },
    { value: 'b', label: 'Beta' }
  ];
  const parse = (key: string, raw: string, value: unknown = null) =>
    resolveCellEditor(key)!.parse!(raw, { options, value });

  test('number', () => {
    expect(parse('number', ' 4.5 ')).toEqual({ value: 4.5 });
    expect(parse('number', '')).toEqual({ value: null });
    expect(parse('number', 'abc')).toEqual({ error: 'Not a number' });
  });

  test('select and reference match by value or label, case-insensitively', () => {
    for (const key of ['select', 'reference', 'principal']) {
      expect(parse(key, 'beta')).toEqual({ value: 'b' });
      expect(parse(key, 'a')).toEqual({ value: 'a' });
      expect(parse(key, '')).toEqual({ value: null });
      expect(parse(key, 'zzz')).toHaveProperty('error');
    }
  });

  test('boolean', () => {
    expect(parse('boolean', 'Yes')).toEqual({ value: true });
    expect(parse('boolean', '0')).toEqual({ value: false });
    expect(parse('boolean', 'maybe')).toHaveProperty('error');
  });

  test('multiselect splits on commas and de-duplicates', () => {
    expect(parse('multiselect', 'Alpha, b, alpha')).toEqual({ value: ['a', 'b'] });
    expect(parse('multiselect', '')).toEqual({ value: null });
    expect(parse('multiselect', 'Alpha, nope')).toHaveProperty('error');
  });

  test('currency uses the given or existing currency', () => {
    expect(parse('currency', '1200 eur')).toEqual({ value: { amount: 1200, currency: 'EUR' } });
    expect(parse('currency', '50', { amount: 1, currency: 'SEK' })).toEqual({
      value: { amount: 50, currency: 'SEK' }
    });
    expect(parse('currency', 'abc')).toHaveProperty('error');
  });

  test('duration', () => {
    expect(parse('duration', '3 months')).toEqual({ value: { amount: 3, unit: 'months' } });
    expect(parse('duration', '3 parsecs')).toHaveProperty('error');
  });
});
