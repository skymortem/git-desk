/** Проверка git-слоя без Electron: npm test (или node dist/git-test.mjs). */
import { branchCommits, checkRepo, listBranches, lsRemote } from '../src/git';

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
