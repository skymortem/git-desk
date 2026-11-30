/** Проверка git-слоя без Electron: npm test (или node dist/git-test.mjs). */
import {
  branchCommits,
  checkRepo,
  classifyRelease,
  compareBranchVersion,
  fetchAll,
  latestRelease,
  listBranches,
  lsRemote,
  mirrorRepo,
  projectReport,
} from '../src/git';

const root = process.env.GITDESK_FIXTURE ?? `${process.env.HOME}/.hermes/cache/scratch/gitdesk-fixture`;

function show(title: string, report: Awaited<ReturnType<typeof listBranches>>): void {
  console.log(`\n=== ${title}`);
  if ('error' in report) {
    console.log('ошибка:', report.error);
    return;
  }
  console.log('root:', report.root, '| base:', report.base, '| head:', report.head, report.baseNote ?? '');
  for (const branch of report.branches) {
    console.log(
      [
        branch.state.padEnd(13),
        branch.name.padEnd(20),
        branch.date,
        `develop +${branch.developOnly}`,
        `release +${branch.releaseOnly}`,
        '|',
        branch.subject,
        branch.error ? `| ${branch.error}` : '',
      ].join(' '),
    );
  }
}

console.log('checkRepo:', JSON.stringify(await checkRepo(`${root}/work`)));
console.log('checkRepo (не репозиторий):', JSON.stringify(await checkRepo('/tmp')));

show('локальный репозиторий', await listBranches(`${root}/work`));
show('клон (только origin-ветки)', await listBranches(`${root}/clone`));

const detail = await branchCommits(`${root}/work`, 'release/1.3', 'develop');
console.log('\n=== детали release/1.3');
console.log('merge-base:', detail && 'mergeBase' in detail ? detail.mergeBase : null);
console.log('stat:', detail && 'stat' in detail ? detail.stat : null);
console.log('в develop только:', detail && 'developOnly' in detail ? detail.developOnly.map((c) => c.subject) : null);
console.log('в release только:', detail && 'releaseOnly' in detail ? detail.releaseOnly.map((c) => c.subject) : null);

console.log('\n=== ls-remote по локальному bare (без ключа)');
console.log(JSON.stringify(await lsRemote(`file://${root}/origin.git`, '')));

/* ─── режим «только чтение»: bare-кэш без рабочей копии ─── */

const mirrorDir = `${root}/mirror.git`;
const mirror = await mirrorRepo(`file://${root}/origin.git`, '', mirrorDir, (line) => console.log('  |', line));
console.log('\n=== bare-кэш (только чтение)');
console.log('mirror:', JSON.stringify(mirror));
console.log('checkRepo:', JSON.stringify(await checkRepo(mirrorDir)));
show('bare-кэш', await listBranches(mirrorDir));

const mirrorDetail = await branchCommits(mirrorDir, 'origin/release/1.3', 'origin/develop');
console.log('\n=== детали origin/release/1.3 в bare-кэше');
console.log('merge-base:', mirrorDetail && 'mergeBase' in mirrorDetail ? mirrorDetail.mergeBase : null);
console.log('stat:', mirrorDetail && 'stat' in mirrorDetail ? mirrorDetail.stat : null);
console.log(
  'в develop только:',
  mirrorDetail && 'developOnly' in mirrorDetail ? mirrorDetail.developOnly.map((c) => c.subject) : null,
);
console.log(
  'в release только:',
  mirrorDetail && 'releaseOnly' in mirrorDetail ? mirrorDetail.releaseOnly.map((c) => c.subject) : null,
);

console.log('\n=== повторный fetch в кэш (без клона)');
console.log(JSON.stringify(await fetchAll(mirrorDir, '')));

/* ─── проекты: последняя release-ветка и строка проекта ─── */

console.log('\n=== версии ветвей (release/1.9 < release/1.10)');
console.log('compare:', compareBranchVersion('release/1.10', 'release/1.9'), '| ожидаем > 0');
const releases = await listBranches(mirrorDir);
if ('branches' in releases) {
  const latest = latestRelease(releases.branches);
  console.log('последняя release:', latest?.name, '| состояние:', latest?.state);
}

const project = { id: 'p1', name: 'Тестовый проект', url: `file://${root}/origin.git`, key: '' };
const report = await projectReport(project, mirrorDir);
console.log('\n=== строка проекта');
console.log(
  JSON.stringify(
    {
      id: report.id,
      name: report.name,
      error: report.error ?? null,
      base: report.base,
      branch: report.branch?.name ?? null,
      state: report.branch?.state ?? null,
      developOnly: report.branch?.developOnly ?? null,
      releaseOnly: report.branch?.releaseOnly ?? null,
      branches: report.branches.length,
    },
    null,
    2,
  ),
);

const missing = await projectReport({ ...project, id: 'p2' }, `${root}/no-such-cache.git`);
console.log('\n=== проект без кэша');
console.log(JSON.stringify({ error: missing.error, branch: missing.branch }));

/* ─── группировка релизных ветвей и hotfix-ветки ─── */

console.log('\n=== classifyRelease');
if ('branches' in releases) {
  const groups = classifyRelease(releases.branches);
  console.log(
    JSON.stringify(
      {
        main: groups.main?.name ?? null,
        extras: groups.extras.map((b) => b.name),
        hotfixes: groups.hotfixes.map((b) => b.name),
      },
      null,
      2,
    ),
  );
}
console.log('в отчёте: extraReleases =', report.extraReleases.map((b) => b.name));
console.log('в отчёте: hotfixes =', report.hotfixes.map((b) => b.name));
