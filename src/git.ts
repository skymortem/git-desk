/**
 * Вся работа с git. Только чтение и клон: пуши, мержи, переключения ветвей приложение не делает.
 * Вынесено из main.ts, чтобы проверялось без Electron.
 */
import { execFile, spawn } from 'node:child_process';

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** SSH-команда для git: конкретный ключ, без агента и без интерактивных вопросов. */
export function sshCommand(key: string): string {
  const quoted = `"${key.replace(/"/g, '\\"')}"`;
  return [
    'ssh',
    '-i',
    quoted,
    '-o',
    'IdentitiesOnly=yes',
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=accept-new',
  ].join(' ');
}

/** Запуск git. `env` дополняет окружение; вывод — целиком в память (репозитории небольшие). */
export function git(
  args: string[],
  cwd: string,
  options: { env?: NodeJS.ProcessEnv } = {},
): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        env: { ...process.env, ...options.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
        maxBuffer: 64 * 1024 * 1024,
        encoding: 'utf8',
        timeout: 120_000,
      },
      (error, stdout, stderr) => {
        const code =
          error && typeof (error as NodeJS.ErrnoException).code === 'number'
            ? ((error as unknown as { code: number }).code ?? 1)
            : error
              ? 1
              : 0;
        resolve({ code, stdout: stdout ?? '', stderr: stderr ?? (error ? String(error.message) : '') });
      },
    );
  });
}

export type BranchState = 'equal' | 'develop-ahead' | 'release-ahead' | 'diverged' | 'unknown';

export interface BranchInfo {
  /** Имя для показа: для локальной ветки `release/1.2`, для удалённой `origin/release/1.2`. */
  name: string;
  /** Полное имя ref, по которому идут сравнения. */
  ref: string;
  remote: boolean;
  /** ISO-дата последнего коммита в ветку. */
  date: string;
  author: string;
  subject: string;
  /** Коммитов только в develop (ветка отстаёт). */
  developOnly: number;
  /** Коммитов только в release-ветке (ветка ушла вперёд). */
  releaseOnly: number;
  state: BranchState;
  error?: string;
}

export interface BranchReport {
  root: string;
  head: string;
  /** С чем сравнивали (человеческое имя) или null, если база не найдена. */
  base: string | null;
  baseRef: string | null;
  baseNote?: string;
  branches: BranchInfo[];
}

export interface RepoCheck {
  ok: boolean;
  root?: string;
  head?: string;
  error?: string;
}

const TAB = '\t';

/** Проверка, что в каталоге лежит git-репозиторий; возвращает его корень и текущую ветку. */
export async function checkRepo(path: string): Promise<RepoCheck> {
  if (!path) return { ok: false, error: 'путь не задан' };
  const inside = await git(['rev-parse', '--is-inside-work-tree'], path);
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') {
    return { ok: false, error: 'это не git-репозиторий (или каталог недоступен)' };
  }
  const root = await git(['rev-parse', '--show-toplevel'], path);
  const head = await git(['rev-parse', '--abbrev-ref', 'HEAD'], path);
  return { ok: true, root: root.stdout.trim(), head: head.stdout.trim() };
}

