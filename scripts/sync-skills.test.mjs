// .github/scripts/sync-skills.sh の同期・差分検知・境界ガードを検証するテスト。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT_SOURCE = resolve(REPO_ROOT, '.github/scripts/sync-skills.sh');

// bash 3.2 は UTF-8 ロケールだと、変数名の直後に続く全角文字を変数名の一部として読む。
// メッセージの組み立てがそれで壊れないことも確かめるため、スクリプトは UTF-8 ロケールで実行する。
const UTF8_LOCALE = spawnSync('locale', ['-a'], { encoding: 'utf8' })
  .stdout.split('\n')
  .find((name) => /^(C|en_US)\.(UTF-8|utf8)$/.test(name));
assert.ok(UTF8_LOCALE, 'expected a UTF-8 locale to run the script under');

function makeWritableRecursive(targetPath) {
  if (!existsSync(targetPath)) return;
  const stat = lstatSync(targetPath);
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    chmodSync(targetPath, 0o700);
    for (const entry of readdirSync(targetPath)) {
      makeWritableRecursive(join(targetPath, entry));
    }
  } else {
    chmodSync(targetPath, 0o600);
  }
}

function writeFixtureFile(root, relPath, content) {
  const absPath = join(root, relPath);
  mkdirSync(dirname(absPath), { recursive: true });
  writeFileSync(absPath, content, 'utf8');
  return absPath;
}

function listFiles(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory() ? listFiles(join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
    )
    .sort();
}

// 大文字と小文字を区別しないボリュームでは、表記が違うパスが同じ実体を指す。
const CASE_INSENSITIVE_TMPDIR = (() => {
  const probe = mkdtempSync(join(tmpdir(), 'sync-skills-case-'));
  try {
    mkdirSync(join(probe, 'lower'));
    return existsSync(join(probe, 'LOWER'));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

// リンクはたどらずに、パスごとの種類と中身を写し取る。
function snapshot(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const absPath = join(dir, entry.name);
      const relPath = `${prefix}${entry.name}`;
      if (entry.isSymbolicLink()) return [`${relPath} -> ${readlinkSync(absPath)}`];
      if (entry.isDirectory()) return [`${relPath}/`, ...snapshot(absPath, `${relPath}/`)];
      return [`${relPath}: ${readFileSync(absPath, 'utf8')}`];
    })
    .sort();
}

function withFixture(fn) {
  const root = mkdtempSync(join(tmpdir(), 'sync-skills-test-'));
  try {
    const scriptPath = join(root, '.github/scripts/sync-skills.sh');
    mkdirSync(dirname(scriptPath), { recursive: true });
    copyFileSync(SCRIPT_SOURCE, scriptPath);
    chmodSync(scriptPath, 0o755);

    writeFixtureFile(root, 'node_modules/e2e/LICENSE', 'Apache License 2.0\n');
    writeFixtureFile(root, 'node_modules/e2e/NOTICE', 'e2e notice\n');
    writeFixtureFile(root, 'node_modules/e2e/skills/e2e/SKILL.md', '# e2e skill\n');
    writeFixtureFile(root, 'node_modules/e2e/skills/e2e/references/guide.md', '# guide\n');
    writeFixtureFile(root, 'node_modules/@mizchi/mutator/LICENSE', 'MIT License\n');
    writeFixtureFile(root, 'node_modules/@mizchi/mutator/skills/mutator/SKILL.md', '# mutator skill\n');
    writeFixtureFile(root, 'node_modules/@mizchi/mutator/skills/mutator/references/config.md', '# config\n');
    writeFixtureFile(root, 'node_modules/@mizchi/mutator/skills/mutation-test-loop/SKILL.md', '# loop skill\n');

    // 終わらなくなったスクリプトでテストごと止まらないよう、時間を区切る。
    const run = (args = [], options = {}) => {
      const result = spawnSync('bash', [options.script ?? scriptPath, ...args], {
        cwd: options.cwd ?? root,
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: UTF8_LOCALE, ...options.env },
        timeout: 60_000,
      });
      if (result.error) throw result.error;
      return result;
    };

    // スクリプト内の一覧や処理を書き換えた状況を作る。書式が変わって置換できなくなったら、テストを失敗させる。
    const rewriteScript = (from, to) => {
      const script = readFileSync(scriptPath, 'utf8');
      assert.equal(script.split(from).length, 2, `expected exactly one ${JSON.stringify(from)} in the script`);
      writeFileSync(scriptPath, script.replace(from, to), 'utf8');
    };

    return fn({ root, run, rewriteScript });
  } finally {
    makeWritableRecursive(root);
    rmSync(root, { recursive: true, force: true });
  }
}

