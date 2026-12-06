#!/usr/bin/env node
/**
 * 维护者一键升级插件版本号工具 (scripts/bump-version.mjs)
 *
 * 后续更新统一使用数字版本号，例如：
 *   npm run bump -- 2.0       （自动规范化为 SemVer 2.0.0，界面显示 v2.0）
 *   npm run bump -- 2.0.1     （界面显示 v2.0.1）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatDisplayVersion } from '../src/self-updater.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const raw = String(process.argv[2] || '').trim().replace(/^v/i, '');
if (!raw || !/^\d+\.\d+(?:\.\d+)?$/.test(raw)) {
  console.error('用法: npm run bump -- <数字版本号>  （例如: npm run bump -- 2.0 或 npm run bump -- 2.0.1）');
  process.exit(1);
}

const parts = raw.split('.');
const semver = parts.length === 2 ? `${parts[0]}.${parts[1]}.0` : raw;
const display = formatDisplayVersion(semver);

for (const fn of ['package.json', 'plugin.json']) {
  const p = path.join(root, fn);
  const obj = JSON.parse(fs.readFileSync(p, 'utf8'));
  obj.version = semver;
  fs.writeFileSync(p, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

const lockPath = path.join(root, 'package-lock.json');
if (fs.existsSync(lockPath)) {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  lock.version = semver;
  if (lock.packages && lock.packages['']) lock.packages[''].version = semver;
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
}

const mcpAppPath = path.join(root, 'src', 'mcp-console-app.js');
if (fs.existsSync(mcpAppPath)) {
  let code = fs.readFileSync(mcpAppPath, 'utf8');
  code = code.replace(/(name:\s*'agy-hakimipara-console',\s*version:\s*')[^']+(')/, `$1${semver}$2`);
  code = code.replace(/(new AppClass\(\{\s*name:\s*'AGY哈基米控制台',\s*version:\s*')[^']+(')/, `$1${semver}$2`);
  fs.writeFileSync(mcpAppPath, code, 'utf8');
}

for (const [rel, name] of [
  ['src/mcp-host-server.js', 'onebot-host'],
  ['src/mcp-onebot-safe.js', 'onebot-safe'],
]) {
  const fp = path.join(root, rel);
  if (fs.existsSync(fp)) {
    let code = fs.readFileSync(fp, 'utf8');
    code = code.replace(new RegExp(`(new McpServer\\(\\{\\s*name:\\s*'${name}',\\s*version:\\s*')[^']+(')`), `$1${semver}$2`);
    fs.writeFileSync(fp, code, 'utf8');
  }
}

const webSearchPath = path.join(root, 'src', 'web-search.js');
if (fs.existsSync(webSearchPath)) {
  let code = fs.readFileSync(webSearchPath, 'utf8');
  code = code.replace(/(agy-hakimi-web-search\/)[0-9.]+/g, `$1${semver}`);
  fs.writeFileSync(webSearchPath, code, 'utf8');
}

const consoleHtmlPath = path.join(root, 'public', 'console.html');
if (fs.existsSync(consoleHtmlPath)) {
  let html = fs.readFileSync(consoleHtmlPath, 'utf8');
  html = html.replace(/(id="brandVerBadge">)v[0-9.]+(<\/span>)/g, `$1v${display}$2`);
  html = html.replace(/(id="updateBtnLabel">)⬆ v[0-9.]+(<\/span>)/g, `$1⬆ v${display}$2`);
  html = html.replace(/(id="footerVerBadge">)v[0-9.]+(<\/b>)/g, `$1v${display}$2`);
  fs.writeFileSync(consoleHtmlPath, html, 'utf8');
}

const readmePath = path.join(root, 'README.md');
if (fs.existsSync(readmePath)) {
  let md = fs.readFileSync(readmePath, 'utf8');
  md = md.replace(/version-v[0-9.]+-blue/g, `version-v${display}-blue`);
  md = md.replace(/当前版本：v[0-9.]+/g, `当前版本：v${display}`);
  fs.writeFileSync(readmePath, md, 'utf8');
}

console.log(`[bump] ✅ 已将全项目版本号同步升级为: v${display} (SemVer: ${semver})`);
