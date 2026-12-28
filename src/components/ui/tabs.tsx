'use client';

import { useRef, useState } from 'react';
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
 * Renders a tabbed section: a `tablist` of `Button` instances carrying `role="tab"` above one
 * `tabpanel` per item.
 *
 * - `defaultTab` selects the tab that starts active and defaults to the first tab; an unknown id
 *   falls back to the first tab, so the selection is never empty.
 * - The tabs use a roving tabindex — the selected tab is `tabIndex={0}` and every other is `-1`.
 *   `ArrowRight` and `ArrowLeft` move between tabs with wraparound, and `Home`/`End` jump to the
 *   first and last tab. Selection follows focus: moving focus also activates the tab.
 * - Every panel renders with `id="panel-<id>"` and `aria-labelledby="tab-<id>"` pointing back at
 *   its tab, so `aria-controls` always resolves; the inactive panels carry the `hidden` attribute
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
        {tabs.map((tab, index) => {
          const isSelected = tab.id === selected;

          return (
            <Button
              key={tab.id}
              ref={(element) => {
                tabRefs.current[index] = element;
              }}
              type="button"
              role="tab"
              id={`tab-${tab.id}`}
              aria-selected={isSelected}
              aria-controls={`panel-${tab.id}`}
              tabIndex={isSelected ? 0 : -1}
              variant="ghost"
              size="sm"
              onClick={() => setSelected(tab.id)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              className={cn(
                'rounded px-3 py-2 text-sm font-medium',
                isSelected ? 'bg-brand-50 text-brand-700' : 'text-text-muted',
              )}
            >
              {tab.label}
            </Button>
          );
        })}
      </div>
      {tabs.map((tab) => (
        <section
          key={tab.id}
          role="tabpanel"
          id={`panel-${tab.id}`}
          aria-labelledby={`tab-${tab.id}`}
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