// 同期も --check も、写しとリンクを置く場所に何も書かずに拒否することを確かめる。
function assertLayoutRejected(label, arrange, expectedPattern, envFor = () => ({})) {
  const destinations = (root) => snapshot(root).filter((line) => /^\.(agents|claude)\b/.test(line));
  withFixture(({ root, run }) => {
    arrange(root, run);
    const before = destinations(root);
    assert.notEqual(before.length, 0, label);

    for (const args of [[], ['--check']]) {
      const result = run(args, { env: envFor(root) });
      assert.equal(result.status, 1, `expected ${JSON.stringify(args)} to fail for ${label}`);
      assert.match(result.stderr, expectedPattern, label);
      assert.deepEqual(destinations(root), before, label);
    }
  });
}

test('syncs bundled skills of every package with its own license files, creates .claude/skills symlinks when missing, and passes --check', () => {
  withFixture(({ root, run }) => {
    const nestedCwd = join(root, 'sub/dir');
    mkdirSync(nestedCwd, { recursive: true });

    const syncResult = run([], { cwd: nestedCwd });
    assert.equal(syncResult.status, 0, syncResult.stderr);
    assert.equal(syncResult.stderr, '');

    assert.equal(readFileSync(join(root, '.agents/skills/e2e/SKILL.md'), 'utf8'), '# e2e skill\n');
    assert.equal(readFileSync(join(root, '.agents/skills/e2e/references/guide.md'), 'utf8'), '# guide\n');
    assert.equal(readFileSync(join(root, '.agents/skills/e2e/LICENSE'), 'utf8'), 'Apache License 2.0\n');
    assert.equal(readFileSync(join(root, '.agents/skills/e2e/NOTICE'), 'utf8'), 'e2e notice\n');
    assert.equal(readlinkSync(join(root, '.claude/skills/e2e')), '../../.agents/skills/e2e');

    assert.equal(readFileSync(join(root, '.agents/skills/mutator/SKILL.md'), 'utf8'), '# mutator skill\n');
    assert.equal(readFileSync(join(root, '.agents/skills/mutator/references/config.md'), 'utf8'), '# config\n');
    assert.equal(readFileSync(join(root, '.agents/skills/mutator/LICENSE'), 'utf8'), 'MIT License\n');
    assert.equal(existsSync(join(root, '.agents/skills/mutator/NOTICE')), false);
    assert.equal(readlinkSync(join(root, '.claude/skills/mutator')), '../../.agents/skills/mutator');
    assert.equal(readFileSync(join(root, '.agents/skills/mutation-test-loop/SKILL.md'), 'utf8'), '# loop skill\n');
    assert.equal(readFileSync(join(root, '.agents/skills/mutation-test-loop/LICENSE'), 'utf8'), 'MIT License\n');
    assert.equal(existsSync(join(root, '.agents/skills/mutation-test-loop/NOTICE')), false);
    assert.equal(
      readlinkSync(join(root, '.claude/skills/mutation-test-loop')),
      '../../.agents/skills/mutation-test-loop',
    );

    assert.deepEqual(listFiles(join(root, '.agents/skills/e2e')), ['LICENSE', 'NOTICE', 'SKILL.md', 'references/guide.md']);
    assert.deepEqual(listFiles(join(root, '.agents/skills/mutator')), ['LICENSE', 'SKILL.md', 'references/config.md']);
    assert.deepEqual(listFiles(join(root, '.agents/skills/mutation-test-loop')), ['LICENSE', 'SKILL.md']);

    const checkResult = run(['--check'], { cwd: nestedCwd });
    assert.equal(checkResult.status, 0, checkResult.stderr);
    assert.equal(checkResult.stdout, '');
    assert.equal(checkResult.stderr, '');
  });
});

test('sync is idempotent on repeated runs even with read-only source and target files', () => {
  withFixture(({ root, run }) => {
    chmodSync(join(root, 'node_modules/e2e/LICENSE'), 0o444);
    chmodSync(join(root, 'node_modules/e2e/NOTICE'), 0o444);
    chmodSync(join(root, 'node_modules/e2e/skills/e2e/SKILL.md'), 0o444);
    chmodSync(join(root, 'node_modules/e2e/skills/e2e/references'), 0o555);
    chmodSync(join(root, 'node_modules/e2e/skills/e2e'), 0o555);

    const first = run();
    assert.equal(first.status, 0, first.stderr);

    chmodSync(join(root, '.agents/skills/e2e/LICENSE'), 0o444);
    chmodSync(join(root, '.agents/skills/e2e/NOTICE'), 0o444);
    chmodSync(join(root, '.agents/skills/e2e/references'), 0o555);

    const second = run();
    assert.equal(second.status, 0, second.stderr);

    const check = run(['--check']);
    assert.equal(check.status, 0, check.stderr);
  });
});

