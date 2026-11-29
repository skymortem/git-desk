import { contextBridge, ipcRenderer } from 'electron';

const api = {
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    save: (patch: Record<string, unknown>) => ipcRenderer.invoke('settings:save', patch),
  },
  pickFile: (title: string, defaultPath?: string) => ipcRenderer.invoke('dialog:file', { title, defaultPath }),
  projects: {
    /** Строки списка проектов: последняя release-ветка каждого проекта. */
    report: () => ipcRenderer.invoke('projects:report'),
    commits: (id: string, ref: string, base?: string | null) =>
      ipcRenderer.invoke('project:commits', { id, ref, base }),
    sync: (id: string) => ipcRenderer.invoke('project:sync', { id }),
    mirror: (id: string) => ipcRenderer.invoke('project:mirror', { id }),
    test: (url: string, key: string) => ipcRenderer.invoke('gitlab:test', { url, key }),
  },
  onProjectEvent: (handler: (event: unknown) => void) => {
    ipcRenderer.on('project:event', (_event, payload) => handler(payload));
  },
};

contextBridge.exposeInMainWorld('app', api);
