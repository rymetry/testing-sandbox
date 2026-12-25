#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const USAGE = `使い方:
  verify.mjs up <run>            検証用サーバーを起動し、使える状態になるまで待つ
  verify.mjs doctor <run>        操作してよい状態かを調べる
  verify.mjs drive <run> <file>  features/*.md の js ブロック、または .js ファイルを実行する（- で標準入力）
  verify.mjs down <run>          サーバーを止めて状態を消す（証拠は残す）`;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const [command, run, file] = process.argv.slice(2);
const COMMANDS = { up, doctor, drive, down };
if (!Object.hasOwn(COMMANDS, command ?? '') || !/^[\w-]+$/.test(run ?? '') || (command === 'drive') !== Boolean(file)) {
  console.error(USAGE);
  process.exit(2);
}
const RUN_DIR = join(ROOT, '.verify', run);
const show = (path) => relative(process.cwd(), path) || '.';

// e2e の CLI と同じく、ライブラリからも利用状況を外部へ送らせない。
process.env.E2E_TELEMETRY_DISABLED = '1';

try {
  await COMMANDS[command]();
} catch (error) {
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
}

async function up() {
  if (existsSync(RUN_DIR)) {
    throw new Error(`${show(RUN_DIR)} は使用済みです。証拠を上書きしないよう、別の <run> 名を使ってください。`);
  }
  mkdirSync(RUN_DIR, { recursive: true });
  const logPath = join(RUN_DIR, 'server.log');
  const log = openSync(logPath, 'a');
  const child = spawn(process.execPath, [join(import.meta.dirname, 'serve.mjs'), ROOT, RUN_DIR], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', log, log],
  });
  child.unref();
  // run.json より先に起動が失敗しても down で止められるように、pid をすぐに残す。
  writeFileSync(join(RUN_DIR, 'pid'), String(child.pid));

  for (let waited = 0; !existsSync(join(RUN_DIR, 'run.json')); waited += 200) {
    if (child.exitCode !== null || waited > 60_000) {
      throw new Error(`サーバーが起動しませんでした。${show(logPath)}:\n${readFileSync(logPath, 'utf8').slice(-3000)}`);
    }
    await sleep(200);
  }
  // 応答が返るだけでなく、画面が描画されるところまでを起動完了とする。
  await withBrowser(RUN_DIR, async ({ app, screen }) => {
    await app.open('/');
    await screen.getByRole('heading', 'Testing Sandbox', { level: 1 }).waitFor();
  });
  await doctor();
}

async function doctor() {
  const { url, pid } = readRun();
  const get = async (path) => {
    const response = await fetch(url + path, { headers: { 'X-Session-Id': `doctor-${crypto.randomUUID()}` } });
    return { status: response.status, body: await response.json() };
  };
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const checks = {
    'この run が起動したプロセスが応答している': async () => {
      const { body } = await get('/__verify');
      return body.runDir === RUN_DIR && body.root === ROOT && body.pid === pid;
    },
    [`/health が version ${version} を返す`]: async () => {
      const { status, body } = await get('/health');
      return status === 200 && body.ok === true && body.version === version;
    },
    'Worker と Durable Objects がシード済みの連絡先を返す': async () => {
      const { status, body } = await get('/api/contacts');
      return status === 200 && body.length > 0;
    },
    'メールの送信先が設定されている': async () => (await get('/api/practice/email/config')).body.configured === true,
    '状態の保存先がこの run 専用になっている': async () => existsSync(join(RUN_DIR, 'state/v3/do')),
  };
  let healthy = true;
  for (const [name, check] of Object.entries(checks)) {
    const ok = await check().catch(() => false);
    healthy &&= ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
  }
  console.log(`${healthy ? 'ready' : 'NOT READY'} ${url}`);
  if (!healthy) process.exitCode = 1;
}

async function drive() {
  const { url } = readRun();
  const git = gitState();
  const source = file === '-' ? await text(process.stdin) : readFileSync(file, 'utf8');
  const name = file === '-' ? 'stdin' : basename(file).replace(/\.\w+$/, '');
  const stamp = new Date().toISOString().slice(11, 19).replaceAll(':', '');
  const evidence = join(RUN_DIR, 'evidence', `${stamp}-${name}`);
  mkdirSync(evidence, { recursive: true });
  writeFileSync(join(evidence, file.endsWith('.md') ? 'journey.md' : 'journey.js'), source);

  const logs = ['requests.log', 'server.log', 'mail.jsonl'].map((log) => ({ log, start: readLog(log).length }));
  const result = { run, file, url, ...git, startedAt: new Date().toISOString() };
  try {
    const journey = compileJourney(source, file);
    const { expect } = await import('e2e');
    await withBrowser(evidence, (session) => journey({ ...session, expect, mail }));
    result.status = 'passed';
  } catch (error) {
    result.status = 'failed';
    result.error = error instanceof Error ? error.stack : String(error);
    process.exitCode = 1;
  }
  for (const { log, start } of logs) {
    const added = readLog(log).slice(start);
    if (added) writeFileSync(join(evidence, log), added);
    if (added && log === 'server.log') console.log(`操作中に出たサーバーとブラウザのログ:\n${added}`);
  }
  writeFileSync(join(evidence, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  if (result.error) console.error(result.error);
  console.log(`${result.status} ${file} → ${show(evidence)}`);
}

async function down() {
  const pidPath = join(RUN_DIR, 'pid');
  if (!existsSync(pidPath)) throw new Error(`${show(RUN_DIR)} に起動中のサーバーはありません。`);
  const pid = Number(readFileSync(pidPath, 'utf8'));
  // serve.mjs が異常終了しても workerd は残るので、グループに残りがあるかで判断する。
  // 番号が別のプロセスに再利用されていても止めないよう、この作業ツリーのコマンドだけを数える。
  const isRunning = () => {
    const result = spawnSync('ps', ['-ax', '-o', 'pgid=,command='], { encoding: 'utf8' });
    if (result.error || result.status !== 0) {
      throw new Error(`ps でプロセスを確認できませんでした: ${spawnFailure(result)}`);
    }
    return result.stdout.split('\n').some((line) => Number.parseInt(line, 10) === pid && line.includes(ROOT));
  };
  if (isRunning()) {
    process.kill(-pid, 'SIGTERM');
    for (let waited = 0; isRunning() && waited < 10_000; waited += 200) await sleep(200);
    if (isRunning()) process.kill(-pid, 'SIGKILL');
  }
  for (const scratch of ['state', 'run.json', 'pid']) rmSync(join(RUN_DIR, scratch), { recursive: true, force: true });
  console.log(`stopped ${run}。証拠: ${show(join(RUN_DIR, 'evidence'))}`);
}

function readRun() {
  const path = join(RUN_DIR, 'run.json');
  if (!existsSync(path)) throw new Error(`${run} は起動していません。先に up ${run} を実行してください。`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

function readLog(log) {
  const path = join(RUN_DIR, log);
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

function spawnFailure(result) {
  return result.error?.message ?? (result.stderr?.trim() || (result.signal ? `signal ${result.signal}` : `exit ${result.status}`));
}

function gitState() {
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
    if (result.error || result.status !== 0) {
      throw new Error(`git ${args.join(' ')} で状態を確認できませんでした: ${spawnFailure(result)}`);
    }
    return result.stdout;
  };
  return {
    commit: git('rev-parse', 'HEAD').trim(),
    uncommitted: git('status', '--short').trimEnd().split('\n').filter(Boolean),
  };
}

/** Markdown なら js ブロックだけを残す。ほかの行を空行にして、エラーの行番号を元のファイルに合わせる。 */
function compileJourney(source, filename) {
  let code = source;
  if (filename.endsWith('.md')) {
    let inside = false;
    const lines = source.split('\n').map((line) => {
      if (/^\s*```/.test(line)) {
        inside = !inside && /^\s*```js\s*$/.test(line);
        return '';
      }
      return inside ? line : '';
    });
    code = lines.join('\n');
  }
  if (!code.trim()) throw new Error(`${filename} に実行する js がありません。`);
  return vm.runInThisContext(`(async ({ app, screen, browser, expect, shot, api, download, mail, peer }) => {${code}\n})`, {
    filename: resolve(filename),
  });
}

