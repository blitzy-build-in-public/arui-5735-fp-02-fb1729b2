import type { Config } from 'tailwindcss';

/**
 * Tailwind theme: the token contract every class string in `src/app` and `src/components`
 * resolves against.
 *
 * The concrete colour values live in `src/app/globals.css` as space-separated RGB channels under
 * `:root`; each token below wraps one of those channels in `rgb(... / <alpha-value>)`. That
 * wrapper is required twice over: a bare `var(--color-surface)` would emit
 * `background-color: 253 252 251`, which is invalid CSS, and the alpha placeholder is what lets
 * an opacity modifier such as `bg-text/40` compile to `rgb(var(--color-text) / 0.4)`. Token keys
 * and custom property names agree character for character, so adding a colour means editing
 * `globals.css` and this map together.
 *
 * Accessibility constraints the values in `globals.css` must keep (WCAG 2.1 AA):
 * - `brand-600` reaches at least 4.5:1 against `text-inverted`, so a primary button's label passes.
 * - body text on `surface`, `surface-muted` and `surface-raised` reaches 4.5:1.
 * - `text-muted` still reaches 4.5:1 on `surface`.
 * - `border-strong` is the form-control border and reaches 3:1 against `surface`, `surface-muted`
 *   and `surface-raised`; `border` is the hairline divider and makes no contrast claim.
 * - every status tone pairs its `700` shade as text on its `50` shade, and its `600` shade with
 *   `text-inverted`.
 *
 * Framework defaults are deliberately untouched: layout uses the stock spacing scale, radius uses
 * `rounded-sm|rounded|rounded-lg|rounded-full`, elevation uses `shadow-sm|shadow|shadow-lg`, type
 * uses `text-sm`…`text-2xl` at weights 400/500/600, and responsive behaviour uses the default
 * `sm|md|lg|xl` breakpoints. Components therefore never need an arbitrary value such as
 * `p-[13px]`, and writing one is a design-system defect rather than a style choice.
 *
 * No Tailwind plugin is configured, because no component library and no plugin package exists in
 * `package.json`; and no `darkMode` is configured, because the product defines one token set with
 * no dark theme.
 */
const config: Config = {
  content: ['./src/app/**/*.{ts,tsx}', './src/components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        /** Primary actions, active navigation, focus rings. */
        brand: {
          50: 'rgb(var(--color-brand-50) / <alpha-value>)',
          100: 'rgb(var(--color-brand-100) / <alpha-value>)',
          200: 'rgb(var(--color-brand-200) / <alpha-value>)',
          300: 'rgb(var(--color-brand-300) / <alpha-value>)',
          400: 'rgb(var(--color-brand-400) / <alpha-value>)',
          500: 'rgb(var(--color-brand-500) / <alpha-value>)',
          600: 'rgb(var(--color-brand-600) / <alpha-value>)',
          700: 'rgb(var(--color-brand-700) / <alpha-value>)',
          800: 'rgb(var(--color-brand-800) / <alpha-value>)',
          900: 'rgb(var(--color-brand-900) / <alpha-value>)',
        },

        /** Page, section and elevated card backgrounds, one step apart. */
        surface: 'rgb(var(--color-surface) / <alpha-value>)',
        'surface-muted': 'rgb(var(--color-surface-muted) / <alpha-value>)',
        'surface-raised': 'rgb(var(--color-surface-raised) / <alpha-value>)',

        /** Hairline dividers, and the stronger control border that clears 3:1. */
        border: 'rgb(var(--color-border) / <alpha-value>)',
        'border-strong': 'rgb(var(--color-border-strong) / <alpha-value>)',

        /** Primary, secondary and on-brand text. `text-text` is expected, not a typo. */
        text: 'rgb(var(--color-text) / <alpha-value>)',
        'text-muted': 'rgb(var(--color-text-muted) / <alpha-value>)',
        'text-inverted': 'rgb(var(--color-text-inverted) / <alpha-value>)',

        /** Status tones: 50 as a tinted surface, 700 as text on it, 600 as a solid fill. */
        success: {
          50: 'rgb(var(--color-success-50) / <alpha-value>)',
          100: 'rgb(var(--color-success-100) / <alpha-value>)',
          200: 'rgb(var(--color-success-200) / <alpha-value>)',
          300: 'rgb(var(--color-success-300) / <alpha-value>)',
          400: 'rgb(var(--color-success-400) / <alpha-value>)',
          500: 'rgb(var(--color-success-500) / <alpha-value>)',
          600: 'rgb(var(--color-success-600) / <alpha-value>)',
          700: 'rgb(var(--color-success-700) / <alpha-value>)',
        },
        warning: {
          50: 'rgb(var(--color-warning-50) / <alpha-value>)',
          100: 'rgb(var(--color-warning-100) / <alpha-value>)',
          200: 'rgb(var(--color-warning-200) / <alpha-value>)',
          300: 'rgb(var(--color-warning-300) / <alpha-value>)',
          400: 'rgb(var(--color-warning-400) / <alpha-value>)',
          500: 'rgb(var(--color-warning-500) / <alpha-value>)',
          600: 'rgb(var(--color-warning-600) / <alpha-value>)',
          700: 'rgb(var(--color-warning-700) / <alpha-value>)',
        },
        danger: {
          50: 'rgb(var(--color-danger-50) / <alpha-value>)',
          100: 'rgb(var(--color-danger-100) / <alpha-value>)',
          200: 'rgb(var(--color-danger-200) / <alpha-value>)',
          300: 'rgb(var(--color-danger-300) / <alpha-value>)',
          400: 'rgb(var(--color-danger-400) / <alpha-value>)',
          500: 'rgb(var(--color-danger-500) / <alpha-value>)',
          600: 'rgb(var(--color-danger-600) / <alpha-value>)',
          700: 'rgb(var(--color-danger-700) / <alpha-value>)',
        },
        info: {
          50: 'rgb(var(--color-info-50) / <alpha-value>)',
          100: 'rgb(var(--color-info-100) / <alpha-value>)',
          200: 'rgb(var(--color-info-200) / <alpha-value>)',
          300: 'rgb(var(--color-info-300) / <alpha-value>)',
          400: 'rgb(var(--color-info-400) / <alpha-value>)',
          500: 'rgb(var(--color-info-500) / <alpha-value>)',
          600: 'rgb(var(--color-info-600) / <alpha-value>)',
          700: 'rgb(var(--color-info-700) / <alpha-value>)',
        },
      },

      /**
       * `font-sans` resolves to the custom property alone, because the whole system stack lives in
       * `--font-sans` in `globals.css`. Listing fallbacks here as well would only duplicate it.
       */
      fontFamily: {
        sans: ['var(--font-sans)'],
      },
    },
  },
};

export default config;
