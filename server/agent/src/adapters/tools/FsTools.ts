import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ToolContext, ToolDefinition, ToolResult } from '../../domain.ts';
import type { ToolPort } from '../../ports.ts';
import { firstDeniedSegment, isDeniedName } from './denyPolicy.ts';

// Filesystem tools confined to the run's workspace root.
// Jail rules (enforced here, server-side, regardless of the model):
// - every path must resolve inside the workspace (no "..", no absolute paths)
// - existing paths are additionally realpath-checked (symlink escapes denied)
// - secret/vcs/dependency dirs and .env* files are deny-listed
// - sizes and result lengths are capped so tool output cannot flood context

const MAX_READ_BYTES = 256 * 1024;
const MAX_RESULT_CHARS = 32_000;
const MAX_LIST_ENTRIES = 200;
const MAX_GREP_MATCHES = 100;
const MAX_WALK_FILES = 2000;

const err = (message: string): never => {
  throw new Error(message);
};

function assertNotDenied(workspaceRoot: string, absPath: string): void {
  const rel = relative(workspaceRoot, absPath);
  const segments = rel.split(sep).filter(Boolean);
  if (firstDeniedSegment(segments)) {
    err(`Access to '${segments.join('/')}' is denied by workspace policy`);
  }
}

/** Resolve a model-supplied relative path inside the workspace and jail-check it. */
function resolveInside(root: string, relPath: string): string {
  if (typeof relPath !== 'string' || !relPath) err('path must be a non-empty string');
  if (isAbsolute(relPath)) err('path must be relative to the workspace');
  const rootAbs = resolve(root);
  const abs = resolve(rootAbs, relPath);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + sep)) {
    err(`path '${relPath}' escapes the workspace`);
  }
  assertNotDenied(rootAbs, abs);
  if (existsSync(abs)) {
    assertRealInside(rootAbs, abs);
  } else {
    // For not-yet-existing targets, jail-check the nearest existing parent.
    let parent = dirname(abs);
    while (!existsSync(parent)) {
      const up = dirname(parent);
      if (up === parent) break;
      parent = up;
    }
    assertRealInside(rootAbs, parent);
  }
  return abs;
}

function assertRealInside(rootAbs: string, absPath: string): void {
  // Compare realpaths so symlinks cannot smuggle paths out of the jail.
  const realRoot = realpathSync(rootAbs);
  const real = realpathSync(absPath);
  if (real !== realRoot && !real.startsWith(realRoot + sep)) {
    err('path resolves outside the workspace (symlink escape denied)');
  }
}

function truncate(text: string): string {
  return text.length > MAX_RESULT_CHARS
    ? `${text.slice(0, MAX_RESULT_CHARS)}\n…[truncated ${text.length - MAX_RESULT_CHARS} chars]`
    : text;
}

function stringArg(args: unknown, field: string): string {
  if (!args || typeof args !== 'object' || !(field in args)) {
    err(`missing required argument '${field}'`);
  }
  const value = (args as Record<string, unknown>)[field];
  if (typeof value !== 'string') err(`argument '${field}' must be a string`);
  return value as string;
}

function optionalStringArg(args: unknown, field: string, fallback: string): string {
  if (!args || typeof args !== 'object' || !(field in args)) return fallback;
  const value = (args as Record<string, unknown>)[field];
  return typeof value === 'string' && value ? value : fallback;
}

const OBJECT_SCHEMA = { type: 'object', properties: {} } as const;

function def(
  name: string,
  description: string,
  risk: ToolDefinition['risk'],
  properties: Record<string, unknown>,
  required: string[] = [],
): ToolDefinition {
  return {
    name,
    description,
    risk,
    parameters: { ...OBJECT_SCHEMA, properties, required },
  };
}

const str = (description: string) => ({ type: 'string', description });