test('detects modified SKILL.md, LICENSE, NOTICE, and extra root files, then restores them on sync', () => {
  for (const [label, mutate, verifyRestored] of [
    [
      'modified SKILL.md',
      (root) => writeFixtureFile(root, '.agents/skills/e2e/SKILL.md', '# drifted\n'),
      (root) => assert.equal(readFileSync(join(root, '.agents/skills/e2e/SKILL.md'), 'utf8'), '# e2e skill\n'),
    ],
    [
      'modified LICENSE',
      (root) => writeFixtureFile(root, '.agents/skills/e2e/LICENSE', 'Modified license\n'),
      (root) => assert.equal(readFileSync(join(root, '.agents/skills/e2e/LICENSE'), 'utf8'), 'Apache License 2.0\n'),
    ],
    [
      'modified NOTICE',
      (root) => writeFixtureFile(root, '.agents/skills/e2e/NOTICE', 'Modified notice\n'),
      (root) => assert.equal(readFileSync(join(root, '.agents/skills/e2e/NOTICE'), 'utf8'), 'e2e notice\n'),
    ],
    [
      'extra file',
      (root) => writeFixtureFile(root, '.agents/skills/e2e/extra.md', 'stale\n'),
      (root) => assert.equal(existsSync(join(root, '.agents/skills/e2e/extra.md')), false),
    ],
    [
      'modified SKILL.md of a later package',
      (root) => writeFixtureFile(root, '.agents/skills/mutator/SKILL.md', '# drifted\n'),
      (root) => assert.equal(readFileSync(join(root, '.agents/skills/mutator/SKILL.md'), 'utf8'), '# mutator skill\n'),
    ],
    [
      'modified LICENSE of the last skill',
      (root) => writeFixtureFile(root, '.agents/skills/mutation-test-loop/LICENSE', 'Modified license\n'),
      (root) =>
        assert.equal(readFileSync(join(root, '.agents/skills/mutation-test-loop/LICENSE'), 'utf8'), 'MIT License\n'),
    ],
    [
      'NOTICE in the copy of a package that ships none',
      (root) => writeFixtureFile(root, '.agents/skills/mutator/NOTICE', 'e2e notice\n'),
      (root) => assert.equal(existsSync(join(root, '.agents/skills/mutator/NOTICE')), false),
    ],
  ]) {
    withFixture(({ root, run }) => {
      assert.equal(run().status, 0);
      mutate(root);

      const check = run(['--check']);
      assert.equal(check.status, 1, `expected --check to fail for ${label}`);
      assert.match(check.stderr, /一致しません/);

      const resync = run();
      assert.equal(resync.status, 0, resync.stderr);
      verifyRestored(root);
      assert.equal(run(['--check']).status, 0);
    });
  }
});

test('detects and removes nested LICENSE under a subdirectory', () => {
  withFixture(({ root, run }) => {
    assert.equal(run().status, 0);
    writeFixtureFile(root, '.agents/skills/e2e/references/LICENSE', 'unexpected nested license\n');

    const check = run(['--check']);
    assert.equal(check.status, 1);
    assert.match(check.stderr, /一致しません/);
    assert.equal(existsSync(join(root, '.agents/skills/e2e/references/LICENSE')), true);

    const resync = run();
    assert.equal(resync.status, 0, resync.stderr);
    assert.equal(existsSync(join(root, '.agents/skills/e2e/references/LICENSE')), false);
    assert.equal(run(['--check']).status, 0);
  });
});

test('detects and syncs nested NOTICE added upstream under a subdirectory', () => {
  withFixture(({ root, run }) => {
    assert.equal(run().status, 0);
    writeFixtureFile(root, 'node_modules/e2e/skills/e2e/references/NOTICE', 'nested upstream notice\n');

    const check = run(['--check']);
    assert.equal(check.status, 1);
    assert.match(check.stderr, /一致しません/);

    const resync = run();
    assert.equal(resync.status, 0, resync.stderr);
    assert.equal(
      readFileSync(join(root, '.agents/skills/e2e/references/NOTICE'), 'utf8'),
      'nested upstream notice\n',
    );
    assert.equal(run(['--check']).status, 0);
  });
});

