// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TimelineStrip, type AsOfMarker } from './TimelineStrip';

const click = (element: Element) =>
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

const findButton = (text: string) =>
  [...document.querySelectorAll('button')].find(b => b.textContent?.includes(text));

describe('TimelineStrip marker clusters', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onSelect = vi.fn();

  const renderAndClickCluster = async (markers: AsOfMarker[]) => {
    await act(async () => {
      root.render(
        <TimelineStrip markers={markers} onSelect={onSelect} onClear={vi.fn()} onClose={vi.fn()} />
      );
    });
    const clusters = container.querySelectorAll('[class*="markerGroup"]');
    expect(clusters).toHaveLength(1);
    await click(clusters[0]!);
  };

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    onSelect.mockClear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });

  test('offers every date in a cluster and selects the chosen one', async () => {
    await renderAndClickCluster([
      { date: '2027-01-07', type: 'future_update', count: 1 },
      { date: '2027-01-05', type: 'future_update', count: 1 }
    ]);

    expect(onSelect).not.toHaveBeenCalled();
    expect(findButton('Jan 5, 2027')).toBeDefined();

    await click(findButton('Jan 7, 2027')!);

    expect(onSelect).toHaveBeenCalledExactlyOnceWith('2027-01-07');
    expect(findButton('Jan 5, 2027')).toBeUndefined();
  });

  test('selects directly when the cluster has a single date', async () => {
    await renderAndClickCluster([
      { date: '2027-01-05', type: 'future_update', count: 1 },
      { date: '2027-01-05', type: 'saved_version', count: 1 }
    ]);

    expect(onSelect).toHaveBeenCalledExactlyOnceWith('2027-01-05');
    expect(findButton('Jan 5, 2027')).toBeUndefined();
  });
});
