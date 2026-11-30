/* Renderer: список проектов (у каждого — последняя release-ветка), детали справа и окно настроек. */
const api = window.app;

const el = (id) => document.getElementById(id);

const state = {
  settings: null,
  projects: [],
  active: '',
  rows: [],
  busy: false,
  lastRefresh: 0,
  /** Первая строка ошибки fetch по каждому проекту: id → текст. */
  notices: {},
};

const STATE_TEXT = {
  equal: 'совпадает с develop',
  'develop-ahead': 'develop ушёл вперёд',
  'release-ahead': 'в ветке есть свои коммиты',
  diverged: 'расхождения в обе стороны',
  unknown: 'сравнить не с чем',
};

function fmtDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function relDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const sec = Math.round((Date.now() - date.getTime()) / 1000);
  const units = [
    [60, 'сек'],
    [60, 'мин'],
    [24, 'ч'],
    [7, 'дн'],
    [4.35, 'нед'],
    [12, 'мес'],
  ];
  let value = sec;
  let label = 'сек';
  for (const [limit, name] of units) {
    if (Math.abs(value) < limit) break;
    value = value / limit;
    label = name;
  }
  if (label === 'сек' && value < 60) return 'только что';
  return `${Math.round(value)} ${label} назад`;
}

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

function firstLine(text) {
  return (
    String(text ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)[0] ?? ''
  );
}

function activeRow() {
  return state.rows.find((row) => row.id === state.active) ?? null;
}

/* ─────────── верхняя панель ─────────── */

function renderBar() {
  const row = activeRow();
  const title = el('project-title');
  title.textContent = row ? row.name || 'Без имени' : 'не выбран';
  title.title = row?.url ?? '';

  const info = el('base-info');
  info.replaceChildren();
  if (!row) return;
  if (row.base) info.append('сравнение с ', h('code', { text: row.base }));
  else if (row.baseNote) info.append(row.baseNote);
  if (row.branch) info.append(' · ветка ', h('code', { text: row.branch.name }));
  const notice = state.notices[row.id];
  if (notice) info.append(' · ', h('span', { class: 'notice', text: notice, title: notice }));
}

/* ─────────── список проектов ─────────── */

function renderList() {
  const box = el('projects');
  box.replaceChildren();
  const empty = el('empty');

  if (!state.rows.length) {
    empty.hidden = false;
    empty.textContent = state.projects.length
      ? 'Данных по проектам нет — откройте проект в настройках (кнопка «Открыть только для чтения»).'
      : 'Проектов пока нет — добавьте их в «Настройках».';
    return;
  }
  empty.hidden = true;

  for (const row of state.rows) {
    const branch = row.branch;
    const name = row.name || 'Без имени';
    const dot = branch?.state ?? 'unknown';
    const subject = row.error ?? branch?.subject ?? '—';

    const counts = h(
      'span',
      { class: 'b-counts' },
      h('i', {
        class: `cnt dev${branch?.developOnly ? '' : ' zero'}`,
        text: `develop +${branch?.developOnly ?? 0}`,
        title: 'коммитов есть в develop, но нет в последней release-ветке проекта',
      }),
      h('i', {
        class: `cnt rel${branch?.releaseOnly ? '' : ' zero'}`,
        text: `release +${branch?.releaseOnly ?? 0}`,
        title: 'коммитов есть в последней release-ветке проекта, но нет в develop',
      }),
    );

    box.append(
      h(
        'button',
        {
          class: `branch${state.active === row.id ? ' active' : ''}`,
          'data-state': dot,
          title: row.error ?? STATE_TEXT[dot],
          onclick: () => void selectProject(row.id),
        },
        h('i', { class: `dot ${dot}` }),
        h(
          'span',
          { class: 'b-main' },
          h(
            'span',
            { class: 'b-name' },
            name,
            branch ? h('em', { class: 'tag', text: branch.name }) : null,
          ),
          h('span', { class: 'b-subject', text: subject }),
          row.extraReleases?.length
            ? h('span', { class: 'warn red', text: 'Обнаружено больше 1 релизной ветки' })
            : null,
          row.hotfixes?.length ? h('span', { class: 'warn yellow', text: 'Есть hotfix ветки' }) : null,
        ),
        h(
          'span',
          { class: 'b-side' },
          h('span', { class: 'b-date', title: branch ? relDate(branch.date) : '', text: branch ? fmtDate(branch.date) : '—' }),
          branch ? counts : null,
        ),
      ),
    );
  }
}

