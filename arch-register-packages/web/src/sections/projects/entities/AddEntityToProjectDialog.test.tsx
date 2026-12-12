// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DialogContextProvider } from '@diagram-craft/app-components/Dialog';
import { AddEntityToProjectDialog } from './AddEntityToProjectDialog';

const mocks = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  entities: [] as { _uid: string; _name: string; _slug: string }[]
}));

vi.mock('../../../hooks/useEntities', () => ({
  useEntities: () => ({ data: mocks.entities })
}));

vi.mock('../../../hooks/useProjects', () => ({
  useAddProjectEntity: () => ({ mutateAsync: mocks.mutateAsync, isPending: false })
}));

let root: Root;
let container: HTMLDivElement;

const button = (label: string) =>
  [...document.querySelectorAll('button')].find(b => b.textContent === label)!;

const searchInput = () => document.querySelector('input')!;

const press = async (target: HTMLElement, key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  await act(async () => {
    target.dispatchEvent(event);
  });
  return event;
};

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.mutateAsync.mockReset();
  mocks.mutateAsync.mockResolvedValue(undefined);

  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const render = () =>
    act(async () => {
      root.render(
        <DialogContextProvider onDialogShow={() => {}} onDialogHide={() => {}}>
          <AddEntityToProjectDialog
            open
            onClose={() => {}}
            workspaceId="ws"
            projectId="p"
            projectEntityTypes={[]}
          />
        </DialogContextProvider>
      );
    });

  // The entities arrive after the dialog has mounted, as on a first fetch
  mocks.entities = [];
  await render();
  mocks.entities = [
    { _uid: 'a', _name: 'Alpha', _slug: 'alpha' },
    { _uid: 'b', _name: 'Beta', _slug: 'beta' }
  ];
  await render();

  // The dialog focuses the search field after a delay, which would otherwise steal focus mid-test
  await act(() => new Promise(resolve => setTimeout(resolve, 50)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('AddEntityToProjectDialog keyboard handling', () => {
  test('leaves Enter on Cancel to the button', async () => {
    const event = await press(button('Cancel'), 'Enter');

    expect(event.defaultPrevented).toBe(false);
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
  });

  test('adds the selected entity on Enter in the search field', async () => {
    await press(searchInput(), 'ArrowDown');
    await press(searchInput(), 'Enter');

    expect(mocks.mutateAsync).toHaveBeenCalledExactlyOnceWith({
      entity_id: 'b',
      entity_type: null
    });
  });

  test('does not add again while an add is pending', async () => {
    mocks.mutateAsync.mockReturnValue(new Promise(() => {}));

    await press(searchInput(), 'Enter');
    await press(searchInput(), 'Enter');
    await act(async () => button('Add entity').click());

    expect(mocks.mutateAsync).toHaveBeenCalledOnce();
  });

  test('moves focus along with the selection in the result list', async () => {
    const [alpha, beta] = [button('Alpha'), button('Beta')];
    alpha.focus();

    await press(alpha, 'ArrowDown');

    expect(document.activeElement).toBe(beta);
  });
});
