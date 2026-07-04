/**
 * Vitest Global Setup
 * Referenced by vitest.config.ts (setupFiles). Keep this minimal — individual
 * test suites are responsible for their own fixtures.
 */

// Ensure tests never masquerade as production.
process.env.NODE_ENV = 'test';