test('rejects a bundled skill file that collides with a license file layered from its package root', () => {
  for (const [skillDir, copyDir, filename] of [
    ['node_modules/e2e/skills/e2e', '.agents/skills/e2e', 'LICENSE'],
    ['node_modules/e2e/skills/e2e', '.agents/skills/e2e', 'NOTICE'],
    ['node_modules/@mizchi/mutator/skills/mutation-test-loop', '.agents/skills/mutation-test-loop', 'LICENSE'],
  ]) {
    withFixture(({ root, run }) => {
      assert.equal(run().status, 0);
      writeFixtureFile(root, `${skillDir}/${filename}`, 'bundled root collision\n');

      const check = run(['--check']);
      assert.equal(check.status, 1);
      assert.match(check.stderr, new RegExp(`${skillDir}/${filename}.*既に存在します`));

      const resync = run();
      assert.equal(resync.status, 1);
      assert.match(resync.stderr, new RegExp(`${skillDir}/${filename}.*既に存在します`));
      assert.notEqual(readFileSync(join(root, `${copyDir}/${filename}`), 'utf8'), 'bundled root collision\n');
    });
  }
});

test('copies a NOTICE bundled inside a skill whose package layers only LICENSE', () => {
  withFixture(({ root, run }) => {
    writeFixtureFile(root, 'node_modules/@mizchi/mutator/skills/mutator/NOTICE', 'bundled notice\n');

    const sync = run();
    assert.equal(sync.status, 0, sync.stderr);
    assert.equal(readFileSync(join(root, '.agents/skills/mutator/NOTICE'), 'utf8'), 'bundled notice\n');
    assert.equal(run(['--check']).status, 0);
  });
});

test('rejects unlisted directories, hidden directories, regular files, and symlinks under skills/', () => {
  for (const [label, addEntry, expectedPattern] of [
    [
      'unlisted skill directory',
      (root) => writeFixtureFile(root, 'node_modules/e2e/skills/extra-skill/SKILL.md', '# extra\n'),
      /一覧にないスキル extra-skill/,
    ],
    [
      'unlisted skill directory sharing prefix with listed skill',
      (root) => writeFixtureFile(root, 'node_modules/e2e/skills/e2e-extra/SKILL.md', '# extra\n'),
      /一覧にないスキル e2e-extra/,
    ],
    [
      'unlisted skill directory in a later package',
      (root) => writeFixtureFile(root, 'node_modules/@mizchi/mutator/skills/extra-skill/SKILL.md', '# extra\n'),
      /node_modules\/@mizchi\/mutator に一覧にないスキル extra-skill/,
    ],
    [
      'skill listed only for another package',
      (root) => writeFixtureFile(root, 'node_modules/e2e/skills/mutator/SKILL.md', '# misplaced\n'),
      /node_modules\/e2e に一覧にないスキル mutator/,
    ],
    [
      'skill of an earlier package bundled in a later package',
      (root) => writeFixtureFile(root, 'node_modules/@mizchi/mutator/skills/e2e/SKILL.md', '# misplaced\n'),
      /node_modules\/@mizchi\/mutator に一覧にないスキル e2e/,
    ],
    [
      'hidden skill directory',
      (root) => writeFixtureFile(root, 'node_modules/e2e/skills/.secret-skill/SKILL.md', '# secret\n'),
      /一覧にないスキル \.secret-skill/,
    ],
    [
      'top-level file under skills/',
      (root) => writeFixtureFile(root, 'node_modules/e2e/skills/SKILL.md', '# stray\n'),
      /想定外のエントリ SKILL\.md/,
    ],
    [
      'symlink under skills/',
      (root) => {
        writeFixtureFile(root, 'outside/SKILL.md', '# outside\n');
        symlinkSync(join(root, 'outside'), join(root, 'node_modules/e2e/skills/linked-skill'));
      },
      /想定外のエントリ linked-skill/,
    ],
  ]) {
    withFixture(({ root, run }) => {
      assert.equal(run().status, 0);
      addEntry(root);

      const check = run(['--check']);
      assert.equal(check.status, 1, `expected --check to fail for ${label}`);
      assert.match(check.stderr, expectedPattern);

      const resync = run();
      assert.equal(resync.status, 1, `expected sync to fail for ${label}`);
      assert.match(resync.stderr, expectedPattern);
      assert.equal(existsSync(join(root, '.agents/skills/extra-skill')), false);
      assert.equal(existsSync(join(root, '.agents/skills/e2e-extra')), false);
      assert.equal(existsSync(join(root, '.agents/skills/.secret-skill')), false);
    });
  }
});

