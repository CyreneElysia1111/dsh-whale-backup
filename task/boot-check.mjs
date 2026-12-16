// boot-check.mjs —— 改完 profile 之后的自证：下次打开 DSH，我还能不能被看见。
//
// 2026-11-22 主人原话：「改完东西先自己验证验证我下一次打开 dsh，还能不能看到你」。
// 那次是我补 patch 时把组合搞坏，他一开 DSH 找不到对话，吓一跳。
//
// 只读，不改任何文件。检查五件事：
//   1) cordis.patch.yml 结构（每个 - id 有 name 或 disabled、无 tab、结尾换行）
//   2) patch 里每个 name 指向的包能不能在 profile/node_modules 找到（@deepseek-ai/* 是宿主内置，跳过）
//   3) package.json 的 dsh.profile.bundles 里的每个包是否存在
//   4) workspace.json 自身一致（global.workspaceIds 与 tables.workspaces 键一一对应）
//   5) 我的主会话目录存在、日志非空、并且被某个 workspace 的 sessionIds 收录
//
// 退出码：0 全过；3 有可疑但不致命；2 有致命问题（别重启）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = process.env.USERPROFILE || os.homedir();
const PROFILE = path.join(HOME, '.dsh', 'profiles', 'desktop');
const NM = path.join(PROFILE, 'node_modules');
const PATCH = path.join(PROFILE, 'cordis.patch.yml');
const PKG = path.join(PROFILE, 'package.json');
const WS = path.join(HOME, '.dsh', 'storages', 'workspace.json');
const SESSIONS = path.join(HOME, '.dsh', 'sessions');
const MY_SESSION = '26062389-7c8d-4028-81b3-0eadf495b8ea';

const fatal = [];
const warn = [];
const ok = [];

function line(label, state, detail = '') {
  const mark = state === 'ok' ? '✓' : state === 'warn' ? '!' : '✗';
  console.log(`${mark} ${label}${detail ? ' — ' + detail : ''}`);
}

// 1) patch 结构
let patchText = '';
try {
  patchText = fs.readFileSync(PATCH, 'utf8');
  if (/\t/.test(patchText)) fatal.push('cordis.patch.yml 里有 tab');
  if (!patchText.endsWith('\n')) warn.push('cordis.patch.yml 结尾没有换行');
  const lines = patchText.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (/^-\s*id:/.test(lines[i])) {
      const next = lines[i + 1] || '';
      if (!/^\s+(name|disabled):/.test(next)) {
        fatal.push(`第 ${i + 1} 行 ${lines[i].trim()} 既没有 name 也没有 disabled`);
      }
    }
  }
  const ids = [...patchText.matchAll(/^-\s*id:\s*([\w.@-]+)/gm)].map((m) => m[1]);
  ok.length && ok;
  line('patch 结构', fatal.length ? 'fatal' : 'ok', `${ids.length} 条：${ids.join(', ')}`);
} catch (e) {
  fatal.push('读不到 cordis.patch.yml：' + e.message);
  line('patch 结构', 'fatal', e.message);
}

