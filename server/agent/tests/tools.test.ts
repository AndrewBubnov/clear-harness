import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFsTools } from '../src/adapters/tools/FsTools.ts';
import type { ToolContext } from '../src/domain.ts';

let root: string;
let ctx: ToolContext;
const tools = createFsTools();
const byName = (name: string) => tools.find((t) => t.definition.name === name)!;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ai-connect-tools-'));
  ctx = { runId: 'run-1', workspaceRoot: root, signal: new AbortController().signal };
  writeFileSync(join(root, 'a.txt'), 'hello world\nsecond line\n');
  writeFileSync(join(root, '.env'), 'SECRET=1');
  mkdirSync(join(root, 'sub'));
  writeFileSync(join(root, 'sub', 'b.ts'), 'const needle = 1;\n');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('fs tools jail', () => {
  it('reads files inside the workspace', async () => {
    const res = await byName('read_file').execute({ path: 'a.txt' }, ctx);
    expect(res.content).toContain('hello world');
  });

  it('denies path escapes and absolute paths', async () => {
    await expect(byName('read_file').execute({ path: '../secret.txt' }, ctx)).rejects.toThrow(
      /escapes/,
    );
    await expect(byName('read_file').execute({ path: '/etc/passwd' }, ctx)).rejects.toThrow(
      /relative/,
    );
  });

  it('denies .env and .git', async () => {
    await expect(byName('read_file').execute({ path: '.env' }, ctx)).rejects.toThrow(/denied/);
    await expect(byName('list_dir').execute({ path: '.git' }, ctx)).rejects.toThrow(/denied/);
  });

  it('denies symlink escapes when symlinks can be created', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'ai-connect-outside-'));
    try {
      writeFileSync(join(outside, 'secret.txt'), 'top secret');
      let linked = false;
      try {
        symlinkSync(outside, join(root, 'link'), 'junction');
        linked = true;
      } catch {
        linked = false;
      }
      if (linked) {
        await expect(
          byName('read_file').execute({ path: 'link/secret.txt' }, ctx),
        ).rejects.toThrow(/outside|denied|escapes/);
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('lists and greps without leaking denied dirs', async () => {
    const list = await byName('list_dir').execute({}, ctx);
    expect(list.content).toContain('a.txt');
    expect(list.content).not.toContain('.env');

    const grep = await byName('grep_files').execute({ pattern: 'needle' }, ctx);
    expect(grep.content).toContain('sub/b.ts:1');
  });

  it('writes new files and edits unique anchors only', async () => {
    const wrote = await byName('write_file').execute(
      { path: 'new/deep.txt', content: 'abc' },
      ctx,
    );
    expect(wrote.content).toContain('Wrote');
    expect(readFileSync(join(root, 'new', 'deep.txt'), 'utf8')).toBe('abc');

    await byName('edit_file').execute(
      { path: 'a.txt', oldString: 'hello', newString: 'goodbye' },
      ctx,
    );
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toContain('goodbye');

    await expect(
      byName('edit_file').execute(
        { path: 'a.txt', oldString: 'missing', newString: 'x' },
        ctx,
      ),
    ).rejects.toThrow(/not found/);
  });
});
