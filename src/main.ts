/**
 * Main-процесс: окно, настройки с проектами и мост к git. Вся работа с git — в ./git: только чтение,
 * bare-кэш проекта по SSH-ключу; пуши, мержи и рабочую копию приложение не делает.
 */
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { branchCommits, fetchAll, lsRemote, mirrorRepo, projectReport } from './git';
import type { Project } from './git';

interface Settings {
  /** Проекты: имя + адрес + ключ. Кэш каждого лежит в userData/mirrors/<hash адреса>.git. */
  projects: Project[];
  /** id активного проекта (в левой колонке). */
  activeProject: string;
  /** Пустая строка — авто: origin/develop, затем develop. */
  baseBranch: string;
  width: number;
  height: number;
}

let win: BrowserWindow | null = null;

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json');
}

const defaults = (): Settings => ({
  projects: [],
  activeProject: '',
  baseBranch: '',
  width: 1060,
  height: 760,
});

/** id проекта — от адреса: один и тот же адрес = один и тот же кэш. */
function projectId(url: string): string {
  return createHash('sha1').update(url.trim()).digest('hex').slice(0, 12);
}

/** Имя проекта по умолчанию: последние два сегмента адреса. */
function projectName(url: string): string {
  const clean = url.trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const tail = clean.split(/[:/]/).filter(Boolean).slice(-2).join('/');
  return tail || clean || 'проект';
}

/** Каталог bare-кэша проекта: userData/mirrors/<hash адреса>.git. */
function projectPath(project: Project): string {
  return join(app.getPath('userData'), 'mirrors', `${projectId(project.url)}.git`);
}

function normalizeProject(raw: unknown): Project | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Partial<Project>;
  const url = typeof item.url === 'string' ? item.url.trim() : '';
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  const id = typeof item.id === 'string' && item.id ? item.id : '';
  // Проект без адреса тоже храним: пользователь мог только завести карточку и ещё не вписал URL.
  if (!id && !name && !url) return null;
  return {
    id: id || createHash('sha1').update(`${name}|${url}`).digest('hex').slice(0, 12),
    name: name || (url ? projectName(url) : ''),
    url,
    key: typeof item.key === 'string' ? item.key : '',
  };
}

/**
 * Чтение настроек с миграцией старого формата: раньше был один репозиторий (repo + gitlabUrl + sshKey),
 * теперь — список проектов. Старый адрес превращается в один проект, остальное отбрасывается.
 */
function loadSettings(): Settings {
  const base = defaults();
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(readFileSync(settingsPath(), 'utf8')) as Record<string, unknown>;
  } catch {
    return base;
  }

  const projects: Project[] = [];
  if (Array.isArray(raw.projects)) {
    for (const item of raw.projects) {
      const project = normalizeProject(item);
      if (project) projects.push(project);
    }
  } else {
    const legacy = normalizeProject({ url: raw.gitlabUrl, key: raw.sshKey });
    if (legacy) projects.push(legacy);
  }

  const activeRaw = typeof raw.activeProject === 'string' ? raw.activeProject : '';
  const active = projects.some((project) => project.id === activeRaw) ? activeRaw : projects[0]?.id ?? '';

  return {
    ...base,
    projects,
    activeProject: active,
    baseBranch: typeof raw.baseBranch === 'string' ? raw.baseBranch : '',
    width: Number(raw.width) || base.width,
    height: Number(raw.height) || base.height,
  };
}

function saveSettings(patch: Partial<Settings>): Settings {
  const next = { ...loadSettings(), ...patch };
  mkdirSync(dirname(settingsPath()), { recursive: true });
  writeFileSync(settingsPath(), JSON.stringify(next, null, 2));
  return next;
}

function findProject(id: string): Project | null {
  return loadSettings().projects.find((project) => project.id === id) ?? null;
}

