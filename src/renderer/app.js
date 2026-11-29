/* Renderer: список release*-ветвей, индикатор расхождений с develop, детали и панель GitLab. */
const api = window.app;

const el = (id) => document.getElementById(id);
const state = { settings: null, path: '', report: null, selected: null, busy: false, lastRefresh: 0 };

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
    else if (value !== undefined && value !== null) node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined) continue;
    node.append(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

/* ─────────── репозиторий и список ветвей ─────────── */

/** Длинный путь укорачиваем до «…/последние два сегмента», полный — в подсказке. */
function shortPath(path) {
  if (!path) return 'не выбран';
  const parts = path.split('/').filter(Boolean);
  if (path.length <= 46) return path;
  return '…/' + parts.slice(-2).join('/');
}

function renderRepo() {
  const path = state.path;
  const remote = state.report?.bare ? state.report.remoteUrl : '';
  el('repo-path').textContent = remote ? shortPath(remote) : shortPath(path);
  el('repo-path').title = remote ? `${remote}\nкэш: ${path}` : path;
  el('repo-btn').classList.toggle('filled', !!path);

  const info = el('base-info');
  info.replaceChildren();
  const current = state.report;
  if (!current) return;
  if (current.base) {
    info.append('сравнение с ', h('code', { text: current.base }));
  } else if (current.baseNote) {
    info.append(current.baseNote);
  }
  if (current.head) info.append(' · HEAD: ', h('code', { text: current.head }));
  if (current.bare) {
    info.append(
      h('span', {
        class: 'badge',
        text: 'только чтение',
        title: 'bare-кэш в данных приложения: рабочей копии на диске нет, содержимое файлов не скачано',
      }),
    );
  }
}

function renderList() {
  const box = el('branches');
  box.replaceChildren();
  const empty = el('empty');
  const branches = state.report?.branches ?? [];

  if (!branches.length) {
    empty.hidden = false;
    empty.textContent = state.path
      ? 'Ветвей release* нет. Создайте ветку вида release/1.0 или обновите репозиторий (git fetch).'
      : 'Репозиторий не выбран — нажмите на путь слева сверху.';
    return;
  }
  empty.hidden = true;

  for (const branch of branches) {
    const counts = h(
      'span',
      { class: 'b-counts' },
      h('i', {
        class: `cnt dev${branch.developOnly ? '' : ' zero'}`,
        text: `develop +${branch.developOnly}`,
        title: `коммитов есть в develop, но нет в ${branch.name}`,
      }),
      h('i', {
        class: `cnt rel${branch.releaseOnly ? '' : ' zero'}`,
        text: `release +${branch.releaseOnly}`,
        title: `коммитов есть в ${branch.name}, но нет в develop`,
      }),
    );

    const row = h(
      'button',
      {
        class: `branch${state.selected === branch.ref ? ' active' : ''}`,
        'data-state': branch.state,
        title: branch.error ?? STATE_TEXT[branch.state],
        onclick: () => select(branch.ref),
      },
      h('i', { class: `dot ${branch.state}` }),
      h(
        'span',
        { class: 'b-main' },
        h(
          'span',
          { class: 'b-name' },
          branch.name,
          branch.remote ? h('em', { class: 'tag', text: 'remote' }) : null,
        ),
        h('span', { class: 'b-subject', text: branch.subject || '—' }),
      ),
      h(
        'span',
        { class: 'b-side' },
        h('span', { class: 'b-date', title: relDate(branch.date), text: fmtDate(branch.date) }),
        counts,
      ),
    );
    box.append(row);
  }
}

async function select(ref) {
  state.selected = ref;
  renderList();
  const branch = state.report?.branches.find((item) => item.ref === ref);
  if (!branch) return;
  const detail = el('detail');
  detail.replaceChildren(h('p', { class: 'detail-empty', text: 'Читаю коммиты…' }));

  const result = await api.repo.commits(state.path, branch.ref, state.report?.baseRef ?? null);
  if (state.selected !== ref) return; // пользователь успел выбрать другую ветку
  renderDetail(branch, result);
}

function renderDetail(branch, result) {
  const detail = el('detail');
  detail.replaceChildren();
  if (result?.error) {
    detail.append(h('h2', { text: branch.name }), h('p', { class: 'detail-empty', text: result.error }));
    return;
  }

  const head = h(
    'div',
    { class: 'state-line' },
    h('i', { class: `dot ${branch.state}` }),
    h('span', { text: STATE_TEXT[branch.state] }),
  );

  const mergeBase = result.mergeBase ? `точка расхождения ${result.mergeBase.slice(0, 7)}` : 'общей точки расхождения нет';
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
}

async function refresh(force = true) {
  if (!state.path) {
    renderRepo();
    renderList();
    return;
  }
  if (state.busy) return;
  state.busy = true;
  el('refresh').disabled = true;
  state.lastRefresh = Date.now();
  try {
    const result = await api.repo.branches(state.path);
    if (result?.error) {
      state.report = null;
      renderRepo();
      el('branches').replaceChildren();
      const empty = el('empty');
      empty.hidden = false;
      empty.textContent = `Не удалось прочитать репозиторий: ${result.error}`;
      return;
    }
    state.report = result;
    state.path = result.root;
    if (state.selected && !result.branches.some((b) => b.ref === state.selected)) state.selected = null;
    renderRepo();
    renderList();
    if (!state.selected && result.branches.length) {
      void select(result.branches[0].ref);
    } else if (state.selected && force) {
      const branch = result.branches.find((b) => b.ref === state.selected);
      if (branch) void select(branch.ref);
    }
  } finally {
    state.busy = false;
    el('refresh').disabled = false;
  }
}

async function fetchRepo() {
  if (!state.path) return;
  const button = el('fetch');
  button.disabled = true;
  const info = el('base-info');
  info.textContent = 'git fetch --all --prune…';
  try {
    const result = await api.repo.fetch(state.path);
    if (!result.ok) info.textContent = `fetch не удался: ${result.error}`;
  } finally {
    button.disabled = false;
  }
  await refresh();
}

async function pickRepo() {
  const dir = await api.pickFolder('Выберите локальный git-репозиторий', state.path || undefined);
  if (!dir) return;
  const check = await api.repo.check(dir);
  if (!check.ok) {
    alert(check.error || 'не git-репозиторий');
    return;
  }
  state.path = check.root;
  state.selected = null;
  await api.settings.save({ repo: check.root });
  await refresh();
}

/* ─────────── GitLab ─────────── */

function logLine(text) {
  const log = el('gitlab-log');
  log.hidden = false;
  log.textContent += (log.textContent ? '\n' : '') + text;
  log.scrollTop = log.scrollHeight;
}

function gitlabFields() {
  return {
    url: el('gitlab-url').value.trim(),
    key: el('ssh-key').value.trim(),
    dest: el('clone-dest').value.trim(),
  };
}

async function testGitlab() {
  const { url, key } = gitlabFields();
  const hint = el('gitlab-hint');
  hint.textContent = 'Проверяю связь…';
  await api.settings.save({ gitlabUrl: url, sshKey: key });
  const result = await api.gitlab.test(url, key);
  if (result.ok) {
    const heads = result.heads ?? [];
    hint.textContent = `Связь есть: ветвей в удалённом репозитории — ${heads.length}.${heads.length ? ' ' + heads.slice(0, 12).join(', ') : ''}`;
  } else {
    hint.textContent = `Не удалось подключиться: ${result.error}`;
  }
}

async function cloneGitlab() {
  const { url, key, dest } = gitlabFields();
  if (!url || !dest) {
    el('gitlab-hint').textContent = 'Заполните адрес репозитория и папку для клонирования.';
    return;
  }
  await api.settings.save({ gitlabUrl: url, sshKey: key });
  el('gitlab-log').textContent = '';
  el('gitlab-log').hidden = false;
  const button = el('gitlab-clone');
  button.disabled = true;
  el('gitlab-test').disabled = true;
  el('gitlab-mirror').disabled = true;
  el('gitlab-hint').textContent = 'Клонирую…';
  try {
    const result = await api.gitlab.clone(url, key, dest);
    if (result.ok) {
      el('gitlab-hint').textContent = `Готово: ${result.root}`;
      state.path = result.root;
      state.selected = null;
      await api.settings.save({ repo: result.root });
      el('gitlab-panel').hidden = true;
      await refresh();
    } else {
      el('gitlab-hint').textContent = `Ошибка клонирования: ${result.error}`;
    }
  } finally {
    button.disabled = false;
    el('gitlab-test').disabled = false;
    el('gitlab-mirror').disabled = false;
  }
}

/** Только чтение: история и ветки в bare-кэш приложения, без рабочей копии и без папки для клона. */
async function mirrorGitlab() {
  const { url, key } = gitlabFields();
  if (!url) {
    el('gitlab-hint').textContent = 'Заполните SSH-адрес репозитория.';
    return;
  }
  await api.settings.save({ gitlabUrl: url, sshKey: key });
  const log = el('gitlab-log');
  log.textContent = '';
  log.hidden = false;
  const buttons = [el('gitlab-mirror'), el('gitlab-clone'), el('gitlab-test')];
  for (const button of buttons) button.disabled = true;
  el('gitlab-hint').textContent = 'Скачиваю историю в кэш приложения (без рабочей копии)…';
  try {
    const result = await api.gitlab.mirror(url, key);
    if (result.ok) {
      const note = result.partial === false ? ' (сервер не поддерживает partial clone — история скачана целиком)' : '';
      el('gitlab-hint').textContent = `Готово, только чтение: ${result.root}${note}`;
      state.path = result.root;
      state.selected = null;
      await api.settings.save({ repo: result.root });
      el('gitlab-panel').hidden = true;
      await refresh();
    } else {
      el('gitlab-hint').textContent = `Не удалось открыть только для чтения: ${result.error}`;
    }
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

/* ─────────── инициализация ─────────── */

async function init() {
  state.settings = await api.settings.get();
  state.path = state.settings.repo || '';
  el('gitlab-url').value = state.settings.gitlabUrl || '';
  el('ssh-key').value = state.settings.sshKey || '';
  if (state.settings.sshKey) el('ssh-key').title = state.settings.sshKey;

  el('repo-btn').addEventListener('click', pickRepo);
  el('refresh').addEventListener('click', () => void refresh());
  el('fetch').addEventListener('click', () => void fetchRepo());
  el('gitlab-toggle').addEventListener('click', () => {
    const panel = el('gitlab-panel');
    panel.hidden = !panel.hidden;
    if (!state.settings.sshKey && !el('ssh-key').value) {
      el('ssh-key').placeholder = '~/.ssh/id_ed25519';
    }
  });
  el('gitlab-close').addEventListener('click', () => (el('gitlab-panel').hidden = true));
  el('pick-key').addEventListener('click', async () => {
    const file = await api.pickFile('Выберите приватный SSH-ключ', state.settings.sshKey || '~/.ssh');
    if (file) {
      el('ssh-key').value = file;
      await api.settings.save({ sshKey: file });
    }
  });
  el('pick-dest').addEventListener('click', async () => {
    const dir = await api.pickFolder('Куда клонировать репозиторий');
    if (dir) el('clone-dest').value = dir;
  });
  el('gitlab-test').addEventListener('click', () => void testGitlab());
  el('gitlab-mirror').addEventListener('click', () => void mirrorGitlab());
  el('gitlab-clone').addEventListener('click', () => void cloneGitlab());
  el('gitlab-url').addEventListener('change', () => void api.settings.save({ gitlabUrl: el('gitlab-url').value.trim() }));
  el('ssh-key').addEventListener('change', () => void api.settings.save({ sshKey: el('ssh-key').value.trim() }));

  api.onGitlab((event) => {
    if (event?.type === 'line') logLine(event.text);
    else if (event?.type === 'done') {
      logLine(event.mode === 'mirror' ? `→ кэш только для чтения: ${event.root}` : `→ клонировано в ${event.root}`);
    }
  });

  window.addEventListener('focus', () => {
    if (!state.path || state.busy) return;
    if (Date.now() - state.lastRefresh < 5000) return;
    void refresh(false);
  });

  renderRepo();
  renderList();
  if (state.path) await refresh();
}

void init();
