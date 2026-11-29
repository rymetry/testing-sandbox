import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const leafPackages = new Set([
  '@cloudflare/workers-types',
  '@fontsource/ibm-plex-sans',
]);
const graphTools = new Set([
  'vite',
  'wrangler',
  '@cloudflare/vite-plugin',
  'typescript',
  'vitest',
  '@vitest/coverage-v8',
  'e2e',
  '@e2e-dev/web',
]);
// peer でつながるため、1 本の PR で同時に上げてよい組。vitest の組は互いを完全一致の peer で要求し、
// e2e の組は @e2e-dev/web が、e2e が完全一致で入れる @e2e-dev/core を範囲指定の peer で要求する。
// Dependabot が組ごとに 1 本の PR を作るよう、同じ組を .github/dependabot.yml の groups にも定義している。
const updateGroups = [
  ['vitest', '@vitest/coverage-v8'],
  ['e2e', '@e2e-dev/web'],
];
// 0.x のままマイナー更新が続くため、0.x の中での上げに限って許可する。
const zeroMajorPackages = new Set(['e2e', '@e2e-dev/web']);
const allowedExistingInstallScripts = new Set([
  'workerd',
  'esbuild',
  'fsevents',
]);
const expectedFiles = ['package-lock.json', 'package.json'];
const maxLockPackages = 2000;
const maxLockChanges = 200;
const registryConcurrency = 8;
const registryTimeoutMs = 15000;
const nameOf = (path) => path.split('/node_modules/').at(-1).replace(/^node_modules\//, '');
const parentOf = (path) => path.includes('/node_modules/') ? path.slice(0, path.lastIndexOf('/node_modules/')) : '';
const npmName = /^(?:@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*$/;
const npmVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/;
const npmIntegrity = /^sha512-[A-Za-z0-9+/]{86}==$/;
const dependencyFields = ['dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta'];
const platformFields = ['engines', 'os', 'cpu', 'libc'];
// npm がロックに書くが、判定は認めない項目（公開メタデータでの名前）。公開されている版がこれを持つなら、
// ロックが省いていても手動レビューに回す。
const unsupportedPublishedFields = ['_hasShrinkwrap', 'acceptDependencies', 'workspaces'];
// 変更されたロックのエントリーに認める項目。npm ci はロックのエントリーをパッケージの定義として使うので、
// 判定が確かめない項目は通さない。scripts のように npm が書かない項目のほか、hasShrinkwrap のように
// npm が正しく書くことのある項目も、ここになければ拒否して手動レビューに回す。
// 依存の種別（dev など）と表示用の項目（license・funding）は照合せずに認める。
const lockEntryFields = new Set([
  'name', 'version', 'resolved', 'integrity', 'link', 'inBundle', 'hasInstallScript', 'bin',
  ...dependencyFields, ...platformFields,
  'dev', 'optional', 'devOptional', 'peer', 'license', 'funding', 'deprecated',
]);

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

export function checkRun({ run, repo, pr, base, commit, rules }) {
  const ref = Array.isArray(run.pull_requests) && run.pull_requests.length === 1
    ? run.pull_requests[0]
    : null;
  const head = run.head_sha;
  requireCondition(run.event === 'pull_request' && run.conclusion === 'success'
    && run.path === '.github/workflows/pr-ci.yml'
    && run.actor?.login === 'dependabot[bot]'
    && run.head_repository?.full_name === repo
    && /^[a-f0-9]{40}$/.test(head)
    && ref?.number === pr.number, 'PR CI の実行元または紐づけを確認できません');
  requireCondition(pr.state === 'open' && pr.draft === false
    && pr.user?.login === 'dependabot[bot]' && pr.user?.type === 'Bot'
    && pr.base?.repo?.full_name === repo && pr.base?.ref === 'main'
    && pr.head?.repo?.full_name === repo && pr.head?.sha === head,
  '対象外のPR、またはテスト後に更新されたPRです');
  requireCondition(/^[a-f0-9]{40}$/.test(base)
    && pr.base.sha === base && commit.sha === head
    && commit.parents?.length === 1 && commit.parents[0].sha === base,
  'テスト済みのHEADが現在のmainを唯一の親に持っていません');
  requireCondition(Array.isArray(rules) && rules.some((rule) =>
    rule.type === 'required_status_checks'
      && rule.parameters?.strict_required_status_checks_policy === true
      && rule.parameters.required_status_checks?.some((check) =>
        check.context === 'typecheck-build' && check.integration_id === 15368)),
  'mainにGitHub Actionsのtypecheck-buildを必須とするstrict rulesetがありません');
}

export function checkDependencies({ files, previousManifest, nextManifest, previousLock, nextLock }) {
  requireCondition(files.length === 2
    && files.every((file) => file.status === 'modified' && Number.isInteger(file.changes) && file.changes > 0)
    && isDeepStrictEqual(files.map((file) => file.filename).sort(), expectedFiles),
  '変更対象は package.json と package-lock.json のみです');
  const before = previousManifest.devDependencies;
  const after = nextManifest.devDependencies;
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((name) => before[name] !== after[name]);
  requireCondition(names.length > 0 && names.every((name) => leafPackages.has(name) || graphTools.has(name)),
    '許可した開発依存1件のみが対象です');
  requireCondition(names.length === 1 || updateGroups.some((group) => names.every((name) => group.includes(name))),
    '同時に上げられるのは定義した組の中だけです');

  const exactStable = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
  for (const name of names) {
    const oldVersion = typeof before[name] === 'string' && exactStable.exec(before[name]);
    const newVersion = typeof after[name] === 'string' && exactStable.exec(after[name]);
    requireCondition(oldVersion && newVersion && (Number(oldVersion[1]) > 0 || zeroMajorPackages.has(name))
      && oldVersion[1] === newVersion[1]
      && (Number(newVersion[2]) > Number(oldVersion[2])
        || (newVersion[2] === oldVersion[2] && Number(newVersion[3]) > Number(oldVersion[3]))),
    '安定版の固定バージョンを同一メジャー内で上げる場合のみ対象です');
  }
  const updated = Object.fromEntries(names.map((name) => [name, after[name]]));
  requireCondition(isDeepStrictEqual(nextManifest,
    { ...previousManifest, devDependencies: { ...before, ...updated } }),
  'マニフェストに対象以外の変更があります');

  const root = previousLock.packages?.[''];
  for (const name of names) {
    const oldEntry = previousLock.packages?.[`node_modules/${name}`];
    const newEntry = nextLock.packages?.[`node_modules/${name}`];
    requireCondition(previousLock.lockfileVersion === 3 && oldEntry?.version === before[name]
      && root?.devDependencies?.[name] === before[name] && newEntry
      && newEntry.version === after[name]
      && newEntry.resolved === `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${after[name]}.tgz`
      && typeof newEntry.integrity === 'string' && npmIntegrity.test(newEntry.integrity)
      && newEntry.integrity !== oldEntry.integrity
      && !newEntry.hasInstallScript && !newEntry.link,
    '新しいnpmロックエントリーを確認できません');
  }
  const nextRoot = { ...root, devDependencies: { ...root.devDependencies, ...updated } };
  const keys = names.map((name) => `node_modules/${name}`);
  // リーフは組に入れていないので、ここに来るのは 1 件だけの更新。
  const [name] = names;
  if (leafPackages.has(name)) {
    const [key] = keys;
    const oldEntry = previousLock.packages[key];
    const newEntry = nextLock.packages[key];
    requireCondition(isDeepStrictEqual(nextLock, {
      ...previousLock,
      packages: {
        ...previousLock.packages,
        '': nextRoot,
        [key]: { ...oldEntry, version: newEntry.version, resolved: newEntry.resolved, integrity: newEntry.integrity },
      },
    }), `${name} のロックに対象外の変更があります`);
  } else {
    checkGraphToolLock({ keys, root, nextRoot, previousLock, nextLock });
  }
  return names.map((name) => ({ name, from: before[name], to: after[name] }));
}

function changedPaths(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((path) => path !== '' && !isDeepStrictEqual(before[path], after[path]));
}

function resolvePackage(packages, from, name) {
  if (!npmName.test(name)) return undefined;
  for (let scope = from; scope; scope = parentOf(scope)) {
    const path = `${scope}/node_modules/${name}`;
    if (Object.hasOwn(packages, path)) return path;
  }
  const path = `node_modules/${name}`;
  if (Object.hasOwn(packages, path)) return path;
}

function reachable(packages, roots, otherDirectPins) {
  const seen = new Set();
  const pending = [...roots];
  while (pending.length) {
    const path = pending.pop();
    if (seen.has(path) || otherDirectPins.has(path)) continue;
    seen.add(path);
    const entry = packages[path];
    requireCondition(entry && typeof entry === 'object', `ロックのエントリーが不正です: ${path}`);
    // npm では、重複して宣言された dependencies を optionalDependencies が上書きする。
    // peer の制約があるだけでは、そのパッケージをこの更新の対象にしない。
    const optional = entry.optionalDependencies ?? {};
    const edges = { ...entry.dependencies, ...optional };
    for (const [name, requested] of Object.entries(edges)) {
      const dep = resolvePackage(packages, path, name);
      const pin = typeof requested === 'string' && requested.trim().replace(/^=\s*/, '').replace(/^v/, '');
      // 子が別の親からすでに訪問済みでも、対象範囲内で完全一致に固定された依存の辺はすべて確認する。
      // プラットフォーム固有の optional なエントリーは無くてもよいが、あるなら一致しなければならない。
      if (pin && npmVersion.test(pin)) {
        requireCondition(dep ? packages[dep].version === pin : Object.hasOwn(optional, name),
          `ロックの固定依存が一致しません: ${path} -> ${name}@${pin} (解決: ${dep ? packages[dep].version : 'なし'})`);
      } else if (!dep) {
        requireCondition(Object.hasOwn(optional, name),
          `ロックの必須依存が見つかりません: ${path} -> ${name}`);
      }
      if (dep && !seen.has(dep)) pending.push(dep);
    }
  }
  return seen;
}

function checkGraphToolLock({ keys, root, nextRoot, previousLock, nextLock }) {
  const before = previousLock.packages;
  const after = nextLock.packages;
  requireCondition(isDeepStrictEqual({ ...previousLock, packages: after }, nextLock)
    && isDeepStrictEqual(after[''], nextRoot)
    && Object.keys(before).length <= maxLockPackages && Object.keys(after).length <= maxLockPackages,
  'ロックのルートやメタデータが変わったか、検証対象が大きすぎます');

  const direct = new Set(['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
    .flatMap((field) => Object.keys(root[field] ?? {}).map((dep) => `node_modules/${dep}`)));
  for (const key of keys) direct.delete(key);
  const oldReachable = reachable(before, keys, direct);
  const newReachable = reachable(after, keys, direct);
  // 共有ホイスティング先の変更や削除が、他の直接依存の固定ピンや必須依存を壊していないか確認する。
  for (const otherKey of direct) {
    if (Object.hasOwn(after, otherKey)) reachable(after, [otherKey], new Set());
  }
  const changes = changedPaths(before, after);
  requireCondition(changes.length <= maxLockChanges, 'ロックの変更件数が多すぎます');
  // 既知のネイティブバイナリ導入パッケージが更新前から依存グラフに存在する場合のみ継続を許可する。
  const existingInstallScripts = new Set([...oldReachable]
    .filter((path) => before[path]?.hasInstallScript === true)
    .map((path) => nameOf(path))
    .filter((dep) => allowedExistingInstallScripts.has(dep)));

  for (const path of changes) {
    const dep = nameOf(path);
    const entry = after[path];
    requireCondition(keys.includes(path) || (
      (!Object.hasOwn(before, path) || oldReachable.has(path))
      && (!Object.hasOwn(after, path) || newReachable.has(path))),
    `対象ツールの依存グラフ・許可範囲外の変更: ${path}`);
    if (!Object.hasOwn(after, path)) continue;
    requireCondition(entry && npmName.test(dep) && (!entry.name || entry.name === dep)
      && typeof entry.version === 'string' && npmVersion.test(entry.version)
      && entry.resolved === `https://registry.npmjs.org/${dep}/-/${dep.split('/').at(-1)}-${entry.version}.tgz`
      && typeof entry.integrity === 'string' && npmIntegrity.test(entry.integrity)
      && !entry.link && !entry.inBundle
      && (!entry.hasInstallScript || existingInstallScripts.has(dep)),
    `npmレジストリ外・不明なパッケージまたは新規のインストールスクリプト: ${path}`);
    const unverifiable = Object.keys(entry).filter((field) => !lockEntryFields.has(field));
    requireCondition(unverifiable.length === 0,
      `ロックのエントリーに照合できない項目があります: ${path} (${unverifiable.map((field) => JSON.stringify(field)).join(', ')})`);
  }
}

async function runWithConcurrency(items, limit, worker) {
  const controller = new AbortController();
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length && !controller.signal.aborted) {
      const index = next;
      next += 1;
      try {
        await worker(items[index], controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) controller.abort(error);
        throw error;
      }
    }
  });
  await Promise.all(workers);
}