test('rejects invalid CLI arguments without writing files', () => {
  for (const args of [['--check', '--unknown'], ['', '--check'], [''], ['--unknown']]) {
    withFixture(({ root, run }) => {
      const result = run(args);
      assert.equal(result.status, 1, `expected failure for args ${JSON.stringify(args)}`);
      assert.match(result.stderr, /引数は --check だけを受け付けます/);
      assert.equal(existsSync(join(root, '.agents/skills/e2e')), false);
      assert.equal(existsSync(join(root, '.claude/skills/e2e')), false);
    });
  }
});

test('rejects missing prerequisites or missing bundled skills of any package', () => {
  for (const [relPath, expectedPattern] of [
    ['node_modules/e2e/skills', /node_modules\/e2e\/skills がありません/],
    ['node_modules/e2e/LICENSE', /node_modules\/e2e\/LICENSE がありません/],
    ['node_modules/e2e/NOTICE', /node_modules\/e2e\/NOTICE がありません/],
    ['node_modules/e2e/skills/e2e', /e2e が node_modules\/e2e に同梱されていません/],
    ['node_modules/@mizchi/mutator/skills', /node_modules\/@mizchi\/mutator\/skills がありません/],
    ['node_modules/@mizchi/mutator/LICENSE', /node_modules\/@mizchi\/mutator\/LICENSE がありません/],
    ['node_modules/@mizchi/mutator/skills/mutator', /mutator が node_modules\/@mizchi\/mutator に同梱されていません/],
    ['node_modules/e2e/skills/e2e/SKILL.md', /node_modules\/e2e\/skills\/e2e\/SKILL\.md がありません/],
    [
      'node_modules/@mizchi/mutator/skills/mutation-test-loop',
      /mutation-test-loop が node_modules\/@mizchi\/mutator に同梱されていません/,
    ],
  ]) {
    withFixture(({ root, run }) => {
      rmSync(join(root, relPath), { recursive: true, force: true });
      for (const args of [[], ['--check']]) {
        const result = run(args);
        assert.equal(result.status, 1);
        assert.match(result.stderr, expectedPattern);
      }
    });
  }
});

test('writes no skill of any package when a later package is invalid', () => {
  const laterPackage = 'node_modules/@mizchi/mutator';
  for (const [label, breakPackage, expectedPattern] of [
    [
      'missing license file',
      (root) => rmSync(join(root, laterPackage, 'LICENSE')),
      /node_modules\/@mizchi\/mutator\/LICENSE がありません/,
    ],
    [
      'license file colliding with one bundled in a skill',
      (root) => writeFixtureFile(root, `${laterPackage}/skills/mutation-test-loop/LICENSE`, 'bundled root collision\n'),
      /mutation-test-loop\/LICENSE.*既に存在します/,
    ],
    [
      'unlisted skill',
      (root) => writeFixtureFile(root, `${laterPackage}/skills/extra-skill/SKILL.md`, '# extra\n'),
      /一覧にないスキル extra-skill/,
    ],
    [
      'bundled skill without SKILL.md',
      (root) => rmSync(join(root, laterPackage, 'skills/mutation-test-loop/SKILL.md')),
      /mutation-test-loop\/SKILL\.md がありません/,
    ],
    [
      'listed skill no longer bundled',
      (root) => rmSync(join(root, laterPackage, 'skills/mutation-test-loop'), { recursive: true }),
      /mutation-test-loop が node_modules\/@mizchi\/mutator に同梱されていません/,
    ],
  ]) {
    withFixture(({ root, run }) => {
      breakPackage(root);

      const sync = run();
      assert.equal(sync.status, 1, `expected sync to fail for ${label}`);
      assert.match(sync.stderr, expectedPattern);
      assert.equal(existsSync(join(root, '.agents')), false, `expected no copy for ${label}`);
      assert.equal(existsSync(join(root, '.claude')), false, `expected no link for ${label}`);
    });
  }
});

test('rejects a skill name listed for more than one package without writing files', () => {
  for (const laterPackageSkills of ["'mutator mutation-test-loop e2e'", "'e2e mutator mutation-test-loop'"]) {
    withFixture(({ root, run, rewriteScript }) => {
      rewriteScript("'mutator mutation-test-loop'", laterPackageSkills);
      writeFixtureFile(root, 'node_modules/@mizchi/mutator/skills/e2e/SKILL.md', '# e2e skill of another package\n');

      for (const args of [[], ['--check']]) {
        const result = run(args);
        assert.equal(result.status, 1, `expected failure for ${laterPackageSkills}`);
        assert.match(result.stderr, /スキル e2e を写す設定が重複しています（node_modules\/@mizchi\/mutator）/);
        assert.equal(existsSync(join(root, '.agents')), false);
        assert.equal(existsSync(join(root, '.claude')), false);
      }
    });
  }
});

