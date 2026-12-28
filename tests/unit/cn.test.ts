import { describe, expect, it } from 'vitest';

import { cn } from '@/lib/cn';

describe('cn', () => {
  it('joins the class names it is given', () => {
    expect(cn('flex', 'items-center', 'gap-2')).toBe('flex items-center gap-2');
  });

  it('returns an empty string when it has nothing to emit', () => {
    expect(cn()).toBe('');
    expect(cn(undefined, null, false, '', 0)).toBe('');
  });

  it('drops conditional values that are false, null or undefined', () => {
    const isActive = false;
    const isDisabled = true;

    expect(cn('px-2', isActive && 'bg-brand-600', isDisabled && 'opacity-50', undefined, 'rounded')).toBe(
      'px-2 opacity-50 rounded',
    );
  });

  it('accepts arrays and object maps as clsx does', () => {
    expect(cn(['px-2', 'py-1'], { 'font-bold': true, hidden: false })).toBe('px-2 py-1 font-bold');
    expect(cn({ 'sr-only': true }, ['p-4', ['text-sm']])).toBe('sr-only p-4 text-sm');
  });

  it('resolves a conflicting Tailwind utility in favour of the later one', () => {
    expect(cn('p-2', 'p-4')).toBe('p-4');
    expect(cn('bg-red-500', 'bg-blue-500')).toBe('bg-blue-500');
    expect(cn('text-sm', 'text-lg')).toBe('text-lg');
    expect(cn('rounded', 'rounded-lg')).toBe('rounded-lg');
  });

  it('resolves conflicts across nested and conditional inputs', () => {
    expect(cn('p-2 rounded', ['p-4', false && 'p-8'], { 'rounded-lg': true })).toBe('p-4 rounded-lg');
  });

  it('keeps utilities that do not conflict', () => {
    expect(cn('px-2 py-1', 'px-4')).toBe('py-1 px-4');
  });

  it('resolves a variant-prefixed utility only against the same variant', () => {
    expect(cn('hover:p-2', 'hover:p-4')).toBe('hover:p-4');
    expect(cn('hover:p-2', 'p-4')).toBe('hover:p-2 p-4');
  });

  it('collapses a duplicated class name', () => {
    expect(cn('p-2 p-2')).toBe('p-2');
    expect(cn('p-2', 'p-2')).toBe('p-2');
  });

  it('accepts a caller class override last so a primitive can be restyled', () => {
    const base = 'inline-flex items-center rounded px-4 py-2 text-sm font-medium';
    const overridden = cn(base, 'rounded-full px-2 text-xs');

    expect(overridden).toBe('inline-flex items-center py-2 font-medium rounded-full px-2 text-xs');
    expect(overridden).not.toContain('text-sm');
    expect(overridden).toContain('inline-flex');
  });
});
