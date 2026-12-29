/**
 * Typed domain failures shared by the domain layer, the server actions and the routes.
 *
 * Every failure a user can act on is a `DomainError` subclass: it carries a stable
 * machine-readable `code` and a sentence safe to show in the UI. `toJSON` yields only
 * those two fields, so an error can be logged or returned without dragging a request
 * body, a session token, a password or a Stripe payload along with it.
 */

/** The codes raised by the built-in subclasses of {@link DomainError}. */
export type DomainErrorCode =
  | 'STOCK_CONFLICT'
  | 'OWNERSHIP_DENIED'
  | 'PAYMENT_FAILED'
  | 'UPLOAD_VALIDATION_FAILED'
  | 'AUTHENTICATION_REQUIRED';

/** Base class for failures that map to a user-facing message instead of a 500. */
export class DomainError extends Error {
  /** Stable, machine-readable identifier callers may branch and log on. */
  readonly code: string;

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    if (options?.cause !== undefined) {
      // Non-enumerable so spreading, copying or logging the error never surfaces the
      // underlying cause, which is usually a provider payload or a raw failure.
      Object.defineProperty(this, 'cause', {
        value: options.cause,
        enumerable: false,
        writable: true,
        configurable: true,
      });
    }
  }

  /** Serializes to the code and the user-facing message only. */
  toJSON(): { code: string; message: string } {
    return { code: this.code, message: this.message };
  }
}

/** Raised when a variant cannot cover the requested quantity. */
export class StockConflictError extends DomainError {
  constructor(
    message = 'The requested quantity is no longer available.',
    options?: { cause?: unknown },
  ) {
    super('STOCK_CONFLICT', message, options);
  }
}

/** Raised when a caller tries to read or change a resource it does not own. */
export class OwnershipError extends DomainError {
  constructor(
    message = 'You do not have access to this resource.',
    options?: { cause?: unknown },
  ) {
    super('OWNERSHIP_DENIED', message, options);
  }
}

/** Raised when a payment step cannot be completed; never carries payment data. */
export class PaymentError extends DomainError {
  constructor(
    message = 'The payment could not be completed. Please try again.',
    options?: { cause?: unknown },
  ) {
    super('PAYMENT_FAILED', message, options);
  }
}

/** Raised when a file is not an accepted image asset for the calling shop. */
export class UploadValidationError extends DomainError {
  constructor(
    message = 'This file is not accepted. Please upload a valid image.',
    options?: { cause?: unknown },
  ) {
    super('UPLOAD_VALIDATION_FAILED', message, options);
  }
}

/** Raised when a caller needs an active session and has none. */
export class AuthenticationError extends DomainError {
  constructor(
    message = 'Sign in to continue.',
    options?: { cause?: unknown },
  ) {
    super('AUTHENTICATION_REQUIRED', message, options);
  }
}
