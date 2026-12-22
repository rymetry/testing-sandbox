import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkDependencies, checkRegistry, checkRun } from './dependabot-policy.mjs';
import { formatSummaryCode, main } from './merge-dependabot.mjs';

function runFixture() {
  const repo = 'rymetry/testing-sandbox';
  const base = 'a'.repeat(40);
  const head = 'b'.repeat(40);
  const bot = { login: 'dependabot[bot]', type: 'Bot' };
  return {
    repo, base,
    run: {
      event: 'pull_request', conclusion: 'success', path: '.github/workflows/pr-ci.yml',
      actor: bot, head_repository: { full_name: repo }, head_sha: head,
      pull_requests: [{ number: 7 }],
    },
    pr: {
      number: 7, state: 'open', draft: false, user: bot,
      base: { repo: { full_name: repo }, ref: 'main', sha: base },
      head: { repo: { full_name: repo }, sha: head },
    },
    commit: { sha: head, parents: [{ sha: base }] },
    rules: [{
      type: 'required_status_checks',
      parameters: {
        strict_required_status_checks_policy: true,
        required_status_checks: [{ context: 'typecheck-build', integration_id: 15368 }],
      },
    }],
  };
}
test('allows only verified Dependabot run with fresh main and strict check', () => {
  assert.doesNotThrow(() => checkRun(runFixture()));
});
const runRejected = 'PR CI の実行元または紐づけを確認できません';
const prRejected = '対象外のPR、またはテスト後に更新されたPRです';
const baseRejected = 'テスト済みのHEADが現在のmainを唯一の親に持っていません';
const rulesRejected = 'mainにGitHub Actionsのtypecheck-buildを必須とするstrict rulesetがありません';
// run.actor と pr.user は同じオブジェクトなので、片方だけ変えるときは置き換える。
for (const [name, mutate, message] of [
  ['CI failure', (f) => { f.run.conclusion = 'failure'; }, runRejected],
  ['another workflow', (f) => { f.run.path = '.github/workflows/deploy.yml'; }, runRejected],
  ['non-PR workflow', (f) => { f.run.event = 'workflow_dispatch'; }, runRejected],
  ['different actor', (f) => { f.run.actor = { ...f.run.actor, login: 'someone' }; }, runRejected],
  ['run from another head repository', (f) => { f.run.head_repository = { full_name: 'someone/fork' }; }, runRejected],
  ['missing association', (f) => { f.run.pull_requests = []; }, runRejected],
  ['ambiguous association', (f) => { f.run.pull_requests.push({ number: 8 }); }, runRejected],
  ['wrong associated PR', (f) => { f.run.pull_requests[0].number = 77; }, runRejected],
  // sha の形式だけで止まるよう、同じ値を PR とコミットにも入れる。
  ...[['one character short', 'b'.repeat(39)], ['one character long', 'b'.repeat(41)], ['uppercase', 'B'.repeat(40)]]
    .map(([label, head]) => [`run head sha ${label}`, (f) => { f.run.head_sha = head; f.pr.head.sha = head; f.commit.sha = head; }, runRejected]),
  ['base sha one character short', (f) => { f.base = 'a'.repeat(39); f.pr.base.sha = f.base; f.commit.parents[0].sha = f.base; }, baseRejected],
  ['fork', (f) => { f.pr.head.repo.full_name = 'someone/fork'; }, prRejected],
  ['PR by another login', (f) => { f.pr.user = { ...f.pr.user, login: 'someone' }; }, prRejected],
  ['PR by a non-Bot user type', (f) => { f.pr.user = { ...f.pr.user, type: 'User' }; }, prRejected],
  ['PR into another repository', (f) => { f.pr.base.repo = { full_name: 'someone/other' }; }, prRejected],
  ['draft', (f) => { f.pr.draft = true; }, prRejected],
  ['closed', (f) => { f.pr.state = 'closed'; }, prRejected],
  ['different base branch', (f) => { f.pr.base.ref = 'release'; }, prRejected],
  ['stale HEAD', (f) => { f.pr.head.sha = 'c'.repeat(40); }, prRejected],
  ['stale PR base sha', (f) => { f.pr.base.sha = 'c'.repeat(40); }, baseRejected],
  ['different tested commit', (f) => { f.commit.sha = 'c'.repeat(40); }, baseRejected],
  ['stale base', (f) => { f.base = 'c'.repeat(40); f.pr.base.sha = f.base; }, baseRejected],
  ['nonlinear HEAD', (f) => { f.commit.parents.push({ sha: 'c'.repeat(40) }); }, baseRejected],
  ['missing protection', (f) => { f.rules = []; }, rulesRejected],
  ['non-status-check rule', (f) => { f.rules[0].type = 'pull_request'; }, rulesRejected],
  ['non-strict protection', (f) => { f.rules[0].parameters.strict_required_status_checks_policy = false; }, rulesRejected],
  ['different required check', (f) => { f.rules[0].parameters.required_status_checks[0].context = 'lint'; }, rulesRejected],
  ['no Actions pin', (f) => { delete f.rules[0].parameters.required_status_checks[0].integration_id; }, rulesRejected],
]) {
  test(`rejects ${name}`, () => {
    const fixture = runFixture();
    mutate(fixture);
    assert.throws(() => checkRun(fixture), { message });
  });
}

function integrity(value) {
  return 'sha512-' + Buffer.alloc(64, value).toString('base64');
}

function updateFixture({ name = 'vite', from = '8.3.5', to = '8.3.6' } = {}) {
  const files = ['package.json', 'package-lock.json'].map((filename) => ({ filename, status: 'modified', changes: 2 }));
  const manifest = (version) => ({ scripts: { build: 'vite build' }, devDependencies: { typescript: '4.155.0', [name]: version } });
  const entry = (version, integrity) => ({
    version, resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${version}.tgz`, integrity, dev: true,
  });
  const lock = (version, integrity) => ({
    lockfileVersion: 3,
    packages: { '': { devDependencies: manifest(version).devDependencies }, [`node_modules/${name}`]: entry(version, integrity) },
  });
  return {
    files, previousManifest: manifest(from), nextManifest: manifest(to),
    previousLock: lock(from, integrity('before')), nextLock: lock(to, integrity('after')),
  };
}

// 戻り値の件数まで照合するため、名前の一覧を完全一致で比べる。
const changedNames = (fixture) => checkDependencies(fixture).map(({ name }) => name);

test('allows only one pinned, ordinary patch or minor across all allowlisted devDependencies', () => {
  assert.deepEqual(checkDependencies(updateFixture()), [{ name: 'vite', from: '8.3.5', to: '8.3.6' }]);
  assert.deepEqual(checkDependencies(updateFixture({
    name: '@cloudflare/workers-types', from: '5.20261029.1', to: '5.20261109.1',
  })), [{ name: '@cloudflare/workers-types', from: '5.20261029.1', to: '5.20261109.1' }]);
  assert.deepEqual(checkDependencies(updateFixture({
    name: '@fontsource/ibm-plex-sans', from: '5.3.0', to: '5.3.1',
  })), [{ name: '@fontsource/ibm-plex-sans', from: '5.3.0', to: '5.3.1' }]);
  assert.deepEqual(checkDependencies(updateFixture({
    name: 'typescript', from: '7.0.2', to: '7.0.3',
  })), [{ name: 'typescript', from: '7.0.2', to: '7.0.3' }]);
});
const versionRejected = '安定版の固定バージョンを同一メジャー内で上げる場合のみ対象です';
for (const [name, versions, message] of [
  ['major', { to: '9.0.0' }, versionRejected],
  ['downgrade', { to: '8.3.4' }, versionRejected],
  ['minor downgrade with higher patch', { to: '8.2.9' }, versionRejected],
  ['prerelease', { to: '8.3.6-dev' }, versionRejected],
  ['range', { to: '^8.3.6' }, versionRejected],
  ['0.x minor', { from: '0.1.0', to: '0.2.0' }, versionRejected],
  ['unlisted dependency', { name: 'eslint', from: '9.0.1', to: '9.0.2' }, '許可した開発依存1件のみが対象です'],
  ['ten-digit major', { from: '1234567890.0.0', to: '1234567890.0.1' }, versionRejected],
  ['ten-digit minor', { from: '8.1234567890.0', to: '8.1234567890.1' }, versionRejected],
  ['ten-digit patch', { from: '8.3.1234567890', to: '8.3.1234567891' }, versionRejected],
  ['leading zero in major', { from: '08.3.5', to: '08.3.6' }, versionRejected],
  ['leading zero in minor', { from: '8.03.5', to: '8.03.6' }, versionRejected],
  ['leading zero in patch', { from: '8.3.05', to: '8.3.06' }, versionRejected],
  // 文字列として比べると上がって見える下げ。
  ['minor downgrade from two digits', { from: '8.10.0', to: '8.9.0' }, versionRejected],
  ['patch downgrade from two digits', { from: '8.3.10', to: '8.3.9' }, versionRejected],
]) {
  test(`rejects ${name}`, () => assert.throws(() => checkDependencies(updateFixture(versions)), { message }));
}
test('allows nine-digit version parts and compares minor and patch as numbers', () => {
  for (const versions of [
    { name: 'vite', from: '123456789.0.0', to: '123456789.0.1' },
    { name: 'vite', from: '8.123456789.0', to: '8.123456789.1' },
    { name: 'vite', from: '8.3.123456788', to: '8.3.123456789' },
    { name: 'vite', from: '8.9.0', to: '8.10.0' },
    { name: 'vite', from: '8.3.9', to: '8.3.10' },
  ]) {
    assert.deepEqual(checkDependencies(updateFixture(versions)), [versions], `${versions.from} -> ${versions.to}`);
  }
});
test('accepts only package.json and package-lock.json, each modified with a positive integer change count', () => {
  const withFile = (fields) => {
    const fixture = updateFixture();
    Object.assign(fixture.files[1], fields);
    return fixture;
  };
  assert.deepEqual(changedNames(withFile({ changes: 1 })), ['vite']);
  for (const [label, fields] of Object.entries({
    'no changed lines': { changes: 0 },
    'fractional change count': { changes: 1.5 },
    'string change count': { changes: '2' },
    'another file instead of the lockfile': { filename: 'README.md' },
    'package.json twice': { filename: 'package.json' },
  })) {
    assert.throws(() => checkDependencies(withFile(fields)), { message: '変更対象は package.json と package-lock.json のみです' }, label);
  }
});
for (const [name, mutate] of Object.entries({
  'extra file': (f) => { f.files.push({ filename: '.github/workflows/deploy.yml', status: 'modified', changes: 1 }); },
  'rename': (f) => { f.files[0].status = 'renamed'; },
  'second direct dependency': (f) => { f.nextManifest.devDependencies.typescript = '4.156.0'; },
  'modified scripts': (f) => { f.nextManifest.scripts.build = 'node unrelated.mjs'; },
  'transitive lock change': (f) => { f.nextLock.packages['node_modules/unrelated'] = { version: '1.0.0' }; },
  'unapproved registry': (f) => { f.nextLock.packages['node_modules/vite'].resolved = 'https://example.com/vite.tgz'; },
  'install script': (f) => { f.nextLock.packages['node_modules/vite'].hasInstallScript = true; },
})) {
  test(`rejects ${name}`, () => {
    const fixture = updateFixture();
    mutate(fixture);
    assert.throws(() => checkDependencies(fixture));
  });
}

function packageEntry(name, version, fields = {}) {
  return {
    version,
    resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${version}.tgz`,
    integrity: integrity(version),
    ...fields,
  };
}

function viteWithRolldown() {
  const fixture = updateFixture();
  for (const [lock, version] of [[fixture.previousLock, '1.2.15'], [fixture.nextLock, '1.2.16']]) {
    lock.packages['node_modules/vite'].dependencies = { rolldown: version };
    lock.packages['node_modules/rolldown'] = packageEntry('rolldown', version, {
      optionalDependencies: { '@rolldown/binding-linux-x64-gnu': version },
    });
    lock.packages['node_modules/@rolldown/binding-linux-x64-gnu'] = packageEntry('@rolldown/binding-linux-x64-gnu', version);
  }
  return fixture;
}

test('allows Vite Rolldown update including new reachable wasm runtime transitive dependencies', () => {
  const fixture = viteWithRolldown();
  fixture.nextLock.packages['node_modules/rolldown'].optionalDependencies['@rolldown/binding-wasm32-wasi'] = '1.2.16';
  fixture.nextLock.packages['node_modules/@rolldown/binding-wasm32-wasi'] = packageEntry('@rolldown/binding-wasm32-wasi', '1.2.16', {
    dependencies: { '@emnapi/core': '^1.7.0', '@napi-rs/wasm-runtime': '^1.1.0' },
  });
  fixture.nextLock.packages['node_modules/@emnapi/core'] = packageEntry('@emnapi/core', '1.7.1');
  fixture.nextLock.packages['node_modules/@napi-rs/wasm-runtime'] = packageEntry('@napi-rs/wasm-runtime', '1.1.1');
  assert.deepEqual(checkDependencies(fixture), [{ name: 'vite', from: '8.3.5', to: '8.3.6' }]);
});

test('allows a tool update adding new reachable transitive packages while blocking unreachable edits', () => {
  const fixture = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
  fixture.nextLock.packages['node_modules/typescript'].dependencies = {
    '@cloudflare/workers-utils': '0.57.0',
    cloudflare: '5.2.0',
  };
  fixture.nextLock.packages['node_modules/@cloudflare/workers-utils'] = packageEntry('@cloudflare/workers-utils', '0.57.0', {
    dependencies: { undici: '7.30.2' },
  });
  fixture.nextLock.packages['node_modules/@cloudflare/workers-utils/node_modules/undici'] = packageEntry('undici', '7.30.2');
  fixture.nextLock.packages['node_modules/cloudflare'] = packageEntry('cloudflare', '5.2.0');
  assert.deepEqual(checkDependencies(fixture), [{ name: 'typescript', from: '4.162.0', to: '4.167.0' }]);

  fixture.nextLock.packages['node_modules/stray-pkg'] = packageEntry('stray-pkg', '1.0.0');
  assert.throws(() => checkDependencies(fixture), /許可範囲外.*stray-pkg/);
});

test('allows TypeScript update with exact-pinned optional platform binaries', () => {
  const fixture = updateFixture({ name: 'typescript', from: '7.0.2', to: '7.0.3' });
  const targets = [
    'darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-x64',
  ];
  for (const [lock, version] of [[fixture.previousLock, '7.0.2'], [fixture.nextLock, '7.0.3']]) {
    const optionalDependencies = {};
    for (const target of targets) {
      const pkg = `@typescript/typescript-${target}`;
      optionalDependencies[pkg] = version;
      lock.packages[`node_modules/${pkg}`] = packageEntry(pkg, version);
    }
    lock.packages['node_modules/typescript'].optionalDependencies = optionalDependencies;
  }
  assert.deepEqual(checkDependencies(fixture), [{ name: 'typescript', from: '7.0.2', to: '7.0.3' }]);

  fixture.nextLock.packages['node_modules/@typescript/typescript-linux-x64'] = packageEntry('@typescript/typescript-linux-x64', '7.0.2');
  assert.throws(() => checkDependencies(fixture), /固定依存が一致しません.*typescript-linux-x64/);
});

test('supports a nested copy of a direct dependency without granting permission to update the separately pinned one', () => {
  const name = '@cloudflare/vite-plugin';
  const fixture = updateFixture({ name, from: '1.66.0', to: '1.69.1' });
  for (const [lock, typescript, workerd] of [[fixture.previousLock, '4.154.0', '1.20261023.1'], [fixture.nextLock, '4.160.0', '1.20261110.1']]) {
    lock.packages['node_modules/typescript'] = packageEntry('typescript', '4.155.0');
    lock.packages[`node_modules/${name}`].dependencies = { typescript };
    lock.packages[`node_modules/${name}/node_modules/typescript`] = packageEntry('typescript', typescript, {
      dependencies: { workerd },
    });
    lock.packages['node_modules/workerd'] = packageEntry('workerd', workerd, { hasInstallScript: true });
  }
  assert.deepEqual(changedNames(fixture), [name]);
  fixture.nextLock.packages['node_modules/typescript'] = packageEntry('typescript', '4.162.0');
  assert.throws(() => checkDependencies(fixture), /許可範囲外/);
});

test('does not traverse into a hoisted direct dependency that the updated tool requests by range', () => {
  const name = '@cloudflare/vite-plugin';
  const fixture = updateFixture({ name, from: '1.66.0', to: '1.69.1' });
  for (const lock of [fixture.previousLock, fixture.nextLock]) {
    lock.packages['node_modules/typescript'] = packageEntry('typescript', '4.155.0');
    lock.packages[`node_modules/${name}`].dependencies = { typescript: '^4.0.0' };
  }
  assert.deepEqual(checkDependencies(fixture), [{ name, from: '1.66.0', to: '1.69.1' }]);
  fixture.nextLock.packages['node_modules/typescript'] = packageEntry('typescript', '4.162.0');
  assert.throws(() => checkDependencies(fixture), /許可範囲外.*node_modules\/typescript/);
});

test('treats root dependencies, optionalDependencies, and peerDependencies, not only devDependencies, as separately pinned direct dependencies', () => {
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    const fixture = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
    for (const lock of [fixture.previousLock, fixture.nextLock]) {
      lock.packages[''][field] = { 'shared-runtime': '1.0.0' };
      lock.packages['node_modules/typescript'].dependencies = { 'shared-runtime': '^1.0.0' };
      lock.packages['node_modules/shared-runtime'] = packageEntry('shared-runtime', '1.0.0', {
        dependencies: { 'runtime-helper': '^1.0.0' },
        optionalDependencies: { 'runtime-binary': '1.0.0' },
      });
      lock.packages['node_modules/runtime-helper'] = packageEntry('runtime-helper', '1.0.0');
      lock.packages['node_modules/runtime-binary'] = packageEntry('runtime-binary', '1.0.0');
    }
    assert.deepEqual(checkDependencies(fixture), [{ name: 'typescript', from: '4.162.0', to: '4.167.0' }], field);
    // 更新前・更新後のどちらの到達範囲も、別の直接依存の中へは辿らない。
    for (const [label, path, mutate] of [
      ['update in place', 'node_modules/shared-runtime', (packages) => {
        packages['node_modules/shared-runtime'] = { ...packages['node_modules/shared-runtime'], ...packageEntry('shared-runtime', '1.1.0') };
      }],
      ['nest a newer dependency under it', 'node_modules/shared-runtime/node_modules/runtime-helper', (packages) => {
        packages['node_modules/shared-runtime/node_modules/runtime-helper'] = packageEntry('runtime-helper', '1.1.0');
      }],
      ['delete its optional dependency', 'node_modules/runtime-binary', (packages) => { delete packages['node_modules/runtime-binary']; }],
    ]) {
      const tampered = structuredClone(fixture);
      mutate(tampered.nextLock.packages);
      assert.throws(() => checkDependencies(tampered), { message: `対象ツールの依存グラフ・許可範囲外の変更: ${path}` }, `${field}: ${label}`);
    }
  }
});