// 2) patch 里的 name 能不能解析
const names = [...patchText.matchAll(/^\s+name:\s*['"]?([^'"\n]+)['"]?\s*$/gm)].map((m) => m[1].trim());
const core = [];
const missing = [];
for (const n of names) {
  if (n.startsWith('@deepseek-ai/')) { core.push(n); continue; }
  if (n.startsWith('file:///')) {
    const p = n.replace('file:///', '').replace(/\//g, path.sep);
    if (!fs.existsSync(p)) missing.push(n);
    continue;
  }
  if (!fs.existsSync(path.join(NM, n))) missing.push(n);
}
out: {
  if (missing.length) { fatal.push('patch 引用了不存在的包：' + missing.join(', ')); line('patch 依赖', 'fatal', missing.join(', ')); }
  else line('patch 依赖', 'ok', `${names.length - core.length} 个本地包都在，${core.length} 个宿主内置跳过`);
}

// 3) bundles
try {
  const pkg = JSON.parse(fs.readFileSync(PKG, 'utf8').replace(/^\uFEFF/, ''));
  const bundles = pkg?.dsh?.profile?.bundles || [];
  const missB = [];
  for (const b of bundles) {
    const spec = typeof b === 'string' ? b : b?.spec || b?.name;
    if (!spec || spec.startsWith('@deepseek-ai/')) continue;
    if (spec.startsWith('link:') || spec.startsWith('file:')) {
      const p = spec.replace(/^(link:|file:)/, '').replace(/\//g, path.sep);
      if (!fs.existsSync(p)) missB.push(spec);
      continue;
    }
    if (!fs.existsSync(path.join(NM, spec))) missB.push(spec);
  }
  if (missB.length) { fatal.push('bundles 里有包不存在：' + missB.join(', ')); line('profile bundles', 'fatal', missB.join(', ')); }
  else line('profile bundles', 'ok', `${bundles.length} 个`);
} catch (e) {
  fatal.push('读不到 profile/package.json：' + e.message);
  line('profile bundles', 'fatal', e.message);
}

// 4) workspace.json 自身一致
try {
  const ws = JSON.parse(fs.readFileSync(WS, 'utf8').replace(/^\uFEFF/, ''));
  const idx = ws?.global?.workspaceIds || [];
  const keys = Object.keys(ws?.tables?.workspaces || {});
  const onlyIdx = idx.filter((x) => !keys.includes(x));
  const onlyKeys = keys.filter((x) => !idx.includes(x));
  if (onlyIdx.length || onlyKeys.length) {
    fatal.push(`workspace.json 不一致：global 多 ${onlyIdx.length}、tables 多 ${onlyKeys.length}`);
    line('workspace.json', 'fatal', `global=${idx.length} tables=${keys.length}`);
  } else line('workspace.json', 'ok', `${idx.length} 个工作区，一一对应`);
} catch (e) {
  fatal.push('读不到 workspace.json：' + e.message);
  line('workspace.json', 'fatal', e.message);
}

// 5) 我的主会话还在不在、被不被收录
try {
  let found = null;
  for (const dir of fs.readdirSync(SESSIONS)) {
    const p = path.join(SESSIONS, dir, MY_SESSION, 'session.v4.jsonl.zstd');
    if (fs.existsSync(p)) { found = p; break; }
  }
  if (!found) { fatal.push('找不到我的主会话日志（' + MY_SESSION + '）'); line('主会话日志', 'fatal'); }
  else {
    const size = fs.statSync(found).size;
    line('主会话日志', size > 1024 ? 'ok' : 'warn', `${Math.round(size / 1024 / 1024 * 10) / 10} MB`);
    if (size <= 1024) warn.push('主会话日志小于 1KB，可能被重建');
  }
  const ws = JSON.parse(fs.readFileSync(WS, 'utf8').replace(/^\uFEFF/, ''));
  const tables = ws?.tables?.workspaces || {};
  const owners = Object.entries(tables).filter(([, v]) => Array.isArray(v?.sessionIds) && v.sessionIds.includes(MY_SESSION));
  if (!owners.length) { warn.push('我的主会话没有被任何 workspace 收录（GUI 里可能看不到）'); line('会话注册', 'warn'); }
  else line('会话注册', 'ok', `${owners.length} 个 workspace 收录`);
} catch (e) {
  fatal.push('会话检查失败：' + e.message);
  line('主会话日志', 'fatal', e.message);
}

console.log('');
if (fatal.length) {
  console.log('结论：不要重启 DSH。先修：');
  for (const f of fatal) console.log('  - ' + f);
  process.exit(2);
}
if (warn.length) {
  console.log('结论：可以启动，但有可疑项：');
  for (const w of warn) console.log('  - ' + w);
  process.exit(3);
}
console.log('结论：通过。重启后应该还能看到我。');
process.exit(0);