export function createFsTools(): ToolPort[] {
  const readFile: ToolPort = {
    definition: def(
      'read_file',
      'Read a text file inside the workspace. Returns its content (truncated if very large).',
      'read',
      { path: str('Workspace-relative file path') },
      ['path'],
    ),
    async execute(args: unknown, ctx: ToolContext): Promise<ToolResult> {
      const abs = resolveInside(ctx.workspaceRoot, stringArg(args, 'path'));
      const stat = statSync(abs);
      if (!stat.isFile()) err(`'${stringArg(args, 'path')}' is not a file`);
      if (stat.size > MAX_READ_BYTES) {
        err(`file is too large (${stat.size} bytes, max ${MAX_READ_BYTES})`);
      }
      return { content: truncate(readFileSync(abs, 'utf8')) };
    },
  };

  const listDir: ToolPort = {
    definition: def(
      'list_dir',
      'List entries of a directory inside the workspace (names only, capped).',
      'read',
      { path: str("Workspace-relative directory path (default '.')") },
    ),
    async execute(args: unknown, ctx: ToolContext): Promise<ToolResult> {
      const rel = optionalStringArg(args, 'path', '.');
      const abs = resolveInside(ctx.workspaceRoot, rel);
      const stat = statSync(abs);
      if (!stat.isDirectory()) err(`'${rel}' is not a directory`);
      const entries = readdirSync(abs, { withFileTypes: true })
        .filter((e) => !isDeniedName(e.name))
        .slice(0, MAX_LIST_ENTRIES)
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
      return { content: entries.length ? entries.join('\n') : '(empty directory)' };
    },
  };

  const grepFiles: ToolPort = {
    definition: def(
      'grep_files',
      'Search text files under a workspace directory for a regular expression. Returns matching lines (capped).',
      'read',
      {
        pattern: str('Regular expression to search for'),
        path: str("Workspace-relative directory to search (default '.')"),
      },
      ['pattern'],
    ),
    async execute(args: unknown, ctx: ToolContext): Promise<ToolResult> {
      const pattern = stringArg(args, 'pattern');
      let regex: RegExp;
      try {
        regex = new RegExp(pattern);
      } catch {
        err(`invalid regular expression: ${pattern}`);
        return { content: '' }; // unreachable, err throws
      }
      const rel = optionalStringArg(args, 'path', '.');
      const root = resolveInside(ctx.workspaceRoot, rel);
      if (!statSync(root).isDirectory()) err(`'${rel}' is not a directory`);

      const matches: string[] = [];
      let visited = 0;
      const walk = (dir: string): void => {
        if (matches.length >= MAX_GREP_MATCHES || visited > MAX_WALK_FILES) return;
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (isDeniedName(entry.name)) continue;
          const full = join(dir, entry.name);
          if (entry.isDirectory()) {
            if (visited <= MAX_WALK_FILES) walk(full);
          } else if (entry.isFile()) {
            visited += 1;
            if (visited > MAX_WALK_FILES) return;
            let stat: ReturnType<typeof statSync>;
            try {
              stat = statSync(full);
            } catch {
              continue;
            }
            if (stat.size > 512 * 1024) continue;
            let content: string;
            try {
              content = readFileSync(full, 'utf8');
            } catch {
              continue;
            }
            if (content.includes('\u0000')) continue; // binary-ish, skip
            const relToWs = relative(resolve(ctx.workspaceRoot), full).split(sep).join('/');
            const lines = content.split('\n');
            for (let i = 0; i < lines.length && matches.length < MAX_GREP_MATCHES; i += 1) {
              if (regex.test(lines[i])) {
                matches.push(`${relToWs}:${i + 1}: ${lines[i].slice(0, 300)}`);
                regex.lastIndex = 0;
              }
            }
          }
        }
      };
      walk(root);
      return {
        content: truncate(
          matches.length ? matches.join('\n') : '(no matches)',
        ),
      };
    },
  };

  const writeFile: ToolPort = {
    definition: def(
      'write_file',
      'Create or overwrite a text file inside the workspace. Requires user approval unless policy allows.',
      'write',
      {
        path: str('Workspace-relative file path'),
        content: str('Full file content'),
      },
      ['path', 'content'],
    ),
    async execute(args: unknown, ctx: ToolContext): Promise<ToolResult> {
      const rel = stringArg(args, 'path');
      const content = stringArg(args, 'content');
      const abs = resolveInside(ctx.workspaceRoot, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, 'utf8');
      return { content: `Wrote ${rel} (${Buffer.byteLength(content, 'utf8')} bytes)` };
    },
  };

  const editFile: ToolPort = {
    definition: def(
      'edit_file',
      'Replace exactly one occurrence of oldString with newString in a workspace file. Fails if the anchor is missing or ambiguous.',
      'write',
      {
        path: str('Workspace-relative file path'),
        oldString: str('Exact text to replace (must occur exactly once)'),
        newString: str('Replacement text'),
      },
      ['path', 'oldString', 'newString'],
    ),
    async execute(args: unknown, ctx: ToolContext): Promise<ToolResult> {
      const rel = stringArg(args, 'path');
      const oldString = stringArg(args, 'oldString');
      const newString = stringArg(args, 'newString');
      const abs = resolveInside(ctx.workspaceRoot, rel);
      const current = readFileSync(abs, 'utf8');
      const first = current.indexOf(oldString);
      if (first === -1) err(`oldString not found in ${rel}`);
      const second = current.indexOf(oldString, first + oldString.length);
      if (second !== -1) err(`oldString occurs multiple times in ${rel}; make it unique`);
      const next =
        current.slice(0, first) + newString + current.slice(first + oldString.length);
      writeFileSync(abs, next, 'utf8');
      return { content: `Edited ${rel}` };
    },
  };

  return [readFile, listDir, grepFiles, writeFile, editFile];
}