test('allows pre-existing allowlisted install scripts (workerd, esbuild, fsevents) and rejects new or unlisted scripts', () => {
  for (const [pkg, fromVer, toVer] of [
    ['workerd', '1.20261023.1', '1.20261113.1'],
    ['esbuild', '0.28.2', '0.28.3'],
    ['fsevents', '2.3.3', '2.3.4'],
  ]) {
    const fixture = updateFixture({ name: 'typescript', from: '4.155.0', to: '4.162.0' });
    fixture.previousLock.packages['node_modules/typescript'].dependencies = { [pkg]: fromVer };
    fixture.previousLock.packages[`node_modules/${pkg}`] = packageEntry(pkg, fromVer, { hasInstallScript: true });
    fixture.nextLock.packages['node_modules/typescript'].dependencies = { [pkg]: toVer };
    fixture.nextLock.packages[`node_modules/${pkg}`] = fixture.previousLock.packages[`node_modules/${pkg}`];
    fixture.nextLock.packages[`node_modules/typescript/node_modules/${pkg}`] = packageEntry(pkg, toVer, { hasInstallScript: true });
    assert.deepEqual(changedNames(fixture), ['typescript']);

    // 更新前の oldReachable でそのパッケージに hasInstallScript が無かったなら拒否する。
    const withoutScript = packageEntry(pkg, fromVer);
    fixture.previousLock.packages[`node_modules/${pkg}`] = withoutScript;
    fixture.nextLock.packages[`node_modules/${pkg}`] = withoutScript;
    assert.throws(() => checkDependencies(fixture), /インストールスクリプト/);

    // 更新前に hasInstallScript があっても、oldReachable の外にあったなら拒否する。
    const withScript = packageEntry(pkg, fromVer, { hasInstallScript: true });
    fixture.previousLock.packages[`node_modules/${pkg}`] = withScript;
    fixture.nextLock.packages[`node_modules/${pkg}`] = withScript;
    fixture.previousLock.packages['node_modules/typescript'] = {
      ...fixture.previousLock.packages['node_modules/typescript'], dependencies: {},
    };
    assert.throws(() => checkDependencies(fixture), /インストールスクリプト/);
  }

  // 一覧に無いパッケージは、更新前に hasInstallScript があっても拒否する。
  const unlistedScript = updateFixture({ name: 'typescript', from: '4.155.0', to: '4.162.0' });
  unlistedScript.previousLock.packages['node_modules/typescript'].dependencies = { 'native-helper': '1.0.0' };
  unlistedScript.previousLock.packages['node_modules/native-helper'] = packageEntry('native-helper', '1.0.0', { hasInstallScript: true });
  unlistedScript.nextLock.packages['node_modules/typescript'].dependencies = { 'native-helper': '1.0.1' };
  unlistedScript.nextLock.packages['node_modules/native-helper'] = packageEntry('native-helper', '1.0.1', { hasInstallScript: true });
  assert.throws(() => checkDependencies(unlistedScript), /インストールスクリプト/);

  // hasInstallScript を持つ推移的パッケージが新たに加わったら拒否する。
  const newlyAdded = updateFixture({ name: 'typescript', from: '4.155.0', to: '4.162.0' });
  newlyAdded.nextLock.packages['node_modules/typescript'].dependencies = { esbuild: '0.28.3' };
  newlyAdded.nextLock.packages['node_modules/esbuild'] = packageEntry('esbuild', '0.28.3', { hasInstallScript: true });
  assert.throws(() => checkDependencies(newlyAdded), /インストールスクリプト/);
});

// 既存かどうかはパスではなく名前で見る。別のパスへの新しい版も通ることは、上のテストで固定している。
test('counts an install script as pre-existing only when the base lock has it on a package of that name in the graph the updated tool reached before the update', () => {
  // PR 側のロックにだけスクリプトがあるなら、既存とは扱わない。
  const updatedInPlace = (scriptBefore) => {
    const fixture = updateFixture({ name: 'typescript', from: '4.155.0', to: '4.162.0' });
    fixture.previousLock.packages['node_modules/typescript'].dependencies = { esbuild: '0.28.2' };
    fixture.previousLock.packages['node_modules/esbuild'] = packageEntry('esbuild', '0.28.2', scriptBefore ? { hasInstallScript: true } : {});
    fixture.nextLock.packages['node_modules/typescript'].dependencies = { esbuild: '0.28.3' };
    fixture.nextLock.packages['node_modules/esbuild'] = packageEntry('esbuild', '0.28.3', { hasInstallScript: true });
    return fixture;
  };
  assert.deepEqual(changedNames(updatedInPlace(true)), ['typescript']);
  assert.throws(() => checkDependencies(updatedInPlace(false)),
    { message: 'npmレジストリ外・不明なパッケージまたは新規のインストールスクリプト: node_modules/esbuild' });

  // 更新前の最上位の esbuild にスクリプトがあり、更新後の typescript は範囲指定でそれに届き、
  // 新しい helper の下にネストしたスクリプト付きの esbuild も要求する。更新後のグラフで届くだけでは既存と扱わない。
  const reachedAfterUpdate = (reachedBefore) => {
    const fixture = updateFixture({ name: 'typescript', from: '4.155.0', to: '4.162.0' });
    for (const lock of [fixture.previousLock, fixture.nextLock]) {
      lock.packages[''].dependencies = { 'other-tool': '1.0.0' };
      lock.packages['node_modules/other-tool'] = packageEntry('other-tool', '1.0.0', { dependencies: { esbuild: '0.28.2' } });
      lock.packages['node_modules/esbuild'] = packageEntry('esbuild', '0.28.2', { hasInstallScript: true });
    }
    if (reachedBefore) fixture.previousLock.packages['node_modules/typescript'].dependencies = { esbuild: '^0.28.0' };
    const packages = fixture.nextLock.packages;
    packages['node_modules/typescript'].dependencies = { esbuild: '^0.28.0', helper: '1.0.0' };
    packages['node_modules/helper'] = packageEntry('helper', '1.0.0', { dependencies: { esbuild: '0.28.3' } });
    packages['node_modules/helper/node_modules/esbuild'] = packageEntry('esbuild', '0.28.3', { hasInstallScript: true });
    return fixture;
  };
  assert.deepEqual(changedNames(reachedAfterUpdate(true)), ['typescript']);
  assert.throws(() => checkDependencies(reachedAfterUpdate(false)),
    { message: 'npmレジストリ外・不明なパッケージまたは新規のインストールスクリプト: node_modules/helper/node_modules/esbuild' });
});

test('enforces the 200 changed lockfile entries boundary (allows >40 and 200, rejects 201)', () => {
  function fixtureWithChanges(transitiveCount) {
    const fixture = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
    const deps = {};
    for (let i = 0; i < transitiveCount; i += 1) {
      const pkg = `helper-${i}`;
      deps[pkg] = '1.0.0';
      fixture.nextLock.packages[`node_modules/${pkg}`] = packageEntry(pkg, '1.0.0');
    }
    fixture.nextLock.packages['node_modules/typescript'].dependencies = deps;
    return fixture;
  }
  // 直接 1 件 + 推移的 55 件 = 56 件の変更（PR #15 相当の規模、40 件超）
  assert.deepEqual(changedNames(fixtureWithChanges(55)), ['typescript']);
  // ちょうど 200 件の変更（直接 1 件 + 推移的 199 件）
  assert.deepEqual(changedNames(fixtureWithChanges(199)), ['typescript']);
  // 201 件の変更は上限の 200 件を超える
  assert.throws(() => checkDependencies(fixtureWithChanges(200)), /変更件数が多すぎます/);
});

test('rejects reachable entry if it is only a peer, or modifies a pre-existing package outside oldReachable', () => {
  const fixture = viteWithRolldown();
  for (const lock of [fixture.previousLock, fixture.nextLock]) {
    const vite = lock.packages['node_modules/vite'];
    vite.peerDependencies = vite.dependencies;
    delete vite.dependencies;
  }
  assert.throws(() => checkDependencies(fixture), /許可範囲外/);

  const crossGraph = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
  crossGraph.previousLock.packages['node_modules/other-only'] = packageEntry('other-only', '1.0.0');
  crossGraph.nextLock.packages['node_modules/typescript'].dependencies = { 'other-only': '1.0.1' };
  crossGraph.nextLock.packages['node_modules/other-only'] = packageEntry('other-only', '1.0.1');
  assert.throws(() => checkDependencies(crossGraph), /許可範囲外.*other-only/);
});

test('rejects extra lockfile changes on leaf packages (workers-types and fontsource)', () => {
  for (const [name, from, to] of [
    ['@cloudflare/workers-types', '5.20261029.1', '5.20261109.1'],
    ['@fontsource/ibm-plex-sans', '5.3.0', '5.3.1'],
  ]) {
    const leaf = updateFixture({ name, from, to });
    leaf.nextLock.packages[`node_modules/${name}`].engines = { node: '>=20' };
    assert.throws(() => checkDependencies(leaf), /対象外の変更/);
  }
});

test('rejects a reachable entry with an external tarball or malformed integrity', () => {
  const fixture = viteWithRolldown();
  fixture.nextLock.packages['node_modules/rolldown'].resolved = 'https://example.com/rolldown.tgz';
  assert.throws(() => checkDependencies(fixture), /レジストリ外/);
  fixture.nextLock.packages['node_modules/rolldown'] = packageEntry('rolldown', '1.2.16', { integrity: 'sha512-YQ==' });
  assert.throws(() => checkDependencies(fixture), /レジストリ外/);
});

// typescript の更新で、typescript が name を spec で要求するようにし、変更後のロックにだけ entry を置く。
function withAddedDependency(name, spec, entry) {
  const fixture = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
  fixture.nextLock.packages['node_modules/typescript'].dependencies = { [name]: spec };
  if (entry) fixture.nextLock.packages[`node_modules/${name}`] = entry;
  return fixture;
}

