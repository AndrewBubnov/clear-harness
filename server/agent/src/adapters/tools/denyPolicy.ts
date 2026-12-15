// Single source of truth for the filesystem deny policy.
// Every tool (read/list/grep/write/edit) consults only this module —
// change the rules here and nowhere else.

const DENIED_SEGMENTS: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  'dist',
]);

/**
 * Is a single path segment / file name denied?
 * - exact segment matches (vcs, dependencies, build output)
 * - .env* secret files (covers .env.local, .env.production, ...)
 * - the agent server's own SQLite files (incl. -wal/-shm sidecars)
 */
export function isDeniedName(name: string): boolean {
  return (
    DENIED_SEGMENTS.has(name) ||
    name === '.env' ||
    name.startsWith('.env.') ||
    name.startsWith('agent.db')
  );
}

/** First denied segment of a workspace-relative path, or null. */
export function firstDeniedSegment(segments: string[]): string | null {
  return segments.find((seg) => isDeniedName(seg)) ?? null;
}