test('syncs skills whose names only partly match each other', () => {
  withFixture(({ root, run, rewriteScript }) => {
    rewriteScript("'LICENSE NOTICE' 'e2e' ''", "'LICENSE NOTICE' 'x-e2e e2e-extra e2e' ''");
    writeFixtureFile(root, 'node_modules/e2e/skills/x-e2e/SKILL.md', '# x-e2e skill\n');
    writeFixtureFile(root, 'node_modules/e2e/skills/e2e-extra/SKILL.md', '# e2e-extra skill\n');

    const sync = run();
    assert.equal(sync.status, 0, sync.stderr);
    assert.equal(readFileSync(join(root, '.agents/skills/x-e2e/SKILL.md'), 'utf8'), '# x-e2e skill\n');
    assert.equal(readFileSync(join(root, '.agents/skills/e2e-extra/SKILL.md'), 'utf8'), '# e2e-extra skill\n');
    assert.equal(readFileSync(join(root, '.agents/skills/e2e/SKILL.md'), 'utf8'), '# e2e skill\n');
    assert.equal(run(['--check']).status, 0);
  });
});

test('fails without writing files when bash aborts the script', () => {
  withFixture(({ root, run, rewriteScript }) => {
    rewriteScript('each_package validate_package\n', ': "$unset_variable"\neach_package validate_package\n');

    for (const args of [[], ['--check']]) {
      const result = run(args);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /unset_variable/);
      assert.equal(existsSync(join(root, '.agents')), false);
      assert.equal(existsSync(join(root, '.claude')), false);
    }
  });
});

test('leaves every copy untouched when a later skill cannot be synced', () => {
  const laterCopy = '.agents/skills/mutation-test-loop';
  const laterLink = '.claude/skills/mutation-test-loop';
  for (const [label, breakLaterSkill, expectedPattern] of [
    [
      'copy path occupied by a regular file',
      (root) => {
        rmSync(join(root, laterCopy), { recursive: true });
        writeFixtureFile(root, laterCopy, 'regular file instead of directory\n');
      },
      /\.agents\/skills\/mutation-test-loop がディレクトリではありません/,
    ],
    [
      'link pointing elsewhere',
      (root) => {
        rmSync(join(root, laterLink));
        symlinkSync('../wrong-target', join(root, laterLink));
      },
      /\.claude\/skills\/mutation-test-loop が .* へのシンボリックリンクではありません/,
    ],
    [
      'unreadable bundled file',
      (root) => chmodSync(join(root, 'node_modules/@mizchi/mutator/skills/mutation-test-loop/SKILL.md'), 0o000),
      /Permission denied/,
    ],
  ]) {
    withFixture(({ root, run }) => {
      assert.equal(run().status, 0);
      writeFixtureFile(root, '.agents/skills/e2e/SKILL.md', '# stale e2e\n');
      writeFixtureFile(root, '.agents/skills/mutator/SKILL.md', '# stale mutator\n');
      breakLaterSkill(root);

      const sync = run();
      assert.notEqual(sync.status, 0, `expected sync to fail for ${label}`);
      assert.match(sync.stderr, expectedPattern);
      assert.equal(readFileSync(join(root, '.agents/skills/e2e/SKILL.md'), 'utf8'), '# stale e2e\n', label);
      assert.equal(readFileSync(join(root, '.agents/skills/mutator/SKILL.md'), 'utf8'), '# stale mutator\n', label);
    });
  }
});

const OVERLAPPING_LAYOUT = /\.claude\/skills が、写しを置く \.agents\/skills と同じ場所か、その中にあります/;