test('resolves a dependency only when its name is in npm form', () => {
  for (const name of ['a', '0-x.y_z', '@scope-1/a.b_c-d']) {
    assert.deepEqual(changedNames(withAddedDependency(name, '^1.0.0', packageEntry(name, '1.0.0'))), ['typescript'], name);
  }
  // 同じ名前のパスにエントリーがあっても、npm の名前の形でなければ解決しない。
  for (const name of ['../evil', 'a/../../evil', '@../evil', 'Upper', '.hidden', '_private']) {
    assert.throws(() => checkDependencies(withAddedDependency(name, '^1.0.0', packageEntry(name, '1.0.0'))),
      { message: `ロックの必須依存が見つかりません: node_modules/typescript -> ${name}` }, name);
  }
});

test('rejects a changed reachable entry whose version or integrity is not in npm form', () => {
  const digest = integrity('helper').slice('sha512-'.length, -'=='.length);
  const helper = (fields) => withAddedDependency('helper', '^1.0.0', packageEntry('helper', '1.2.3', { integrity: integrity('helper'), ...fields }));
  assert.equal(digest.length, 86);
  assert.deepEqual(changedNames(helper({})), ['typescript']);
  for (const [label, fields] of Object.entries({
    'two-part version': { version: '1.2' },
    'version with build metadata': { version: '1.2.3+build' },
    'version with a path after it': { version: '1.2.3/../../evil' },
    'version wrapped in an array': { version: ['1.2.3'] },
    'integrity one character short': { integrity: `sha512-${digest.slice(1)}==` },
    'integrity one character long': { integrity: `sha512-${digest}A==` },
    'integrity with a prefix': { integrity: `x${integrity('helper')}` },
    'integrity with a suffix': { integrity: `${integrity('helper')}x` },
    'sha256 integrity of the same length': { integrity: `sha256-${digest}==` },
    'integrity without padding': { integrity: `sha512-${digest}` },
    'integrity wrapped in an array': { integrity: [integrity('helper')] },
  })) {
    const fixture = helper(fields);
    // resolved は版に合わせ、版や integrity の形だけで拒否されるようにする。
    fixture.nextLock.packages['node_modules/helper'].resolved = `https://registry.npmjs.org/helper/-/helper-${fixture.nextLock.packages['node_modules/helper'].version}.tgz`;
    assert.throws(() => checkDependencies(fixture),
      { message: 'npmレジストリ外・不明なパッケージまたは新規のインストールスクリプト: node_modules/helper' }, label);
  }
});

// 実際のロックにも "=0.156.0" の形の固定ピンがある（rolldown → @oxc-project/types）。
test('normalizes =, v, and surrounding spaces in an exact pin before comparing it with the resolved version', () => {
  for (const [pin, exact] of [
    ['=1.2.3', '1.2.3'], ['= 1.2.3', '1.2.3'], ['v1.2.3', '1.2.3'], ['=v1.2.3', '1.2.3'], [' 1.2.3 ', '1.2.3'],
    // 先頭以外の v は消さない。
    ['1.2.3-dev.1', '1.2.3-dev.1'],
  ]) {
    assert.deepEqual(changedNames(withAddedDependency('pinned-helper', pin, packageEntry('pinned-helper', exact))), ['typescript'], pin);
    assert.throws(() => checkDependencies(withAddedDependency('pinned-helper', pin, packageEntry('pinned-helper', '1.2.4'))),
      { message: `ロックの固定依存が一致しません: node_modules/typescript -> pinned-helper@${exact} (解決: 1.2.4)` }, pin);
  }
  // 文字列でない指定は固定ピンとして扱わず、必須依存として有無を確かめる。
  assert.throws(() => checkDependencies(withAddedDependency('pinned-helper', 1)),
    { message: 'ロックの必須依存が見つかりません: node_modules/typescript -> pinned-helper' });
});

test('takes the optionalDependencies spec over dependencies for the same name when checking an exact pin', () => {
  const declaredTwice = (dependency, optional) => {
    const fixture = withAddedDependency('helper', dependency, packageEntry('helper', '1.1.0'));
    fixture.nextLock.packages['node_modules/typescript'].optionalDependencies = { helper: optional };
    return fixture;
  };
  assert.deepEqual(changedNames(declaredTwice('1.0.0', '^1.0.0')), ['typescript']);
  assert.throws(() => checkDependencies(declaredTwice('^1.0.0', '1.0.0')),
    { message: 'ロックの固定依存が一致しません: node_modules/typescript -> helper@1.0.0 (解決: 1.1.0)' });
});

function mockNpm(fixture) {
  return async (url, options) => {
    const [, pkg, version] = new URL(url).pathname.split('/').map(decodeURIComponent);
    const entry = fixture.nextLock.packages[`node_modules/${pkg}`];
    assert.equal(new URL(url).origin, 'https://registry.npmjs.org');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    return { ok: true, json: async () => ({
      ...entry, name: pkg, version, dist: { integrity: entry.integrity, tarball: entry.resolved },
    }) };
  };
}

test('checks exact registry versions, integrity, forged dependencies, and skips leaf packages', async () => {
  const fixture = viteWithRolldown();
  const changes = checkDependencies(fixture);
  const npm = mockNpm(fixture);
  await checkRegistry({ ...fixture, changes }, npm);
  await assert.rejects(() => checkRegistry({ ...fixture, changes }, async (url, options) => {
    const response = await npm(url, options);
    const published = await response.json();
    return { ok: true, json: async () => ({ ...published, dependencies: { forged: '1.0.0' } }) };
  }), /一致しません/);
  await assert.rejects(() => checkRegistry({ ...fixture, changes }, async (url, options) => {
    const response = await npm(url, options);
    const published = await response.json();
    return { ok: true, json: async () => ({ ...published, scripts: { postinstall: 'echo pwn' } }) };
  }), /一致しません/);
  await assert.rejects(() => checkRegistry({ ...fixture, changes }, async () => ({ ok: false })),
    /確認できない/);

  let leafCalls = 0;
  for (const [name, from, to] of [
    ['@cloudflare/workers-types', '5.20261029.1', '5.20261109.1'],
    ['@fontsource/ibm-plex-sans', '5.3.0', '5.3.1'],
  ]) {
    const leaf = updateFixture({ name, from, to });
    const leafChanges = checkDependencies(leaf);
    await checkRegistry({ ...leaf, changes: leafChanges }, async () => {
      leafCalls += 1;
      throw new Error('leaf package should not fetch registry metadata');
    });
  }
  assert.equal(leafCalls, 0);
});

test('limits checkRegistry concurrency to 8 and enforces request timeout via AbortSignal', async () => {
  const fixture = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
  const deps = {};
  for (let i = 0; i < 11; i += 1) {
    const pkg = `sub-${i}`;
    deps[pkg] = '1.0.0';
    fixture.nextLock.packages[`node_modules/${pkg}`] = packageEntry(pkg, '1.0.0');
  }
  fixture.nextLock.packages['node_modules/typescript'].dependencies = deps;
  const changes = checkDependencies(fixture);

  const npm = mockNpm(fixture);
  let inFlight = 0;
  let maxInFlight = 0;
  let totalCalls = 0;
  await checkRegistry({ ...fixture, changes }, async (url, options) => {
    inFlight += 1;
    totalCalls += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 15));
    try {
      return await npm(url, options);
    } finally {
      inFlight -= 1;
    }
  });
  assert.equal(totalCalls, 12);
  assert.equal(inFlight, 0);
  assert.equal(maxInFlight, 8);

  const singleFixture = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
  const singleChanges = checkDependencies(singleFixture);
  let observedSignal = null;
  await assert.rejects(() => checkRegistry({ ...singleFixture, changes: singleChanges }, (_url, options) => {
    observedSignal = options.signal;
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason ?? new Error('aborted')));
    });
  }, { timeoutMs: 25 }), /Timeout|abort/i);
  assert.equal(observedSignal?.aborted, true);
});

test('checks every exact incoming edge across the entire reachable graph, including optional deps for other OSes', () => {
  const fixture = viteWithRolldown();
  const binder = '@rolldown/binding-win32-x64-msvc';
  for (const [lock, version] of [[fixture.previousLock, '1.2.15'], [fixture.nextLock, '1.2.16']]) {
    lock.packages['node_modules/vite'].optionalDependencies = { [binder]: version };
    lock.packages['node_modules/rolldown'].optionalDependencies[binder] = version;
    lock.packages[`node_modules/${binder}`] = packageEntry(binder, version, { os: ['win32'], cpu: ['x64'] });
  }
  assert.deepEqual(changedNames(fixture), ['vite']);
  fixture.nextLock.packages['node_modules/rolldown'].optionalDependencies[binder] = '1.2.15';
  assert.throws(() => checkDependencies(fixture), /固定依存が一致しません.*binding-win32-x64-msvc/);

  // optional な依存がプラットフォームのロックファイルに無いのは正当な状態。
  delete fixture.previousLock.packages[`node_modules/${binder}`];
  delete fixture.nextLock.packages[`node_modules/${binder}`];
  assert.deepEqual(changedNames(fixture), ['vite']);

  delete fixture.nextLock.packages['node_modules/rolldown'];
  assert.throws(() => checkDependencies(fixture), /固定依存が一致しません.*rolldown/);

  // ファミリー外の推移的パッケージでも、完全一致固定の不一致は拒否される。
  const typescriptFixture = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
  typescriptFixture.nextLock.packages['node_modules/typescript'].dependencies = { '@cloudflare/workers-utils': '0.57.0' };
  typescriptFixture.nextLock.packages['node_modules/@cloudflare/workers-utils'] = packageEntry('@cloudflare/workers-utils', '0.57.0', {
    dependencies: { undici: '7.30.2' },
  });
  typescriptFixture.nextLock.packages['node_modules/undici'] = packageEntry('undici', '7.30.1');
  assert.throws(() => checkDependencies(typescriptFixture), /固定依存が一致しません.*undici@7\.30\.2/);
});

test('validates exact prerelease pins against the nearest nested package, not the hoisted package', () => {
  const fixture = updateFixture({ name: 'typescript', from: '4.155.0', to: '4.162.0' });
  fixture.previousLock.packages['node_modules/typescript'].dependencies = { miniflare: '5.0.0-beta.1' };
  fixture.nextLock.packages['node_modules/typescript'].dependencies = { miniflare: '5.0.0-beta.2' };
  for (const lock of [fixture.previousLock, fixture.nextLock]) {
    lock.packages['node_modules/miniflare'] = packageEntry('miniflare', '5.0.0-beta.2');
  }
  fixture.previousLock.packages['node_modules/typescript/node_modules/miniflare'] = packageEntry('miniflare', '5.0.0-beta.1');
  fixture.nextLock.packages['node_modules/typescript/node_modules/miniflare'] = packageEntry('miniflare', '5.0.0-beta.2');
  assert.deepEqual(changedNames(fixture), ['typescript']);
  fixture.nextLock.packages['node_modules/typescript/node_modules/miniflare'] = packageEntry('miniflare', '5.0.0-beta.3');
  assert.throws(() => checkDependencies(fixture), /固定依存が一致しません.*miniflare/);
});

test('resolves a deeply nested dependency through each ancestor in turn before the hoisted package', () => {
  const fixture = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
  for (const lock of [fixture.previousLock, fixture.nextLock]) lock.packages['node_modules/z'] = packageEntry('z', '2.0.0');
  const packages = fixture.nextLock.packages;
  packages['node_modules/typescript'].dependencies = { x: '1.0.0' };
  packages['node_modules/typescript/node_modules/x'] = packageEntry('x', '1.0.0', { dependencies: { y: '1.0.0' } });
  packages['node_modules/typescript/node_modules/x/node_modules/y'] = packageEntry('y', '1.0.0', { dependencies: { z: '3.0.0' } });
  // y の要求する z は、y の直下ではなく、親の x の直下にある。
  packages['node_modules/typescript/node_modules/x/node_modules/z'] = packageEntry('z', '3.0.0');
  assert.deepEqual(changedNames(fixture), ['typescript']);
  packages['node_modules/typescript/node_modules/x/node_modules/z'] = packageEntry('z', '3.0.1');
  assert.throws(() => checkDependencies(fixture), {
    message: 'ロックの固定依存が一致しません: node_modules/typescript/node_modules/x/node_modules/y -> z@3.0.0 (解決: 3.0.1)',
  });
});

test('rejects mutating or deleting a shared hoisted dependency pinned or required by a sibling direct dependency', () => {
  function sharedHoistedFixture() {
    const fixture = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
    for (const manifest of [fixture.previousManifest, fixture.nextManifest]) {
      manifest.devDependencies['@cloudflare/vite-plugin'] = '1.70.1';
    }
    for (const lock of [fixture.previousLock, fixture.nextLock]) {
      lock.packages[''].devDependencies['@cloudflare/vite-plugin'] = '1.70.1';
      lock.packages['node_modules/@cloudflare/vite-plugin'] = packageEntry('@cloudflare/vite-plugin', '1.70.1', {
        dependencies: { typescript: '4.162.0', unenv: '2.0.0-rc.24', 'shared-range': '^1.0.0' },
      });
      lock.packages['node_modules/@cloudflare/vite-plugin/node_modules/typescript'] = packageEntry('typescript', '4.162.0', {
        dependencies: { esbuild: '0.28.2' },
      });
      lock.packages['node_modules/esbuild'] = packageEntry('esbuild', '0.28.2', { hasInstallScript: true });
      lock.packages['node_modules/unenv'] = packageEntry('unenv', '2.0.0-rc.24');
      lock.packages['node_modules/shared-range'] = packageEntry('shared-range', '1.2.0');
      lock.packages['node_modules/typescript'].dependencies = {
        esbuild: '0.28.2',
        unenv: '2.0.0-rc.24',
        'shared-range': '^1.0.0',
      };
    }
    return fixture;
  }

  // 対になる正例: 新しい版を typescript の下にネストすれば、兄弟のホイスティングされた完全一致固定は保たれる。
  const nestedUpdate = sharedHoistedFixture();
  nestedUpdate.nextLock.packages['node_modules/typescript'].dependencies.esbuild = '0.28.3';
  nestedUpdate.nextLock.packages['node_modules/typescript/node_modules/esbuild'] = packageEntry('esbuild', '0.28.3', { hasInstallScript: true });
  assert.deepEqual(checkDependencies(nestedUpdate), [{ name: 'typescript', from: '4.162.0', to: '4.167.0' }]);

  // ホイスティングされた esbuild をその場で書き換えると、@cloudflare/vite-plugin/node_modules/typescript の完全一致固定に違反する。
  const mutatedHoisted = sharedHoistedFixture();
  mutatedHoisted.nextLock.packages['node_modules/typescript'].dependencies.esbuild = '0.28.3';
  mutatedHoisted.nextLock.packages['node_modules/esbuild'] = packageEntry('esbuild', '0.28.3', { hasInstallScript: true });
  assert.throws(() => checkDependencies(mutatedHoisted), /固定依存が一致しません.*esbuild@0\.28\.2/);

  // ホイスティングされた完全一致固定の unenv を消すと、@cloudflare/vite-plugin の完全一致固定に違反する。
  const deletedExact = sharedHoistedFixture();
  delete deletedExact.nextLock.packages['node_modules/typescript'].dependencies.unenv;
  delete deletedExact.nextLock.packages['node_modules/unenv'];
  assert.throws(() => checkDependencies(deletedExact), /固定依存が一致しません.*unenv@2\.0\.0-rc\.24/);

  // ホイスティングされた範囲指定の shared-range を消すと、@cloudflare/vite-plugin の必須依存が壊れる。
  const deletedRange = sharedHoistedFixture();
  delete deletedRange.nextLock.packages['node_modules/typescript'].dependencies['shared-range'];
  delete deletedRange.nextLock.packages['node_modules/shared-range'];
  assert.throws(() => checkDependencies(deletedRange), /必須依存が見つかりません.*shared-range/);
});

