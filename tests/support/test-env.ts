// Test environment placeholders. `src/lib/env.ts` validates the environment at
// import time, so every suite would otherwise fail before its first check
// on a machine with no `.env`. Each variable is filled only when it is unset
// (`undefined`), so a developer's own `.env` — even a blank one — is never
// overwritten. The values are obviously fake and no test makes a live call.
const fill = (name: string, value: string): void => {
  if (process.env[name] === undefined) process.env[name] = value;
};

fill(
  'DATABASE_URL',
  'postgresql://marketplace:marketplace@localhost:5433/marketplace?schema=public&connection_limit=1',
);
fill(
  'TEST_DATABASE_URL',
  'postgresql://marketplace:marketplace@localhost:5433/marketplace_test?schema=public',
);
fill('NEXTAUTH_SECRET', 'test-nextauth-secret-placeholder-0000000000');
fill('NEXTAUTH_URL', 'http://localhost:3000');
fill('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', 'pk_test_placeholder');
fill('STRIPE_SECRET_KEY', 'sk_test_placeholder');
fill('STRIPE_WEBHOOK_SECRET', 'whsec_placeholder');
fill('CLOUDINARY_CLOUD_NAME', 'placeholder-cloud');
fill('CLOUDINARY_API_KEY', '123456789012345');
fill('CLOUDINARY_API_SECRET', 'placeholder_api_secret_000000000000');
fill('ADMIN_EMAIL', 'admin@example.com');
fill('ADMIN_PASSWORD', 'Password123!');

export {};

// Nothing set here can reach a live account: Stripe calls go to the test double,
// Cloudinary signing is a pure function and no test performs network I/O. A test
// must never depend on these literals — the one exception is STRIPE_WEBHOOK_SECRET,
// which tests sign payloads with and the webhook handler verifies against.
