import { execFileSync } from 'node:child_process';
import { readFileSync, appendFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDependencies, checkRegistry, checkRun } from './dependabot-policy.mjs';

export function formatSummaryCode(value) {
  const singleLine = String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim() || '不明なエラー';
  const runs = singleLine.match(/`+/g) ?? [];
  const fence = '`'.repeat(Math.max(0, ...runs.map((run) => run.length)) + 1);
  const padded = singleLine.startsWith('`') || singleLine.endsWith('`') ? ` ${singleLine} ` : singleLine;
  return `${fence}${padded}${fence}`;
}

// 判定の理由には PR 側のロックの文字列が入る。GitHub Actions がログの行をコマンドとして読まないよう、
// 1 行にまとめ、行の途中でも効く ##[ を崩す。
const formatLogLine = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').replaceAll('##[', '# #[');

function writeSummary(lines) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  try {
    appendFileSync(summaryPath, `${lines.join('\n')}\n`);
  } catch (error) {
    console.warn(`ステップサマリーの書き込みをスキップしました: ${error.message}`);
  }
}

function runGh(...args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

export async function main({ gh = runGh, fetchMetadata = fetch } = {}) {
  const { GITHUB_EVENT_PATH, GITHUB_REPOSITORY: repo } = process.env;
  const { workflow_run: run } = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8'));
  const number = Array.isArray(run?.pull_requests) && run.pull_requests.length === 1
    ? run.pull_requests[0]?.number
    : null;

  const api = (path, ...args) => JSON.parse(gh('api', `repos/${repo}/${path}`, ...args));
  const manifest = (path, ref) => JSON.parse(gh('api', `repos/${repo}/contents/${path}?ref=${ref}`,
    '-H', 'Accept: application/vnd.github.raw+json'));
  if (!Number.isSafeInteger(number) || number < 1 || !/^[a-f0-9]{40}$/.test(run?.head_sha)) {
    const message = 'CI実行とPRを一意に紐づけられないため対象外です';
    console.log(message);
    writeSummary(['### Dependabot automerge: スキップ', `- 理由: ${message}`]);
    return;
  }
  const pr = api(`pulls/${number}`);
  const base = api('git/ref/heads/main').object.sha;
  const commit = api(`commits/${run.head_sha}`);
  const rules = api('rules/branches/main?per_page=100');
  let changes;
  try {
    checkRun({ run, repo, pr, base, commit, rules });
    if (pr.changed_files !== 2) throw new Error('変更対象はファイル2件のみです');
    const files = api(`pulls/${number}/files?per_page=3`);
    const diff = {
      files,
      previousManifest: manifest('package.json', base),
      nextManifest: manifest('package.json', run.head_sha),
      previousLock: manifest('package-lock.json', base),
      nextLock: manifest('package-lock.json', run.head_sha),
    };
    changes = checkDependencies(diff);
    await checkRegistry({ changes, previousLock: diff.previousLock, nextLock: diff.nextLock }, fetchMetadata);
    console.log(`検証済み: ${changes.map(({ name, from, to }) => `${name} ${from} -> ${to}`).join(', ')}`);
  } catch (error) {
    const reason = error?.message ?? error;
    console.log(`自動マージせず手動レビュー: ${formatLogLine(reason)}`);
    writeSummary([
      `### Dependabot automerge: 手動レビュー (PR #${number})`,
      `- 理由: ${formatSummaryCode(reason)}`,
    ]);
    return;
  }

  const target = `- 対象: ${changes.map(({ name, from, to }) => `\`${name}\` \`${from}\` -> \`${to}\``).join(', ')}`;
  if (api('git/ref/heads/main').object.sha !== base) {
    const message = 'mainが進んだため、最新mainで再テストが必要です';
    console.log(message);
    writeSummary([
      `### Dependabot automerge: スキップ (PR #${number})`,
      target,
      `- 理由: ${message}`,
    ]);
    return;
  }
  // REST の sha は gh pr merge --match-head-commit に相当する即時マージの条件。
  // HEAD の競合は sha、main の競合はサーバー側のstrict rulesetで拒否する。
  const result = api(`pulls/${number}/merge`, '--method', 'PUT',
    '-f', `sha=${run.head_sha}`, '-f', 'merge_method=merge');
  if (result.merged !== true) throw new Error('GitHubがマージを受け付けませんでした');
  const merged = api(`pulls/${number}`);
  if (merged.merged !== true || merged.head?.sha !== run.head_sha || merged.merge_commit_sha !== result.sha || !/^[a-f0-9]{40}$/.test(result.sha)) {
    throw new Error('マージを確認できませんでした');
  }
  writeSummary([
    `### Dependabot automerge: マージ完了 (PR #${number})`,
    target,
    `- マージコミット: \`${result.sha}\``,
  ]);
}
const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
})();
if (isDirectRun) {
  await main();
}