test('aborts in-flight requests and stops dispatching queued packages immediately on first checkRegistry failure', async () => {
  const fixture = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
  const deps = {};
  for (let i = 0; i < 20; i += 1) {
    const pkg = `sub-${i}`;
    deps[pkg] = '1.0.0';
    fixture.nextLock.packages[`node_modules/${pkg}`] = packageEntry(pkg, '1.0.0');
  }
  fixture.nextLock.packages['node_modules/typescript'].dependencies = deps;
  const changes = checkDependencies(fixture);

  let totalCalls = 0;
  let callsAfterReject = 0;
  let rejected = false;
  const siblingSignals = [];

  await assert.rejects(() => checkRegistry({ ...fixture, changes }, (_url, options) => {
    totalCalls += 1;
    if (rejected) callsAfterReject += 1;
    if (totalCalls === 1) {
      return Promise.resolve({ ok: false });
    }
    siblingSignals.push(options.signal);
    return new Promise((_resolve, reject) => {
      if (options.signal.aborted) {
        reject(options.signal.reason ?? new Error('aborted'));
        return;
      }
      options.signal.addEventListener('abort', () => reject(options.signal.reason ?? new Error('aborted')), { once: true });
    });
  }, { concurrency: 8, timeoutMs: 5000 }), /npmで確認できないバージョン/);
  rejected = true;

  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(callsAfterReject, 0);
  assert.ok(totalCalls <= 8, `expected at most 8 dispatched requests, got ${totalCalls}`);
  assert.ok(siblingSignals.length > 0);
  assert.ok(siblingSignals.every((signal) => signal.aborted), 'expected all in-flight sibling requests to be aborted');
});

test('enforces the 2000 lockfile packages boundary on both before and after lockfiles', () => {
  function fixtureWithLockSize(beforeTotal, afterTotal) {
    const fixture = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
    // '' と node_modules/typescript ですでに 2 エントリーを使っている。
    const commonUnchanged = Math.min(beforeTotal, afterTotal) - 2;
    for (let i = 0; i < commonUnchanged; i += 1) {
      const entry = packageEntry(`pad-${i}`, '1.0.0');
      fixture.previousLock.packages[`node_modules/pad-${i}`] = entry;
      fixture.nextLock.packages[`node_modules/pad-${i}`] = entry;
    }
    if (afterTotal > beforeTotal) {
      const extra = afterTotal - beforeTotal;
      const deps = {};
      for (let i = 0; i < extra; i += 1) {
        const pkg = `added-${i}`;
        deps[pkg] = '1.0.0';
        fixture.nextLock.packages[`node_modules/${pkg}`] = packageEntry(pkg, '1.0.0');
      }
      fixture.nextLock.packages['node_modules/typescript'].dependencies = deps;
    } else if (beforeTotal > afterTotal) {
      const extra = beforeTotal - afterTotal;
      const deps = {};
      for (let i = 0; i < extra; i += 1) {
        const pkg = `removed-${i}`;
        deps[pkg] = '1.0.0';
        fixture.previousLock.packages[`node_modules/${pkg}`] = packageEntry(pkg, '1.0.0');
      }
      fixture.previousLock.packages['node_modules/typescript'].dependencies = deps;
    }
    assert.equal(Object.keys(fixture.previousLock.packages).length, beforeTotal);
    assert.equal(Object.keys(fixture.nextLock.packages).length, afterTotal);
    return fixture;
  }

  assert.deepEqual(changedNames(fixtureWithLockSize(2000, 2000)), ['typescript']);
  assert.throws(() => checkDependencies(fixtureWithLockSize(2000, 2001)), /大きすぎます/);
  assert.throws(() => checkDependencies(fixtureWithLockSize(2001, 2000)), /大きすぎます/);
});

test('allows deleting oldReachable transitive entries, rejects unreachable deletions or dropped edits, and skips deleted paths in checkRegistry', async () => {
  const fixture = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
  fixture.previousLock.packages['node_modules/typescript'].dependencies = { 'old-dep': '1.0.0' };
  fixture.previousLock.packages['node_modules/old-dep'] = packageEntry('old-dep', '1.0.0');
  fixture.previousLock.packages['node_modules/unrelated-existing'] = packageEntry('unrelated-existing', '1.0.0');
  fixture.nextLock.packages['node_modules/unrelated-existing'] = fixture.previousLock.packages['node_modules/unrelated-existing'];

  const changes = checkDependencies(fixture);
  assert.deepEqual(changes, [{ name: 'typescript', from: '4.162.0', to: '4.167.0' }]);

  const fetched = [];
  const npm = mockNpm(fixture);
  await checkRegistry({ ...fixture, changes }, async (url, options) => {
    const [, pkg, version] = new URL(url).pathname.split('/').map(decodeURIComponent);
    fetched.push(`${pkg}@${version}`);
    return npm(url, options);
  });
  assert.deepEqual(fetched, ['typescript@4.167.0']);

  // oldReachable に無かったエントリーの削除は拒否される。
  const unreachableDeletion = structuredClone(fixture);
  delete unreachableDeletion.nextLock.packages['node_modules/unrelated-existing'];
  assert.throws(() => checkDependencies(unreachableDeletion), /許可範囲外.*unrelated-existing/);

  // newReachable から外れた oldReachable のエントリーの変更は拒否される。
  const mutatedDropped = structuredClone(fixture);
  mutatedDropped.nextLock.packages['node_modules/old-dep'] = packageEntry('old-dep', '1.0.1');
  assert.throws(() => checkDependencies(mutatedDropped), /許可範囲外.*old-dep/);
});

test('rejects transitive entries with inBundle, link, or mismatched name while allowing matching name', () => {
  const validWithName = viteWithRolldown();
  validWithName.nextLock.packages['node_modules/rolldown'].name = 'rolldown';
  assert.deepEqual(changedNames(validWithName), ['vite']);

  for (const [label, mutate] of Object.entries({
    'mismatched name': (entry) => { entry.name = 'forged-pkg'; },
    inBundle: (entry) => { entry.inBundle = true; },
    link: (entry) => { entry.link = true; },
  })) {
    const fixture = viteWithRolldown();
    mutate(fixture.nextLock.packages['node_modules/rolldown']);
    assert.throws(() => checkDependencies(fixture), /npmレジストリ外/, `expected rejection for ${label}`);
  }
});

// npm はロックの hasInstallScript を真偽として読むので、true 以外の真値もスクリプトありとして拒否する。link と inBundle も同じく真偽で見る。
test('rejects a newly added transitive entry whose hasInstallScript, link, or inBundle is a truthy non-boolean, or whose name is a truthy non-string', () => {
  const helper = (fields) => withAddedDependency('helper', '1.0.0', packageEntry('helper', '1.0.0', fields));
  assert.deepEqual(changedNames(helper({ name: 'helper', hasInstallScript: false, link: false, inBundle: false })), ['typescript']);
  for (const fields of [
    { hasInstallScript: 1 }, { hasInstallScript: 'true' }, { link: 1 }, { inBundle: 1 }, { name: 1 }, { name: ['helper'] },
  ]) {
    assert.throws(() => checkDependencies(helper(fields)),
      { message: 'npmレジストリ外・不明なパッケージまたは新規のインストールスクリプト: node_modules/helper' }, JSON.stringify(fields));
  }
});

test('rejects top-level lockfile metadata or root entry tampering on graph tool updates', () => {
  for (const [label, mutate] of Object.entries({
    'top-level metadata': (f) => { f.nextLock.name = 'tampered'; },
    'root entry field': (f) => { f.nextLock.packages[''].license = 'MIT'; },
    'root devDependencies extra key': (f) => { f.nextLock.packages[''].devDependencies.extra = '1.0.0'; },
  })) {
    const fixture = viteWithRolldown();
    mutate(fixture);
    assert.throws(() => checkDependencies(fixture), /ルートやメタデータ/, `expected rejection for ${label}`);
  }
});

test('verifies every checkRegistry metadata field including dist, dependency fields, install scripts, gypfile, and bundled deps', async () => {
  const fixture = viteWithRolldown();
  fixture.nextLock.packages['node_modules/rolldown'].peerDependencies = { vite: '^8.0.0' };
  fixture.nextLock.packages['node_modules/rolldown'].peerDependenciesMeta = { vite: { optional: true } };
  const changes = checkDependencies(fixture);
  const baseNpm = mockNpm(fixture);

  const withRolldownOverride = (mutatePublished) => async (url, options) => {
    const response = await baseNpm(url, options);
    const published = await response.json();
    if (published.name === 'rolldown') mutatePublished(published);
    return { ok: true, json: async () => published };
  };

  // optionalDependencies、peerDependencies、peerDependenciesMeta が入った基準の状態は通る。
  await checkRegistry({ ...fixture, changes }, baseNpm);

  // 空または false の bundleDependencies / bundledDependencies は許可する。
  for (const allowedBundle of [
    { bundleDependencies: [] },
    { bundledDependencies: [] },
    { bundleDependencies: false },
    { bundledDependencies: false },
  ]) {
    await checkRegistry({ ...fixture, changes }, withRolldownOverride((published) => Object.assign(published, allowedBundle)));
  }

  for (const [label, mutatePublished] of Object.entries({
    'published name': (p) => { p.name = 'other'; },
    'published version': (p) => { p.version = '1.2.17'; },
    'dist tarball': (p) => { p.dist.tarball = 'https://registry.npmjs.org/rolldown/-/rolldown-1.2.17.tgz'; },
    'dist integrity': (p) => { p.dist.integrity = integrity('tampered'); },
    optionalDependencies: (p) => { p.optionalDependencies = { '@rolldown/binding-linux-x64-gnu': '9.9.9' }; },
    peerDependencies: (p) => { p.peerDependencies = { vite: '^7.0.0' }; },
    peerDependenciesMeta: (p) => { p.peerDependenciesMeta = { vite: { optional: false } }; },
    // ロックが公開版の依存フィールドを省いたり、一部のキーだけを持ったりしても一致とは扱わない。
    'dependencies the lock omits': (p) => { p.dependencies = { 'rolldown-helper': '1.0.0' }; },
    'optionalDependencies key the lock omits': (p) => {
      p.optionalDependencies = { ...p.optionalDependencies, '@rolldown/binding-darwin-arm64': '1.2.16' };
    },
    'unexpected preinstall script': (p) => { p.scripts = { preinstall: 'echo pwn' }; },
    'unexpected install script': (p) => { p.scripts = { install: 'echo pwn' }; },
    'unexpected gypfile': (p) => { p.gypfile = true; },
    'unexpected published hasInstallScript': (p) => { p.hasInstallScript = true; },
    'non-empty bundleDependencies': (p) => { p.bundleDependencies = ['bundled-a']; },
    'non-empty bundledDependencies': (p) => { p.bundledDependencies = ['bundled-b']; },
    'boolean true bundleDependencies': (p) => { p.bundleDependencies = true; },
    'boolean true bundledDependencies': (p) => { p.bundledDependencies = true; },
  })) {
    await assert.rejects(() => checkRegistry({ ...fixture, changes }, withRolldownOverride(mutatePublished)),
      { message: 'ロックと公開npmメタデータが一致しません: rolldown@1.2.16' }, `expected checkRegistry rejection for ${label}`);
  }

  // ロックファイルの hasInstallScript: true が、公開メタデータのインストール指標と一致しなければならないことを確認する。
  const installFixture = updateFixture({ name: 'typescript', from: '4.155.0', to: '4.162.0' });
  installFixture.previousLock.packages['node_modules/typescript'].dependencies = { esbuild: '0.28.2' };
  installFixture.previousLock.packages['node_modules/esbuild'] = packageEntry('esbuild', '0.28.2', { hasInstallScript: true });
  installFixture.nextLock.packages['node_modules/typescript'].dependencies = { esbuild: '0.28.3' };
  installFixture.nextLock.packages['node_modules/esbuild'] = packageEntry('esbuild', '0.28.3', { hasInstallScript: true });
  const installChanges = checkDependencies(installFixture);

  const installNpm = (esbuildPublishedExtra) => async (url, options) => {
    const [, pkg, version] = new URL(url).pathname.split('/').map(decodeURIComponent);
    const entry = installFixture.nextLock.packages[`node_modules/${pkg}`];
    assert.ok(options.signal instanceof AbortSignal);
    const published = {
      name: pkg,
      version,
      dist: { integrity: entry.integrity, tarball: entry.resolved },
      dependencies: entry.dependencies,
      ...(pkg === 'esbuild' ? esbuildPublishedExtra : {}),
    };
    return { ok: true, json: async () => published };
  };

  for (const matchingIndicator of [
    { scripts: { postinstall: 'node install.js' } },
    { scripts: { install: 'node install.js' } },
    { scripts: { preinstall: 'node install.js' } },
    { gypfile: true },
    { hasInstallScript: true },
  ]) {
    await checkRegistry({ ...installFixture, changes: installChanges }, installNpm(matchingIndicator));
  }

  const installMismatch = { message: 'ロックと公開npmメタデータが一致しません: esbuild@0.28.3' };
  await assert.rejects(() => checkRegistry({ ...installFixture, changes: installChanges }, installNpm({ scripts: {} })),
    installMismatch);

  // ロックの hasInstallScript は真偽として読む。true 以外の真値も、スクリプトのある公開版とだけ一致する。
  installFixture.nextLock.packages['node_modules/esbuild'].hasInstallScript = 1;
  const truthyChanges = checkDependencies(installFixture);
  await checkRegistry({ ...installFixture, changes: truthyChanges }, installNpm({ scripts: { postinstall: 'node install.js' } }));
  await assert.rejects(() => checkRegistry({ ...installFixture, changes: truthyChanges }, installNpm({})), installMismatch);
});

