import { contextBridge, ipcRenderer } from 'electron';

const api = {
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    save: (patch: Record<string, unknown>) => ipcRenderer.invoke('settings:save', patch),
  },
  pickFolder: (title: string, defaultPath?: string) => ipcRenderer.invoke('dialog:folder', { title, defaultPath }),
  pickFile: (title: string, defaultPath?: string) => ipcRenderer.invoke('dialog:file', { title, defaultPath }),
  repo: {
    check: (path: string) => ipcRenderer.invoke('repo:check', { path }),
    branches: (path: string, base?: string) => ipcRenderer.invoke('repo:branches', { path, base }),
    commits: (path: string, ref: string, base?: string | null) => ipcRenderer.invoke('repo:commits', { path, ref, base }),
    fetch: (path: string) => ipcRenderer.invoke('repo:fetch', { path }),
  },
  gitlab: {
    test: (url: string, key: string) => ipcRenderer.invoke('gitlab:test', { url, key }),
    clone: (url: string, key: string, dest: string) => ipcRenderer.invoke('gitlab:clone', { url, key, dest }),
    mirror: (url: string, key: string, dir?: string) => ipcRenderer.invoke('gitlab:mirror', { url, key, dir }),
  },
  open: (path: string) => ipcRenderer.invoke('shell:open', path),
  onGitlab: (handler: (event: unknown) => void) => {
    ipcRenderer.on('gitlab:event', (_event, payload) => handler(payload));
  },
};

contextBridge.exposeInMainWorld('app', api);
