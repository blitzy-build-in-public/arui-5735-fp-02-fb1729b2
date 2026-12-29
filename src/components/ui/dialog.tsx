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
 * Closes the element through `close()` so the browser restores focus to whatever opened the dialog;
 * dropping the `open` attribute is the fallback for an environment with no `close` (jsdom).
 */
function closeDialogElement(dialog: HTMLDialogElement): void {
  if (!dialog.open) return;
  if (typeof dialog.close === 'function') {
    dialog.close();
  } else {
    dialog.removeAttribute('open');
  }
}

/**
 * The modal primitive: a native `<dialog>` element opened with `showModal()` so focus containment,
 * the backdrop and Escape handling come from the platform rather than a hand-built overlay.
 *
 * - The component owns no open state. `open` drives it and a false `open` renders `null`, so
 *   nothing is mounted while the dialog is closed. Every dismissal — the close button, Escape and
 *   a backdrop click — closes the element through the platform `close()` path before delegating to
 *   `onOpenChange(false)`, so the browser restores focus to the element that opened it instead of
 *   depending on the removing steps a detached element may never run.
 * - The open effect closes the element again on cleanup, the fallback for a parent that flips
 *   `open` to false itself without a dismissal passing through this component.
 * - `useId` names the title so `aria-labelledby` points at the `<h2>` that labels the dialog.
 * - Escape fires the native `cancel` event; the handler calls `preventDefault()` so the platform
 *   never hides the element behind the parent's back, then closes the same way, keeping the
 *   parent's state the single source of truth.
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

  // The element is still connected here, which is where `close()` can restore focus to the trigger;
  // it is already detached by the time an effect cleanup runs.
  const requestClose = () => {
    const dialog = dialogRef.current;
    if (dialog) closeDialogElement(dialog);
    onOpenChange(false);
  };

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

    return () => {
      // A parent that flips `open` to false itself renders `null` without passing through
      // requestClose, so close the captured element here too; `isConnected` skips the
      // double-invoked effect StrictMode runs while the element is still on screen. The helper's
      // own `open` guard makes a dismissal that already closed it a no-op.
      if (dialog.isConnected) return;
      closeDialogElement(dialog);
    };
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
        requestClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) requestClose();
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
        <Button variant="ghost" size="sm" aria-label="Close" onClick={requestClose}>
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