// docs/operations.md が名前で挙げる、公開メタデータと照合する項目（対応環境と deprecated）。
const operationsDocComparedFields = /(対応環境（.+?）との一致を照合します。非推奨の表示（.+?）)は、ロックにあるときだけ/;

// viteWithRolldown() の name のエントリーについて、ロック側と公開メタデータ側の field を別々に置き、checkRegistry まで通す
// （undefined ならその側に field を持たせない）。prepare は、その前に更新後のロックへ入れておく変更。
async function checkLockedField(field, name, locked, published, prepare = () => {}) {
  const fixture = viteWithRolldown();
  const { packages } = fixture.nextLock;
  prepare(packages);
  if (locked !== undefined) packages[`node_modules/${name}`][field] = locked;
  const changes = checkDependencies(fixture);
  const npm = mockNpm(fixture);
  await checkRegistry({ ...fixture, changes }, async (url, options) => {
    const metadata = await (await npm(url, options)).json();
    if (metadata.name === name) {
      delete metadata[field];
      if (published !== undefined) metadata[field] = published;
    }
    return { ok: true, json: async () => metadata };
  });
}

test('expects the lock dependencies without the names the published version also lists in optionalDependencies', async () => {
  const binding = '@rolldown/binding-linux-x64-gnu';
  // optionalDependencies はロックも公開メタデータも同じで、指定がなければ { [binding]: '1.2.16' }。
  const checkRolldown = (locked, published, optional) => checkLockedField('dependencies', 'rolldown', locked, published, (packages) => {
    if (locked?.helper) packages['node_modules/helper'] = packageEntry('helper', '1.0.0');
    if (!optional) return;
    packages['node_modules/rolldown'].optionalDependencies = optional;
    if (!Object.hasOwn(optional, binding)) delete packages[`node_modules/${binding}`];
  });

  for (const [label, locked, published, optional] of [
    ['published dependencies repeat only the optional name', undefined, { [binding]: '1.2.16' }],
    ['published dependencies repeat the optional name next to a required one',
      { helper: '^1.0.0' }, { helper: '^1.0.0', [binding]: '1.2.16' }],
    ['published dependencies repeat the optional name with another spec',
      { helper: '^1.0.0' }, { helper: '^1.0.0', [binding]: '^1.0.0' }],
    // 重複かどうかは名前があるかで決まり、指定が空文字列でも変わらない。
    ['published dependencies repeat an optional name whose spec is empty', undefined, { [binding]: '1.2.16' }, { [binding]: '' }],
    ['published dependencies are null', undefined, null],
  ]) {
    await assert.doesNotReject(() => checkRolldown(locked, published, optional), label);
  }

  for (const [label, locked, published, optional] of [
    ['lock keeps the repeated optional name in dependencies',
      { helper: '^1.0.0', [binding]: '1.2.16' }, { helper: '^1.0.0', [binding]: '1.2.16' }],
    ['lock omits a required dependency published next to the repeated name', undefined, { helper: '^1.0.0', [binding]: '1.2.16' }],
    ['lock adds a dependency the published version lacks', { helper: '^1.0.0' }, { [binding]: '1.2.16' }],
    // optionalDependencies 自身が持つ名前だけを重複として扱う（どのオブジェクトにもある constructor は重複ではない）。
    ['lock omits a required dependency named like an inherited property', undefined, { constructor: '^1.0.0' }],
    // 名前と指定の対応になっていない公開メタデータは、重複を除かずそのまま比べる。
    ['published dependencies are a number', undefined, 42],
    ['published dependencies are an empty array', undefined, []],
    // 配列は length を自身の項目として持つが、名前と指定の対応ではないので重複を除かない。
    ['published optionalDependencies are an array', undefined, { length: '^1.0.0' }, []],
  ]) {
    await assert.rejects(() => checkRolldown(locked, published, optional),
      { message: 'ロックと公開npmメタデータが一致しません: rolldown@1.2.16' }, label);
  }
});

test('compares the bin of a changed lock entry with the published bin in the form npm writes to the lock', async () => {
  const checkBin = (name, locked, published) => checkLockedField('bin', name, locked, published);
  const scoped = '@rolldown/binding-linux-x64-gnu';

  for (const [label, name, locked, published] of [
    ['neither side has bin', 'rolldown', undefined, undefined],
    ['leading ./ in the published target', 'rolldown', { rolldown: 'bin/cli.mjs' }, { rolldown: './bin/cli.mjs' }],
    ['parent segments and backslashes in the published target', 'rolldown',
      { rolldown: 'bin/cli.mjs' }, { rolldown: '..\\../bin\\cli.mjs' }],
    ['colons as separators in the published target', 'rolldown', { rolldown: 'bin/sub/cli.mjs' }, { rolldown: 'bin:sub:cli.mjs' }],
    // : を区切りとして扱うのは、.. をたどり終えた後。先に置き換えると x/a/../../b は b になる。
    ['parent segments next to a colon in the published target', 'rolldown', { rolldown: 'x/b' }, { rolldown: 'x/a:../../b' }],
    ['different key order', 'rolldown',
      { rolldown: 'bin/cli.mjs', alt: 'bin/alt.mjs' }, { alt: 'bin/alt.mjs', rolldown: 'bin/cli.mjs' }],
    ['string form, keyed by the name without its scope', scoped, { 'binding-linux-x64-gnu': 'bin/binding.js' }, './bin/binding.js'],
    ['array form, keyed by each basename', 'rolldown',
      { 'cli.mjs': 'bin/cli.mjs', 'alt.mjs': 'bin/alt.mjs' }, ['./bin/cli.mjs', 'bin/alt.mjs']],
    ['array form, the later of two elements with the same basename wins', 'rolldown',
      { 'cli.mjs': 'a/cli.mjs' }, ['b/cli.mjs', 'a/cli.mjs']],
    ['array form, the later element wins when the shared basename is a number', 'rolldown', { 1: '1' }, ['a/1', '1']],
    // 同じ名前のコマンドは、: を区切りとして扱う前に後のものへ置き換わる。置き換わった先が空になれば、そのコマンドは消える。
    ['a later command of the same name wins before its colon target turns empty', 'rolldown',
      undefined, { 'docs/cli': 'docs.mjs', 'examples/cli': ':' }],
    // 後のものが置き換わる前に空になるなら、先のものが残る。
    ['a later command of the same name is skipped when its target is empty without colons', 'rolldown',
      { cli: 'docs.mjs' }, { 'docs/cli': 'docs.mjs', 'examples/cli': '..' }],
    ['parent segments that colons turn into stay inside the package', 'rolldown', { rolldown: 'b' }, { rolldown: 'a:..:..:b' }],
    ['directories, backslashes, and colons in a published key', 'rolldown',
      { one: 'one.js', two: 'two.js', three: 'three.js' },
      { 'dir/sub/one': 'one.js', 'dir\\sub\\two': 'two.js', 'c:d:three': 'three.js' }],
    ['published entries npm drops: empty key or target, non-string target', 'rolldown',
      { rolldown: 'bin/cli.mjs' }, { rolldown: 'bin/cli.mjs', '..': 'bin/up.mjs', empty: '', colon: ':', number: 1 }],
    ['published bin that is not a string, array, or object', 'rolldown', undefined, true],
    ['published bin that is null', 'rolldown', undefined, null],
  ]) {
    await assert.doesNotReject(() => checkBin(name, locked, published), label);
  }

  for (const [label, name, locked, published] of [
    ['bin added to the lock', 'rolldown', { node: 'bin/cli.mjs' }, undefined],
    ['bin removed from the lock', 'rolldown', undefined, { rolldown: 'bin/cli.mjs' }],
    ['retargeted command', 'rolldown', { rolldown: 'bin/alt.mjs' }, { rolldown: 'bin/cli.mjs' }],
    ['renamed command', 'rolldown', { tsc: 'bin/cli.mjs' }, { rolldown: 'bin/cli.mjs' }],
    ['extra command', 'rolldown', { rolldown: 'bin/cli.mjs', node: 'bin/cli.mjs' }, { rolldown: 'bin/cli.mjs' }],
    ['missing command', 'rolldown', { rolldown: 'bin/cli.mjs' }, { rolldown: 'bin/cli.mjs', alt: 'bin/alt.mjs' }],
    // ロック側は npm が書く形そのものを求め、正規化して合わせることはしない。
    ['lock target that is not in the normalized form', 'rolldown', { rolldown: './bin/cli.mjs' }, { rolldown: './bin/cli.mjs' }],
    ['lock target that leaves the package', 'rolldown', { rolldown: 'a/../../b' }, { rolldown: 'a:..:..:b' }],
    ['string form keyed by the scoped name', scoped, { [scoped]: 'bin/binding.js' }, 'bin/binding.js'],
    ['bin on the lock when the published bin is not a string, array, or object', 'rolldown', { rolldown: 'bin/cli.mjs' }, true],
    // npm は、bin がないパッケージのエントリーに bin を書かない。
    ['empty bin kept in the lock', 'rolldown', {}, undefined],
    ['null bin kept in the lock', 'rolldown', null, undefined],
  ]) {
    await assert.rejects(() => checkBin(name, locked, published),
      { message: `ロックと公開npmメタデータが一致しません: ${name}@1.2.16` }, label);
  }
  // 文字列でない要素を含む配列は npm 自身が扱えず、そこから作られた正しいロックは存在しない。
  await assert.rejects(() => checkBin('rolldown', { 'cli.mjs': 'bin/cli.mjs' }, ['bin/cli.mjs', 1]), { name: 'TypeError' });
});

test('compares engines, os, cpu, and libc of a changed lock entry, and deprecated when the entry has it, with the published values', async () => {
  const mismatch = { message: 'ロックと公開npmメタデータが一致しません: rolldown@1.2.16' };
  const fields = {
    engines: [{ node: '>=20' }, { node: '>=22' }, {}],
    os: [['linux', 'darwin'], ['darwin', 'linux'], []],
    cpu: [['x64'], ['arm64'], []],
    libc: [['glibc'], ['musl'], []],
  };
  assert.deepEqual([...Object.keys(fields), 'deprecated'], operationsDocNames(operationsDocComparedFields));
  for (const [field, [value, other, empty]] of Object.entries(fields)) {
    const check = (locked, published) => checkLockedField(field, 'rolldown', locked, published);
    await assert.doesNotReject(() => check(value, value), `${field}: same value`);
    await assert.doesNotReject(() => check(undefined, undefined), `${field}: neither side`);
    // npm は、空の値と偽の値をロックに書かない。
    await assert.doesNotReject(() => check(undefined, empty), `${field}: published empty`);
    for (const falsy of [null, false, 0, '']) {
      await assert.doesNotReject(() => check(undefined, falsy), `${field}: published ${JSON.stringify(falsy)}`);
    }
    await assert.rejects(() => check(false, false), mismatch, `${field}: false kept in the lock`);
    await assert.rejects(() => check(value, undefined), mismatch, `${field}: added to the lock`);
    await assert.rejects(() => check(undefined, value), mismatch, `${field}: removed from the lock`);
    await assert.rejects(() => check(value, other), mismatch, `${field}: different value`);
    await assert.rejects(() => check(empty, empty), mismatch, `${field}: empty value kept in the lock`);
  }
  // オブジェクトでない値は、そのままロックに書かれる。
  for (const value of ['node >=20', 20]) {
    await assert.doesNotReject(() => checkLockedField('engines', 'rolldown', value, value), `engines: ${value}`);
    await assert.rejects(() => checkLockedField('engines', 'rolldown', undefined, value), mismatch, `engines: ${value}`);
  }

  // deprecated は公開後に変わり、npm は既存のエントリーの値を取り直さない。ロックにないことは認め、あるなら一致を求める。
  const checkDeprecated = (locked, published) => checkLockedField('deprecated', 'rolldown', locked, published);
  await assert.doesNotReject(() => checkDeprecated('use version 2', 'use version 2'));
  await assert.doesNotReject(() => checkDeprecated(undefined, 'use version 2'));
  for (const [label, locked, published] of [
    ['message that differs from the published one', 'use version 3', 'use version 2'],
    ['message on a version that is not deprecated', 'use version 2', undefined],
    ['empty message kept in the lock', '', ''],
  ]) {
    await assert.rejects(() => checkDeprecated(locked, published), mismatch, `deprecated: ${label}`);
  }
});

test('rejects a changed entry whose published version has a field the policy does not accept on a lock entry', async () => {
  // ロックがその項目を省いていても、npm が書いたロックなら持っているはずなので通さない。
  for (const [field, present, absent] of [
    ['_hasShrinkwrap', true, false],
    ['acceptDependencies', { vite: '*' }, {}],
    ['workspaces', ['packages/*'], []],
  ]) {
    await assert.rejects(() => checkLockedField(field, 'rolldown', undefined, present),
      { message: 'ロックと公開npmメタデータが一致しません: rolldown@1.2.16' }, field);
    await assert.doesNotReject(() => checkLockedField(field, 'rolldown', undefined, absent), field);
  }
});

