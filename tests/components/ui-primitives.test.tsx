import { useState } from 'react';
import type { ReactElement } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Tabs } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';

/**
 * Behaviour of the six primitives this suite covers: the field controls' interactive states, the
 * shared control radius, the tab/panel id wiring and the dialog's close path.
 */

/** The utility tokens on an element, so assertions match whole class names and not substrings. */
function classTokens(element: Element): string[] {
  return (element.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
}

/** Utilities every disabled field control carries (Button sets the house disabled treatment). */
const DISABLED_TOKENS = ['disabled:cursor-not-allowed', 'disabled:opacity-60'];

/** The hover border token a non-error field paints, the next neutral step darker than border-strong. */
const HOVER_BORDER_TOKEN = 'enabled:hover:border-text-muted';

describe('field primitives — interactive states and the shared radius', () => {
  it('gives Input, Textarea and Select the disabled state, a hover border and rounded-lg', () => {
    render(
      <>
        <Input id="field-name" label="Name" />
        <Textarea id="field-about" label="About" />
        <Select id="field-category" label="Category">
          <option value="">Any</option>
        </Select>
      </>,
    );

    const controls = [
      screen.getByLabelText('Name'),
      screen.getByLabelText('About'),
      screen.getByLabelText('Category'),
    ];

    for (const control of controls) {
      expect(classTokens(control)).toEqual(
        expect.arrayContaining([
          'rounded-lg',
          'border-border-strong',
          HOVER_BORDER_TOKEN,
          'disabled:bg-surface-muted',
          ...DISABLED_TOKENS,
        ]),
      );
    }
  });

  it('suppresses the hover border on a field that shows an error', () => {
    render(
      <>
        <Input id="err-name" label="Name" error="Enter your name" />
        <Textarea id="err-about" label="About" error="Add a description" />
        <Select id="err-category" label="Category" error="Pick a category">
          <option value="">Any</option>
        </Select>
      </>,
    );

    const controls = [
      screen.getByLabelText('Name'),
      screen.getByLabelText('About'),
      screen.getByLabelText('Category'),
    ];

    for (const control of controls) {
      const tokens = classTokens(control);
      expect(tokens).toContain('border-danger-600');
      expect(tokens).not.toContain(HOVER_BORDER_TOKEN);
      expect(tokens).toEqual(expect.arrayContaining(DISABLED_TOKENS));
    }
  });

  it('themes the native checkbox with accent-brand-600 on the shared rounded-lg radius', () => {
    render(<Checkbox id="field-terms" label="Accept the terms" />);

    const checkbox = screen.getByLabelText('Accept the terms');
    const tokens = classTokens(checkbox);

    expect(tokens).toContain('rounded-lg');
    expect(tokens).toContain('accent-brand-600');
    expect(tokens).toContain('border-border-strong');
    expect(tokens).toContain(HOVER_BORDER_TOKEN);
    expect(tokens).toEqual(expect.arrayContaining(DISABLED_TOKENS));
    // `text-brand-600` and a bare `rounded` do nothing on a natively painted checkbox.
    expect(tokens).not.toContain('rounded');
    expect(tokens).not.toContain('text-brand-600');
  });

  it('keeps the danger border on an errored checkbox without the hover border', () => {
    render(<Checkbox id="field-terms" label="Accept the terms" error="You must accept the terms" />);

    const tokens = classTokens(screen.getByLabelText('Accept the terms'));

    expect(tokens).toContain('border-danger-600');
    expect(tokens).not.toContain(HOVER_BORDER_TOKEN);
  });

  it('forwards the disabled attribute to every field control', () => {
    render(
      <>
        <Input id="dis-name" label="Name" disabled />
        <Textarea id="dis-about" label="About" disabled />
        <Select id="dis-category" label="Category" disabled>
          <option value="">Any</option>
        </Select>
        <Checkbox id="dis-terms" label="Accept the terms" disabled />
      </>,
    );

    for (const label of ['Name', 'About', 'Category', 'Accept the terms']) {
      expect(screen.getByLabelText(label)).toBeDisabled();
    }
  });
});

describe('Tabs', () => {
  const TABS = [
    { id: 'order details', label: 'Order details', content: <p>First panel content</p> },
    { id: 'pri"ce', label: 'Price', content: <p>Second panel content</p> },
    { id: 'plain', label: 'Plain', content: <p>Third panel content</p> },
  ];

  it('derives DOM-safe ids so aria-controls and aria-labelledby resolve for any tab id', () => {
    render(<Tabs tabs={TABS} />);

    const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');

    expect(tabs).toHaveLength(3);
    expect(new Set(tabs.map((tab) => tab.id)).size).toBe(3);

    const panelIds = tabs.map((tab) => {
      expect(tab.id).toMatch(/^tab-[A-Za-z0-9_-]+$/);

      const panelId = tab.getAttribute('aria-controls');
      expect(panelId).toMatch(/^panel-[A-Za-z0-9_-]+$/);
      if (panelId === null) {
        throw new Error('aria-controls is missing');
      }

      const panel = document.getElementById(panelId);
      if (panel === null) {
        throw new Error(`aria-controls="${panelId}" does not resolve to an element`);
      }
      expect(panel).toHaveAttribute('role', 'tabpanel');
      expect(panel).toHaveAttribute('aria-labelledby', tab.id);

      return panelId;
    });

    // A whitespace-bearing raw id would have produced the same panel reference as another tab.
    expect(new Set(panelIds).size).toBe(3);
  });

  it('keeps two Tabs instances on one page from sharing ids', () => {
    render(
      <>
        <Tabs tabs={TABS} />
        <Tabs tabs={TABS} />
      </>,
    );

    const ids = screen.getAllByRole('tab').map((tab) => tab.id);

    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
  });

  it('gives every tab Button the shared rounded-lg radius with no rounded override', () => {
    render(<Tabs tabs={TABS} />);

    for (const tab of screen.getAllByRole('tab')) {
      const tokens = classTokens(tab);
      expect(tokens).toContain('rounded-lg');
      expect(tokens).not.toContain('rounded');
    }
  });

  it('selects the first tab and follows focus with the arrow keys', async () => {
    const user = userEvent.setup();
    render(<Tabs tabs={TABS} />);

    const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('First panel content')).toBeVisible();

    tabs[0]?.focus();
    await user.keyboard('{ArrowRight}');

    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[0]).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByText('Second panel content')).toBeVisible();
  });
});