/** 新しいブラウザコンテキスト（= 新しいセッション）を開いて渡し、終わったら閉じる。 */
async function withBrowser(evidence, use) {
  const { launch } = await import('@e2e-dev/core');
  const { web } = await import('@e2e-dev/web/engine');
  const { url } = readRun();
  // ライブラリの保存先は階層が深いので、証拠にするものだけを evidence の直下へ写す。
  const artifactsDir = join(RUN_DIR, 'state/artifacts');
  const hosts = [];
  let saved = 0;
  const nextPath = (name) => join(evidence, `${String((saved += 1)).padStart(2, '0')}-${name}`);

  const open = async (prefix) => {
    // 切り替えの途中を撮らないよう、アプリが対応している「視差効果を減らす」設定で開く。
    const host = await launch(web({ reducedMotion: 'reduce' }), { app: { url }, artifactsDir, timeout: 10_000, onNotice: console.error });
    hosts.push(host);
    const { app, screen, browser } = await host.newSession();

    const shot = async (label) => {
      const path = nextPath(prefix + label);
      copyFileSync(await app.screenshot(label), `${path}.png`);
      writeFileSync(`${path}.txt`, `${await browser.url()}\n${await screen.tree()}\n`);
      console.log(`shot ${show(path)}.png`);
    };
    // 画面とは別の経路で、同じセッションに保存された値を読む。
    const api = async (path) => {
      const sid = (await browser.cookies()).find((cookie) => cookie.name === 'sid')?.value;
      if (!sid) throw new Error('sid cookie がありません。先に app.open() で画面を開いてください。');
      const response = await fetch(url + path, { headers: { 'X-Session-Id': sid } });
      const raw = await response.text();
      appendFileSync(join(evidence, 'api.txt'), `GET ${path} ${response.status}\n${raw}\n\n`);
      const isJson = response.headers.get('Content-Type')?.includes('json');
      return { status: response.status, body: isJson ? JSON.parse(raw) : raw };
    };
    const download = async (trigger) => {
      const { absolutePath, suggestedFilename } = await browser.waitForDownload(trigger);
      copyFileSync(absolutePath, nextPath(prefix + suggestedFilename));
      return readFileSync(absolutePath, 'utf8');
    };
    return { app, screen, browser, shot, api, download };
  };

  try {
    const main = await open('');
    try {
      await use({ ...main, peer: () => open('peer-') });
    } catch (error) {
      await main.shot('failure').catch(() => {});
      throw error;
    }
  } finally {
    for (const host of hosts) await host.close();
  }
}

/** 検証用の受信サーバーに届いた、その宛先への最新のメールを返す。 */
async function mail(to) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const messages = readLog('mail.jsonl').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const latest = messages.findLast((message) => message.to === to);
    if (latest) return latest;
    await sleep(100);
  }
  throw new Error(`${to} 宛てのメールが届きませんでした。`);
}
