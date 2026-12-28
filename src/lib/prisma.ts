import { PrismaClient } from '@prisma/client';
import { env } from '@/lib/env';

// Kept on globalThis outside production so Next.js hot reload and Vitest module
// re-evaluation reuse one client instead of opening a second connection pool.
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

/** The single Prisma client for the process; cached on globalThis outside production so hot reload reuses it. */
export const prisma: PrismaClient = globalForPrisma.prisma ?? new PrismaClient();

if (env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
