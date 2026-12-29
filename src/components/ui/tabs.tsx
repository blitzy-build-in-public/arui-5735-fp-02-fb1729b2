'use client';

import { useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactElement, ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

export type TabItem = {
  id: string;
  label: string;
  content: ReactNode;
};

export type TabsProps = {
  tabs: TabItem[];
  defaultTab?: string;
  className?: string;
};

/**
 * Reduces a caller-supplied tab id to the characters a DOM `id` and an `aria-*` IDREF may carry, so
 * an id holding whitespace, a quote or other punctuation still yields a single valid token.
 */
function toDomToken(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '-');
}

/**
 * Renders a tabbed section: a `tablist` of `Button` instances carrying `role="tab"` above one
 * `tabpanel` per item.
 *
 * - `defaultTab` selects the tab that starts active and defaults to the first tab; an unknown id
 *   falls back to the first tab, so the selection is never empty.
 * - The tabs use a roving tabindex — the selected tab is `tabIndex={0}` and every other is `-1`.
 *   `ArrowRight` and `ArrowLeft` move between tabs with wraparound, and `Home`/`End` jump to the
 *   first and last tab. Selection follows focus: moving focus also activates the tab.
 * - Every tab and panel carries a DOM-safe id derived from the tab id —
 *   `tab-<instance>-<index>-<token>` and `panel-<instance>-<index>-<token>` — where `<instance>` is
 *   a per-component `useId` prefix, `<index>` is the tab's position and `<token>` is the tab id
 *   reduced to `[A-Za-z0-9_-]`. A raw id holding whitespace, quotes or punctuation therefore still
 *   gives one valid token, and the position keeps two raw ids that reduce to the same token
 *   distinct. Each tab's `aria-controls` resolves to exactly its panel's id and that panel's
 *   `aria-labelledby` points back at the tab; the inactive panels carry the `hidden` attribute
 *   rather than being unmounted.
 */
export function Tabs({ tabs, defaultTab, className }: TabsProps): ReactElement {
  const [selected, setSelected] = useState<string>(() => {
    const first = tabs[0]?.id ?? '';
    return defaultTab !== undefined && tabs.some((tab) => tab.id === defaultTab)
      ? defaultTab
      : first;
  });
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const instanceId = toDomToken(useId());
  const items = tabs.map((tab, index) => {
    const token = toDomToken(tab.id);
    return {
      tab,
      index,
      tabId: `tab-${instanceId}-${index}-${token}`,
      panelId: `panel-${instanceId}-${index}-${token}`,
    };
  });

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    let nextIndex: number;

    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = tabs.length - 1;
    } else {
      return;
    }

    event.preventDefault();

    const next = tabs[nextIndex];
    if (!next) {
      return;
    }

    setSelected(next.id);
    tabRefs.current[nextIndex]?.focus();
  }

  return (
    <div className={cn('flex flex-col gap-4', className)}>
      <div role="tablist" className="flex flex-wrap gap-1 border-b border-border">
        {items.map(({ tab, index, tabId, panelId }) => {
          const isSelected = tab.id === selected;

          return (
            <Button
              key={tab.id}
              ref={(element) => {
                tabRefs.current[index] = element;
              }}
              type="button"
              role="tab"
              id={tabId}
              aria-selected={isSelected}
              aria-controls={panelId}
              tabIndex={isSelected ? 0 : -1}
              variant="ghost"
              size="sm"
              onClick={() => setSelected(tab.id)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              className={cn(
                'px-3 py-2 text-sm font-medium',
                isSelected ? 'bg-brand-50 text-brand-700' : 'text-text-muted',
              )}
            >
              {tab.label}
            </Button>
          );
        })}
      </div>
      {items.map(({ tab, tabId, panelId }) => (
        <section
          key={tab.id}
          role="tabpanel"
          id={panelId}
          aria-labelledby={tabId}
          hidden={tab.id !== selected}
          tabIndex={0}
          className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
        >
          {tab.content}
        </section>
      ))}
    </div>
  );
}
