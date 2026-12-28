'use client';

import { useEffect, useId, useRef } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

export type DialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
};

/**
 * The modal primitive: a native `<dialog>` element opened with `showModal()` so focus containment,
 * the backdrop and Escape handling come from the platform rather than a hand-built overlay.
 *
 * - The component owns no open state. `open` drives it and a false `open` renders `null`, so
 *   nothing is mounted while the dialog is closed. Every dismissal — the close button, Escape and
 *   a backdrop click — delegates to `onOpenChange(false)`.
 * - `useId` names the title so `aria-labelledby` points at the `<h2>` that labels the dialog.
 * - Escape fires the native `cancel` event; the handler calls `preventDefault()` and closes
 *   through `onOpenChange(false)` instead, keeping the parent's state the single source of truth so
 *   the browser never hides the element behind the parent's back.
 * - A click whose target is the `<dialog>` element itself is a backdrop click and closes; the
 *   header, body and footer fill the box, so clicks on content target descendants and never match.
 * - `footer` renders only when supplied. Loading or pending state belongs to the controls the
 *   caller places there (a `Button` with `isLoading`), not to this primitive.
 * - `className` is merged last onto the `<dialog>` element, so a caller overrides any utility.
 */
export function Dialog({
  open,
  onOpenChange,
  title,
  children,
  footer,
  className,
}: DialogProps): ReactElement | null {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!open) return;

    const dialog = dialogRef.current;
    if (!dialog) return;

    // jsdom implements no `showModal`, so setting the `open` attribute is the fallback that lets
    // component tests exercise the dialog; a browser always takes the modal branch.
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onClose={() => onOpenChange(false)}
      onCancel={(event) => {
        // Preventing the default keeps React state the single source of truth: without it the
        // platform would also close the element itself.
        event.preventDefault();
        onOpenChange(false);
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) onOpenChange(false);
      }}
      className={cn(
        'w-full max-w-lg rounded-lg border border-border bg-surface-raised p-0 text-text shadow-lg backdrop:bg-text/40',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-4 border-b border-border px-4 py-3">
        <h2 id={titleId} className="text-lg font-medium">
          {title}
        </h2>
        <Button variant="ghost" size="sm" aria-label="Close" onClick={() => onOpenChange(false)}>
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      <div className="px-4 py-3">{children}</div>
      {footer ? (
        <div className="flex justify-end gap-2 border-t border-border px-4 py-3">{footer}</div>
      ) : null}
    </dialog>
  );
}
