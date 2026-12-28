// The Vitest entry point extends Vitest's own `expect` with the jest-dom
// matchers, so they resolve without a global `expect` shim in any environment.
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// `@testing-library/react` registers its automatic cleanup only when a global
// `afterEach` exists at import time, which depends on `globals: true` in
// `vitest.config.ts`. This explicit hook keeps component tests isolated should
// that flag ever be turned off; it is a no-op in the node-environment suites,
// which never render a DOM.
afterEach(() => {
  cleanup();
});