describe('Dialog', () => {
  /** One recorded `close()` call: whether the element was still connected and still open. */
  const closeCalls: { connected: boolean; wasOpen: boolean }[] = [];

  beforeEach(() => {
    // jsdom implements neither showModal nor close; both are supplied here so the test exercises
    // the browser branch and can observe that close() runs while the element is still connected.
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      writable: true,
      value(this: HTMLDialogElement): void {
        this.setAttribute('open', '');
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      writable: true,
      value(this: HTMLDialogElement): void {
        closeCalls.push({ connected: this.isConnected, wasOpen: this.hasAttribute('open') });
        this.removeAttribute('open');
      },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    closeCalls.length = 0;
  });

  /** A parent that owns the dialog's open state, plus a control that closes it behind its back. */
  function DialogHarness(): ReactElement {
    const [open, setOpen] = useState(false);

    return (
      <div>
        <button type="button" onClick={() => setOpen(true)}>
          Open dialog
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Close from outside
        </button>
        <Dialog open={open} onOpenChange={setOpen} title="Confirm action">
          <p>Dialog body</p>
        </Dialog>
      </div>
    );
  }

  /** Opens the harness dialog and returns the opened dialog element. */
  function openDialog(): HTMLElement {
    render(<DialogHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open dialog' }));
    return screen.getByRole('dialog');
  }

  it('renders nothing while closed', () => {
    render(<DialogHarness />);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens through showModal, labelled by its title', () => {
    const dialog = openDialog();

    expect(dialog).toHaveAttribute('open');
    expect(dialog).toHaveAccessibleName('Confirm action');
  });

  it('closes through the platform close() path when the close button is used', async () => {
    const user = userEvent.setup();
    openDialog();

    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(closeCalls).toEqual([{ connected: true, wasOpen: true }]);
  });

  it('closes through close() on Escape and keeps the native cancel prevented', () => {
    const dialog = openDialog();
    const cancel = new Event('cancel', { cancelable: true });

    fireEvent(dialog, cancel);

    expect(cancel.defaultPrevented).toBe(true);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(closeCalls).toEqual([{ connected: true, wasOpen: true }]);
  });

  it('closes through close() on a backdrop click but not on content clicks', () => {
    const dialog = openDialog();

    fireEvent.click(screen.getByText('Dialog body'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(closeCalls).toHaveLength(0);

    fireEvent.click(dialog);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(closeCalls).toEqual([{ connected: true, wasOpen: true }]);
  });

  it('closes through close() as well when the parent flips open to false itself', () => {
    openDialog();

    fireEvent.click(screen.getByRole('button', { name: 'Close from outside' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(closeCalls).toHaveLength(1);
    expect(closeCalls[0]?.wasOpen).toBe(true);
  });
});