test('rejects a layout whose links would land inside the copies, without writing files', () => {
  const cases = [
    [
      '.claude/skills linking to .agents/skills',
      (root) => {
        mkdirSync(join(root, '.agents/skills'), { recursive: true });
        mkdirSync(join(root, '.claude'));
        symlinkSync('../.agents/skills', join(root, '.claude/skills'));
      },
      OVERLAPPING_LAYOUT,
    ],
    [
      '.claude linking to .agents before any skill directory exists',
      (root) => {
        mkdirSync(join(root, '.agents'));
        symlinkSync('.agents', join(root, '.claude'));
      },
      OVERLAPPING_LAYOUT,
    ],
    [
      '.claude/skills linking into one copy',
      (root) => {
        mkdirSync(join(root, '.agents/skills/e2e'), { recursive: true });
        mkdirSync(join(root, '.claude'));
        symlinkSync('../.agents/skills/e2e', join(root, '.claude/skills'));
      },
      OVERLAPPING_LAYOUT,
    ],
    [
      '.claude/skills being a regular file',
      (root) => writeFixtureFile(root, '.claude/skills', 'regular file instead of directory\n'),
      /\.claude\/skills がディレクトリではありません/,
    ],
    [
      '.claude/skills replaced by a link to .agents/skills after a sync',
      (root, run) => {
        assert.equal(run().status, 0);
        writeFixtureFile(root, '.agents/skills/e2e/SKILL.md', '# stale e2e\n');
        rmSync(join(root, '.claude/skills'), { recursive: true });
        symlinkSync('../.agents/skills', join(root, '.claude/skills'));
      },
      OVERLAPPING_LAYOUT,
    ],
    [
      '.claude/skills that cannot be entered',
      (root) => {
        writeFixtureFile(root, '.agents/skills/e2e/SKILL.md', '# stale e2e\n');
        mkdirSync(join(root, '.claude/skills'), { recursive: true });
        chmodSync(join(root, '.claude/skills'), 0o600);
      },
      /\.claude\/skills を開けません/,
    ],
  ];

  for (const [label, arrange, expectedPattern] of cases) {
    assertLayoutRejected(label, arrange, expectedPattern);
  }
});

test(
  'rejects links landing inside a copy through a path that differs only in letter case',
  { skip: !CASE_INSENSITIVE_TMPDIR && 'paths differing in letter case are different directories on this volume' },
  () => {
    assertLayoutRejected(
      '.claude/skills linking into one copy through another spelling',
      (root) => {
        mkdirSync(join(root, '.agents/skills/mutator'), { recursive: true });
        mkdirSync(join(root, '.claude'));
        symlinkSync('../.agents/Skills/mutator', join(root, '.claude/skills'));
      },
      OVERLAPPING_LAYOUT,
    );
  },
);

test('syncs and checks the same way when CDPATH is set', () => {
  for (const script of [undefined, '.github/scripts/sync-skills.sh']) {
    withFixture(({ root, run }) => {
      const options = { env: { CDPATH: '.' }, script };
      // 2 回目の同期と --check は、リンクを置くディレクトリが既にある状態で動く。
      for (const args of [[], [], ['--check']]) {
        const result = run(args, options);
        assert.equal(result.status, 0, `${JSON.stringify(args)}: ${result.stderr}`);
        assert.equal(result.stderr, '');
      }
      for (const skill of ['e2e', 'mutator', 'mutation-test-loop']) {
        assert.equal(readlinkSync(join(root, '.claude/skills', skill)), `../../.agents/skills/${skill}`);
        assert.equal(lstatSync(join(root, '.agents/skills', skill)).isDirectory(), true);
      }
    });
  }
});

test('rejects links landing inside a copy even when CDPATH leads to another directory', () => {
  assertLayoutRejected(
    '.claude/skills linking into one copy while CDPATH holds another .claude/skills',
    (root) => {
      mkdirSync(join(root, '.agents/skills/mutator'), { recursive: true });
      mkdirSync(join(root, '.claude'));
      mkdirSync(join(root, 'neighbor/.claude/skills'), { recursive: true });
      symlinkSync('../.agents/skills/mutator', join(root, '.claude/skills'));
    },
    OVERLAPPING_LAYOUT,
    (root) => ({ CDPATH: join(root, 'neighbor') }),
  );
});

test('stops before writing when a directory does not resolve to its own absolute path', () => {
  // CDPATH を外す行を消すと、cd が移動先も出力して場所が 2 行になるか、別の .claude/skills へ移動する。
  for (const cdpathFor of [() => '.', (root) => join(root, 'neighbor')]) {
    withFixture(({ root, run, rewriteScript }) => {
      assert.equal(run().status, 0);
      writeFixtureFile(root, '.agents/skills/e2e/SKILL.md', '# stale e2e\n');
      mkdirSync(join(root, 'neighbor/.claude/skills'), { recursive: true });
      rewriteScript('unset CDPATH\n', '');

      for (const args of [[], ['--check']]) {
        const result = run(args, { env: { CDPATH: cdpathFor(root) } });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /\.claude\/skills の場所を確かめられません/);
        assert.equal(readFileSync(join(root, '.agents/skills/e2e/SKILL.md'), 'utf8'), '# stale e2e\n');
      }
    });
  }
});