/* ─────────── детали проекта ─────────── */

async function selectProject(id) {
  state.active = id;
  renderBar();
  renderList();
  await api.settings.save({ activeProject: id });
  const row = activeRow();
  if (row) void renderDetail(row);
}

async function renderDetail(row) {
  const detail = el('detail');
  if (!row) {
    detail.replaceChildren(h('p', { class: 'detail-empty', text: 'Выберите проект в списке слева.' }));
    return;
  }
  if (!row.branch) {
    const hasAlts = row.extraReleases?.length || row.hotfixes?.length;
    detail.replaceChildren(h('h2', { text: row.name || 'Без имени' }));
    if (row.error) detail.append(h('p', { class: 'detail-empty', text: row.error }));
    else if (!hasAlts) {
      detail.append(
        h('p', { class: 'detail-empty', text: 'В проекте нет ветвей release* — создать ветку вида release/1.0.' }),
      );
    }
    appendAltLists(detail, row);
    return;
  }
  detail.replaceChildren(h('p', { class: 'detail-empty', text: 'Читаю коммиты…' }));
  const result = await api.projects.commits(row.id, row.branch.ref, row.baseRef ?? null);
  if (state.active !== row.id) return; // пользователь успел выбрать другой проект
  renderCommits(row, result);
}

/** Списки ветвей, не попавших в основную строку: другие релизы и hotfix-ветки расширений. */
function appendAltLists(detail, row) {
  const altRow = (branch) =>
    h(
      'div',
      { class: 'alt-row' },
      h('i', { class: `dot ${branch.state}`, title: STATE_TEXT[branch.state] }),
      h('span', { class: 'name', text: branch.name }),
      h('span', {
        class: 'meta',
        text: `${fmtDate(branch.date)} · develop +${branch.developOnly} / release +${branch.releaseOnly}`,
      }),
    );

  if (row.extraReleases?.length) {
    detail.append(h('h3', { text: `Другие релизные ветки (${row.extraReleases.length})` }));
    const list = h('div', { class: 'alt-list' });
    for (const branch of row.extraReleases) list.append(altRow(branch));
    detail.append(list);
  }

  if (row.hotfixes?.length) {
    detail.append(h('h3', { text: `Hotfix ветки расширений (${row.hotfixes.length})` }));
    const list = h('div', { class: 'alt-list' });
    for (const branch of row.hotfixes) list.append(altRow(branch));
    detail.append(list);
  }
}

function renderCommits(row, result) {
  const detail = el('detail');
  const branch = row.branch;
  detail.replaceChildren();
  if (result?.error) {
    detail.append(h('h2', { text: branch.name }), h('p', { class: 'detail-empty', text: result.error }));
    appendAltLists(detail, row);
    return;
  }

  const head = h(
    'div',
    { class: 'state-line' },
    h('i', { class: `dot ${branch.state}` }),
    h('span', { text: STATE_TEXT[branch.state] }),
  );

  const mergeBase = result.mergeBase
    ? `точка расхождения ${result.mergeBase.slice(0, 7)}`
    : 'общей точки расхождения нет';
  detail.append(
    h('h2', { text: branch.name }),
    head,
    h('div', {
      class: 'stat',
      text: `${mergeBase}\nизменения в ветке от этой точки: ${result.stat || 'нет'}`,
    }),
  );

  const section = (title, commits, className) => {
    detail.append(h('h3', { text: `${title} (${commits.length})` }));
    if (!commits.length) {
      detail.append(h('p', { class: 'detail-empty', text: 'нет коммитов' }));
      return;
    }
    for (const commit of commits) {
      detail.append(
        h(
          'div',
          { class: 'commit' },
          h('span', { class: `hash ${className}`.trim(), text: commit.short }),
          h('span', { class: 'subject', text: commit.subject }),
          h('span', { class: 'meta', text: `${commit.author} · ${fmtDate(commit.date)}` }),
        ),
      );
    }
  };

  section(`Есть в ${result.baseRef ?? 'develop'}, нет в ветке`, result.developOnly, 'dev');
  section(`Есть в ветке, нет в ${result.baseRef ?? 'develop'}`, result.releaseOnly, 'rel');
  appendAltLists(detail, row);
}