function createWindow(): void {
  const settings = loadSettings();
  win = new BrowserWindow({
    width: settings.width,
    height: settings.height,
    minWidth: 900,
    minHeight: 600,
    title: 'Git Desk',
    backgroundColor: '#111417',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(join(__dirname, 'renderer/index.html'));
  if (process.env.GITDESK_DEBUG) {
    win.webContents.on('console-message', (_event, level, message, line, source) => {
      console.log(`[renderer:${level}] ${message} (${source}:${line})`);
    });
  }
  win.on('close', () => {
    const [width, height] = win?.getSize() ?? [1060, 760];
    saveSettings({ width, height });
  });
  win.on('closed', () => {
    win = null;
  });

  // Служебный режим для проверки интерфейса без человека: снимок окна в файл и выход.
  if (process.env.GITDESK_SHOT) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          if (process.env.GITDESK_EVAL) {
            const result = await win?.webContents.executeJavaScript(process.env.GITDESK_EVAL as string, true);
            console.log('GITDESK_EVAL →', JSON.stringify(result));
          }
          if (process.env.GITDESK_SHOT) {
            const image = await win?.webContents.capturePage();
            if (image) writeFileSync(process.env.GITDESK_SHOT as string, image.toPNG());
          }
        } catch (error) {
          console.log('GITDESK_EVAL ошибка:', (error as Error).message);
        }
        app.quit();
      }, Number(process.env.GITDESK_SHOT_DELAY ?? 2500));
    });
  }
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (!win) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('settings:get', () => loadSettings());
ipcMain.handle('settings:save', (_event, patch: Partial<Settings>) => saveSettings(patch));

ipcMain.handle('dialog:file', async (_event, payload: { title?: string; defaultPath?: string }) => {
  const result = await dialog.showOpenDialog(win!, {
    title: payload?.title ?? 'Выберите файл',
    defaultPath: payload?.defaultPath || undefined,
    properties: ['openFile', 'showHiddenFiles'],
  });
  return result.canceled ? '' : result.filePaths[0];
});

/** Строки списка проектов: последняя release-ветка каждого проекта, расхождения с develop. */
ipcMain.handle('projects:report', async () => {
  const settings = loadSettings();
  return Promise.all(
    settings.projects.map((project) => projectReport(project, project.url ? projectPath(project) : '')),
  );
});

ipcMain.handle('project:commits', async (_event, payload: { id: string; ref: string; base?: string | null }) => {
  const project = findProject(payload?.id ?? '');
  if (!project) return { error: 'проект не найден' };
  return branchCommits(projectPath(project), payload?.ref ?? '', payload?.base ?? null);
});

ipcMain.handle('project:sync', async (_event, payload: { id: string }) => {
  const project = findProject(payload?.id ?? '');
  if (!project) return { ok: false, error: 'проект не найден' };
  if (!project.url) return { ok: false, error: 'не задан адрес репозитория' };
  const path = projectPath(project);
  if (!existsSync(join(path, 'HEAD'))) return { ok: false, error: 'кэш не создан' };
  return fetchAll(path, project.key);
});

ipcMain.handle('gitlab:test', async (_event, payload: { url: string; key: string }) =>
  lsRemote(payload?.url ?? '', payload?.key ?? ''),
);

// Режим «только чтение»: bare-кэш проекта в данных приложения, рабочей копии на диске нет.
ipcMain.handle('project:mirror', async (_event, payload: { id: string }) => {
  const project = findProject(payload?.id ?? '');
  if (!project) return { ok: false, error: 'проект не найден' };
  if (!project.url) return { ok: false, error: 'не задан адрес репозитория' };
  const result = await mirrorRepo(project.url, project.key, projectPath(project), (line) =>
    win?.webContents.send('project:event', { id: project.id, type: 'line', text: line }),
  );
  if (result.ok) {
    win?.webContents.send('project:event', { id: project.id, type: 'done', root: result.root });
  }
  return result;
});