/** Первая существующая база из списка кандидатов: origin/develop, затем локальная develop. */
async function resolveBase(root: string, preferred?: string): Promise<{ ref: string | null; note?: string }> {
  const candidates = [preferred, 'origin/develop', 'develop'].filter((v): v is string => !!v && !!v.trim());
  const tried: string[] = [];
  for (const candidate of [...new Set(candidates)]) {
    const check = await git(['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`], root);
    if (check.code === 0) return { ref: candidate };
    tried.push(candidate);
  }
  return { ref: null, note: `не найдена ветка develop (искал: ${tried.join(', ')})` };
}

/** Список release*-ветвей (локальные + origin) с датой коммита и расхождением с базой. */
export async function listBranches(path: string, preferredBase?: string): Promise<BranchReport | { error: string }> {
  const repo = await checkRepo(path);
  if (!repo.ok || !repo.root) return { error: repo.error ?? 'репозиторий недоступен' };
  const root = repo.root;

  const refs = await git(
    [
      'for-each-ref',
      `--format=%(refname)${TAB}%(committerdate:iso-strict)${TAB}%(authorname)${TAB}%(subject)`,
      'refs/heads',
      'refs/remotes/origin',
    ],
    root,
  );
  if (refs.code !== 0) return { error: refs.stderr.trim() || 'не удалось прочитать список ветвей' };

  const base = await resolveBase(root, preferredBase);

  interface Raw extends Omit<BranchInfo, 'developOnly' | 'releaseOnly' | 'state'> {}
  const raw: Raw[] = [];
  const seen = new Set<string>();
  const rows = refs.stdout.split('\n').filter((line) => line.trim());

  // Сначала локальные, потом удалённые: при одинаковом коротком имени выигрывает локальная.
  const parsed = rows.map((line) => {
    const [full, date, author, subject] = line.split(TAB);
    const remote = full.startsWith('refs/remotes/');
    const name = remote ? full.replace('refs/remotes/', '') : full.replace('refs/heads/', '');
    return { full, date: date ?? '', author: author ?? '', subject: subject ?? '', remote, name };
  });
  parsed.sort((a, b) => Number(a.remote) - Number(b.remote));

  for (const entry of parsed) {
    const short = entry.name.replace(/^origin\//, '');
    if (!/^release/i.test(short)) continue;
    if (seen.has(short)) continue;
    seen.add(short);
    raw.push({
      name: entry.name,
      ref: entry.name,
      remote: entry.remote,
      date: entry.date,
      author: entry.author,
      subject: entry.subject,
    });
  }

  const branches: BranchInfo[] = await Promise.all(
    raw.map(async (item) => {
      if (!base.ref) {
        return { ...item, developOnly: 0, releaseOnly: 0, state: 'unknown' as BranchState, error: base.note };
      }
      const counts = await git(['rev-list', '--left-right', '--count', `${base.ref}...${item.ref}`], root);
      if (counts.code !== 0) {
        return {
          ...item,
          developOnly: 0,
          releaseOnly: 0,
          state: 'unknown' as BranchState,
          error: counts.stderr.trim() || 'не удалось сравнить ветки',
        };
      }
      const [left, right] = counts.stdout.trim().split(/\s+/).map((n) => Number(n) || 0);
      const developOnly = left;
      const releaseOnly = right;
      const state: BranchState =
        developOnly === 0 && releaseOnly === 0
          ? 'equal'
          : releaseOnly === 0
            ? 'develop-ahead'
            : developOnly === 0
              ? 'release-ahead'
              : 'diverged';
      return { ...item, developOnly, releaseOnly, state };
    }),
  );

  branches.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  return {
    root,
    head: repo.head ?? '',
    base: base.ref,
    baseRef: base.ref,
    baseNote: base.note,
    branches,
  };
}

export interface CommitInfo {
  hash: string;
  short: string;
  date: string;
  author: string;
  subject: string;
}

export interface CommitReport {
  baseRef: string | null;
  ref: string;
  mergeBase: string | null;
  /** Изменения в ветке относительно точки расхождения. */
  stat: string;
  /** Коммиты только в develop. */
  developOnly: CommitInfo[];
  /** Коммиты только в release-ветке. */
  releaseOnly: CommitInfo[];
  error?: string;
}

function parseLog(out: string): CommitInfo[] {
  return out
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const [hash, date, author, subject] = line.split('\x1f');
      return {
        hash: hash ?? '',
        short: (hash ?? '').slice(0, 7),
        date: date ?? '',
        author: author ?? '',
        subject: subject ?? '',
      };
    });
}

/** Детали по одной ветке: коммиты каждой стороны и объём изменений. */
export async function branchCommits(
  path: string,
  ref: string,
  base?: string | null,
  limit = 60,
): Promise<CommitReport | { error: string }> {
  const repo = await checkRepo(path);
  if (!repo.ok || !repo.root) return { error: repo.error ?? 'репозиторий недоступен' };
  const root = repo.root;
  const baseRef = base ?? (await resolveBase(root)).ref;
  if (!baseRef) {
    return { baseRef: null, ref, mergeBase: null, stat: '', developOnly: [], releaseOnly: [], error: 'нет ветки develop для сравнения' };
  }

  const format = `--format=%H%x1f%cI%x1f%an%x1f%s`;
  const [devOnly, relOnly, stat, mergeBase] = await Promise.all([
    git(['log', format, `--max-count=${limit}`, baseRef, '--not', ref], root),
    git(['log', format, `--max-count=${limit}`, ref, '--not', baseRef], root),
    git(['diff', '--shortstat', `${baseRef}...${ref}`], root),
    git(['merge-base', baseRef, ref], root),
  ]);

  return {
    baseRef,
    ref,
    mergeBase: mergeBase.code === 0 ? mergeBase.stdout.trim() : null,
    stat: stat.stdout.trim(),
    developOnly: parseLog(devOnly.stdout),
    releaseOnly: parseLog(relOnly.stdout),
  };
}

/** Список веток удалённого репозитория без клонирования (проверка связи и ключа). */
export async function lsRemote(url: string, key: string): Promise<{ ok: boolean; heads?: string[]; error?: string }> {
  if (!url.trim()) return { ok: false, error: 'не задан адрес репозитория' };
  const args = ['ls-remote', '--heads', url];
  const env = key ? { GIT_SSH_COMMAND: sshCommand(key) } : undefined;
  const result = await git(args, process.cwd(), { env });
  if (result.code !== 0) return { ok: false, error: lastLines(result.stderr) };
  const heads = result.stdout
    .split('\n')
    .filter((line) => line.includes('refs/heads/'))
    .map((line) => line.split('refs/heads/')[1]?.trim() ?? '')
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, 'ru'));
  return { ok: true, heads };
}

function lastLines(text: string, count = 6): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.slice(-count).join('\n');
}

/** Клон по SSH-ключу с потоком прогресса в колбэк. */
export function cloneRepo(
  url: string,
  dest: string,
  key: string,
  onLine: (text: string) => void,
): Promise<{ ok: boolean; root?: string; error?: string }> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    if (key) env.GIT_SSH_COMMAND = sshCommand(key);
    const child = spawn('git', ['clone', '--progress', url, dest], { env });
    let stderr = '';
    const pump = (chunk: Buffer): void => {
      const text = chunk.toString('utf8');
      stderr += text;
      for (const line of text.split(/[\r\n]+/)) {
        const trimmed = line.trim();
        if (trimmed) onLine(trimmed);
      }
    };
    child.stdout.on('data', pump);
    child.stderr.on('data', pump);
    child.on('error', (error) => resolve({ ok: false, error: error.message }));
    child.on('close', (code) => {
      if (code === 0) resolve({ ok: true, root: dest });
      else resolve({ ok: false, error: lastLines(stderr) || `git clone завершился с кодом ${code}` });
    });
  });
}

/** git fetch --all --prune для уже склонированного репозитория. */
export async function fetchAll(root: string, key: string): Promise<{ ok: boolean; error?: string }> {
  const env = key ? { GIT_SSH_COMMAND: sshCommand(key) } : undefined;
  const result = await git(['fetch', '--all', '--prune'], root, { env });
  return result.code === 0 ? { ok: true } : { ok: false, error: lastLines(result.stderr) };
}