/* ─────────── обновление ─────────── */

async function refresh() {
  if (state.busy) return;
  state.busy = true;
  el('refresh').disabled = true;
  state.lastRefresh = Date.now();
  try {
    const rows = await api.projects.report();
    state.rows = Array.isArray(rows) ? rows : [];
    if (!state.rows.some((row) => row.id === state.active)) state.active = state.rows[0]?.id ?? '';
    renderBar();
    renderList();
    const row = activeRow();
    if (row) void renderDetail(row);
  } catch (error) {
    state.rows = [];
    renderBar();
    renderList();
    el('empty').hidden = false;
    el('empty').textContent = `Не удалось прочитать проекты: ${error?.message ?? error}`;
  } finally {
    state.busy = false;
    el('refresh').disabled = false;
  }
}

/** Единственная кнопка: fetch по каждому проекту, затем перечитать данные. */
async function updateRepo() {
  if (!state.rows.length) {
    await refresh();
    return;
  }
  const button = el('refresh');
  button.disabled = true;
  try {
    const results = await Promise.all(
      state.rows.map(async (row) => {
        const result = await api.projects.sync(row.id);
        return { id: row.id, ok: result?.ok !== false, error: result?.error };
      }),
    );
    state.notices = {};
    for (const result of results) {
      if (!result.ok) state.notices[result.id] = firstLine(result.error) || 'fetch не удался';
    }
  } finally {
    button.disabled = false;
  }
  await refresh();
}

/* ─────────── настройки: проекты ─────────── */

async function saveProjects() {
  const saved = await api.settings.save({ projects: state.projects, activeProject: state.active });
  if (saved) {
    state.settings = saved;
    state.projects = Array.isArray(saved.projects) ? saved.projects : state.projects;
    state.active = saved.activeProject ?? state.active;
  }
}