test('accepts on a changed lock entry only the fields the policy checks or leaves unchecked on purpose', () => {
  const helper = (fields) => withAddedDependency('helper', '1.0.0', packageEntry('helper', '1.0.0', fields));
  const accepted = {
    name: 'helper', link: false, inBundle: false, hasInstallScript: false, bin: { helper: 'cli.js' },
    dependencies: {}, optionalDependencies: { 'helper-binding': '1.0.0' },
    peerDependencies: { vite: '^8.0.0' }, peerDependenciesMeta: { vite: { optional: true } },
    engines: { node: '>=20' }, os: ['linux'], cpu: ['x64'], libc: ['glibc'],
    dev: true, optional: true, devOptional: true, peer: true,
    license: 'MIT', funding: { url: 'https://example.com/fund' }, deprecated: 'use another package',
  };
  assert.deepEqual(changedNames(helper(accepted)), ['typescript']);
  // docs/operations.md が「照合せずに認める」と書く項目は、それだけを持つエントリーでも通る。
  const unchecked = operationsDocNames(/(依存の種別（.+?）と表示用の項目（.+?）)は、照合せずに認めます/);
  assert.ok(unchecked.length > 0);
  for (const field of unchecked) assert.deepEqual(changedNames(helper({ [field]: true })), ['typescript'], field);
  // docs/operations.md が名前で挙げる項目（照合する対応環境と deprecated、照合せずに認める項目）を除くと、
  // 残るのは docs/operations.md が文章で説明している照合の項目だけになる。
  const named = [...operationsDocNames(operationsDocComparedFields), ...unchecked];
  assert.deepEqual(named.filter((field) => !Object.hasOwn(accepted, field)), []);
  assert.deepEqual(Object.keys(accepted).filter((field) => !named.includes(field)).sort(), [
    'bin', 'dependencies', 'hasInstallScript', 'inBundle', 'link', 'name',
    'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta',
  ]);

  const rejected = {
    // npm ci は、ロックのエントリーに書かれたインストール時の scripts を実行し、config をその環境変数に渡す。
    scripts: { postinstall: 'node install.js' },
    config: { port: '8080' },
    acceptDependencies: { vite: '*' },
    bundleDependencies: ['vite'],
    bundledDependencies: ['vite'],
    hasShrinkwrap: true,
    _hasShrinkwrap: true,
    workspaces: ['packages/*'],
    overrides: { vite: '8.0.0' },
    devDependencies: { vite: '^8.0.0' },
    directories: { bin: 'bin' },
    man: ['man/helper.1'],
    gypfile: false,
    extraneous: true,
  };
  // docs/operations.md が拒否の例に挙げる項目は、すべてここで確かめる。
  const operationsDocRejected = operationsDocNames(/判定が確かめない項目（(.+?)など）があれば拒否します/);
  assert.ok(operationsDocRejected.length > 0);
  assert.deepEqual(operationsDocRejected.filter((field) => !Object.hasOwn(rejected, field)), []);
  for (const [field, value] of Object.entries(rejected)) {
    assert.throws(() => checkDependencies(helper({ ...accepted, [field]: value })),
      { message: `ロックのエントリーに照合できない項目があります: node_modules/helper ("${field}")` }, field);
  }
  // 値が空や偽でも、項目があれば拒否する。該当する項目はすべて挙げる。
  assert.throws(() => checkDependencies(helper({ scripts: {}, hasShrinkwrap: false })),
    { message: 'ロックのエントリーに照合できない項目があります: node_modules/helper ("scripts", "hasShrinkwrap")' });
  // 項目の名前は、改行などをエスケープして 1 行に収める（判定の理由はワークフローのログに出る）。
  assert.throws(() => checkDependencies(helper({ 'x\n::warning::forged': true })),
    { message: 'ロックのエントリーに照合できない項目があります: node_modules/helper ("x\\n::warning::forged")' });

  // 入れ子の位置にあるエントリーにも同じ検査を掛ける。
  const nested = withAddedDependency('helper', '1.0.0');
  nested.nextLock.packages['node_modules/typescript/node_modules/helper'] = packageEntry('helper', '1.0.0', { config: { port: '8080' } });
  assert.throws(() => checkDependencies(nested),
    { message: 'ロックのエントリーに照合できない項目があります: node_modules/typescript/node_modules/helper ("config")' });

  // 更新するパッケージ自身のエントリーにも同じ検査を掛ける。
  const updated = withAddedDependency('helper', '1.0.0', packageEntry('helper', '1.0.0'));
  updated.nextLock.packages['node_modules/typescript'].scripts = { postinstall: 'node install.js' };
  assert.throws(() => checkDependencies(updated),
    { message: 'ロックのエントリーに照合できない項目があります: node_modules/typescript ("scripts")' });
});

// updateFixture に、同じ PR で上がる開発依存をもう 1 件足す。
function addUpdate(fixture, { name, from, to }) {
  for (const [manifest, lock, version] of [
    [fixture.previousManifest, fixture.previousLock, from],
    [fixture.nextManifest, fixture.nextLock, to],
  ]) {
    manifest.devDependencies[name] = version;
    lock.packages[''].devDependencies[name] = version;
    lock.packages[`node_modules/${name}`] = packageEntry(name, version, { dev: true });
  }
  return fixture;
}

// 組の片方だけの更新に戻す。指定したエントリーも更新前のままにする。
function revertUpdate(fixture, name, paths = []) {
  const version = fixture.previousManifest.devDependencies[name];
  fixture.nextManifest.devDependencies[name] = version;
  fixture.nextLock.packages[''].devDependencies[name] = version;
  for (const path of [`node_modules/${name}`, ...paths]) {
    if (Object.hasOwn(fixture.previousLock.packages, path)) fixture.nextLock.packages[path] = fixture.previousLock.packages[path];
    else delete fixture.nextLock.packages[path];
  }
  return fixture;
}

// npm で再現した vitest + @vitest/coverage-v8 5.1.1 → 5.1.2 に沿う。e2e の @vitest/expect と
// @vitest/spy・chai を共有し、新しい @vitest/spy は @vitest/mocker の下に入る。
// coverage-v8 側にも推移的な変更（ast-v8-to-istanbul）を置き、両方の起点から辿ることを確かめる。
function vitestPair() {
  const fixture = addUpdate(updateFixture({ name: 'vitest', from: '5.1.1', to: '5.1.2' }),
    { name: '@vitest/coverage-v8', from: '5.1.1', to: '5.1.2' });
  for (const manifest of [fixture.previousManifest, fixture.nextManifest]) manifest.devDependencies.e2e = '0.25.0';
  for (const [lock, version, istanbul] of [[fixture.previousLock, '5.1.1', '1.0.8'], [fixture.nextLock, '5.1.2', '1.0.9']]) {
    const packages = lock.packages;
    packages[''].devDependencies.e2e = '0.25.0';
    packages['node_modules/vitest'].dependencies = { '@vitest/mocker': version, chai: '^6.3.0' };
    Object.assign(packages['node_modules/@vitest/coverage-v8'], {
      dependencies: { 'ast-v8-to-istanbul': istanbul },
      peerDependencies: { vitest: version },
    });
    packages['node_modules/@vitest/mocker'] = packageEntry('@vitest/mocker', version, { dependencies: { '@vitest/spy': version } });
    packages['node_modules/ast-v8-to-istanbul'] = packageEntry('ast-v8-to-istanbul', istanbul);
    packages['node_modules/chai'] = packageEntry('chai', '6.3.0');
    packages['node_modules/e2e'] = packageEntry('e2e', '0.25.0', { dependencies: { '@vitest/expect': '5.1.1' } });
    packages['node_modules/@vitest/expect'] = packageEntry('@vitest/expect', '5.1.1', {
      dependencies: { '@vitest/spy': '5.1.1', chai: '^6.3.0' },
    });
    packages['node_modules/@vitest/spy'] = packageEntry('@vitest/spy', '5.1.1');
  }
  fixture.nextLock.packages['node_modules/@vitest/mocker/node_modules/@vitest/spy'] = packageEntry('@vitest/spy', '5.1.2');
  return fixture;
}

// npm で再現した e2e 0.24.0 + @e2e-dev/web 0.16.1 → 0.25.0 + 0.17.0 に沿う。@e2e-dev/web は @e2e-dev/core を
// peer で要求し、実体は e2e の依存として入る。web 側にも推移的な変更（playwright-core）を置く。
function e2ePair() {
  const fixture = addUpdate(updateFixture({ name: 'e2e', from: '0.24.0', to: '0.25.0' }),
    { name: '@e2e-dev/web', from: '0.16.1', to: '0.17.0' });
  const binding = '@oxc-parser/binding-linux-x64-gnu';
  for (const [lock, version, oxc, playwright] of [
    [fixture.previousLock, '0.24.0', '0.159.0', '1.65.0'],
    [fixture.nextLock, '0.25.0', '0.160.0', '1.65.1'],
  ]) {
    const packages = lock.packages;
    packages['node_modules/e2e'].dependencies = { '@e2e-dev/core': version, 'oxc-parser': oxc };
    packages['node_modules/@e2e-dev/core'] = packageEntry('@e2e-dev/core', version, { dependencies: { pixelmatch: '8.0.0' } });
    packages['node_modules/pixelmatch'] = packageEntry('pixelmatch', '8.0.0');
    packages['node_modules/oxc-parser'] = packageEntry('oxc-parser', oxc, { optionalDependencies: { [binding]: oxc } });
    packages[`node_modules/${binding}`] = packageEntry(binding, oxc, { os: ['linux'], cpu: ['x64'] });
    Object.assign(packages['node_modules/@e2e-dev/web'], {
      dependencies: { 'playwright-core': playwright },
      peerDependencies: { '@e2e-dev/core': `>=${version} <1`, e2e: `>=${version} <1` },
      peerDependenciesMeta: { e2e: { optional: true } },
    });
    packages['node_modules/playwright-core'] = packageEntry('playwright-core', playwright);
  }
  return fixture;
}

test('allows each defined update group with transitive changes reachable from either member', () => {
  assert.deepEqual(checkDependencies(vitestPair()), [
    { name: 'vitest', from: '5.1.1', to: '5.1.2' },
    { name: '@vitest/coverage-v8', from: '5.1.1', to: '5.1.2' },
  ]);
  assert.deepEqual(checkDependencies(e2ePair()), [
    { name: 'e2e', from: '0.24.0', to: '0.25.0' },
    { name: '@e2e-dev/web', from: '0.16.1', to: '0.17.0' },
  ]);
});

test('allows one member of a group alone and keeps the other member as a separately pinned direct dependency', () => {
  const e2eOnly = revertUpdate(e2ePair(), '@e2e-dev/web', ['node_modules/playwright-core']);
  assert.deepEqual(checkDependencies(e2eOnly), [{ name: 'e2e', from: '0.24.0', to: '0.25.0' }]);

  // 範囲指定にして、固定ピンの検査ではなく到達範囲の検査で止まることを確かめる。
  // 到達範囲は組の全員ではなく、変更されたメンバーから辿れる範囲に限る。
  for (const lock of [e2eOnly.previousLock, e2eOnly.nextLock]) {
    lock.packages['node_modules/@e2e-dev/web'] = { ...lock.packages['node_modules/@e2e-dev/web'], dependencies: { 'playwright-core': '^1.65.0' } };
  }
  assert.deepEqual(changedNames(e2eOnly), ['e2e']);
  e2eOnly.nextLock.packages['node_modules/playwright-core'] = packageEntry('playwright-core', '1.65.1');
  assert.throws(() => checkDependencies(e2eOnly), { message: '対象ツールの依存グラフ・許可範囲外の変更: node_modules/playwright-core' });
});

test('rejects updating a group together with an unrelated or unlisted dependency, across groups, or with no change', () => {
  const groupRejected = '同時に上げられるのは定義した組の中だけです';
  const withUnrelated = addUpdate(vitestPair(), { name: 'vite', from: '8.3.7', to: '8.3.8' });
  assert.throws(() => checkDependencies(withUnrelated), { message: groupRejected });
  const acrossGroups = addUpdate(updateFixture({ name: 'vitest', from: '5.1.1', to: '5.1.2' }), { name: 'e2e', from: '0.24.0', to: '0.25.0' });
  assert.throws(() => checkDependencies(acrossGroups), { message: groupRejected });

  const withUnlisted = addUpdate(vitestPair(), { name: 'eslint', from: '9.0.1', to: '9.0.2' });
  assert.throws(() => checkDependencies(withUnlisted), { message: '許可した開発依存1件のみが対象です' });
  const unchanged = updateFixture();
  unchanged.nextManifest = structuredClone(unchanged.previousManifest);
  unchanged.nextLock = structuredClone(unchanged.previousLock);
  assert.throws(() => checkDependencies(unchanged), { message: '許可した開発依存1件のみが対象です' });
});

test('allows a 0.x minor or patch update only for e2e and @e2e-dev/web', () => {
  for (const versions of [
    { name: 'e2e', from: '0.24.3', to: '0.25.0' },
    { name: 'e2e', from: '0.25.0', to: '0.25.1' },
    { name: '@e2e-dev/web', from: '0.16.1', to: '0.17.0' },
    { name: '@e2e-dev/web', from: '0.17.0', to: '0.17.1' },
    { name: 'e2e', from: '1.2.0', to: '1.3.0' },
  ]) {
    assert.deepEqual(checkDependencies(updateFixture(versions)), [versions]);
  }
});
for (const [name, versions] of [
  ['e2e 0.x to 1.0', { name: 'e2e', from: '0.25.0', to: '1.0.0' }],
  ['@e2e-dev/web 0.x to 1.0', { name: '@e2e-dev/web', from: '0.17.0', to: '1.0.0' }],
  // マイナー・パッチも上がっていて、同一メジャーの条件だけで止まる入力。
  ['e2e 0.x to 1.x with a higher minor', { name: 'e2e', from: '0.25.0', to: '1.26.0' }],
  ['@e2e-dev/web 0.x to 1.x with a higher patch', { name: '@e2e-dev/web', from: '0.17.0', to: '1.17.1' }],
  ['major with a higher minor', { name: 'vite', from: '8.3.5', to: '9.4.0' }],
  ['e2e 0.x minor downgrade', { name: 'e2e', from: '0.25.0', to: '0.24.9' }],
  ['e2e 0.x patch downgrade', { name: 'e2e', from: '0.25.1', to: '0.25.0' }],
  ['e2e 0.x prerelease', { name: 'e2e', from: '0.25.0', to: '0.25.1-nightly-20261126030206' }],
  ['e2e major after 1.0', { name: 'e2e', from: '1.2.0', to: '2.0.0' }],
  ['vitest 0.x minor', { name: 'vitest', from: '0.34.0', to: '0.35.0' }],
  ['@vitest/coverage-v8 0.x patch', { name: '@vitest/coverage-v8', from: '0.34.0', to: '0.34.1' }],
]) {
  test(`rejects ${name}`, () => assert.throws(() => checkDependencies(updateFixture(versions)), { message: versionRejected }));
}

test('checks the version and the new lock entry of every member in a group update', () => {
  for (const member of ['vitest', '@vitest/coverage-v8']) {
    const major = vitestPair();
    major.nextManifest.devDependencies[member] = '6.0.0';
    assert.throws(() => checkDependencies(major), { message: versionRejected }, member);

    const staleEntry = vitestPair();
    staleEntry.nextLock.packages[`node_modules/${member}`] = staleEntry.previousLock.packages[`node_modules/${member}`];
    assert.throws(() => checkDependencies(staleEntry), { message: '新しいnpmロックエントリーを確認できません' }, member);
  }
});