// npm は node_modules/.bin のリンクをロックの bin から作る。ロックには、公開メタデータの bin を
// npm-normalize-package-bin（版を選ぶとき）、@npmcli/package-json（マニフェストを読むとき）の順に通した形が入る。
// 後者だけがリンク先の : も区切りとして扱う。同じ名前になるコマンドは前者の段階で後のものが残るので、
// 全部を前者に通し終えてから後者に通す。
function normalizeBin(name, bin) {
  const insidePackage = (path, separators) => posix.join('/', path.replace(separators, '/')).slice(1);
  const declared = typeof bin === 'string' ? { [name]: bin }
    : Array.isArray(bin) ? Object.fromEntries(bin.map((target) => [posix.basename(target), target]))
      : bin;
  const selected = {};
  for (const [key, target] of Object.entries(declared ?? {})) {
    const command = insidePackage(posix.basename(key.replace(/[\\:]/g, '/')), '');
    const file = typeof target === 'string' && insidePackage(target, /\\/g);
    if (command && file) selected[command] = file;
  }
  return Object.fromEntries(Object.entries(selected)
    .map(([command, file]) => [command, insidePackage(file, /:/g)])
    .filter(([, file]) => file));
}

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// npm は、偽の値と空のオブジェクトをロックに書かない。
const writtenToLock = (value) => (value && (typeof value !== 'object' || Object.keys(value).length > 0) ? value : undefined);