function projectCard(project) {
  const hint = h('p', { class: 'hint' });
  const log = h('pre', { class: 'log', hidden: 'hidden' });

  const name = h('input', { type: 'text', value: project.name, placeholder: 'Имя проекта', spellcheck: 'false' });
  const url = h('input', { type: 'text', value: project.url, spellcheck: 'false' });
  const key = h('input', { type: 'text', value: project.key, spellcheck: 'false' });

  const persist = async () => {
    project.name = name.value.trim() || project.name;
    project.url = url.value.trim();
    project.key = key.value.trim();
    await saveProjects();
    await refresh();
  };

  const remove = async () => {
    const index = state.projects.findIndex((item) => item.id === project.id);
    if (index >= 0) state.projects.splice(index, 1);
    if (state.active === project.id) state.active = state.projects[0]?.id ?? '';
    await saveProjects();
    renderSettings();
    await refresh();
  };

  const test = async () => {
    hint.textContent = 'Проверяю связь…';
    const result = await api.projects.test(url.value.trim(), key.value.trim());
    if (result?.ok) {
      const heads = result.heads ?? [];
      hint.textContent = `Связь есть: ветвей в удалённом репозитории — ${heads.length}.${heads.length ? ' ' + heads.slice(0, 12).join(', ') : ''}`;
    } else {
      hint.textContent = `Не удалось подключиться: ${result?.error ?? 'неизвестная ошибка'}`;
    }
  };

  const mirror = async () => {
    await persist();
    log.hidden = false;
    log.textContent = '';
    hint.textContent = 'Скачиваю историю ветвей в кэш приложения…';
    const result = await api.projects.mirror(project.id);
    if (result?.ok) {
      hint.textContent = 'Готово: кэш обновлён, проект доступен в списке.';
      await refresh();
    } else {
      hint.textContent = `Не удалось открыть проект: ${result?.error ?? 'неизвестная ошибка'}`;
    }
  };

  for (const input of [name, url, key]) {
    input.addEventListener('change', () => void persist());
  }

  return h(
    'div',
    { class: 'project-card', 'data-id': project.id },
    h(
      'div',
      { class: 'project-card-head' },
      h('span', { class: 'project-card-title', text: project.name || 'Новый проект' }),
      h('button', { class: 'ghost small', text: 'Удалить', onclick: () => void remove() }),
    ),
    h('label', { class: 'field' }, h('span', { text: 'Имя проекта' }), name),
    h('label', { class: 'field' }, h('span', { text: 'SSH-адрес репозитория' }), url),
    h(
      'label',
      { class: 'field' },
      h('span', { text: 'Приватный ключ' }),
      h(
        'span',
        { class: 'field-row' },
        key,
        h('button', {
          class: 'ghost',
          text: 'Выбрать…',
          onclick: async () => {
            const file = await api.pickFile('Выберите приватный SSH-ключ', key.value || '~/.ssh');
            if (file) {
              key.value = file;
              await persist();
            }
          },
        }),
      ),
    ),
    h(
      'div',
      { class: 'actions' },
      h('button', { class: 'secondary', text: 'Проверить связь', onclick: () => void test() }),
      h('button', { class: 'primary', text: 'Открыть только для чтения', onclick: () => void mirror() }),
    ),
    hint,
    log,
  );
}

function renderSettings() {
  const list = el('project-list');
  list.replaceChildren();
  if (!state.projects.length) {
    list.append(h('p', { class: 'hint', text: 'Проектов пока нет — нажмите «Добавить проект».' }));
    return;
  }
  for (const project of state.projects) list.append(projectCard(project));
}

async function addProject() {
  const project = {
    id: globalThis.crypto?.randomUUID?.() ?? String(Date.now()),
    name: '',
    url: '',
    key: '',
  };
  state.projects.push(project);
  await saveProjects();
  renderSettings();
  el('project-list')?.lastElementChild?.querySelector('input')?.focus();
}

function openSettings() {
  renderSettings();
  el('settings-modal').hidden = false;
}

function closeSettings() {
  el('settings-modal').hidden = true;
}

/* ─────────── инициализация ─────────── */

async function init() {
  state.settings = await api.settings.get();
  state.projects = Array.isArray(state.settings?.projects) ? state.settings.projects : [];
  state.active = state.settings?.activeProject || state.projects[0]?.id || '';

  el('refresh').addEventListener('click', () => void updateRepo());
  el('settings-toggle').addEventListener('click', openSettings);
  el('settings-close').addEventListener('click', closeSettings);
  el('project-add').addEventListener('click', () => void addProject());
  el('settings-modal').addEventListener('click', (event) => {
    if (event.target === el('settings-modal')) closeSettings();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !el('settings-modal').hidden) closeSettings();
  });

  api.onProjectEvent((event) => {
    const log = el('project-list').querySelector(`[data-id="${event?.id}"] .log`);
    if (!log) return;
    log.hidden = false;
    if (event?.type === 'line') {
      log.textContent += (log.textContent ? '\n' : '') + event.text;
      log.scrollTop = log.scrollHeight;
    } else if (event?.type === 'done') {
      log.textContent += (log.textContent ? '\n' : '') + `→ кэш готов: ${event.root}`;
    }
  });

  window.addEventListener('focus', () => {
    if (state.busy || !state.projects.length) return;
    if (Date.now() - state.lastRefresh < 5000) return;
    void refresh();
  });

  renderBar();
  renderList();
  if (state.projects.length) await refresh();
}

void init();