test('rejects a group update that rewrites a package shared with the other group outside its own graph', () => {
  // npm が共有の @vitest/spy を新しい版に置き換え、古い版を e2e 側の @vitest/expect の下へ移した場合。
  const renested = vitestPair();
  delete renested.nextLock.packages['node_modules/@vitest/mocker/node_modules/@vitest/spy'];
  renested.nextLock.packages['node_modules/@vitest/spy'] = packageEntry('@vitest/spy', '5.1.2');
  renested.nextLock.packages['node_modules/@vitest/expect/node_modules/@vitest/spy'] = packageEntry('@vitest/spy', '5.1.1');
  assert.throws(() => checkDependencies(renested), {
    message: '対象ツールの依存グラフ・許可範囲外の変更: node_modules/@vitest/expect/node_modules/@vitest/spy',
  });

  // 共有の @vitest/spy をその場で上げると、e2e 側の @vitest/expect の固定ピンが壊れる。
  const inPlace = vitestPair();
  delete inPlace.nextLock.packages['node_modules/@vitest/mocker/node_modules/@vitest/spy'];
  inPlace.nextLock.packages['node_modules/@vitest/spy'] = packageEntry('@vitest/spy', '5.1.2');
  assert.throws(() => checkDependencies(inPlace), {
    message: 'ロックの固定依存が一致しません: node_modules/@vitest/expect -> @vitest/spy@5.1.1 (解決: 5.1.2)',
  });
});

test('rejects an e2e update whose top-level @e2e-dev/core is held only by the peer of @e2e-dev/web', () => {
  // 新しい @e2e-dev/core が e2e の固定より先に出ていると、npm は web の peer 用に最新版を最上位へ置き、
  // e2e の固定版をその下に入れる。peer だけのつながりは許可しない。
  const fixture = e2ePair();
  fixture.nextLock.packages['node_modules/@e2e-dev/core'] = packageEntry('@e2e-dev/core', '0.25.1', {
    peer: true, dependencies: { pixelmatch: '8.0.0' },
  });
  fixture.nextLock.packages['node_modules/e2e/node_modules/@e2e-dev/core'] = packageEntry('@e2e-dev/core', '0.25.0', {
    dependencies: { pixelmatch: '8.0.0' },
  });
  assert.throws(() => checkDependencies(fixture), { message: '対象ツールの依存グラフ・許可範囲外の変更: node_modules/@e2e-dev/core' });
});

test('rejects an entry nested under the updated tool that its dependency graph does not reach', () => {
  const fixture = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
  fixture.nextLock.packages['node_modules/typescript/node_modules/stray'] = packageEntry('stray', '1.0.0');
  assert.throws(() => checkDependencies(fixture), {
    message: '対象ツールの依存グラフ・許可範囲外の変更: node_modules/typescript/node_modules/stray',
  });
  fixture.nextLock.packages['node_modules/typescript'].dependencies = { stray: '1.0.0' };
  assert.deepEqual(checkDependencies(fixture), [{ name: 'typescript', from: '4.162.0', to: '4.167.0' }]);
});

// 許可の一覧を判定のコードから読むと誤りを検出できないので、docs/operations.md と .github/dependabot.yml から読む。
const repoFile = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
function operationsDocNames(pattern) {
  const match = pattern.exec(repoFile('docs/operations.md'));
  assert.ok(match, `docs/operations.md に ${pattern} の記述が見つかりません`);
  return [...match[1].matchAll(/`([^`]+)`/g)].map(([, name]) => name);
}
const operationsDocAllowlist = () => operationsDocNames(/^対象は(.+?)の、完全固定した/m);
const operationsDocZeroMajor = () => operationsDocNames(/、((?:`[^`]+`(?: と )?)+) だけは 0\.x の中で/);
// YAML パーサーを足さないため、npm の groups をこのファイルのインデントに沿って読む。
// exclude-patterns の下の名前は組から外す指定なので、patterns の下の名前だけをメンバーにする。
function dependabotNpmGroups() {
  const groups = [];
  let inPatterns = false;
  for (const line of repoFile('.github/dependabot.yml').split('- package-ecosystem: npm')[1].split('\n')) {
    const key = /^ {8}([\w-]+):$/.exec(line);
    const pattern = /^ {10}- "([^"]+)"$/.exec(line);
    if (/^ {6}[\w-]+:$/.test(line)) {
      groups.push([]);
      inPatterns = false;
    } else if (key) inPatterns = key[1] === 'patterns';
    else if (pattern && inPatterns) groups.at(-1).push(pattern[1]);
  }
  return groups;
}
const unlistedRejected = '許可した開発依存1件のみが対象です';

test('allows a single update for exactly the devDependencies that docs/operations.md lists as automerge targets', () => {
  const allowlisted = operationsDocAllowlist();
  const devDependencies = Object.keys(JSON.parse(repoFile('package.json')).devDependencies);
  const unlisted = devDependencies.filter((name) => !allowlisted.includes(name));
  assert.deepEqual(devDependencies.filter((name) => allowlisted.includes(name)).sort(), [...allowlisted].sort());
  assert.ok(allowlisted.length > 0 && unlisted.length > 0);
  for (const name of devDependencies) {
    const versions = { name, from: '1.2.3', to: '1.2.4' };
    if (allowlisted.includes(name)) assert.deepEqual(checkDependencies(updateFixture(versions)), [versions], name);
    else assert.throws(() => checkDependencies(updateFixture(versions)), { message: unlistedRejected }, name);
  }
});

test('allows two updates in one PR only for the update groups defined in .github/dependabot.yml', () => {
  const allowlisted = operationsDocAllowlist();
  const groups = dependabotNpmGroups();
  const pairs = allowlisted.flatMap((first, index) => allowlisted.slice(index + 1).map((second) => [first, second]));
  const isGroup = ([first, second]) => groups.some((group) => group.includes(first) && group.includes(second));
  assert.ok(pairs.some(isGroup) && pairs.some((pair) => !isGroup(pair)), `pairs: ${pairs.length}`);
  for (const pair of pairs) {
    const [first, second] = pair;
    const fixture = addUpdate(updateFixture({ name: first, from: '1.2.3', to: '1.2.4' }), { name: second, from: '1.2.3', to: '1.2.4' });
    if (isGroup(pair)) assert.deepEqual(changedNames(fixture).sort(), [first, second].sort(), pair.join(' + '));
    else assert.throws(() => checkDependencies(fixture), { message: '同時に上げられるのは定義した組の中だけです' }, pair.join(' + '));
  }
});

test('allows a 0.x minor update only for the packages docs/operations.md exempts and rejects it for every other allowlisted dependency', () => {
  const allowlisted = operationsDocAllowlist();
  const zeroMajorAllowed = operationsDocZeroMajor();
  const others = allowlisted.filter((name) => !zeroMajorAllowed.includes(name));
  assert.ok(zeroMajorAllowed.length > 0 && others.length > 0);
  assert.ok(zeroMajorAllowed.every((name) => allowlisted.includes(name)));
  for (const name of zeroMajorAllowed) {
    const versions = { name, from: '0.4.0', to: '0.5.0' };
    assert.deepEqual(checkDependencies(updateFixture(versions)), [versions], name);
  }
  for (const name of others) {
    assert.throws(() => checkDependencies(updateFixture({ name, from: '0.4.0', to: '0.5.0' })), { message: versionRejected }, name);
  }
});

// 変更後のロックから名前と版でエントリーを引き（ネストしたパスも含む）、そのまま公開メタデータとして返す。
function mockNpmFromLock(lock, fetched = []) {
  return async (url) => {
    const [, pkg, version] = new URL(url).pathname.split('/').map(decodeURIComponent);
    fetched.push(`${pkg}@${version}`);
    const [, entry] = Object.entries(lock.packages)
      .find(([path, candidate]) => path.endsWith(`node_modules/${pkg}`) && candidate.version === version);
    return { ok: true, json: async () => ({
      ...entry, name: pkg, version, dist: { integrity: entry.integrity, tarball: entry.resolved },
    }) };
  };
}

test('checks npm registry metadata for every changed entry of both group members', async () => {
  const fixture = vitestPair();
  const fetched = [];
  await checkRegistry({ ...fixture, changes: checkDependencies(fixture) }, mockNpmFromLock(fixture.nextLock, fetched));
  assert.deepEqual(fetched.sort(), [
    '@vitest/coverage-v8@5.1.2', '@vitest/mocker@5.1.2', '@vitest/spy@5.1.2', 'ast-v8-to-istanbul@1.0.9', 'vitest@5.1.2',
  ]);
});

test('checks every lock entry that shares a name and version against the npm metadata fetched once for them', async () => {
  // 最上位の shared@1.0.0 とは別に、first と second の下にそれぞれ shared@2.0.0 が入る。
  const fixture = updateFixture({ name: 'typescript', from: '4.162.0', to: '4.167.0' });
  const packages = fixture.nextLock.packages;
  packages['node_modules/typescript'].dependencies = { first: '1.0.0', second: '1.0.0', shared: '^1.0.0' };
  packages['node_modules/shared'] = packageEntry('shared', '1.0.0');
  for (const parent of ['first', 'second']) {
    packages[`node_modules/${parent}`] = packageEntry(parent, '1.0.0', { dependencies: { shared: '2.0.0' } });
    packages[`node_modules/${parent}/node_modules/shared`] = packageEntry('shared', '2.0.0');
  }
  // 公開メタデータは細工する前のロックから作る。
  const fetched = [];
  const npm = mockNpmFromLock(structuredClone(fixture.nextLock), fetched);
  await checkRegistry({ ...fixture, changes: checkDependencies(fixture) }, npm);
  assert.deepEqual(fetched.sort(), ['first@1.0.0', 'second@1.0.0', 'shared@1.0.0', 'shared@2.0.0', 'typescript@4.167.0']);

  for (const [label, path, mutate] of [
    ['integrity of the second entry', 'node_modules/second/node_modules/shared', (entry) => { entry.integrity = integrity('forged'); }],
    ['integrity of the first entry', 'node_modules/first/node_modules/shared', (entry) => { entry.integrity = integrity('forged'); }],
    ['forged dependency of the second entry', 'node_modules/second/node_modules/shared', (entry) => { entry.peerDependencies = { forged: '1.0.0' }; }],
    ['bin of the second entry', 'node_modules/second/node_modules/shared', (entry) => { entry.bin = { shared: 'cli.js' }; }],
    ['os of the second entry', 'node_modules/second/node_modules/shared', (entry) => { entry.os = ['linux']; }],
  ]) {
    const tampered = structuredClone(fixture);
    mutate(tampered.nextLock.packages[path]);
    await assert.rejects(() => checkRegistry({ ...tampered, changes: checkDependencies(tampered) }, npm),
      { message: 'ロックと公開npmメタデータが一致しません: shared@2.0.0' }, label);
  }
});

// リーフとグラフツールの内訳も、判定のコードではなく docs/operations.md の箇条書きから読む。
const operationsDocLeafPackages = () => operationsDocNames(/^- \*\*単一リーフパッケージ（(.+?)）:\*\*/m);
const operationsDocGraphTools = () => operationsDocNames(/^- \*\*ビルドツール・コンパイラ・テストツール（(.+?)）:\*\*/m);

// 対象を単独で上げ、対象が通常依存で辿る推移的パッケージも 1 件上げる。
function withTransitiveUpdate(name) {
  const fixture = updateFixture({ name, from: '1.2.3', to: '1.2.4' });
  for (const [lock, version] of [[fixture.previousLock, '2.0.0'], [fixture.nextLock, '2.0.1']]) {
    lock.packages[`node_modules/${name}`].dependencies = { 'transitive-helper': version };
    lock.packages['node_modules/transitive-helper'] = packageEntry('transitive-helper', version);
  }
  return fixture;
}

test('docs/operations.md splits the automerge targets into leaf packages and graph tools with no overlap or omission', () => {
  const leaves = operationsDocLeafPackages();
  const graphTools = operationsDocGraphTools();
  assert.ok(leaves.length > 0 && graphTools.length > 0);
  assert.deepEqual([...leaves, ...graphTools].sort(), [...operationsDocAllowlist()].sort());
});

test('checks a single update of every docs/operations.md graph tool through its reachable lock graph and npm metadata', async () => {
  const graphTools = operationsDocGraphTools();
  assert.ok(graphTools.length > 0);
  for (const name of graphTools) {
    const fixture = withTransitiveUpdate(name);
    const changes = checkDependencies(fixture);
    assert.deepEqual(changes, [{ name, from: '1.2.3', to: '1.2.4' }], name);

    const fetched = [];
    await checkRegistry({ ...fixture, changes }, mockNpmFromLock(fixture.nextLock, fetched));
    assert.deepEqual(fetched.sort(), [`${name}@1.2.4`, 'transitive-helper@2.0.1'].sort(), name);

    // 公開版にだけインストールスクリプトがある推移的パッケージは拒否する。
    const npm = mockNpmFromLock(fixture.nextLock);
    await assert.rejects(() => checkRegistry({ ...fixture, changes }, async (url) => {
      const published = await (await npm(url)).json();
      if (published.name === 'transitive-helper') published.scripts = { postinstall: 'node install.js' };
      return { ok: true, json: async () => published };
    }), { message: 'ロックと公開npmメタデータが一致しません: transitive-helper@2.0.1' }, name);
  }
});

test('limits a docs/operations.md leaf package update to its own lock entry and never queries npm for it', async () => {
  const leaves = operationsDocLeafPackages();
  assert.ok(leaves.length > 0);
  for (const name of leaves) {
    const versions = { name, from: '1.2.3', to: '1.2.4' };
    const fixture = updateFixture(versions);
    const changes = checkDependencies(fixture);
    assert.deepEqual(changes, [versions], name);
    let calls = 0;
    await checkRegistry({ ...fixture, changes }, async () => {
      calls += 1;
      throw new Error('leaf package should not fetch registry metadata');
    });
    assert.equal(calls, 0, name);

    assert.throws(() => checkDependencies(withTransitiveUpdate(name)),
      { message: `${name} のロックに対象外の変更があります` }, name);
  }
});