// checkDependencies が両方のロックファイルとその変更パスを受け入れた後にだけ呼ぶ。
export async function checkRegistry({ changes, previousLock, nextLock }, fetchMetadata = fetch, {
  concurrency = registryConcurrency,
  timeoutMs = registryTimeoutMs,
} = {}) {
  if (leafPackages.has(changes[0].name)) return;
  const before = previousLock.packages;
  const after = nextLock.packages;
  const entries = new Map();
  for (const path of changedPaths(before, after)) {
    if (!Object.hasOwn(after, path)) continue;
    const name = nameOf(path);
    const entry = after[path];
    const id = `${name}@${entry.version}`;
    const item = entries.get(id) ?? { name, version: entry.version, entries: [] };
    item.entries.push(entry);
    entries.set(id, item);
  }

  await runWithConcurrency([...entries.values()], concurrency, async ({ name, version, entries: locked }, abortSignal) => {
    const response = await fetchMetadata(`https://registry.npmjs.org/${encodeURIComponent(name)}/${encodeURIComponent(version)}`,
      { redirect: 'error', signal: AbortSignal.any([abortSignal, AbortSignal.timeout(timeoutMs)]) });
    requireCondition(response.ok === true, `npmで確認できないバージョン: ${name}@${version}`);
    const published = await response.json();
    const publishedInstall = ['preinstall', 'install', 'postinstall'].some((key) => Boolean(published.scripts?.[key]))
      || published.gypfile === true || published.hasInstallScript === true;
    const hasBundledDependencies = ['bundleDependencies', 'bundledDependencies'].some((field) => {
      const value = published[field];
      return Boolean(value) && (!Array.isArray(value) || value.length > 0);
    });
    const publishedBin = normalizeBin(name, published.bin);
    // npm は、optionalDependencies にもある名前を dependencies から除いてロックに書く。
    const { dependencies, optionalDependencies } = published;
    const expected = isRecord(dependencies) && isRecord(optionalDependencies) ? {
      ...published,
      dependencies: Object.fromEntries(Object.entries(dependencies)
        .filter(([dep]) => !Object.hasOwn(optionalDependencies, dep))),
    } : published;
    for (const entry of locked) {
      requireCondition(published.name === name && published.version === version
        && published.dist?.tarball === entry.resolved && published.dist?.integrity === entry.integrity
        && Boolean(entry.hasInstallScript) === publishedInstall
        && !hasBundledDependencies
        && isDeepStrictEqual(entry.bin, writtenToLock(publishedBin))
        && unsupportedPublishedFields.every((field) => writtenToLock(published[field]) === undefined)
        && platformFields.every((field) => isDeepStrictEqual(entry[field], writtenToLock(published[field])))
        // deprecated は npm ci の警告にそのまま出るので、公開されている値と違うものは通さない。公開後に変わる項目で、
        // npm は既存のエントリーの値を取り直さないため、ロックにないことは認める。
        && (entry.deprecated === undefined || isDeepStrictEqual(entry.deprecated, writtenToLock(published.deprecated)))
        && dependencyFields.every((field) => isDeepStrictEqual(entry[field] ?? {}, expected[field] ?? {})),
      `ロックと公開npmメタデータが一致しません: ${name}@${version}`);
    }
  });
}
