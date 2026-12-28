import { Children, cloneElement, forwardRef } from 'react';
import type { ButtonHTMLAttributes, ReactElement } from 'react';
import { Loader2 } from 'lucide-react';

import { cn } from '@/lib/cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

export type ButtonProps = {
  variant?: ButtonVariant;
  size?: ButtonSize;
  isLoading?: boolean;
  asChild?: boolean;
  className?: string;
} & ButtonHTMLAttributes<HTMLButtonElement>;

/**
 * Layout, type and state essentials shared by every variant and size. The focus-visible ring is
 * part of this string so a navigation link styled with `asChild` is keyboard-visible on the same
 * terms as a native button.
 */
const baseClasses =
  'inline-flex items-center justify-center gap-2 rounded-lg border border-transparent font-medium transition-colors disabled:pointer-events-none disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface';

/**
 * Tone per variant; every colour resolves to a token declared in `tailwind.config.ts`. Each variant
 * carries its own hover and active shade, on top of the focus-visible ring and the disabled
 * treatment in `baseClasses`, so all four variants cover the four interaction states. The danger
 * ramp is declared 50-700, so its pressed state reuses the darkest declared shade. Every variant
 * reserves the same 1px border box declared in `baseClasses`, so buttons of one size share one
 * height across variants: `secondary` paints that border with `border-strong`, the others leave it
 * transparent.
 */
const variantClasses: Record<ButtonVariant, string> = {
  primary: 'bg-brand-600 text-text-inverted hover:bg-brand-700 active:bg-brand-800',
  secondary:
    'bg-surface text-text border border-border-strong hover:bg-surface-muted active:bg-border',
  ghost: 'bg-transparent text-text hover:bg-surface-muted active:bg-border',
  danger: 'bg-danger-600 text-text-inverted hover:bg-danger-700 active:bg-danger-700',
};

/** Padding and text size per size, on the shared spacing and type scales. */
const sizeClasses: Record<ButtonSize, string> = {
  sm: 'px-3 py-1.5 text-sm',
  md: 'px-4 py-2 text-base',
};

/**
 * Shape of the element cloned by the `asChild` branch. The child's own props are merged by
 * `cloneElement`, so the only member this file reads is `className`, which joins the button's own
 * classes behind any override.
 */
type AsChildElement = ReactElement<ButtonHTMLAttributes<HTMLButtonElement> & { className?: string }>;

/**
 * Renders the shared button primitive: a native `<button type="button">` by default, or its single
 * child element when `asChild` is set.
 *
 * - `variant` is `primary` (default), `secondary`, `ghost` or `danger`; `size` is `sm` or `md`
 *   (default). `className` is merged last, so a caller overrides any conflicting utility.
 * - `type` defaults to `'button'`, so a button inside a form never submits it by accident. The
 *   remaining native props (`onClick`, `form`, `name`, `data-*`, `aria-*`) pass through unchanged.
 * - `isLoading` renders a spinning `Loader2` before the children, disables the button and sets
 *   `aria-busy="true"`; the children stay rendered so the label still names the control.
 * - `asChild` clones the single child element (for example a `next/link` anchor) instead of
 *   rendering a `<button>`, so no wrapper element sits between the caller's markup and the DOM.
 *   `isLoading` is ignored in that branch: there is no spinner and no forced `disabled`. `type` and
 *   `disabled` are forwarded only when the caller supplied them, where they are inert HTML on a
 *   non-button child — the trade-off of rendering the child directly, since no Slot implementation
 *   is installed.
 * - An icon-only `Button` requires the caller to pass `aria-label`; the label belongs to the
 *   caller's markup and is neither synthesised nor checked at runtime.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'primary',
    size = 'md',
    isLoading = false,
    asChild = false,
    className,
    children,
    type,
    disabled,
    ...rest
  },
  ref,
) {
  const computedClasses = cn(baseClasses, variantClasses[variant], sizeClasses[size], className);

  if (asChild) {
    const child = Children.only(children) as AsChildElement;
    const childProps: ButtonHTMLAttributes<HTMLButtonElement> & { className?: string } = {
      ...rest,
      className: cn(computedClasses, child.props.className),
    };

    if (type !== undefined) childProps.type = type;
    if (disabled !== undefined) childProps.disabled = disabled;

    return cloneElement(child, childProps);
  }

  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      disabled={disabled || isLoading}
      aria-busy={isLoading ? true : undefined}
      className={computedClasses}
      {...rest}
    >
      {isLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
      {children}
    </button>
  );
});

Button.displayName = 'Button';
