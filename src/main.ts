/**
 * Main-процесс: окно, настройки и мост к git. Вся работа с git — в ./git: только чтение и клон по
 * SSH-ключу, пуши и мержи приложение не делает.
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { branchCommits, checkRepo, cloneRepo, fetchAll, listBranches, lsRemote, mirrorRepo } from './git';

interface Settings {
  repo: string;
  /** Пустая строка — авто: origin/develop, иначе локальная develop. */
  baseBranch: string;
  gitlabUrl: string;
  sshKey: string;
  width: number;
  height: number;
}

let win: BrowserWindow | null = null;

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json');
}

const defaults = (): Settings => ({
  repo: '',
  baseBranch: '',
  gitlabUrl: '',
  sshKey: '',
  width: 1060,
  height: 760,
});

function loadSettings(): Settings {
  try {
    return { ...defaults(), ...(JSON.parse(readFileSync(settingsPath(), 'utf8')) as Partial<Settings>) };
  } catch {
    return defaults();
  }
}

function saveSettings(patch: Partial<Settings>): Settings {
  const next = { ...loadSettings(), ...patch };
  mkdirSync(dirname(settingsPath()), { recursive: true });
  writeFileSync(settingsPath(), JSON.stringify(next, null, 2));
  return next;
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

ipcMain.handle('dialog:folder', async (_event, payload: { title?: string; defaultPath?: string }) => {
  const result = await dialog.showOpenDialog(win!, {
    title: payload?.title ?? 'Выберите папку',
    defaultPath: payload?.defaultPath || undefined,
    properties: ['openDirectory', 'createDirectory'],
  });
  return result.canceled ? '' : result.filePaths[0];
});

ipcMain.handle('dialog:file', async (_event, payload: { title?: string; defaultPath?: string }) => {
  const result = await dialog.showOpenDialog(win!, {
    title: payload?.title ?? 'Выберите файл',
    defaultPath: payload?.defaultPath || undefined,
    properties: ['openFile', 'showHiddenFiles'],
  });
  return result.canceled ? '' : result.filePaths[0];
});

ipcMain.handle('repo:check', async (_event, payload: { path: string }) => checkRepo(payload?.path ?? ''));

ipcMain.handle('repo:branches', async (_event, payload: { path: string; base?: string }) => {
  const settings = loadSettings();
  return listBranches(payload?.path ?? '', payload?.base || settings.baseBranch || undefined);
});

ipcMain.handle('repo:commits', async (_event, payload: { path: string; ref: string; base?: string | null }) =>
  branchCommits(payload?.path ?? '', payload?.ref ?? '', payload?.base ?? null),
);

ipcMain.handle('repo:fetch', async (_event, payload: { path: string }) => {
  const settings = loadSettings();
  const root = (payload?.path ?? settings.repo ?? '').trim();
  if (!root) return { ok: false, error: 'репозиторий не выбран' };
  const result = await fetchAll(root, settings.sshKey || '');
  return result.ok ? { ok: true } : { ok: false, error: result.error };
});

ipcMain.handle('gitlab:test', async (_event, payload: { url: string; key: string }) =>
  lsRemote(payload?.url ?? '', payload?.key ?? ''),
);

/** Каталог кэша для адреса: userData/mirrors/<hash>.git — один кэш на репозиторий. */
function mirrorCachePath(url: string): string {
  const id = createHash('sha1').update(url.trim()).digest('hex').slice(0, 12);
  return join(app.getPath('userData'), 'mirrors', `${id}.git`);
}

// Режим «только чтение»: bare-кэш в данных приложения, рабочей копии на диске нет.
ipcMain.handle('gitlab:mirror', async (_event, payload: { url: string; key: string; dir?: string }) => {
  const url = (payload?.url ?? '').trim();
  const key = payload?.key ?? '';
  if (!url) return { ok: false, error: 'не задан адрес репозитория' };
  const dir = (payload?.dir ?? '').trim() || mirrorCachePath(url);
  const result = await mirrorRepo(url, key, dir, (line) =>
    win?.webContents.send('gitlab:event', { type: 'line', text: line }),
  );
  if (result.ok) win?.webContents.send('gitlab:event', { type: 'done', root: result.root, mode: 'mirror' });
  return result;
});

ipcMain.handle('gitlab:clone', async (_event, payload: { url: string; key: string; dest: string }) => {
  const url = (payload?.url ?? '').trim();
  const dest = (payload?.dest ?? '').trim();
  const key = payload?.key ?? '';
  if (!url) return { ok: false, error: 'не задан адрес репозитория' };
  if (!dest) return { ok: false, error: 'не задана папка для клонирования' };
  if (existsSync(dest) && existsSync(join(dest, '.git'))) {
    // Папка уже репозиторий — не клонируем, а обновляем.
    const fetched = await fetchAll(dest, key);
    return fetched.ok ? { ok: true, root: dest, reused: true } : { ok: false, error: fetched.error };
  }
  const result = await cloneRepo(url, dest, key, (line) => win?.webContents.send('gitlab:event', { type: 'line', text: line }));
  if (result.ok) win?.webContents.send('gitlab:event', { type: 'done', root: result.root });
  return result;
});

ipcMain.handle('shell:open', async (_event, path: string) => {
  if (path && existsSync(path)) await shell.openPath(path);
  return true;
});