test('detects a copied directory replaced by a symlink to the bundled one, then restores it on sync', () => {
  withFixture(({ root, run }) => {
    assert.equal(run().status, 0);
    const copiedDir = join(root, '.agents/skills/e2e/references');
    rmSync(copiedDir, { recursive: true });
    symlinkSync(join(root, 'node_modules/e2e/skills/e2e/references'), copiedDir);

    const check = run(['--check']);
    assert.equal(check.status, 1);
    assert.match(check.stderr, /一致しません/);

    const resync = run();
    assert.equal(resync.status, 0, resync.stderr);
    assert.equal(lstatSync(copiedDir).isDirectory(), true);
    assert.equal(readFileSync(join(copiedDir, 'guide.md'), 'utf8'), '# guide\n');
    assert.equal(run(['--check']).status, 0);
  });
});

test('restores a copied file whose content differs while its size and modification time match', () => {
  withFixture(({ root, run }) => {
    const bundledFile = join(root, 'node_modules/e2e/skills/e2e/SKILL.md');
    const copiedFile = join(root, '.agents/skills/e2e/SKILL.md');
    const modifiedAt = new Date('2026-01-01T00:00:00Z');
    utimesSync(bundledFile, modifiedAt, modifiedAt);
    assert.equal(run().status, 0);

    writeFileSync(copiedFile, '# E2E SKILL\n', 'utf8');
    utimesSync(copiedFile, modifiedAt, modifiedAt);
    assert.equal(statSync(copiedFile).size, statSync(bundledFile).size);
    assert.equal(statSync(copiedFile).mtimeMs, statSync(bundledFile).mtimeMs);

    const check = run(['--check']);
    assert.equal(check.status, 1);
    assert.match(check.stderr, /一致しません/);

    const resync = run();
    assert.equal(resync.status, 0, resync.stderr);
    assert.equal(readFileSync(copiedFile, 'utf8'), '# e2e skill\n');
    assert.equal(run(['--check']).status, 0);
  });
});

test('validates .agents/skills/e2e directory and .claude/skills/e2e symlink integrity', () => {
  withFixture(({ root, run }) => {
    const missingCheck = run(['--check']);
    assert.equal(missingCheck.status, 1);
    assert.match(missingCheck.stderr, /\.agents\/skills\/e2e がありません/);
    assert.equal(existsSync(join(root, '.agents/skills/e2e')), false);
    assert.equal(existsSync(join(root, '.claude')), false);
  });

  withFixture(({ root, run }) => {
    mkdirSync(join(root, '.agents/skills'), { recursive: true });
    symlinkSync(join(root, 'node_modules/e2e/skills/e2e'), join(root, '.agents/skills/e2e'));

    const check = run(['--check']);
    assert.equal(check.status, 1);
    assert.match(check.stderr, /\.agents\/skills\/e2e がありません/);

    const sync = run();
    assert.equal(sync.status, 1);
    assert.match(sync.stderr, /\.agents\/skills\/e2e がディレクトリではありません/);
  });

  withFixture(({ root, run }) => {
    writeFixtureFile(root, '.agents/skills/e2e', 'regular file instead of directory\n');

    const check = run(['--check']);
    assert.equal(check.status, 1);
    assert.match(check.stderr, /\.agents\/skills\/e2e がありません/);

    const sync = run();
    assert.equal(sync.status, 1);
    assert.match(sync.stderr, /\.agents\/skills\/e2e がディレクトリではありません/);
  });

  withFixture(({ root, run }) => {
    assert.equal(run().status, 0);
    rmSync(join(root, '.claude/skills/e2e'));

    const checkMissingLink = run(['--check']);
    assert.equal(checkMissingLink.status, 1);
    assert.match(checkMissingLink.stderr, /シンボリックリンクではありません/);
    assert.equal(existsSync(join(root, '.claude/skills/e2e')), false);

    symlinkSync('../wrong-target', join(root, '.claude/skills/e2e'));
    for (const args of [['--check'], []]) {
      const result = run(args);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /シンボリックリンクではありません/);
      assert.equal(readlinkSync(join(root, '.claude/skills/e2e')), '../wrong-target');
    }

    rmSync(join(root, '.claude/skills/e2e'));
    mkdirSync(join(root, '.claude/skills/e2e'), { recursive: true });
    for (const args of [['--check'], []]) {
      const result = run(args);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /シンボリックリンクではありません/);
      assert.equal(existsSync(join(root, '.claude/skills/e2e/e2e')), false);
    }
  });
});
