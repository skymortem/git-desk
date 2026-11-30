/**
 * Вся работа с git. Только чтение: пуши, мержи, переключения ветвей и рабочая копия приложению не нужны.
 * Вынесено из main.ts, чтобы проверялось без Electron.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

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
  /** true — репозиторий без рабочей копии (bare-кэш, «только чтение» с удалённого). */
  bare: boolean;
  /** Для bare-кэша — адрес origin, чтобы показывать его вместо служебного пути кэша. */
  remoteUrl?: string;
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
  /** true — bare-репозиторий: рабочей копии нет, читаем только историю. */
  bare?: boolean;
  error?: string;
}

const TAB = '\t';

/**
 * Проверка, что в каталоге лежит git-репозиторий; возвращает его корень и текущую ветку.
 * Понимает и обычный репозиторий, и bare (кэш без рабочей копии).
 */
export async function checkRepo(path: string): Promise<RepoCheck> {
  if (!path) return { ok: false, error: 'путь не задан' };
  const inside = await git(['rev-parse', '--is-inside-work-tree'], path);
  if (inside.code === 0 && inside.stdout.trim() === 'true') {
    const root = await git(['rev-parse', '--show-toplevel'], path);
    const head = await git(['rev-parse', '--abbrev-ref', 'HEAD'], path);
    return { ok: true, root: root.stdout.trim(), head: head.stdout.trim(), bare: false };
  }
  const bare = await git(['rev-parse', '--is-bare-repository'], path);
  if (bare.code === 0 && bare.stdout.trim() === 'true') {
    const root = await git(['rev-parse', '--absolute-git-dir'], path);
    const head = await git(['rev-parse', '--abbrev-ref', 'HEAD'], path);
    const branch = head.stdout.trim();
    // В bare-кэше HEAD часто указывает на ещё не созданную ветку — показывать «HEAD» незачем.
    return { ok: true, root: root.stdout.trim(), head: branch === 'HEAD' ? '' : branch, bare: true };
  }
  return { ok: false, error: 'это не git-репозиторий (или каталог недоступен)' };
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
  let remoteUrl: string | undefined;
  if (repo.bare) {
    const origin = await git(['remote', 'get-url', 'origin'], root);
    if (origin.code === 0) remoteUrl = origin.stdout.trim() || undefined;
  }
  return {
    root,
    head: repo.head ?? '',
    bare: repo.bare === true,
    remoteUrl,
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

/**
 * Объём изменений ветки от точки расхождения. В кэше без блобов (partial clone) строки не
 * посчитать без выкачивания содержимого файлов, поэтому там показываем число изменённых файлов.
 */
async function diffStat(root: string, baseRef: string, ref: string): Promise<string> {
  const shortstat = await git(['diff', '--shortstat', `${baseRef}...${ref}`], root, {
    env: { GIT_NO_LAZY_FETCH: '1' },
  });
  if (shortstat.code === 0) return shortstat.stdout.trim();

  const names = await git(['diff', '--name-only', `${baseRef}...${ref}`], root, {
    env: { GIT_NO_LAZY_FETCH: '1' },
  });
  if (names.code !== 0) return '';
  const count = names.stdout.split('\n').filter((line) => line.trim()).length;
  if (!count) return '';
  return `${count} ${count === 1 ? 'файл' : count < 5 ? 'файла' : 'файлов'} изменено (кэш без содержимого файлов — строки не считаются)`;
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
  const [devOnly, relOnly, mergeBase] = await Promise.all([
    git(['log', format, `--max-count=${limit}`, baseRef, '--not', ref], root),
    git(['log', format, `--max-count=${limit}`, ref, '--not', baseRef], root),
    git(['merge-base', baseRef, ref], root),
  ]);

  return {
    baseRef,
    ref,
    mergeBase: mergeBase.code === 0 ? mergeBase.stdout.trim() : null,
    stat: await diffStat(root, baseRef, ref),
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

/** Запуск git с построчным потоком вывода (прогресс фетча). */
function runStreaming(
  args: string[],
  cwd: string,
  key: string,
  onLine: (text: string) => void,
): Promise<{ ok: boolean; stderr: string }> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
    if (key) env.GIT_SSH_COMMAND = sshCommand(key);
    const child = spawn('git', args, { cwd, env });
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
    child.on('error', (error) => resolve({ ok: false, stderr: error.message }));
    child.on('close', (code) => resolve({ ok: code === 0, stderr }));
  });
}

export interface MirrorResult {
  ok: boolean;
  root?: string;
  /** true — кэш создан заново, false — обновили существующий. */
  created?: boolean;
  /** false — сервер не умеет partial clone, история скачана целиком. */
  partial?: boolean;
  error?: string;
}

/**
 * Кэш удалённого репозитория без рабочей копии: bare-репозиторий, в который складываются только
 * коммиты и деревья (`--filter=blob:none`), содержимое файлов не скачивается. Ветки живут
 * в refs/remotes/origin/*, поэтому сравнения и база `origin/develop` работают как в обычном клоне.
 * Приложение только читает этот кэш; рабочего дерева на диске нет, «открыть проект» нечего.
 */
export async function mirrorRepo(
  url: string,
  key: string,
  dir: string,
  onLine: (text: string) => void,
): Promise<MirrorResult> {
  const target = (dir ?? '').trim();
  if (!url.trim()) return { ok: false, error: 'не задан адрес репозитория' };
  if (!target) return { ok: false, error: 'не задан каталог кэша' };

  const created = !existsSync(join(target, 'HEAD'));
  if (created) {
    mkdirSync(target, { recursive: true });
    const init = await git(['init', '--bare', '--quiet', target], process.cwd());
    if (init.code !== 0) return { ok: false, error: lastLines(init.stderr) || 'не удалось создать кэш' };
    onLine(`создан bare-кэш ${target}`);
  }

  const hasOrigin = await git(['remote', 'get-url', 'origin'], target);
  const setup = hasOrigin.code === 0
    ? await git(['remote', 'set-url', 'origin', url], target)
    : await git(['remote', 'add', 'origin', url], target);
  if (setup.code !== 0) return { ok: false, error: lastLines(setup.stderr) || 'не удалось настроить origin' };

  const configs: [string, string][] = [
    ['remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'],
    ['remote.origin.tagOpt', '--no-tags'],
    ['remote.origin.promisor', 'true'],
    ['remote.origin.partialclonefilter', 'blob:none'],
  ];
  for (const [name, value] of configs) await git(['config', name, value], target);

  const filtered = await runStreaming(['fetch', '--prune', '--no-tags', '--progress', '--filter=blob:none', 'origin'], target, key, onLine);
  if (filtered.ok) return { ok: true, root: target, created, partial: true };

  // Старый сервер без поддержки фильтра: качаем историю целиком, кэш остаётся без рабочей копии.
  if (/filter/i.test(filtered.stderr)) {
    onLine('сервер не поддерживает partial clone — качаю историю целиком');
    await git(['config', '--unset', 'remote.origin.promisor'], target);
    await git(['config', '--unset', 'remote.origin.partialclonefilter'], target);
    const plain = await runStreaming(['fetch', '--prune', '--no-tags', '--progress', 'origin'], target, key, onLine);
    if (plain.ok) return { ok: true, root: target, created, partial: false };
    return { ok: false, error: lastLines(plain.stderr) };
  }
  return { ok: false, error: lastLines(filtered.stderr) };
}

/* ─────────── проекты ─────────── */

export interface Project {
  id: string;
  name: string;
  url: string;
  key: string;
}

export interface ProjectReport {
  id: string;
  name: string;
  url: string;
  /** Путь к bare-кэшу проекта (null, если кэш ещё не создан). */
  root: string | null;
  base: string | null;
  baseRef: string | null;
  baseNote?: string;
  /** Последняя по версии release-ветка проекта. */
  branch: BranchInfo | null;
  /** Остальные релизные ветки (кроме основной), новые сверху. */
  extraReleases: BranchInfo[];
  /** Hotfix-ветки расширений: release/*_cfe. */
  hotfixes: BranchInfo[];
  /** Все release-ветки проекта — для подсказок и проверок. */
  branches: BranchInfo[];
  error?: string;
}

/** Естественное сравнение версий в имени ветки: release/1.10 новее release/1.9. */
export function compareBranchVersion(a: string, b: string): number {
  const split = (name: string): (string | number)[] =>
    name
      .replace(/^release[\/_-]?/i, '')
      .split(/[.\-_\/]/)
      .filter((part) => part !== '')
      .map((part) => (/^\d+$/.test(part) ? Number(part) : part));
  const left = split(a);
  const right = split(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const x = left[i];
    const y = right[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (typeof x === 'number' && typeof y === 'number') {
      if (x !== y) return x - y;
    } else {
      const cmp = String(x).localeCompare(String(y), 'ru', { numeric: true });
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

/** Последняя созданная release-ветка: старшинство по версии в имени. */
export function latestRelease(branches: BranchInfo[]): BranchInfo | null {
  return classifyRelease(branches).main;
}

export interface ReleaseGroups {
  /** Основная релизная ветка: release/* без суффикса _cfe. */
  main: BranchInfo | null;
  /** Остальные релизные ветки проекта (кроме основной), новые сверху. */
  extras: BranchInfo[];
  /** Hotfix-ветки расширений: release/*_cfe. */
  hotfixes: BranchInfo[];
}

const RELEASE_FAMILY = /^release[\/_-]/i;
const HOTFIX_SUFFIX = /_cfe$/i;

function shortBranchName(name: string): string {
  return name.replace(/^origin\//, '');
}

/**
 * Делит ветки проекта на основную релизную, дополнительные релизные и hotfix-ветки расширений
 * (`release/*_cfe`). Сортировка — по версии в имени, новые сверху.
 */
export function classifyRelease(branches: BranchInfo[]): ReleaseGroups {
  const plain: BranchInfo[] = [];
  const hotfixes: BranchInfo[] = [];
  for (const branch of branches) {
    const short = shortBranchName(branch.name);
    if (!RELEASE_FAMILY.test(short)) continue;
    if (HOTFIX_SUFFIX.test(short)) hotfixes.push(branch);
    else plain.push(branch);
  }
  const byVersion = (a: BranchInfo, b: BranchInfo): number => compareBranchVersion(b.name, a.name);
  plain.sort(byVersion);
  hotfixes.sort(byVersion);
  const [main = null, ...extras] = plain;
  return { main, extras, hotfixes };
}

/** Данные строки проекта: последняя release-ветка, её база и расхождение. */
export async function projectReport(project: Project, path: string): Promise<ProjectReport> {
  const empty: ProjectReport = {
    id: project.id,
    name: project.name,
    url: project.url,
    root: null,
    base: null,
    baseRef: null,
    branch: null,
    branches: [],
    extraReleases: [],
    hotfixes: [],
  };
  if (!project.url.trim()) {
    return { ...empty, error: 'не задан SSH-адрес репозитория — заполните его в настройках' };
  }
  if (!existsSync(join(path, 'HEAD'))) {
    return { ...empty, error: 'кэш не создан — откройте проект в настройках («Открыть только для чтения»)' };
  }
  const report = await listBranches(path);
  if ('error' in report) return { ...empty, error: report.error };
  const groups = classifyRelease(report.branches);
  return {
    ...empty,
    root: report.root,
    base: report.base,
    baseRef: report.baseRef,
    baseNote: report.baseNote,
    branch: groups.main,
    extraReleases: groups.extras,
    hotfixes: groups.hotfixes,
    branches: report.branches,
  };
}

/** git fetch для уже открытого репозитория: обычного (`--all --prune`) или bare-кэша. */
export async function fetchAll(root: string, key: string): Promise<{ ok: boolean; error?: string }> {
  const env = key ? { GIT_SSH_COMMAND: sshCommand(key) } : undefined;
  const repo = await checkRepo(root);
  if (repo.bare) {
    const filtered = await git(['fetch', '--prune', '--no-tags', '--filter=blob:none', 'origin'], root, { env });
    if (filtered.code === 0) return { ok: true };
    if (/filter/i.test(filtered.stderr)) {
      const plain = await git(['fetch', '--prune', '--no-tags', 'origin'], root, { env });
      return plain.code === 0 ? { ok: true } : { ok: false, error: lastLines(plain.stderr) };
    }
    return { ok: false, error: lastLines(filtered.stderr) };
  }
  const result = await git(['fetch', '--all', '--prune'], root, { env });
  return result.code === 0 ? { ok: true } : { ok: false, error: lastLines(result.stderr) };
}