// リーフは npm に照会しないので、tarball の素性は resolved をそのパッケージ・その版の npm の URL と比べる検査でしか確かめない。
test('rejects a docs/operations.md leaf package update whose new lock entry resolves to anything but the npm tarball of that package and version, or is not sha512', () => {
  const leaves = operationsDocLeafPackages();
  assert.ok(leaves.length > 0);
  for (const name of leaves) {
    const versions = { name, from: '1.2.3', to: '1.2.4' };
    assert.deepEqual(checkDependencies(updateFixture(versions)), [versions], name);
    const file = name.split('/').at(-1);
    for (const [label, fields] of Object.entries({
      'external tarball': { resolved: `https://attacker.example/${name}/-/${file}-1.2.4.tgz` },
      'another package on npm': { resolved: 'https://registry.npmjs.org/evil-pkg/-/evil-pkg-9.9.9.tgz' },
      'another version of the same package on npm': { resolved: `https://registry.npmjs.org/${name}/-/${file}-1.2.3.tgz` },
      'another package of the same version on npm': { resolved: 'https://registry.npmjs.org/evil-pkg/-/evil-pkg-1.2.4.tgz' },
      ...(name.startsWith('@') ? {
        'another scope with the same file name': { resolved: `https://registry.npmjs.org/@evil/${file}/-/${file}-1.2.4.tgz` },
        'the same package path with another file name': { resolved: `https://registry.npmjs.org/${name}/-/evil-1.2.4.tgz` },
      } : {}),
      'sha1 integrity': { integrity: `sha1-${Buffer.alloc(20, 'after').toString('base64')}` },
    })) {
      const fixture = updateFixture(versions);
      Object.assign(fixture.nextLock.packages[`node_modules/${name}`], fields);
      assert.throws(() => checkDependencies(fixture), { message: '新しいnpmロックエントリーを確認できません' }, `${name}: ${label}`);
    }
  }
});

// リーフはロックの完全一致の検査が新しいエントリーの値を写して比べ、npm にも照会しないので、版と integrity はここでしか確かめない。
test('rejects a docs/operations.md leaf package update whose new lock entry has another version, the old integrity, or a non-string integrity', () => {
  const leaves = operationsDocLeafPackages();
  assert.ok(leaves.length > 0);
  for (const name of leaves) {
    const versions = { name, from: '1.2.3', to: '1.2.4' };
    assert.deepEqual(checkDependencies(updateFixture(versions)), [versions], name);
    const key = `node_modules/${name}`;
    for (const [label, mutate] of Object.entries({
      // resolved は package.json の新しい版の URL のままにし、版の食い違いだけで拒否されるようにする。
      'version other than package.json': (entry) => { entry.version = '1.2.9'; },
      'integrity of the old version': (entry, oldEntry) => { entry.integrity = oldEntry.integrity; },
      'integrity wrapped in an array': (entry) => { entry.integrity = [entry.integrity]; },
    })) {
      const fixture = updateFixture(versions);
      mutate(fixture.nextLock.packages[key], fixture.previousLock.packages[key]);
      assert.throws(() => checkDependencies(fixture), { message: '新しいnpmロックエントリーを確認できません' }, `${name}: ${label}`);
    }
  }
});

// リーフはグラフの検査も npm の照合も通らないので、ほかのエントリーやルート・メタデータの改変はロックの完全一致の検査でしか止まらない。
test('rejects a docs/operations.md leaf package update that also changes another lock entry, the root entry, or the lockfile metadata', () => {
  const leaves = operationsDocLeafPackages();
  assert.ok(leaves.length > 0);
  for (const name of leaves) {
    const versions = { name, from: '1.2.3', to: '1.2.4' };
    const withVite = () => {
      const fixture = updateFixture(versions);
      for (const lock of [fixture.previousLock, fixture.nextLock]) lock.packages['node_modules/vite'] = packageEntry('vite', '8.3.5');
      return fixture;
    };
    assert.deepEqual(checkDependencies(withVite()), [versions], name);
    for (const [label, mutate] of Object.entries({
      'another entry resolved outside npm': (lock) => { lock.packages['node_modules/vite'].resolved = 'https://attacker.example/vite-8.3.5.tgz'; },
      'added entry with an install script': (lock) => { lock.packages['node_modules/evil'] = packageEntry('evil', '1.0.0', { hasInstallScript: true }); },
      'extra root devDependency': (lock) => { lock.packages[''].devDependencies.evil = '1.0.0'; },
      'older lockfileVersion': (lock) => { lock.lockfileVersion = 1; },
    })) {
      const fixture = withVite();
      mutate(fixture.nextLock);
      assert.throws(() => checkDependencies(fixture), { message: `${name} のロックに対象外の変更があります` }, `${name}: ${label}`);
    }
  }
});

test('formatSummaryCode sanitizes newlines, HTML/Markdown, backticks, and empty errors into a single-line code span', () => {
  assert.equal(formatSummaryCode('単純な理由'), '`単純な理由`');
  assert.equal(formatSummaryCode('line1\nline2\r\nline3\tindent'), '`line1 line2 line3 indent`');
  assert.equal(formatSummaryCode('<script>alert(1)</script> [evil](https://example.test)'), '`<script>alert(1)</script> [evil](https://example.test)`');
  assert.equal(formatSummaryCode('path `node_modules/x` invalid'), '``path `node_modules/x` invalid``');
  assert.equal(formatSummaryCode('``wrapped``'), '``` ``wrapped`` ```');
  assert.equal(formatSummaryCode('`leading'), '`` `leading ``');
  assert.equal(formatSummaryCode('trailing`'), '`` trailing` ``');
  assert.equal(formatSummaryCode('  \n\t  '), '`不明なエラー`');
  assert.equal(formatSummaryCode(undefined), '`不明なエラー`');
});

// main() を偽の gh と npm で動かし、マージ要求を出したかどうかを観測する。
async function runMerge(t, mutate = () => {}) {
  const scenario = { ...runFixture(), ...updateFixture() };
  scenario.pr.changed_files = 2;
  scenario.mainShas = [scenario.base, scenario.base];
  scenario.fetchMetadata = mockNpm(scenario);
  mutate(scenario);
  const { repo, run, pr, base } = scenario;
  const head = run.head_sha;
  const mergeSha = 'd'.repeat(40);
  const dir = mkdtempSync(join(tmpdir(), 'merge-dependabot-'));
  const summaryPath = scenario.summaryPath ?? join(dir, 'summary.md');
  writeFileSync(join(dir, 'event.json'), JSON.stringify({ workflow_run: run }));
  const env = { GITHUB_EVENT_PATH: join(dir, 'event.json'), GITHUB_REPOSITORY: repo, GITHUB_STEP_SUMMARY: summaryPath };
  const savedEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  Object.assign(process.env, env);
  const log = t.mock.method(console, 'log', () => {});

  const calls = [];
  let merged = false;
  const responses = {
    'git/ref/heads/main': () => ({ object: { sha: scenario.mainShas.shift() } }),
    [`pulls/${pr.number}`]: () => (merged ? scenario.mergedPr ?? { merged: true, head: { sha: head }, merge_commit_sha: mergeSha } : pr),
    [`commits/${head}`]: () => scenario.commit,
    'rules/branches/main?per_page=100': () => scenario.rules,
    [`pulls/${pr.number}/files?per_page=3`]: () => scenario.files,
    [`contents/package.json?ref=${base}`]: () => scenario.previousManifest,
    [`contents/package.json?ref=${head}`]: () => scenario.nextManifest,
    [`contents/package-lock.json?ref=${base}`]: () => scenario.previousLock,
    [`contents/package-lock.json?ref=${head}`]: () => scenario.nextLock,
    [`pulls/${pr.number}/merge`]: () => { merged = true; return scenario.mergeResult ?? { merged: true, sha: mergeSha }; },
  };
  const gh = (...args) => {
    calls.push(args);
    const respond = responses[args[1].slice(`repos/${repo}/`.length)];
    if (args[0] !== 'api' || !respond) throw new Error(`unexpected gh call: ${args.join(' ')}`);
    return JSON.stringify(respond());
  };
  await main({ gh, fetchMetadata: scenario.fetchMetadata });
  return {
    calls,
    logs: log.mock.calls.map((call) => call.arguments[0]),
    mergeCalls: calls.filter((args) => args[1] === `repos/${repo}/pulls/${pr.number}/merge`),
    summary: scenario.summaryPath ? null : readFileSync(summaryPath, 'utf8'),
    head, mergeSha, repo,
  };
}

test('main merges a verified update with the tested head sha as the merge condition', async (t) => {
  const { logs, mergeCalls, summary, head, mergeSha, repo } = await runMerge(t);
  assert.deepEqual(logs, ['検証済み: vite 8.3.5 -> 8.3.6']);
  assert.deepEqual(mergeCalls, [[
    'api', `repos/${repo}/pulls/7/merge`, '--method', 'PUT', '-f', `sha=${head}`, '-f', 'merge_method=merge',
  ]]);
  assert.equal(summary, [
    '### Dependabot automerge: マージ完了 (PR #7)',
    '- 対象: `vite` `8.3.5` -> `8.3.6`',
    `- マージコミット: \`${mergeSha}\``,
    '',
  ].join('\n'));
});

test('main logs the reason for manual review on one line without a legacy workflow command marker', async (t) => {
  const { logs, mergeCalls } = await runMerge(t, (s) => {
    s.fetchMetadata = async () => { throw new Error('first\r\n::warning::second\n##[error]third ##[warning]fourth'); };
  });
  assert.deepEqual(logs, ['自動マージせず手動レビュー: first ::warning::second # #[error]third # #[warning]fourth']);
  assert.deepEqual(mergeCalls, []);
});

for (const [name, mutate, reason] of [
  ['checkRun', (s) => { s.commit.parents.push({ sha: 'c'.repeat(40) }); },
    'テスト済みのHEADが現在のmainを唯一の親に持っていません'],
  ['changed file count', (s) => { s.pr.changed_files = 3; }, '変更対象はファイル2件のみです'],
  ['checkDependencies', (s) => {
    s.nextManifest.devDependencies.vite = '9.0.0';
  }, '安定版の固定バージョンを同一メジャー内で上げる場合のみ対象です'],
  ['checkRegistry', (s) => { s.fetchMetadata = async () => ({ ok: false }); }, 'npmで確認できないバージョン: vite@8.3.6'],
]) {
  test(`main does not request a merge when ${name} rejects the update`, async (t) => {
    const { logs, mergeCalls, summary } = await runMerge(t, mutate);
    assert.deepEqual(logs, [`自動マージせず手動レビュー: ${reason}`]);
    assert.deepEqual(mergeCalls, []);
    assert.equal(summary, `### Dependabot automerge: 手動レビュー (PR #7)\n- 理由: \`${reason}\`\n`);
  });
}

for (const [name, mutate] of [
  ['the run has no single linked PR', (s) => { s.run.pull_requests = []; }],
  ['the run head sha is malformed', (s) => { s.run.head_sha = 'not-a-sha'; }],
  ['the run is linked to two PRs', (s) => { s.run.pull_requests = [{ number: 7 }, { number: 8 }]; }],
]) {
  test(`main skips without calling GitHub when ${name}`, async (t) => {
    const { calls, logs, summary } = await runMerge(t, mutate);
    const reason = 'CI実行とPRを一意に紐づけられないため対象外です';
    assert.deepEqual(calls, []);
    assert.deepEqual(logs, [reason]);
    assert.equal(summary, `### Dependabot automerge: スキップ\n- 理由: ${reason}\n`);
  });
}

for (const [name, mutate, message] of [
  ['the merge API does not report merged', (s) => { s.mergeResult = { merged: false, sha: 'd'.repeat(40) }; },
    'GitHubがマージを受け付けませんでした'],
  ['the PR is not merged afterwards', (s) => { s.mergedPr = { merged: false, head: { sha: s.run.head_sha }, merge_commit_sha: 'd'.repeat(40) }; },
    'マージを確認できませんでした'],
  ['the merged head differs', (s) => { s.mergedPr = { merged: true, head: { sha: 'e'.repeat(40) }, merge_commit_sha: 'd'.repeat(40) }; },
    'マージを確認できませんでした'],
  ['the merge API returns a malformed sha', (s) => {
    s.mergeResult = { merged: true, sha: 'bad' };
    s.mergedPr = { merged: true, head: { sha: s.run.head_sha }, merge_commit_sha: 'bad' };
  }, 'マージを確認できませんでした'],
  ['the merge commit differs', (s) => { s.mergedPr = { merged: true, head: { sha: s.run.head_sha }, merge_commit_sha: 'e'.repeat(40) }; },
    'マージを確認できませんでした'],
]) {
  test(`main fails when ${name}`, async (t) => {
    await assert.rejects(() => runMerge(t, mutate), { message });
  });
}

test('main still merges when the step summary cannot be written', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { mergeCalls } = await runMerge(t, (s) => { s.summaryPath = join(fileURLToPath(import.meta.url), 'summary.md'); });
  assert.equal(mergeCalls.length, 1);
  assert.match(warn.mock.calls[0].arguments[0], /^ステップサマリーの書き込みをスキップしました: /);
});

test('main does not request a merge when main advanced after verification', async (t) => {
  const { logs, mergeCalls } = await runMerge(t, (s) => { s.mainShas = [s.base, 'c'.repeat(40)]; });
  assert.deepEqual(logs, ['検証済み: vite 8.3.5 -> 8.3.6', 'mainが進んだため、最新mainで再テストが必要です']);
  assert.deepEqual(mergeCalls, []);
});

function groupUpdate(scenario) {
  Object.assign(scenario, vitestPair());
  scenario.fetchMetadata = mockNpmFromLock(scenario.nextLock);
}
const groupTarget = '- 対象: `vitest` `5.1.1` -> `5.1.2`, `@vitest/coverage-v8` `5.1.1` -> `5.1.2`';

test('main merges a verified group update and lists every member in the log and summary', async (t) => {
  const { logs, mergeCalls, summary, mergeSha } = await runMerge(t, groupUpdate);
  assert.deepEqual(logs, ['検証済み: vitest 5.1.1 -> 5.1.2, @vitest/coverage-v8 5.1.1 -> 5.1.2']);
  assert.equal(mergeCalls.length, 1);
  assert.equal(summary, [
    '### Dependabot automerge: マージ完了 (PR #7)',
    groupTarget,
    `- マージコミット: \`${mergeSha}\``,
    '',
  ].join('\n'));
});

test('main lists every group member in the summary when main advanced after verification', async (t) => {
  const { mergeCalls, summary } = await runMerge(t, (s) => { groupUpdate(s); s.mainShas = [s.base, 'c'.repeat(40)]; });
  assert.deepEqual(mergeCalls, []);
  assert.equal(summary, [
    '### Dependabot automerge: スキップ (PR #7)',
    groupTarget,
    '- 理由: mainが進んだため、最新mainで再テストが必要です',
    '',
  ].join('\n'));
});
