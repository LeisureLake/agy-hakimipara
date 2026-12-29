// 薄荷的异环练度（LLM 型技能 / skills/）
//
// ── 这个技能做什么 ─────────────────────────────────────────────────────────────
// 让薄荷能查**自己**《异环》的练度：玩家等级、世界等级、体力、都市活力、成就、
// 探索、房产、载具，以及每个角色的等级 / 混频 / 觉醒 / 弧盘（武器）/ 空幕（套装）。
// 数据来自塔吉多（Hotta 官方社区，tajiduo.com）—— 也就是玩家在 App 里能看到的
// 「游戏战绩 / 角色面板」那一套。
//
// ── 为什么必须绑账号，不能"有 UID 就查" ───────────────────────────────────────
// 2026-10-02 实测（本机直连 bbs-api.tajiduo.com）：
//   · GET /apihub/wapi/getAllCommunity（无鉴权接口）→ 200，说明请求头与签名是对的
//   · GET /apihub/awapi/yh/roleHome?roleId=…（不带 authorization）→ 402，空 body
//   · 同上，带空 token / 假 token / Cookie: fwt=… → 一律 402
//   · GET /apihub/awapi/yh/characters?roleId=… → 402
//   官方自己的战绩 H5（webstatic.tajiduo.com/bbs/yh-game-record）里，axios 拦截器
//   把 402 直接翻译成「需要重新登录」、401 走 refreshToken 续期。
//   ⇒ 结论：面板类接口**必须带登录态**，"公开"指的是账号自己的数据在社区里可见，
//     不是匿名按 UID 就能拉。所以这里先绑一次薄荷自己的塔吉多账号。
//
// ── 登录链路（对齐开源实现 NTEUID，AGPL-3.0，仅取接口事实）───────────────────
//   1) 老虎账号（完美世界通行证）短信登录：
//        POST https://user.laohu.com/m/newApi/sendPhoneCaptchaWithOutLogin
//        POST https://user.laohu.com/m/newApi/checkPhoneCaptchaWithOutLogin
//        POST https://user.laohu.com/openApi/sms/new/login   ← cellphone/captcha 走 AES-ECB
//        公共字段带 sign = md5(按 key 排序后拼接的所有值 + appKey)
//   2) 用老虎 token 换塔吉多登录态：
//        POST https://bbs-api.tajiduo.com/usercenter/api/login
//             { token, userIdentity, appId: 10551 } → accessToken / refreshToken / uid
//   3) 之后所有面板接口带 authorization + ds 签名头：
//        ds = "<秒级时间戳>,<8位随机串>,<md5(时间戳+随机串+appversion+盐)>"
//
// ── 数据面（字段名以塔吉多上游为准，大小写/别名都做容错）───────────────────────
//   roleHome  : rolename / lev / worldlevel / tycoonLevel / roleloginDays / charidCnt
//               stamina(Value|Max) / citystamina / dayvalue / weekcopiesremainCnt
//               achieveProgress / areaProgress[] / realestate / vehicle / characters[]
//   characters: 每个角色 { id,name,alev,slev,likeabilitylev,awakenLev,awakenEffect,
//               elementType,groupType,quality,properties[],skills[],citySkills[],
//               fork(弧盘),suit(空幕: core[]/pie[]/suitActivateNum) }
//
// ── 边界与自觉 ────────────────────────────────────────────────────────────────
//   · 这是「查自己」的技能。role_id 参数允许传别的号试一下，但塔吉多按登录账号返回，
//     查不到就直说查不到 —— 不编数据。
//   · token 只落本机 data/yihuan/，绝不进提示词、进日志正文或发到群里；手机号打码。
//   · 面板数据有缓存（总览 10 分钟 / 角色 60 分钟），不做无意义的高频请求。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSecretBox } from './adapter-crypto.mjs';
import { overviewCard, charactersCard, gachaCard, signCard, gachaSummaryCard, guideIndexCard, guideCard, proficiencyCard, helpCard } from './cards.js';
import * as yh from './lib/yh.js';
import { imageDataUrl, imgInit } from './lib/img.js';
import { charTags } from './lib/labels.js';
import {
  buildWeightMap, calcTotalScore, explainEquip, getScoreTargets, HIGHLIGHT_THRESHOLD
} from './lib/score.js';
import * as luck from './lib/luck.js';

const BUILD_TAG = 'v1.8.2-hakimipara';

// ── 塔吉多 ────────────────────────────────────────────────────────────────────
const TAJIDUO_BASE = 'https://bbs-api.tajiduo.com';
const TAJIDUO_UA = 'okhttp/4.12.0';
const TAJIDUO_APP_VERSION = '1.2.4';
const TAJIDUO_DS_SALT = 'pUds3dfMkl';
const TAJIDUO_CLIENT_UID = '0';
const TAJIDUO_USER_CENTER_APP_ID = '10551';
const GAME_ID_YIHUAN = '1289';
const TAJIDUO_COMMUNITY_YIHUAN = '2';

// ── 老虎账号（短信登录用）─────────────────────────────────────────────────────
const LAOHU_BASE = 'https://user.laohu.com';
const LAOHU_APP_ID = 10550;
const LAOHU_APP_KEY = '89155cc4e8634ec5b1b6364013b23e3e';
const LAOHU_SDK_VERSION = '4.273.0';
const LAOHU_PACKAGE = 'com.pwrd.htassistant';
const LAOHU_VERSION_CODE = 12;
const LAOHU_CHANNEL_ID = '1';
const LAOHU_SMS_TYPE = '16';

// 插件持久化数据目录（落在 AGY 哈基米沙箱持久化用户目录下，扩展升级/热重载不会丢失）
const DATA_DIR = path.join(os.homedir(), 'yihuan-panel');
const DIR = DATA_DIR;
function skillDirOf(urlText) {
  const url = new URL(urlText);
  url.search = '';
  url.hash = '';
  const dir = path.dirname(fileURLToPath(url));
  const clean = dir.replace(/[\\/]\.hakimi-cache[\\/][^\\/]+$/, '');
  return fs.existsSync(path.join(clean, 'commands.json')) ? clean : dir;
}
const SKILL_DIR = skillDirOf(import.meta.url);
const COMMANDS_FILE = path.join(SKILL_DIR, 'commands.json');
// v1.6.0 多用户：主人的登录态还是 state.json（老路径不动），其他人各占 users/<QQ>.json
// 使用 AsyncLocalStorage 保证群聊多人并发查询时身份与状态 100% 隔离、互不串号
const USERS_DIR = path.join(DIR, 'users');
const actorStore = new AsyncLocalStorage();
function getActiveActor() {
  return actorStore.getStore()?.activeActor ?? null;
}
function getLastActor() {
  return actorStore.getStore()?.lastActor ?? null;
}

function safeActorId(id) {
  return String(id ?? '').replace(/[^0-9A-Za-z_-]/g, '_').slice(0, 32) || 'unknown';
}

/** 已绑定的其他用户（users/*.json，排除 *.cache.json）。 */
function listUserActors() {
  try {
    return fs.readdirSync(USERS_DIR)
      .filter((n) => n.endsWith('.json') && !n.endsWith('.cache.json'))
      .map((n) => ({ id: n.replace(/\.json$/, ''), isOwner: false }));
  } catch {
    return [];
  }
}

/** 新用户还能不能再绑（限 maxUsers，防止被人刷成公共号池）。 */
function canAddUser() {
  const s = settings();
  const n = listUserActors().length;
  return n < s.maxUsers;
}

function currentStateFile() {
  const act = getActiveActor();
  if (!act || act.isOwner) return STATE_FILE;
  return path.join(USERS_DIR, `${safeActorId(act.id)}.json`);
}
function currentCacheFile() {
  const act = getActiveActor();
  if (!act || act.isOwner) return CACHE_FILE;
  return path.join(USERS_DIR, `${safeActorId(act.id)}.cache.json`);
}
const STATE_FILE = path.join(DIR, 'state.json');
const CACHE_FILE = path.join(DIR, 'cache.json');
const CARD_DIR = path.join(DIR, 'cards');

const DEFAULTS = {
  roleId: '',
  overviewTtlMinutes: 10,
  characterTtlMinutes: 60,
  areaCodeId: '1',
  maxCharacters: 40,
  logEnabled: true,
  logDir: path.join(DIR, 'logs'),
  maskIds: true,
  pendingTtlMinutes: 10,
  tightenAcl: true,
  autoBindMainRole: true,
  autoSignEnabled: true,
  autoSignTime: '00:01',
  ownerId: '',
  multiUser: false,
  maxUsers: 10,
  // v1.8.0：设置面板里的「自定义口令」，一行一条「口令=功能」，保存后自动并进命令表与路由
  customCommands: ''
};

let cfg = () => ({});
let log = () => {};
let warn = () => {};
let fetchImpl = (...a) => globalThis.fetch(...a);

// ─────────────────────────────── 小工具 ───────────────────────────────

function str(v) {
  return v === undefined || v === null ? '' : String(v).trim();
}

function clampNum(v, dflt, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, n));
}

function settings() {
  const raw = (() => { try { return cfg() || {}; } catch { return {}; } })();
  const s = { ...DEFAULTS, ...raw };
  s.overviewTtlMinutes = clampNum(s.overviewTtlMinutes, DEFAULTS.overviewTtlMinutes, 0, 120);
  s.characterTtlMinutes = clampNum(s.characterTtlMinutes, DEFAULTS.characterTtlMinutes, 0, 720);
  s.maxCharacters = Math.round(clampNum(s.maxCharacters, DEFAULTS.maxCharacters, 1, 200));
  s.roleId = str(s.roleId);
  s.areaCodeId = str(s.areaCodeId) || '1';
  s.logDir = str(s.logDir) || DEFAULTS.logDir;
  s.logEnabled = s.logEnabled !== false;
  s.maskIds = s.maskIds !== false;
  s.pendingTtlMinutes = clampNum(s.pendingTtlMinutes, DEFAULTS.pendingTtlMinutes, 1, 60);
  s.tightenAcl = s.tightenAcl !== false;
  s.autoBindMainRole = s.autoBindMainRole !== false;
  s.autoSignEnabled = s.autoSignEnabled !== false;
  s.autoSignTime = /^([01]?\d|2[0-3]):[0-5]\d$/.test(str(s.autoSignTime)) ? str(s.autoSignTime) : '00:01';
  s.ownerId = str(s.ownerId);
  s.multiUser = s.multiUser === true;
  s.maxUsers = Math.round(clampNum(s.maxUsers, 10, 1, 100));
  s.customCommands = str(s.customCommands);
  return s;
}

function md5(text) {
  return crypto.createHash('md5').update(text, 'utf8').digest('hex');
}

/** 老虎登录的 AES：key = appKey 后 16 字节，AES-128-ECB + PKCS7，base64 输出。 */
function aesEncrypt(plain) {
  const key = Buffer.from(LAOHU_APP_KEY.slice(-16), 'utf8');
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  return Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]).toString('base64');
}

/** 塔吉多 ds 签名头（客户端版本相关量，App 升级后可能过期）。 */
function tajiduoDs() {
  const ts = String(Math.floor(Date.now() / 1000));
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let nonce = '';
  for (let i = 0; i < 8; i += 1) nonce += alphabet[crypto.randomInt(0, alphabet.length)];
  return `${ts},${nonce},${md5(`${ts}${nonce}${TAJIDUO_APP_VERSION}${TAJIDUO_DS_SALT}`)}`;
}

/**
 * 权限自愈：icacls 收紧时如果某个文件被漏掉（实测 /T 会留下**空 DACL** —— 连自己都读不了），
 * 靠"当前用户是 owner，owner 永远能改 DACL"这一点把权限加回去再重试。
 * 这条兜底是 2026-10-02 真机上把 state.json 锁死之后加的，别再删。
 */
function currentWindowsUser() {
  const envUser = str(process.env.USERNAME);
  if (envUser) return envUser;
  try {
    return str(os.userInfo().username);
  } catch {
    return '';
  }
}

function repairAcl(file) {
  if (process.platform !== 'win32') return false;
  const user = currentWindowsUser();
  if (!user) return false;
  try {
    spawnSync('icacls', [file, '/grant', `${user}:F`], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function readTextSafe(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code !== 'EACCES' && error?.code !== 'EPERM') throw error;
    warn(`读 ${path.basename(file)} 被系统拒绝（${error.code}），尝试修权限后重试`);
    if (!repairAcl(file)) throw error;
    return fs.readFileSync(file, 'utf8');
  }
}

function readJson(file, fallback) {
  try { return JSON.parse(readTextSafe(file)); } catch { return fallback; }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  try {
    fs.renameSync(tmp, file);
    return;
  } catch (error) {
    if (error?.code !== 'EACCES' && error?.code !== 'EPERM') {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      throw error;
    }
    warn(`写 ${path.basename(file)} 被系统拒绝（${error.code}），尝试修权限后重试`);
    repairAcl(file);
    try {
      fs.renameSync(tmp, file);
    } catch (again) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      throw again;
    }
  }
}

/** 容忍大小写与别名的取值：上游字段名在几个版本里来回变过。 */
function pick(obj, ...keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    const direct = obj[k];
    if (direct !== undefined && direct !== null && direct !== '') return direct;
    const hit = Object.keys(obj).find((x) => x.toLowerCase() === String(k).toLowerCase());
    if (hit) {
      const v = obj[hit];
      if (v !== undefined && v !== null && v !== '') return v;
    }
  }
  return undefined;
}

function numOf(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function pair(a, b) {
  const x = numOf(a);
  const y = numOf(b);
  if (x === null && y === null) return '';
  return `${x ?? '?'}${y === null ? '' : `/${y}`}`;
}

function maskPhone(phone) {
  const p = str(phone);
  if (p.length < 7) return p ? '***' : '';
  return `${p.slice(0, 3)}****${p.slice(-4)}`;
}

/**
 * 游戏角色 ID / 塔吉多账号 uid 属于准标识符：单人看不算秘密，配上手机号或昵称就能定位到人。
 * 所以落盘日志与工具输出默认打码（settings.maskIds=false 才显示完整值）。
 */
function maskId(value) {
  const v = str(value);
  if (!v) return '';
  if (v.length <= 7) return `${v.slice(0, 2)}****`;
  return `${v.slice(0, 4)}****${v.slice(-3)}`;
}

/** 展示用：按 maskIds 设置决定是打码还是原样。 */
function shownId(value) {
  const v = str(value);
  if (!v) return '';
  return settings().maskIds ? maskId(v) : v;
}

function nowText(d = new Date()) {
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function monthKey(d = new Date()) {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function agoText(ms) {
  const s = Math.max(0, Math.round((Date.now() - Number(ms || 0)) / 1000));
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.round(s / 3600)} 小时前`;
  return `${Math.round(s / 86400)} 天前`;
}

// ─────────────────────────────── 工作区日志 ───────────────────────────────

let logBroken = false;

function writeWorkLog(line) {
  const s = settings();
  if (!s.logEnabled || logBroken) return;
  try {
    fs.mkdirSync(s.logDir, { recursive: true });
    const file = path.join(s.logDir, `异环练度日志-${monthKey()}.log`);
    fs.appendFileSync(file, `[${nowText()}] ${line}\n`, 'utf8');
  } catch (error) {
    logBroken = true;
    warn(`写工作区日志失败（后续不再尝试）：${error?.message ?? error}`);
  }
}

// ─────────────────────────────── 状态与缓存 ───────────────────────────────

/**
 * 加密器：Windows 下使用 DPAPI（CurrentUser）保护随机 AES-256-GCM 主密钥，
 * 换机/换 Windows 用户解不开；拿不到 DPAPI 时自动降级为本机 0600 密钥文件，并明确记日志。
 * 测试里可以用 __internals.setSecretBox 注入假实现。
 */
let secretBox = null;
let secretWarned = false;

function initSecretBox() {
  if (secretBox) return;
  try {
    const box = createSecretBox({ dataDir: DIR, warn });
    if (box) {
      secretBox = box;
      if (!globalThis.__yihuan_crypto_log_at__ || Date.now() - globalThis.__yihuan_crypto_log_at__ > 10 * 60_000) {
        globalThis.__yihuan_crypto_log_at__ = Date.now();
        writeWorkLog(`crypto 登录态加密已启用：${box.kind}`);
      }
      return;
    }
    warn('本地加密存储不可用，登录态将明文落盘');
    writeWorkLog('crypto 警告：本地加密存储不可用，登录态将明文落盘');
  } catch (error) {
    warn(`初始化加密存储失败（${error?.message ?? error}），登录态将明文落盘`);
    writeWorkLog(`crypto 警告：初始化加密存储失败（${str(error?.message).slice(0, 60)}），登录态将明文落盘`);
  }
}

/**
 * 一次性迁移：老版本把 session/pending 明文写在 state.json 里，
 * 现在拿到 safeStorage 了，加载时就地重写成密文 —— 不用等可可下一次操作。
 */
function migrateStateToEncrypted() {
  if (!secretBox) return;
  let raw = null;
  try { raw = JSON.parse(readTextSafe(STATE_FILE)); } catch { return; }
  if (!raw || typeof raw !== 'object' || raw.enc || raw.box) return;   // 不存在 / 已是密文
  if (!raw.session && !raw.pending) return;                            // 没有秘密可迁
  try {
    saveState(raw);
    writeWorkLog('crypto 已把旧的明文登录态迁移为密文（safeStorage）');
  } catch (error) {
    warn(`迁移登录态为密文失败（不影响使用）：${error?.message ?? error}`);
  }
}

/** 启动自检：加密过的登录态到底解不解得开（换机/换用户/DPAPI 失配时这里会报出来）。 */
function verifyStateReadable() {
  let raw = null;
  try { raw = JSON.parse(readTextSafe(STATE_FILE)); } catch { return; }   // 还没绑过号，正常
  if (!raw || typeof raw !== 'object') return;
  if (!raw.box) {
    if (!globalThis.__yihuan_crypto_log_at__ || Date.now() - globalThis.__yihuan_crypto_log_at__ > 10 * 60_000) { globalThis.__yihuan_crypto_log_at__ = Date.now(); writeWorkLog(`crypto 自检：登录态仍是明文（${secretBox ? '下次保存会转密文' : '当前进程没有加密能力'}）`); }
    return;
  }
  if (!secretBox) {
    writeWorkLog('crypto 自检失败：文件是密文，但当前进程没有解密能力（换过用户或机器？）');
    return;
  }
  try {
    const inner = JSON.parse(secretBox.decrypt(raw.box));
    const keys = Object.keys(inner.session || inner.pending || {}).length;
    if (!globalThis.__yihuan_crypto_log_at__ || Date.now() - globalThis.__yihuan_crypto_log_at__ > 10 * 60_000) { globalThis.__yihuan_crypto_log_at__ = Date.now(); writeWorkLog(`crypto 自检通过：密文可解密（${keys} 个字段）`); }
  } catch (error) {
    writeWorkLog(`crypto 自检失败：密文解不开（${str(error?.message).slice(0, 60)}）`);
  }
}

/** 数据目录收紧到当前用户（去掉继承的其它 ACE），只在 Windows 上做一次。 */
let aclDone = false;
let aclReverted = false;

/** 往目录里写一个探针文件，确认"收紧之后自己还进得去"。 */
function probeWritable() {
  const probe = path.join(DIR, `.acl-probe-${process.pid}`);
  try {
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

function runIcacls(args) {
  return new Promise((resolve) => {
    try {
      const child = spawn('icacls', args, { stdio: 'ignore', windowsHide: true });
      child.on('error', () => resolve(-1));
      child.on('close', (code) => resolve(code));
    } catch {
      resolve(-1);
    }
  });
}

/**
 * 收紧 data\yihuan 的权限：去掉继承、只留 当前用户 + SYSTEM + Administrators。
 *
 * ⚠️ 两个踩过的坑（2026-10-02 实测）：
 *   ① 原来是 spawn 出去**不等结果**，而 icacls /T 正在给已有文件重写 ACL，
 *      同一下子的 rename 就撞上 EPERM —— 必须在 setup 里 await 完再放行（加载器会 await setup）。
 *   ② 收紧完一定要**自检可写**：万一 grant 没落到当前身份上，目录就锁死了；
 *      自检失败立刻把 Users 组加回来 —— 宁可权限宽一点，也不能把工具自己关在门外。
 */
function canRead(file) {
  try { fs.readFileSync(file); return true; } catch { return false; }
}

function listFiles(dir) {
  try {
    return fs.readdirSync(dir).filter((n) => {
      try { return fs.statSync(path.join(dir, n)).isFile(); } catch { return false; }
    });
  } catch {
    return [];
  }
}

/**
 * 收紧 data\yihuan 的权限：只留 当前用户 + SYSTEM + Administrators。
 *
 * ⚠️ 2026-10-02 真机踩坑记录（这三条一条都别省）：
 *   ① spawn 出去**不等结果**就落盘 → icacls 正在改 ACL，同一下子的 rename 撞 EPERM。
 *      加载器会 await setup()，所以这里放心 await 完再放行。
 *   ② `icacls <dir> /T` 会**漏掉已有文件**，漏掉的那些变成**空 DACL**（owner 之外谁都读不了，
 *      实测连自己都打不开 state.json）。所以：目录和文件分开处理，文件逐个直接改。
 *   ③ 改完必须对每个文件**读一次**确认没锁死；读不了就立刻把 Users 组加回去（宁可宽一点）。
 */
async function tightenDataDir() {
  if (aclDone || process.platform !== 'win32') return;
  // 热重载很频繁（别的 Skill 一存盘就会全量重扫），ACL 没必要每次都跑：
  // 同一个进程里 30 分钟内只做一次，跨实例用全局标记传递
  const key = '__yihuan_panel_acl_at__';
  const prev = Number(globalThis[key] || 0);
  aclDone = true;
  if (Date.now() - prev < 30 * 60_000) return;
  globalThis[key] = Date.now();
  if (settings().tightenAcl === false) return;
  const user = currentWindowsUser();
  if (!user) return;
  try {
    fs.mkdirSync(DIR, { recursive: true });
  } catch (error) {
    warn(`数据目录不可用，跳过权限收紧：${error?.message ?? error}`);
    return;
  }

  const grantDir = [user, '*S-1-5-18', '*S-1-5-32-544'];      // 当前用户 / SYSTEM / Administrators
  const grantFile = [user, '*S-1-5-18', '*S-1-5-32-544'];

  // ① 目录本身（不带 /T），顺手把 Everyone/Users 的继承与显式授权摘掉
  await runIcacls([
    DIR, '/inheritance:r',
    '/grant:r', ...grantDir.map((s) => `${s}:(OI)(CI)F`),
    '/remove:g', '*S-1-5-32-545'
  ]);

  // ② 已有文件逐个改 + 读确认
  const broken = [];
  for (const name of listFiles(DIR)) {
    const file = path.join(DIR, name);
    await runIcacls([
      file, '/inheritance:r',
      '/grant:r', ...grantFile.map((s) => `${s}:F`),
      '/remove:g', '*S-1-5-32-545'
    ]);
    if (!canRead(file)) {
      broken.push(name);
      await runIcacls([file, '/grant', '*S-1-5-32-545:F']);
    }
  }
  if (broken.length) {
    const still = broken.filter((n) => !canRead(path.join(DIR, n)));
    warn(`收紧权限时这些文件一度读不了，已放宽：${broken.join('、')}${still.length ? `（仍读不了：${still.join('、')}）` : '（放宽后都能读了）'}`);
  }

  // ③ 目录自检：还能不能新建文件
  if (!probeWritable()) {
    aclReverted = true;
    warn('收紧目录权限后自检失败，正在回滚为可访问');
    await runIcacls([DIR, '/grant', '*S-1-5-32-545:(OI)(CI)F', '/T', '/C', '/Q']);
    warn(`回滚${probeWritable() ? '成功' : '仍失败，请手动检查'}：${DIR}`);
    return;
  }
  log(`数据目录权限已收紧（${user} + SYSTEM + Administrators，已有 ${listFiles(DIR).length} 个文件逐个确认可读）：${DIR}`);
  writeWorkLog(`acl 收紧完成（${user} + SYSTEM + Administrators，${listFiles(DIR).length} 个文件已确认可读）`);
}

/**
 * 这次调用代表谁（v1.6.0）。
 * 优先级：核心传的 senderId ＞ 私聊 chatId ＞ 群里最近一条非机器人消息的发送者。
 * 拿不到身份就当主人（兼容旧路径，避免主人自己反而被拦）。
 */
function actorOf(ctx) {
  const direct = str(ctx?.senderId ?? ctx?.userId);
  if (direct) return { id: direct, isOwner: ctx?.isOwner === true };
  const kind = str(ctx?.kind);
  const chatId = str(ctx?.chatId ?? ctx?.id);
  if (kind === 'private' && chatId) return { id: chatId, isOwner: ctx?.isOwner === true };
  return { id: '', isOwner: ctx?.isOwner === true };
}

/** 在"某人"的身份下执行一段逻辑；结束后恢复。 */
/**
 * 工具入口统一守卫：认身份 → 判权限 → 在该身份下执行。
 * ownerOnly=true 的入口只给主人（诊断、改 roleId 这类会动主人账号的）。
 */
async function guarded(ctx, fn, { ownerOnly = false } = {}) {
  const actor = actorOf(ctx);
  return await withActor(actor, async () => {
    const deny = accessDenied(ctx, actor);
    if (deny) return { content: deny, isError: true };
    if (ownerOnly) {
      const ownerStateId = str(ownerState().ownerId);
      const isOwner = isOwnerNow(ctx, actor) || (actor.id && actor.id === ownerStateId);
      if (!isOwner) return { content: '这条只给主人用。', isError: true };
    }
    return await fn();
  });
}

/** 当前这次调用是不是主人。 */
function isOwnerNow(ctx, actor = actorOf(ctx)) {
  const stateOwner = str(ownerState().ownerId);
  if (ctx?.isOwner === true) return true;
  if (actor?.isOwner === true) return true;
  if (actor?.id && actor.id === str(settings().ownerId)) return true;
  if (actor?.id && stateOwner && actor.id === stateOwner) return true;
  // 宿主明确标注 isOwner=false 时，绝不落入兼容模式误认群友为主人
  if (ctx?.isOwner === false || actor?.isOwner === false) return false;
  if (!actor?.id) return true;
  if (!stateOwner && !str(settings().ownerId)) return true;
  return false;
}

async function withActor(actor, fn) {
  const oid = str(settings().ownerId) || str(ownerState().ownerId);
  const explicitNonOwner = actor?.isOwner === false && (!oid || actor?.id !== oid);
  const legacyTrust = !explicitNonOwner && !oid && !multiUserOn();
  const isOwnerActor = !actor?.id
    || actor.isOwner === true
    || (oid && actor.id === oid)
    || legacyTrust;
  const scopedLast = actor?.id && !isOwnerActor ? { id: actor.id, isOwner: false } : null;
  const scopedActive = isOwnerActor ? null : scopedLast;
  return await actorStore.run({ activeActor: scopedActive, lastActor: scopedLast }, fn);
}

/** 授权：主人永远可以；其他人要等多用户开关打开。 */
/** 多人开关的"生效值"：主人用 /异环多人 开|关 写进 state，优先于设置里的默认值。 */
/** 只读地拿"主人"的 state（不会被 activeActor 重定向）。 */
function ownerState() {
  try {
    const raw = readJson(STATE_FILE, null);
    if (!raw || typeof raw !== 'object') return {};
    if (raw.box) {
      if (!secretBox) return { deviceId: raw.deviceId };
      try { return { ...raw, ...JSON.parse(secretBox.decrypt(raw.box)) }; } catch { return {}; }
    }
    return raw;
  } catch {
    return {};
  }
}

function multiUserOn() {
  const st = ownerState();   // 开关只有主人能改，读主人那份，别被"当前操作人"带偏
  if (typeof st.multiUser === 'boolean') return st.multiUser;
  return settings().multiUser === true;
}

function accessDenied(ctx, actor) {
  if (!actor?.id) return '';          // 认不出身份（旧路径）按主人处理
  if (isOwnerNow(ctx, actor)) return '';
  if (multiUserOn()) return '';       // 主人开了多用户：谁都能用（各查各的号）
  return '这个功能现在只开放给主人。想让群友也能用自己的号查，让主人到技能设置里把「允许多人绑定」打开（或发 /异环多人 开）。';
}

function loadState() {
  const raw = readJson(currentStateFile(), null);
  if (!raw || typeof raw !== 'object') return {};
  if (raw.box) {
    if (!secretBox) {
      warn('本地登录态是加密的，但当前进程拿不到安全存储（Electron safeStorage），当作未绑定处理');
      return { deviceId: raw.deviceId, box: raw.box };
    }
    try {
      const inner = JSON.parse(secretBox.decrypt(raw.box));
      const { box, enc, ...rest } = raw;
      return { ...rest, ...inner };
    } catch (error) {
      warn(`解密本地登录态失败（当作未绑定处理）：${error?.message ?? error}`);
      writeWorkLog(`crypto 解密失败，已按未绑定处理：${str(error?.message).slice(0, 60)}`);
      return { deviceId: raw.deviceId };
    }
  }
  return raw;
}

/**
 * 落盘分两层：
 *   · 非敏感（deviceId）明文 —— 不加密也能看出"这是谁的设备"
 *   · 敏感（session 里的 accessToken/refreshToken/laohuToken、pending 里的手机号）
 *     整体走 safeStorage 加密成一个 box 字符串（Windows 上是 DPAPI，跟着当前用户账户）
 * 拿不到 safeStorage 时退回明文并告警 —— 宁可功能可用，也别静默失败。
 */
function saveState(state) {
  const deviceId = str(state?.deviceId) || newDeviceId();
  const secrets = {};
  if (state?.session) secrets.session = state.session;
  if (state?.pending) secrets.pending = state.pending;
  // autoSign 不敏感，但放一份进密文：老版本 loadState 只返回 deviceId + 解密出来的 inner，
  // 不这么写的话它读不到 autoSign，会在登录态失效时每分钟重试刷日志
  if (state?.autoSign) secrets.autoSign = state.autoSign;

  const out = { deviceId, updatedAt: Date.now(), enc: false };
  // 非敏感字段原样落盘（v1.4.0：autoSign 这类开关/执行记录也要能持久化，
  // 以前只写 deviceId+session+pending，其它字段会被静默丢掉）
  for (const [k, v] of Object.entries(state || {})) {
    if (['deviceId', 'session', 'pending', 'box', 'enc', 'updatedAt'].includes(k)) continue;
    if (v === undefined) continue;
    out[k] = v;
  }
  if (Object.keys(secrets).length) {
    if (secretBox) {
      out.enc = true;
      out.box = secretBox.encrypt(JSON.stringify(secrets));
    } else {
      Object.assign(out, secrets);
      if (!secretWarned) {
        secretWarned = true;
        warn('拿不到 Electron safeStorage，登录态只能明文落盘（能力可用，但请知悉）');
      }
    }
  }
  writeJsonAtomic(currentStateFile(), out);
}

const HEX = '0123456789abcdef';

function newDeviceId() {
  let s = 'HT';
  for (let i = 0; i < 14; i += 1) s += HEX[crypto.randomInt(0, 16)].toUpperCase();
  return s;
}

function deviceIdOf(state) {
  const id = str(state?.deviceId);
  if (id) return id;
  const fresh = newDeviceId();
  state.deviceId = fresh;
  saveState(state);
  return fresh;
}

function sessionOf(state) {
  return state?.session && typeof state.session === 'object' ? state.session : null;
}

/**
 * 绑定流程里的 pending（含一次完整手机号）只在"发码→报码"这段窗口里有意义。
 * 超时就地删掉并落盘 —— 别让号码在磁盘上过夜；返回还有效的那份（或 null）。
 */
function prunePending(state, s = settings()) {
  const pending = state?.pending;
  if (!pending || typeof pending !== 'object') return null;
  const age = Date.now() - Number(pending.sentAt || 0);
  if (!Number.isFinite(age) || age > s.pendingTtlMinutes * 60_000) {
    const next = { ...state };
    delete next.pending;
    saveState(next);
    return null;
  }
  return pending;
}

function loadCache() {
  const c = readJson(currentCacheFile(), null);
  return c && typeof c === 'object' ? c : {};
}

function saveCache(cache) {
  writeJsonAtomic(currentCacheFile(), cache);
}

function cacheGet(cache, key, roleId, ttlMinutes) {
  const item = cache?.[key];
  if (!item || item.roleId !== roleId || !item.at) return null;
  if (Date.now() - Number(item.at) > ttlMinutes * 60_000) return null;
  return item.data ?? null;
}

function cachePut(cache, key, roleId, data) {
  cache[key] = { at: Date.now(), roleId, data };
  saveCache(cache);
}

// ─────────────────────────────── 老虎：短信登录 ───────────────────────────────

class AuthError extends Error {
  constructor(message, detail) {
    super(message);
    this.name = 'AuthError';
    this.detail = detail;
  }
}

function laohuCommonFields(deviceId, useMillis) {
  const base = {
    appId: String(LAOHU_APP_ID),
    channelId: LAOHU_CHANNEL_ID,
    deviceId,
    deviceType: 'Pixel 6',
    deviceModel: 'Pixel 6',
    deviceName: 'Pixel 6',
    deviceSys: 'Android 14',
    adm: deviceId,
    idfa: '',
    sdkVersion: LAOHU_SDK_VERSION,
    bid: LAOHU_PACKAGE,
    t: String(useMillis ? Date.now() : Math.floor(Date.now() / 1000))
  };
  if (useMillis) {
    base.version = String(LAOHU_VERSION_CODE);
    base.mac = '';
  } else {
    base.versionCode = String(LAOHU_VERSION_CODE);
    base.imei = '';
  }
  return base;
}

/** 签名必须在过滤空值之前算（否则和服务端对不上 —— 参考实现里专门标注过这条坑）。 */
function laohuSign(params) {
  const raw = Object.keys(params).sort().map((k) => params[k]).join('') + LAOHU_APP_KEY;
  return md5(raw);
}

async function laohuSubmit(pathname, params, { method = 'POST', keepEmpty = false } = {}) {
  const signed = { ...params };
  signed.sign = laohuSign(signed);
  const cleaned = {};
  for (const [k, v] of Object.entries(signed)) {
    if (v === undefined || v === null) continue;
    if (!keepEmpty && v === '') continue;
    cleaned[k] = String(v);
  }

  let url = `${LAOHU_BASE}${pathname}`;
  const init = {
    method,
    headers: { 'User-Agent': 'okhttp/4.9.0' },
    signal: AbortSignal.timeout(25_000)
  };
  if (method === 'GET') {
    const qs = new URLSearchParams(cleaned).toString();
    url += (url.includes('?') ? '&' : '?') + qs;
  } else {
    init.headers['Content-Type'] = 'application/x-www-form-urlencoded';
    init.body = new URLSearchParams(cleaned).toString();
  }

  let resp;
  try {
    resp = await fetchImpl(url, init);
  } catch (error) {
    throw new AuthError(`连接老虎登录服务失败：${error?.message ?? error}`);
  }
  const text = await resp.text();
  let payload = null;
  try { payload = JSON.parse(text); } catch { /* 非 JSON，下面统一报错 */ }

  if (!payload || typeof payload !== 'object') {
    throw new AuthError(`老虎登录服务返回异常（HTTP ${resp.status}）`, text.slice(0, 200));
  }
  const code = pick(payload, 'code');
  const message = str(pick(payload, 'message', 'msg')) || `错误码 ${code}`;
  if (String(code) !== '0') {
    // code=1 有两种语义（2026-10-02 实测）：
    //   {"code":1,"message":"短信正在发送，如果长时间收不到短信…"}  ← 软状态，等于"码在路上"
    //   {"code":1,"message":"手机验证码不正确"}                    ← 真错误
    // 破签名则是 code=10005 "sign无效！"，说明服务端确实在验签。
    const soft = String(code) === '1' && /正在发送|已发送/.test(message);
    if (!soft) throw new AuthError(`老虎登录服务拒绝：${message}`, payload);
  }
  return { result: payload.result ?? {}, message, code: String(code) };
}

async function laohuSendCode(phone, areaCodeId, deviceId) {
  const params = laohuCommonFields(deviceId, false);
  params.cellphone = str(phone);
  params.areaCodeId = str(areaCodeId) || '1';
  params.type = LAOHU_SMS_TYPE;
  return await laohuSubmit('/m/newApi/sendPhoneCaptchaWithOutLogin', params);
}

async function laohuCheckCode(phone, areaCodeId, code, deviceId) {
  const params = laohuCommonFields(deviceId, false);
  params.cellphone = str(phone);
  params.captcha = str(code);
  params.areaCodeId = str(areaCodeId) || '1';
  params.type = LAOHU_SMS_TYPE;
  return await laohuSubmit('/m/newApi/checkPhoneCaptchaWithOutLogin', params);
}

async function laohuLoginBySms(phone, areaCodeId, code, deviceId) {
  const params = laohuCommonFields(deviceId, true);
  params.cellphone = aesEncrypt(str(phone));
  params.captcha = aesEncrypt(str(code));
  params.areaCodeId = str(areaCodeId) || '1';
  params.type = LAOHU_SMS_TYPE;
  const { result } = await laohuSubmit('/openApi/sms/new/login', params, { keepEmpty: true });
  const userId = str(pick(result, 'userId', 'userid'));
  const token = str(pick(result, 'token'));
  if (!userId || !token) throw new AuthError('老虎登录没有返回 userId/token', result);
  return { userId, token };
}

// ─────────────────────────────── 塔吉多：请求与面板 ───────────────────────────────

async function tajiduoRequest(pathname, { method = 'GET', query, body, token = '' } = {}) {
  const headers = {
    'User-Agent': TAJIDUO_UA,
    platform: 'android',
    deviceid: tajiduoRequest.deviceId || '',
    appversion: TAJIDUO_APP_VERSION,
    uid: TAJIDUO_CLIENT_UID,
    authorization: token || '',
    ds: tajiduoDs()
  };
  let url = `${TAJIDUO_BASE}${pathname}`;
  if (query && Object.keys(query).length) {
    const usable = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ''));
    url += `?${new URLSearchParams(usable).toString()}`;
  }
  const init = { method, headers, signal: AbortSignal.timeout(25_000) };
  if (body) {
    init.headers['Content-Type'] = 'application/x-www-form-urlencoded';
    init.body = new URLSearchParams(Object.fromEntries(
      Object.entries(body).map(([k, v]) => [k, String(v ?? '')])
    )).toString();
  }

  let resp;
  try {
    resp = await fetchImpl(url, init);
  } catch (error) {
    throw new Error(`连接塔吉多失败：${error?.message ?? error}`);
  }

  const text = await resp.text();
  if (resp.status === 401 || resp.status === 402) {
    // 把状态码和响应体带上：塔吉多无效 token 只回一个裸 402（body 常为空），
    // 不带状态码的话日志里根本分不清"过期"还是"被顶/参数被拒"。
    const snippet = str(text).replace(/\s+/g, ' ').slice(0, 80);
    throw new AuthError(`塔吉多登录态已失效（HTTP ${resp.status}${snippet ? `：${snippet}` : '，响应体为空'}）`);
  }
  if (resp.status >= 400) {
    throw new Error(`塔吉多接口 HTTP ${resp.status}${text ? `：${text.slice(0, 120)}` : ''}`);
  }
  if (!text) throw new Error('塔吉多接口返回空响应');
  let payload;
  try { payload = JSON.parse(text); } catch { throw new Error(`塔吉多接口返回非 JSON：${text.slice(0, 120)}`); }

  const code = pick(payload, 'code');
  if (code === undefined || String(code) === '0') {
    return pick(payload, 'data') ?? payload.data ?? {};
  }
  const message = str(pick(payload, 'message', 'msg')) || `错误码 ${code}`;
  if (String(code) === '401') throw new AuthError(`塔吉多登录态已失效：${message}`);
  throw new Error(`塔吉多接口报错：${message}`);
}

/** 用老虎 token 换塔吉多登录态。 */
async function tajiduoUserCenterLogin(laohuToken, laohuUserId, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  const data = await tajiduoRequest('/usercenter/api/login', {
    method: 'POST',
    body: { token: laohuToken, userIdentity: String(laohuUserId), appId: TAJIDUO_USER_CENTER_APP_ID }
  });
  const accessToken = str(pick(data, 'accessToken', 'accesstoken'));
  const refreshToken = str(pick(data, 'refreshToken', 'refreshtoken'));
  const centerUid = str(pick(data, 'uid'));
  if (!accessToken || !refreshToken || !centerUid) throw new Error('塔吉多用户中心没有返回完整的 accessToken/refreshToken/uid');
  return { accessToken, refreshToken, centerUid };
}

async function tajiduoRefresh(refreshToken, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  const data = await tajiduoRequest('/usercenter/api/refreshToken', {
    method: 'POST',
    token: refreshToken
  });
  const accessToken = str(pick(data, 'accessToken', 'accesstoken'));
  const next = str(pick(data, 'refreshToken', 'refreshtoken')) || refreshToken;
  if (!accessToken) throw new Error('塔吉多续期没有返回 accessToken');
  return { accessToken, refreshToken: next };
}

async function fetchRecordCards(accessToken, centerUid, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  const data = await tajiduoRequest('/apihub/api/getGameRecordCard', {
    query: { uid: centerUid },
    token: accessToken
  });
  return Array.isArray(data) ? data : [];
}

async function fetchRoleHome(accessToken, roleId, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  return await tajiduoRequest('/apihub/awapi/yh/roleHome', { query: { roleId }, token: accessToken });
}

// ── 角色发现（登录后自动认出 roleId）────────────────────────────────────────
//
// 2026-11-15 踩的坑：原来只看「战绩卡 bindRoleInfo」和「getGameBindRole」，
// 但账号在塔吉多里没设主绑定角色、或没在 App 里绑过角色时，这两处都是空的，
// 于是绑定成功却 role=(未识别)，只能手动 /异环设置role。
//
// 正确的顺序（对齐开源实现 NTEUID 的做法）：
//   ① GET /usercenter/api/v2/getGameRoles?gameId=1289  → 账号在该游戏下的**全部角色**
//        新版返回 { bindRole, roles:[{roleId, roleName}] }，老版直接是数组
//   ② GET /apihub/api/getGameBindRole?uid=&gameId=   → 主绑定角色（常常是 0）
//   ③ GET /apihub/api/getGameRecordCard?uid=         → 战绩卡里的 bindRoleInfo
// 选号规则：bindRole 命中就用它；否则只有一个角色就用它；多个就用第一个并在回话里列出来。
// 若 bindRole 是 0 且确实有角色，可以顺手 POST /usercenter/api/bindGameRole 设主绑定
// （这也算塔吉多那条 bind_role 日任务的进度）——但这是写操作，默认由设置 autoBindMainRole 控制。

const TAJIDUO_ROLE_LIST_PATH = '/usercenter/api/v2/getGameRoles';
const TAJIDUO_BIND_ROLE_PATH = '/usercenter/api/bindGameRole';

function normalizeRoleRef(raw) {
  return {
    roleId: str(pick(raw, 'roleId', 'roleid', 'id')),
    roleName: str(pick(raw, 'roleName', 'rolename', 'name')),
    serverName: str(pick(raw, 'serverName', 'servername'))
  };
}

/** 账号在某个游戏下的全部角色（角色选择器用）。 */
async function fetchGameRoles(accessToken, gameId, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  const data = await tajiduoRequest(TAJIDUO_ROLE_LIST_PATH, { query: { gameId }, token: accessToken });
  const rows = Array.isArray(data) ? data : (Array.isArray(data?.roles) ? data.roles : []);
  const roles = rows.map(normalizeRoleRef).filter((r) => r.roleId && r.roleId !== '0');
  return {
    bindRoleId: str(Array.isArray(data) ? '' : pick(data, 'bindRole', 'bindrole')),
    roles
  };
}

/** 把某个角色设成塔吉多里的主绑定角色（写操作，会触发 bind_role 日任务）。 */
async function bindMainRole(accessToken, gameId, roleId, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  const ok = await tajiduoRequest(TAJIDUO_BIND_ROLE_PATH, {
    method: 'POST',
    body: { gameId, roleId },
    token: accessToken
  });
  return ok === true || String(ok) === 'true';
}

/**
 * 登录后认号：三个来源合并，能认出来就返回 roleId。
 * 任何一步失败都只 warn 不抛——认不出号不该让登录本身失败。
 */
async function discoverRole(session, deviceId, { autoBind = false } = {}) {
  const out = { roleId: '', roleName: '', serverName: '', roles: [], bindRoleId: '', autoBound: false, tried: [] };
  const token = session.accessToken;

  // ① 角色列表（最靠谱：官方账号维度，不依赖社区绑定）
  try {
    const list = await fetchGameRoles(token, GAME_ID_YIHUAN, deviceId);
    out.roles = list.roles;
    out.bindRoleId = list.bindRoleId;
    out.tried.push(`getGameRoles=${list.roles.length}个${list.bindRoleId ? `/主绑定${list.bindRoleId}` : ''}`);
  } catch (error) {
    out.tried.push(`getGameRoles失败(${str(error?.message).slice(0, 40)})`);
  }

  // ② 主绑定角色
  try {
    const bind = await tajiduoRequest('/apihub/api/getGameBindRole', {
      query: { uid: session.centerUid, gameId: GAME_ID_YIHUAN },
      token
    });
    const ref = normalizeRoleRef(bind || {});
    if (ref.roleId && ref.roleId !== '0') {
      out.roleId = ref.roleId;
      out.roleName = ref.roleName;
      out.tried.push('getGameBindRole=有');
    } else {
      out.tried.push('getGameBindRole=空');
    }
  } catch (error) {
    out.tried.push(`getGameBindRole失败(${str(error?.message).slice(0, 30)})`);
  }

  // ③ 战绩卡
  if (!out.roleId) {
    try {
      const cards = await fetchRecordCards(token, session.centerUid, deviceId);
      const card = cards.find((c) => String(pick(c, 'gameId', 'gameid')) === GAME_ID_YIHUAN) || cards[0];
      const info = pick(card, 'bindRoleInfo', 'bindroleinfo') || {};
      const ref = normalizeRoleRef(info);
      if (ref.roleId) {
        out.roleId = ref.roleId;
        out.roleName = ref.roleName || out.roleName;
        out.serverName = ref.serverName || str(pick(info, 'serverName', 'servername'));
        out.tried.push(`战绩卡=${cards.length}张/命中`);
      } else {
        out.tried.push(`战绩卡=${cards.length}张/无roleId`);
      }
    } catch (error) {
      out.tried.push(`战绩卡失败(${str(error?.message).slice(0, 30)})`);
    }
  }

  // 名单里没对上 bindRole（比如 bindRole 指向的角色不在列表里），退回列表第一个
  if (!out.roleId) {
    const bound = out.roles.find((r) => String(r.roleId) === String(out.bindRoleId));
    const pickRole = bound || out.roles[0];
    if (pickRole) {
      out.roleId = pickRole.roleId;
      out.roleName = pickRole.roleName;
      out.serverName = pickRole.serverName;
      out.tried.push(`取列表${bound ? '主绑定' : '第一个'}`);
    }
  }

  // 名字补全（列表里可能只有名字没有服务器）
  if (out.roleId && !out.roleName) {
    const hit = out.roles.find((r) => String(r.roleId) === String(out.roleId));
    if (hit) out.roleName = hit.roleName;
  }

  // ④ 可选：设主绑定（bindRole=0 且确实有角色时）
  if (autoBind && out.roleId && Array.isArray(out.roles) && out.roles.length && String(out.bindRoleId || '0') === '0') {
    try {
      out.autoBound = await bindMainRole(token, GAME_ID_YIHUAN, out.roleId, deviceId);
      out.tried.push(`设主绑定=${out.autoBound ? '成功' : '未成功'}`);
    } catch (error) {
      out.tried.push(`设主绑定失败(${str(error?.message).slice(0, 30)})`);
    }
  }

  return out;
}


async function fetchCharacters(accessToken, roleId, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  const data = await tajiduoRequest('/apihub/awapi/yh/characters', { query: { roleId }, token: accessToken });
  return Array.isArray(data) ? data : [];
}

// ── 签到相关接口（写操作！只在可可明确要求时调用）────────────────────────────
// 两套签到是分开的：
//   · 社区/App 签到（塔吉多 App 每日签到）：POST /apihub/api/signin {communityId}
//       状态：GET /apihub/api/getSignState?communityId=  → 布尔
//       奖励：{ exp, goldCoin }（社区经验 + 塔塔币）
//   · 游戏签到（异环游戏内签到，gameId=1289）：POST /apihub/awapi/sign {roleId, gameId}
//       状态：GET /apihub/awapi/signin/state?gameId= → { day, days, month, reSignCnt, todaySign }
//       奖励表：GET /apihub/awapi/sign/rewards?gameId= → [{ icon, name, num }]
//       已领取记录：GET /apihub/awapi/sign/reward_records?gameId= → [{ createTime, icon, name, num }]
//       补签：GET /apihub/awapi/resign_info（coin/cost/resignCnt/resignLimit）、
//             POST /apihub/awapi/resign { roleId, gameId }

async function fetchCommunitySignState(accessToken, communityId, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  const data = await tajiduoRequest('/apihub/api/getSignState', { query: { communityId }, token: accessToken });
  return data === true || String(data) === 'true';
}

async function communitySignIn(accessToken, communityId, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  const data = await tajiduoRequest('/apihub/api/signin', {
    method: 'POST',
    body: { communityId },
    token: accessToken
  });
  return data && typeof data === 'object' ? data : {};
}

async function fetchGameSignState(accessToken, gameId, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  const data = await tajiduoRequest('/apihub/awapi/signin/state', { query: { gameId }, token: accessToken });
  return data && typeof data === 'object' ? data : {};
}

async function fetchSignRewards(accessToken, gameId, roleId, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  const data = await tajiduoRequest('/apihub/awapi/sign/rewards', {
    query: { gameId, roleId },
    token: accessToken
  });
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    const items = pick(data, 'items', 'rewards', 'list');
    return Array.isArray(items) ? items : [];
  }
  return [];
}

async function fetchSignRewardRecords(accessToken, gameId, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  const data = await tajiduoRequest('/apihub/awapi/sign/reward_records', { query: { gameId }, token: accessToken });
  return Array.isArray(data) ? data : [];
}

async function fetchResignInfo(accessToken, gameId, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  const data = await tajiduoRequest('/apihub/awapi/resign_info', { query: { gameId }, token: accessToken });
  return data && typeof data === 'object' ? data : {};
}

async function gameSignIn(accessToken, roleId, gameId, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  const data = await tajiduoRequest('/apihub/awapi/sign', {
    method: 'POST',
    body: { roleId, gameId },
    token: accessToken
  });
  return data && typeof data === 'object' ? data : {};
}

async function gameResign(accessToken, roleId, gameId, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  return await tajiduoRequest('/apihub/awapi/resign', {
    method: 'POST',
    body: { roleId, gameId },
    token: accessToken
  });
}

// ── 抽卡 ─────────────────────────────────────────────────────────────────────
// 上游：GET /apihub/awapi/yh/gacha（带 authorization，无参数；服务端凭 token 反查 user→role）
// 返回：{ avatar, lev, roleid, rolename, userid, luckType(1-12), luckTitle,
//         gachaDetails: [ { tab, m(软保底), drawCount, rareCount, average, playerOver,
//                           details: [ { charid, rareCount(第几抽出), luckyType(0-3), time, timeStamp } ] } ] }
// 只读缓存：塔吉多 App 里同步过抽卡记录，这里才有数据；本技能不主动"同步抽卡"
// （那要在游戏里拿抽卡记录链接，属于另一件事，而且会被风控当成脚本）。

async function fetchGachaSummary(accessToken, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  const data = await tajiduoRequest('/apihub/awapi/yh/gacha', { token: accessToken });
  return data && typeof data === 'object' ? data : {};
}

/** 会话内统一入口：401/402 自动用 refreshToken 续一次，续不上就明确告诉用户重新绑定。 */
async function withSession(fn) {
  const state = loadState();
  const session = sessionOf(state);
  if (!session?.accessToken) throw new AuthError('还没有绑定塔吉多的登录态');
  const deviceId = deviceIdOf(state);
  try {
    return await fn(session.accessToken, state);
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    if (!session.refreshToken) {
      throw new AuthError('登录态失效且没有 refreshToken，需要重新绑定');
    }
    let fresh;
    try {
      fresh = await tajiduoRefresh(session.refreshToken, deviceId);
    } catch (refreshError) {
      writeWorkLog(`续期失败：${refreshError?.message ?? refreshError}`);
      throw new AuthError(`登录态失效，续期也失败（${refreshError?.message ?? refreshError}），需要重新绑定`);
    }
    const nextState = loadState();
    nextState.session = { ...sessionOf(nextState), ...fresh, updatedAt: Date.now() };
    saveState(nextState);
    log('塔吉多登录态已续期');
    return await fn(fresh.accessToken, loadState());
  }
}

// ─────────────────────────────── 渲染 ───────────────────────────────

function renderOverview(home) {
  const roleName = str(pick(home, 'rolename', 'roleName', 'name')) || '(未命名角色)';
  const server = str(pick(home, 'servername', 'serverName'));
  const lines = [];
  lines.push(`【异环总览】${roleName}${server ? ` · ${server}` : ''}`);

  const bits = [];
  const lev = numOf(pick(home, 'lev', 'level'));
  if (lev !== null) bits.push(`玩家等级 Lv.${lev}`);
  const world = numOf(pick(home, 'worldlevel', 'worldLevel'));
  if (world !== null) bits.push(`世界等级 ${world}`);
  const tycoon = numOf(pick(home, 'tycoonLevel', 'tycoonlevel'));
  if (tycoon !== null) bits.push(`大亨等级 ${tycoon}`);
  if (bits.length) lines.push(`· ${bits.join(' ｜ ')}`);

  const bits2 = [];
  const days = numOf(pick(home, 'roleloginDays', 'roleloginDays'.toLowerCase(), 'rolelogindays'));
  if (days !== null) bits2.push(`累计活跃 ${days} 天`);
  const charCnt = numOf(pick(home, 'charidCnt', 'charidcnt'));
  if (charCnt !== null) bits2.push(`已获角色 ${charCnt} 个`);
  const week = numOf(pick(home, 'weekcopiesremainCnt', 'weekcopiesremaincnt'));
  if (week !== null) bits2.push(`周本剩余 ${week} 次`);
  if (bits2.length) lines.push(`· ${bits2.join(' ｜ ')}`);

  const sta = pair(pick(home, 'staminaValue'), pick(home, 'staminaMaxValue'));
  const city = pair(pick(home, 'citystaminaValue', 'cityStaminaValue'), pick(home, 'citystaminaMaxValue', 'cityStaminaMaxValue'));
  const day = numOf(pick(home, 'dayvalue', 'dayValue'));
  const bits3 = [];
  if (sta) bits3.push(`本性像素 ${sta}`);
  if (city) bits3.push(`都市活力 ${city}`);
  if (day !== null) bits3.push(`今日活跃 ${day}`);
  if (bits3.length) lines.push(`· ${bits3.join(' ｜ ')}`);

  const achieve = pick(home, 'achieveProgress', 'achieveprogress');
  if (achieve && typeof achieve === 'object') {
    const got = numOf(pick(achieve, 'achievementCnt', 'achievementcnt'));
    const total = numOf(pick(achieve, 'total'));
    if (got !== null || total !== null) lines.push(`· 成就 ${pair(got, total)}`);
  }

  const areas = pick(home, 'areaProgress', 'areaprogress');
  if (Array.isArray(areas) && areas.length) {
    const top = areas.slice(0, 4).map((a) => {
      const name = str(pick(a, 'name')) || '区域';
      return `${name} ${pair(pick(a, 'progress'), pick(a, 'total'))}`;
    });
    lines.push(`· 探索：${top.join('、')}${areas.length > 4 ? ` 等 ${areas.length} 个区域` : ''}`);
  }

  const house = pick(home, 'realestate');
  if (house && typeof house === 'object') {
    const own = numOf(pick(house, 'ownCnt', 'owncnt'));
    const total = numOf(pick(house, 'total'));
    const show = str(pick(house, 'showName', 'showname'));
    lines.push(`· 房产 ${pair(own, total)}${show ? `（展示：${show}）` : ''}`);
  }
  const vehicle = pick(home, 'vehicle');
  if (vehicle && typeof vehicle === 'object') {
    const own = numOf(pick(vehicle, 'ownCnt', 'owncnt'));
    const total = numOf(pick(vehicle, 'total'));
    const show = str(pick(vehicle, 'showName', 'showname'));
    lines.push(`· 载具 ${pair(own, total)}${show ? `（展示：${show}）` : ''}`);
  }

  const roleId = str(pick(home, 'roleid', 'roleId'));
  const uid = str(pick(home, 'userid', 'userId'));
  const tail = [];
  if (roleId) tail.push(`roleId=${shownId(roleId)}`);
  if (uid) tail.push(`塔吉多 uid=${shownId(uid)}`);
  if (tail.length) lines.push(`· ${tail.join(' ｜ ')}`);
  return lines.join('\n');
}

function renderFork(fork) {
  if (!fork || typeof fork !== 'object') return '';
  const name = str(pick(fork, 'name'));
  const alev = numOf(pick(fork, 'alev'));
  const blev = numOf(pick(fork, 'blev'));
  const slev = numOf(pick(fork, 'slev'));
  if (!name && alev === null) return '';
  const bits = [];
  if (alev !== null) bits.push(`Lv.${alev}`);
  if (blev !== null) bits.push(`突破${blev}`);
  if (slev !== null) bits.push(`精炼${slev}`);
  return `弧盘《${name || '未装备'}》${bits.length ? ` ${bits.join(' ')}` : ''}`;
}

function renderSuit(suit) {
  if (!suit || typeof suit !== 'object') return '';
  const name = str(pick(suit, 'name'));
  const active = numOf(pick(suit, 'suitActivateNum', 'suitactivatenum'));
  const core = pick(suit, 'core');
  const pie = pick(suit, 'pie');
  const cnt = (Array.isArray(core) ? core.length : 0) + (Array.isArray(pie) ? pie.length : 0);
  if (!name && active === null && !cnt) return '';
  const bits = [];
  if (active !== null) bits.push(`激活${active}件套`);
  if (cnt) bits.push(`${cnt}件`);
  return `空幕《${name || '未装备'}》${bits.length ? ` ${bits.join(' ')}` : ''}`;
}

function characterLine(c) {
  const name = str(pick(c, 'name')) || str(pick(c, 'id')) || '未知角色';
  const bits = [];
  const alev = numOf(pick(c, 'alev'));
  if (alev !== null) bits.push(`Lv.${alev}`);
  const slev = numOf(pick(c, 'slev'));
  if (slev !== null) bits.push(`混频${slev}`);
  const awake = numOf(pick(c, 'awakenLev', 'awakenlev'));
  if (awake !== null) bits.push(`觉醒${awake}`);
  const like = numOf(pick(c, 'likeabilitylev', 'likeabilityLev'));
  if (like !== null) bits.push(`好感${like}`);
  const parts = [renderFork(pick(c, 'fork')), renderSuit(pick(c, 'suit'))].filter(Boolean);
  return `· ${name} ${bits.join(' ')}${parts.length ? ` ｜ ${parts.join(' ｜ ')}` : ''}`;
}

function renderPropertyList(list, limit) {
  if (!Array.isArray(list)) return [];
  return list
    .map((p) => {
      const name = str(pick(p, 'name'));
      const value = str(pick(p, 'value'));
      if (!name && !value) return '';
      return `${name || '属性'}${value ? ` ${value}` : ''}`;
    })
    .filter(Boolean)
    .slice(0, limit);
}

function renderCharacterDetail(c) {
  const name = str(pick(c, 'name')) || '未知角色';
  const lines = [`【${name} · 详细面板】`];
  lines.push(characterLine(c).replace(/^· /, '· '));
  const props = renderPropertyList(pick(c, 'properties'), 10);
  if (props.length) lines.push(`· 属性：${props.join('、')}`);

  const fork = pick(c, 'fork');
  if (fork && typeof fork === 'object') {
    const fname = str(pick(fork, 'name')) || '未装备';
    const fp = renderPropertyList(pick(fork, 'properties'), 6);
    const buff = str(pick(fork, 'buffName', 'buffname'));
    lines.push(`· 弧盘《${fname}》${buff ? `（${buff}）` : ''}${fp.length ? `：${fp.join('、')}` : ''}`);
  }

  const suit = pick(c, 'suit');
  if (suit && typeof suit === 'object') {
    const sname = str(pick(suit, 'name')) || '未装备';
    const active = numOf(pick(suit, 'suitActivateNum'));
    lines.push(`· 空幕《${sname}》${active !== null ? ` 激活 ${active} 件套` : ''}`);
    const des4 = str(pick(suit, 'des4'));
    const des2 = str(pick(suit, 'des2'));
    if (des2) lines.push(`  - 2件套：${des2}`);
    if (des4) lines.push(`  - 4件套：${des4}`);
    for (const [label, arr] of [['核', pick(suit, 'core')], ['片', pick(suit, 'pie')]]) {
      if (!Array.isArray(arr) || !arr.length) continue;
      const items = arr.slice(0, 8).map((it) => {
        const iname = str(pick(it, 'name')) || '部件';
        const lev = numOf(pick(it, 'lev'));
        const main = renderPropertyList(pick(it, 'mainProperties', 'mainproperties'), 2).join('、');
        return `${iname}${lev !== null ? `+${lev}` : ''}${main ? `（${main}）` : ''}`;
      });
      lines.push(`  - ${label}：${items.join('，')}`);
    }
  }

  const skills = pick(c, 'skills');
  if (Array.isArray(skills) && skills.length) {
    const top = skills.slice(0, 6).map((s) => {
      const sname = str(pick(s, 'name')) || '技能';
      const lev = numOf(pick(s, 'level'));
      return `${sname}${lev !== null ? ` Lv.${lev}` : ''}`;
    });
    lines.push(`· 技能：${top.join('，')}`);
  }
  return lines.join('\n');
}

function findCharacter(characters, wanted) {
  const key = str(wanted).toLowerCase();
  if (!key) return null;
  return characters.find((c) => {
    const name = str(pick(c, 'name')).toLowerCase();
    const id = str(pick(c, 'id')).toLowerCase();
    return name === key || id === key;
  }) || characters.find((c) => {
    const name = str(pick(c, 'name')).toLowerCase();
    return name && (name.includes(key) || key.includes(name));
  }) || null;
}

// ─────────────────────────────── 签到渲染 ───────────────────────────────

function renderItems(items, limit = 8) {
  if (!Array.isArray(items) || !items.length) return '';
  return items
    .slice(0, limit)
    .map((it) => {
      const name = str(pick(it, 'name')) || '物品';
      const num = numOf(pick(it, 'num', 'count'));
      return `${name}${num !== null && num > 0 ? `×${num}` : ''}`;
    })
    .join('、');
}

/** createTime 可能是秒或毫秒时间戳，统一判断"是不是今天"。 */
function isSameDay(value, ref = new Date()) {
  const n = numOf(value);
  if (n === null) return false;
  const ms = n > 1e12 ? n : n * 1000;
  const d = new Date(ms);
  return d.getFullYear() === ref.getFullYear() && d.getMonth() === ref.getMonth() && d.getDate() === ref.getDate();
}

function renderSignState(state) {
  if (!state || typeof state !== 'object') return '';
  const bits = [];
  const today = pick(state, 'todaySign', 'todaysign');
  if (today !== undefined) bits.push(today === true || String(today) === 'true' ? '今天已签' : '今天还没签');
  const day = numOf(pick(state, 'day'));
  if (day !== null) bits.push(`今天是本月第 ${day} 天`);
  const days = numOf(pick(state, 'days'));
  const month = numOf(pick(state, 'month'));
  if (days !== null) bits.push(`本月已签 ${days} 天${month !== null ? `（${month} 月）` : ''}`);
  const resign = numOf(pick(state, 'reSignCnt', 'resignCnt'));
  if (resign !== null) bits.push(`已补签 ${resign} 次`);
  return bits.join(' ｜ ');
}

function renderResignInfo(info) {
  if (!info || typeof info !== 'object') return '';
  const coin = numOf(pick(info, 'coin'));
  const cost = numOf(pick(info, 'cost'));
  const cnt = numOf(pick(info, 'resignCnt', 'reSignCnt'));
  const limit = numOf(pick(info, 'resignLimit', 'reSignLimit'));
  const bits = [];
  if (coin !== null) bits.push(`补签币 ${coin}`);
  if (cost !== null) bits.push(`单次消耗 ${cost}`);
  if (cnt !== null || limit !== null) bits.push(`本月已补签 ${cnt ?? '?'}${limit !== null ? `/${limit}` : ''}`);
  return bits.join(' ｜ ');
}

/** 从游戏签到接口的返回里尽量抠出"今天给了什么"。 */
function extractSignReward(result) {
  if (!result || typeof result !== 'object') return '';
  const direct = str(pick(result, 'reward', 'rewardText', 'item'));
  if (direct) return direct;
  const items = pick(result, 'items', 'rewards', 'rewardList', 'list');
  const rendered = renderItems(Array.isArray(items) ? items : []);
  if (rendered) return rendered;
  const msg = str(pick(result, 'message', 'msg', 'tips'));
  const hit = msg.match(/(今日物品|获得|奖励)[：:]\s*(.+)$/);
  if (hit) return hit[2].trim();
  return msg && !/^ok$/i.test(msg) ? msg : '';
}

// ─────────────────────────────── 抽卡渲染 ───────────────────────────────

/** 用角色面板缓存里的 id→名字做映射（抽卡明细上游只给 charid，弧盘是 fork_* id）。 */
function buildNameMap(characters) {
  const map = new Map();
  for (const c of Array.isArray(characters) ? characters : []) {
    const id = str(pick(c, 'id'));
    const name = str(pick(c, 'name'));
    if (id && name) map.set(id, name);
    const fork = pick(c, 'fork');
    const forkId = str(pick(fork, 'id'));
    const forkName = str(pick(fork, 'name'));
    if (forkId && forkName) map.set(forkId, forkName);
  }
  return map;
}

function itemLabel(detail, nameMap) {
  const direct = str(pick(detail, 'itemName', 'name'));
  if (direct) return direct;
  const aliases = pick(detail, 'aliases');
  if (Array.isArray(aliases) && aliases.length) return str(aliases[0]);
  const id = str(pick(detail, 'charid', 'id'));
  if (!id) return '未知';
  return nameMap.get(id) || id;
}

/**
 * 塔吉多只记录"已出 S 的那一发"（`raw` 里没有垫抽）。
 * 于是"当前垫了几抽"只能推算：该池总抽数 − 各次出货的抽数之和。
 * 算出来是负数或超出软保底就说明窗口对不上，宁可不显示也不瞎报。
 */
function pityGuess(pool) {
  const drawCount = numOf(pick(pool, 'drawCount', 'drawcount'));
  const m = numOf(pick(pool, 'm', 'softPity'));
  const details = pick(pool, 'details');
  if (drawCount === null || !Array.isArray(details) || !details.length) return null;
  const used = details.reduce((sum, d) => sum + (numOf(pick(d, 'rareCount', 'rarecount')) || 0), 0);
  const left = drawCount - used;
  if (left < 0) return null;
  if (m !== null && left > m) return null;
  return { left, m };
}

function renderGacha(summary, nameMap, detailLimit = 3) {
  const lines = [];
  const roleName = str(pick(summary, 'rolename', 'roleName', 'role_name'));
  const lev = numOf(pick(summary, 'lev', 'level'));
  const luckTitle = str(pick(summary, 'luckTitle', 'lucktitle'));
  const luckType = numOf(pick(summary, 'luckType', 'lucktype'));
  const head = `【异环抽卡】${roleName || '（未命名角色）'}${lev !== null ? ` Lv.${lev}` : ''}`;
  lines.push(head);
  if (luckTitle) lines.push(`· 塔吉多给的玄学评价：${luckTitle}${luckType !== null ? `（luckType ${luckType}/12）` : ''}`);

  const pools = pick(summary, 'gachaDetails', 'gachadetails', 'pools');
  const list = Array.isArray(pools) ? pools : [];
  if (!list.length) {
    lines.push('· 没有抽卡缓存 —— 塔吉多里还没有这个号的抽卡记录。');
    return lines.join('\n');
  }

  let hasAny = false;
  const detailLines = [];
  for (const p of list) {
    const poolName = str(pick(p, 'tab', 'pool', 'name')) || '未知卡池';
    const drawCount = numOf(pick(p, 'drawCount', 'drawcount'));
    const rareCount = numOf(pick(p, 'rareCount', 'rarecount'));
    const average = str(pick(p, 'average'));
    const over = str(pick(p, 'playerOver', 'playerover'));
    const m = numOf(pick(p, 'm'));
    if ((drawCount ?? 0) === 0 && (rareCount ?? 0) === 0) {
      lines.push(`· ${poolName}：这池没有记录`);
      continue;
    }
    hasAny = true;
    const bits = [];
    if (drawCount !== null) bits.push(`${drawCount} 抽`);
    if (rareCount !== null) bits.push(`出 S ${rareCount} 次`);
    if (average) bits.push(`平均 ${average} 抽/次`);
    if (over) bits.push(`战胜 ${over} 玩家`);
    if (m !== null) bits.push(`软保底 ${m}`);
    const pity = pityGuess(p);
    if (pity) bits.push(`垫抽约 ${pity.left}${pity.m !== null ? `（离保底 ${Math.max(0, pity.m - pity.left)} 抽）` : ''}`);
    lines.push(`· ${poolName}：${bits.join(' ｜ ')}`);

    const details = pick(p, 'details');
    if (Array.isArray(details) && details.length) {
      const sorted = [...details].sort((a, b) => (numOf(pick(b, 'timeStamp', 'timestamp')) || 0) - (numOf(pick(a, 'timeStamp', 'timestamp')) || 0));
      const shown = sorted.slice(0, detailLimit).map((d) => {
        const name = itemLabel(d, nameMap);
        const at = numOf(pick(d, 'rareCount', 'rarecount'));
        const luck = numOf(pick(d, 'luckyType', 'luckytype'));
        const time = str(pick(d, 'time'));
        return `${name}${at !== null ? `（第 ${at} 抽）` : ''}${luck !== null ? `[运气${luck}]` : ''}${time ? ` ${time}` : ''}`;
      });
      detailLines.push(`  - 最近出货：${shown.join('、')}${details.length > detailLimit ? ` …共 ${details.length} 次` : ''}`);
    }
  }
  if (!hasAny) {
    lines.push('· 三池都没有出货记录（可能没绑角色，或者还没出过 S）。');
    return lines.join('\n');
  }
  lines.push(...detailLines);
  lines.push('说明：数据是塔吉多账号里的抽卡缓存，**要在塔吉多 App 里同步过抽卡记录**这里才有；'
    + '塔吉多只记"已出 S 的那一发"，所以"垫抽"是我按总抽数减各次出货抽数推算的；'
    + '弧盘（武器）出货显示为 fork_* id 时就说明面板里没有对应名字。');
  return lines.join('\n');
}

// ─────────────────────────────── 三个工具的实现 ───────────────────────────────

// ── 卡片（发图）──────────────────────────────────────────────────────────────
//
// 为什么要有：练度/抽卡/签到这类"一堆数字"，纯文本在群里又长又难扫。
// 核心提供了 ctx.renderCard（HTML → PNG）和 ctx.sender.sendImage（带限频/去重/留档），
// 这里只负责：判断上下文能不能发 → 渲染 → 落盘 → 发出去 → 清理旧文件。
// 任何一步不可用就返回 ok:false，调用方退回纯文本 —— 发图是增强，不是依赖。

/** 当前上下文能不能发图（模型路径和指令直达路径都会带上这两样）。 */
function canSendCard(ctx) {
  return Boolean(ctx
    && typeof ctx.renderCard === 'function'
    && ctx.sender && typeof ctx.sender.sendImage === 'function'
    && ctx.chatKey);
}

/** 只留最近 N 张，别让 data 目录无限长（一天查十次也就十张）。 */
function pruneCards(keep = 40) {
  try {
    const files = fs.readdirSync(CARD_DIR)
      .filter((n) => n.endsWith('.png'))
      .map((n) => ({ n, t: fs.statSync(path.join(CARD_DIR, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const f of files.slice(keep)) {
      try { fs.unlinkSync(path.join(CARD_DIR, f.n)); } catch { /* 删不掉留着也不影响 */ }
    }
  } catch { /* 目录还不存在，正常 */ }
}

/**
 * 渲染并发送。返回 { ok:true, file, width, height } 或 { ok:false, error }。
 * 刻意不抛：卡片画崩了不该连"数据已经查到了"这件事一起失败。
 */
async function sendCard(ctx, html, tag = 'card') {
  if (!canSendCard(ctx)) return { ok: false, error: '当前上下文不支持发图' };
  try {
    fs.mkdirSync(CARD_DIR, { recursive: true });
    const shot = await ctx.renderCard(html, { width: 720 });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const file = path.join(CARD_DIR, `${tag}-${stamp}.png`);
    fs.writeFileSync(file, shot.buffer);
    await ctx.sender.sendImage(ctx.chatKey, { file, buffer: shot.buffer }, { note: `异环 ${tag}` });
    pruneCards();
    writeWorkLog(`card OK ${tag} ${shot.width}x${shot.height} ${Math.round(shot.buffer.length / 1024)}KB ${shot.ms}ms`);
    return { ok: true, file, width: shot.width, height: shot.height, bytes: shot.buffer.length };
  } catch (error) {
    writeWorkLog(`card 失败 ${tag} :: ${str(error?.message ?? error).slice(0, 80)}`);
    return { ok: false, error: str(error?.message ?? error) };
  }
}

/**
 * 诊断用：把任意响应压成「结构 + 打码值」，只进日志不进群。
 * 规则：长数字 id 打码、长字符串截断、数组最多 3 条、对象只留 key 与类型。
 */
function summarizeShape(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    const head = value.slice(0, 3).map((v) => summarizeShape(v, depth + 1));
    return value.length > 3 ? [...head, `…共${value.length}条`] : head;
  }
  if (typeof value === 'object') {
    if (depth >= 2) return Object.keys(value).slice(0, 12);
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 20)) out[k] = summarizeShape(v, depth + 1);
    return out;
  }
  if (typeof value === 'number' || /^\d{6,}$/.test(String(value))) return shownId(String(value));
  const s = String(value);
  return s.length > 60 ? `${s.slice(0, 60)}…` : s;
}

/** 一句话摘要：图已经发了，群里不需要再把整段文字刷一遍。 */function cardBrief({ home, characterCount, kind }) {
  const bits = [];
  if (home) {
    const lv = str(pick(home, 'lev', 'level'));
    const wl = str(pick(home, 'worldlevel', 'worldLevel'));
    const cnt = str(pick(home, 'charidCnt', 'charidcnt'));
    if (lv) bits.push(`Lv.${lv}`);
    if (wl) bits.push(`世界 ${wl}`);
    if (cnt) bits.push(`${cnt} 个角色`);
  }
  if (characterCount) bits.push(`角色明细 ${characterCount} 个`);
  return `${kind || '异环'}图发你了${bits.length ? `：${bits.join(' · ')}` : ''}`;
}

// ── 工坊数据 + 立绘：抽卡 / 练度 / 攻略三张图共用 ──────────────────────────//
// 分工（想清楚再改）：
//   · 玩家自己的数据 → 塔吉多（要登录态，doPanel/doGacha 已经在用）
//   · 角色名/立绘/词条权重/一图流攻略 → 异环工坊（公开，无需登录）
// 两张来源用 itemId 对齐：塔吉多角色的 id 就是工坊的 itemId，也是立绘 CDN 的路径名。

/** 工坊角色索引；挂了就退回空表（图还能画，只是名字/立绘缺）。 */
async function yhIndexSafe(force = false) {
  try {
    return await yh.characterIndex(force);
  } catch (error) {
    writeWorkLog(`工坊角色索引失败 :: ${str(error?.message).slice(0, 70)}`);
    return { list: [], map: new Map() };
  }
}

/** 工坊权重表；挂了返回 null（练度分算不了，但面板照常显示）。 */
async function yhWeightsSafe(itemId) {
  try {
    return await yh.weightsOf(itemId);
  } catch (error) {
    writeWorkLog(`工坊权重表失败 id=${itemId} :: ${str(error?.message).slice(0, 60)}`);
    return null;
  }
}

function yhCharById(index, id) {
  if (!index?.map) return null;
  return index.map.get(str(id)) ?? null;
}

/** 角色立绘缩略图（data URL；拿不到就 null，模板画占位）。 */
async function charThumb(charid, width = 88) {
  try {
    return await imageDataUrl(yh.tallImageUrl(charid), width);
  } catch {
    return null;
  }
}

/** 工坊抽卡页的池顺序：限定 → 常驻 → 弧盘 → 其它。 */
function sortPools(pools) {
  const rank = (tab) => {
    const k = luck.poolKind(tab);
    return k === '限定' ? 0 : k === '常驻' ? 1 : k === '弧盘' ? 2 : 3;
  };
  return [...(pools || [])].sort((a, b) => rank(pick(a, 'tab')) - rank(pick(b, 'tab')));
}

/** 把塔吉多的抽卡池翻译成卡片要的形状（含立绘、红黄绿条、欧非徽章、池称号）。 */
async function buildGachaSummaryCardData(summary, nameMap, index, imgBudget = 30) {
  const poolsRaw = pick(summary, 'gachaDetails', 'gachadetails', 'pools');
  const pools = sortPools(Array.isArray(poolsRaw) ? poolsRaw : []);
  const out = [];
  let budget = imgBudget;

  for (const p of pools) {
    const tab = str(pick(p, 'tab', 'pool', 'name')) || '未知卡池';
    const drawCount = numOf(pick(p, 'drawCount', 'drawcount'));
    const rareCount = numOf(pick(p, 'rareCount', 'rarecount'));
    const averageRaw = str(pick(p, 'average'));
    const average = averageRaw || (drawCount !== null && rareCount ? (drawCount / rareCount).toFixed(1) : '');
    const softPity = numOf(pick(p, 'm'));

    const details = Array.isArray(pick(p, 'details')) ? [...pick(p, 'details')] : [];
    // 最新一出在图上先看到：按 timestamp 倒序（缺时间戳就保持上游顺序）
    details.sort((a, b) => (numOf(pick(b, 'timeStamp', 'timestamp')) ?? 0) - (numOf(pick(a, 'timeStamp', 'timestamp')) ?? 0));

    const pulls = [];
    for (const d of details) {
      const charid = str(pick(d, 'charid', 'id'));
      // 角色池 → 角色名/立绘；弧盘池 → 弧盘名/图（工坊索引 + 塔吉多 nameMap 双保险）
      let resolved = { name: '', imgUrl: '' };
      if (charid) {
        try {
          resolved = await yh.resolveGachaItem(charid, index);
        } catch { /* 解析不了就用下面的兜底 */ }
      }
      const name = str(resolved.name) || str(pick(d, 'itemName', 'name')) || str(nameMap?.get?.(charid)) || charid || '未知';
      const used = numOf(pick(d, 'rareCount', 'rarecount')) ?? 0;
      const badge = luck.pullBadge(used, tab);
      let img = null;
      if (budget > 0 && resolved.imgUrl) {
        img = await imageDataUrl(resolved.imgUrl, 76);
        if (img) budget -= 1;
      }
      pulls.push({
        name,
        pulls: used,
        pct: luck.pityPercent(used, tab, softPity),
        color: badge.color,
        badge: badge.badge,
        tone: badge.tone,
        img
      });
    }

    out.push({
      tab,
      drawCount,
      rareCount,
      average,
      title: luck.poolTitle(tab, parseFloat(average) || 0, rareCount ?? 0),
      pulls
    });
  }
  return out;
}

/** 全角色练度分（总览卡右侧那个分数：工坊权重表 + 玩家自己的空幕）。 */
async function buildScoreMap(characters) {
  const scores = new Map();
  const weights = await (async () => {
    try { return await yh.weightConfigs(); } catch { return new Map(); }
  })();
  for (const c of characters || []) {
    const id = str(pick(c, 'id'));
    const rows = weights.get(id);
    if (!rows || !rows.length) continue;
    const suit = pick(c, 'suit') || {};
    // 空幕一件都没装的角色不出分（0 分显示成 D 会误导人）
    if (!(Array.isArray(suit.core) && suit.core.length) && !(Array.isArray(suit.pie) && suit.pie.length)) continue;
    try {
      const maps = buildWeightMap(rows);
      const r = calcTotalScore(suit, maps);
      scores.set(str(pick(c, 'name')), { total: Math.round(r.totalScore * 10) / 10, level: r.level.level, color: r.level.color });
    } catch { /* 单个角色算不出来不影响整张卡 */ }
  }
  return scores;
}


/** 单个角色的练度一图流卡（工坊版式：总分/评级/目标分 + 五件驱动词条）。 */
async function buildProficiencyCard(ctx, character, roleId, notes, stamp) {
  const id = str(pick(character, 'id'));
  const weights = await yhWeightsSafe(id);
  const art = await charThumb(id, 300);
  const suit = pick(character, 'suit') || {};
  const equips = [];
  let scoreData;

  if (Array.isArray(weights) && weights.length) {
    const maps = buildWeightMap(weights);
    const r = calcTotalScore(suit, maps);
    const round1 = (x) => Math.round(x * 10) / 10;
    scoreData = {
      totalScore: round1(r.totalScore),
      coreMainScore: round1(r.coreMainScore),
      coreSubScore: round1(r.coreSubScore),
      pieScore: round1(r.pieScore),
      level: r.level,
      targets: getScoreTargets()
    };
    for (const it of suit.core || []) {
      equips.push({ kind: 'core', item: it, itemName: str(pick(it, 'name')), detail: explainEquip(it, 'core', maps) });
    }
    for (const it of suit.pie || []) {
      equips.push({ kind: 'pie', item: it, itemName: str(pick(it, 'name')), detail: explainEquip(it, 'pie', maps) });
    }
  } else {
    scoreData = {
      totalScore: '-',
      coreMainScore: 0,
      coreSubScore: 0,
      pieScore: 0,
      level: { level: '--', name: '没拿到工坊权重表', color: '#949494' },
      targets: []
    };
  }

  return sendCard(ctx, proficiencyCard({
    character, score: scoreData, equips, art, notes, generatedAt: stamp, roleId: shownId(roleId)
  }), 'proficiency');
}

async function doPanel(args = {}, ctx = null) {
  const s = settings();
  const scope = ['overview', 'characters', 'all'].includes(str(args.scope)) ? str(args.scope) : 'all';
  const refresh = args.refresh === true || String(args.refresh) === 'true';
  const wantedCharacter = str(args.character);
  const started = Date.now();

  const state = loadState();
  const session = sessionOf(state);
  if (!session?.accessToken) {
    writeWorkLog(`panel 未绑定 scope=${scope}`);
    return {
      content: '还没绑定异环账号，查不到练度。请私聊发送 /异环登录 <手机号> → /异环验证 <验证码> 完成绑定（口令直达，不经过模型）。',
      isError: true
    };
  }

  const roleId = str(args.role_id) || s.roleId || str(session.roleId);
  if (!roleId) {
    return {
      content: '绑定的账号里没认出异环角色 ID（roleId）。请确认塔吉多战绩卡里有没有异环角色，或手动把 roleId 填进插件设置。',
      isError: true
    };
  }

  const cache = loadCache();
  const notes = [];
  let home = null;
  let homeAt = 0;
  let characters = null;
  const needHome = scope === 'overview' || scope === 'all';
  const needCharacters = scope === 'characters' || scope === 'all';

  try {
    if (needHome) {
      home = refresh ? null : cacheGet(cache, 'roleHome', roleId, s.overviewTtlMinutes);
      if (home) {
        homeAt = Number(cache.roleHome?.at) || Date.now();
        notes.push(`总览走缓存（${agoText(homeAt)}）`);
      } else {
        home = await withSession((token, st) => fetchRoleHome(token, roleId, deviceIdOf(st)));
        cachePut(cache, 'roleHome', roleId, home);
        homeAt = Number(cache.roleHome?.at) || Date.now();
        notes.push('总览已刷新');
      }
    }
    if (needCharacters) {
      characters = refresh ? null : cacheGet(cache, 'characters', roleId, s.characterTtlMinutes);
      if (characters) notes.push(`角色面板走缓存（${agoText(cache.characters.at)}）`);
      else {
        characters = await withSession((token, st) => fetchCharacters(token, roleId, deviceIdOf(st)));
        cachePut(cache, 'characters', roleId, characters);
        notes.push(`角色面板已刷新（${characters.length} 个角色）`);
      }
    }
  } catch (error) {
    const isAuth = error instanceof AuthError;
    writeWorkLog(`panel 失败 scope=${scope} role=${shownId(roleId)} ${isAuth ? 'AUTH' : 'ERR'} ${error?.message ?? error}（${Date.now() - started}ms）`);
    return {
      content: isAuth
        ? `异环登录态不能用了：${error.message}。需要重新绑定（yihuan_login action=send 重新走一次短信验证码）。`
        : `查异环练度时出错：${error?.message ?? error}`,
      isError: true
    };
  }

  const out = [];
  if (home) {
    out.push(renderOverview(home));
    // 体力这类会随时间恢复的量：把「这一刻」写清楚，免得和游戏里的数对不上时说不明白
    out.push(`· 抓取时间 ${homeAt ? nowText(new Date(homeAt)) : nowText()}（体力/都市活力是那一刻的原值，之后会随时间恢复）`);
    // 满格 + 本人说花过 = 基本可以断定是「查的角色不对」或「塔吉多面板还没同步」
    const staNow = numOf(pick(home, 'staminaValue'));
    const staMax = numOf(pick(home, 'staminaMaxValue'));
    if (staNow !== null && staMax !== null && staMax > 0 && staNow >= staMax) {
      out.push(`· 注意：这个角色(${str(pick(home, 'rolename')) || '当前号'})的本性像素是满的 ${staNow}/${staMax}。`
        + '如果你游戏里已经花掉了，多半是 ① 查的不是你在玩的角色（发 /异环角色 看一下、/异环切换 换回来）'
        + '，或 ② 塔吉多面板还没同步（打开塔吉多 App 进一次异环角色面板再发我）。');
    }
  }
  if (characters) {
    const list = Array.isArray(characters) ? characters : [];
    if (wantedCharacter) {
      const one = findCharacter(list, wantedCharacter);
      out.push(one ? renderCharacterDetail(one) : `没找到叫「${wantedCharacter}」的角色（号里有 ${list.length} 个角色）。`);
    } else if (list.length) {
      const shown = list.slice(0, s.maxCharacters);
      out.push(`【角色练度】共 ${list.length} 个${shown.length < list.length ? `，只列前 ${shown.length} 个` : ''}`);
      out.push(...shown.map(characterLine));
    } else {
      out.push('角色面板是空的（可能这个 roleId 不对，或者账号还没开角色展示）。');
    }
  }
  out.push(`（${notes.join('；')}；roleId=${shownId(roleId)}，数据时间 ${nowText()}）`);

  const text = out.join('\n');
  const charSummary = characters
    ? `角色数=${Array.isArray(characters) ? characters.length : 0}`
    : '角色数=-';
  writeWorkLog(`panel OK scope=${scope}${wantedCharacter ? ` char=${wantedCharacter}` : ''} role=${shownId(roleId)} ${charSummary} 缓存[${notes.join('|')}] 耗时=${Date.now() - started}ms 输出=${text.length}字`);

  // ── 顺手把同一份数据画成图发出去 ──
  // _directText 是群里看的那一句（图到了就不必再刷整段文字）；content 仍是完整文本，
  // 模型路径下它照样拿得到所有数字，接着聊不会露馅。
  const cards = [];
  const wantCard = args.card !== false && canSendCard(ctx);
  if (wantCard) {
    const stamp = nowText();
    const rid = shownId(roleId);
    const list = Array.isArray(characters) ? characters : [];
    const shown = list.slice(0, s.maxCharacters);

    // 立绘 + 空幕评分：都来自异环工坊（公开接口），挂掉就只是少图/少分，不影响面板本身
    const thumbs = new Map();
    for (const c of shown) {
      const id = str(pick(c, 'id'));
      if (!id) continue;
      const t = await charThumb(id, 68);
      if (t) thumbs.set(str(pick(c, 'name')), t);
    }
    const scores = shown.length ? await buildScoreMap(shown) : new Map();

    if (home) cards.push(await sendCard(ctx, overviewCard({
      home, notes, roleId: rid, generatedAt: stamp, scope,
      snapshotAt: homeAt ? nowText(new Date(homeAt)) : ''
    }), 'overview'));
    if (wantedCharacter) {
      const one = findCharacter(list, wantedCharacter);
      if (one) cards.push(await buildProficiencyCard(ctx, one, roleId, notes, stamp));
    } else if (list.length) {
      cards.push(await sendCard(ctx, charactersCard({
        characters: shown, notes, generatedAt: stamp, roleId: rid, thumbs, scores
      }), 'characters'));
    }
  }
  if (cards.some((c) => c.ok)) {
    // home 里已经有角色数时就不再重复报一遍（"20 个角色 · 角色明细 20 个"很傻）。
    const brief = cardBrief({
      home,
      characterCount: !home && Array.isArray(characters) ? characters.length : 0,
      kind: '练度'
    });
    // content 末尾那句是给模型看的：图已经发出去了，别再把同一份数字复述一遍。
    return {
      content: `${text}\n（这些数据已经画成图片发到聊天里了；除非有人追问某个具体数字，不用再复述一遍。）`,
      _directText: `${brief}${notes.length ? `（${notes.join('；')}）` : ''}`
    };
  }
  return { content: text };
}

async function doLogin(args = {}, opts = {}) {
  const s = settings();
  const action = str(args.action) || 'status';
  const viaCommand = opts.viaCommand === true;

  // ── 手机号与验证码只走群里的口令（指令直达），模型这条路上直接堵死 ──
  // 目的：号码不进模型上下文（也就不会跟着对话发给模型服务商）。
  // 模型看不到 yihuan_bind（清单里 hidden: true），所以它不是"绕过"，是根本没有入口。
  if ((action === 'send' || action === 'verify') && !viaCommand) {
    return {
      content: '绑定手机号不经过大模型上下文，请直接发送这两条口令（建议私聊）：\n'
        + '　/异环登录 <手机号>　→ 发送验证码\n'
        + '　/异环验证 <验证码>　→ 完成绑定\n'
        + '口令由本地插件直接处理，不经过模型。'
    };
  }
  const state = loadState();
  const deviceId = deviceIdOf(state);

  if (action === 'status') {
    const session = sessionOf(state);
    const live = prunePending(state, s);
    if (!session?.accessToken) {
      return { content: '异环/塔吉多还没绑定。请私聊发送 /异环登录 <手机号> → /异环验证 <验证码> 完成绑定。' };
    }
    const pendingText = live ? `\n· 有个等验证码的绑定：${maskPhone(live.phone)}（${agoText(live.sentAt)}发出，${s.pendingTtlMinutes} 分钟内有效）` : '';
    const roleCount = Array.isArray(session.roles) ? session.roles.length : 0;
    const roleText = roleCount > 1
      ? `\n· 异环角色 ${roleCount} 个（当前用 ${session.roleName || '未命名'}）；发 /异环角色 看全部、/异环切换 换号`
      : '';
    const bindText = session.roleAutoBound ? '\n· 绑定账号时已把当前角色设成塔吉多主绑定' : '';
    // 本地有 token ≠ 服务端还认：顺手打一次最便宜的只读鉴权接口（社区签到状态），
    // 把「状态显示已绑定、查询却说过期」这种矛盾当场说清楚。
    let serverLine;
    try {
      await withSession(async (token) => tajiduoRequest('/apihub/api/getSignState', {
        query: { communityId: TAJIDUO_COMMUNITY_YIHUAN }, token
      }));
      serverLine = `\n· 服务端登录态 ✅ 有效（刚校验 ${nowText(new Date())}）`;
    } catch (error) {
      if (error instanceof AuthError) {
        serverLine = `\n· 服务端登录态 ❌ 已失效（${error.message}）\n  → 本地绑定信息还在，但塔吉多不认这个 token 了，发 /异环登录 <手机号> 重绑就能恢复。`;
        writeWorkLog(`status 自检：服务端登录态失效（${error.message}）`);
      } else {
        serverLine = `\n· 服务端登录态没校验成（不是登录态问题，可能只是网络）：${error?.message ?? error}`;
      }
    }
    return {
      content: `已经绑定塔吉多账号：\n· 手机号 ${session.phoneMasked || '(未记录)'}\n`
        + `· 异环角色 ${session.roleName || '(未知)'}（roleId=${shownId(session.roleId || s.roleId) || '未识别'}）${session.serverName ? ` · ${session.serverName}` : ''}`
        + `${roleText}${bindText}`
        + `\n· 塔吉多 uid ${shownId(session.centerUid) || '-'}\n· 绑定时间 ${session.boundAt ? nowText(new Date(session.boundAt)) : '未知'}${pendingText}`
        + serverLine
        + '\n（本机只存打码后的手机号；token 存在本机 data\\yihuan\\state.json，不发往任何第三方）'
    };
  }

  if (action === 'logout') {
    // 解绑要**彻底**：登录态 + 面板缓存一起清，别把号的面板数据留在磁盘上
    const next = { deviceId: state.deviceId };
    saveState(next);
    let purged = false;
    try { fs.rmSync(currentCacheFile(), { force: true }); purged = true; } catch { /* 删不掉就算了，下面如实说 */ }
    writeWorkLog(`login 解绑（登录态已清除，缓存${purged ? '已清' : '清理失败'}）`);
    return { content: `已经把本机的异环/塔吉多登录态清掉了${purged ? '，面板缓存也一起删了' : '（缓存文件没删掉，可以手动删 data\\yihuan\\cache.json）'}。要再查练度得重新绑定。` };
  }

  if (action === 'set_role') {
    const roleId = str(args.role_id);
    if (!/^\d{6,}$/.test(roleId)) return { content: 'role_id 看起来不像游戏角色 ID（应该是一串长数字）。', isError: true };
    const next = { ...state };
    next.session = { ...(sessionOf(state) || {}), roleId };
    saveState(next);
    writeWorkLog(`login 手动设定 roleId=${shownId(roleId)}`);
    return { content: `已经把 roleId 设为 ${roleId}，下次查练度就用它。` };
  }

  // ── 角色列表 / 换号 / 设主绑定 / 诊断（v1.3.2）──────────────────────────────
  const needSession = ['roles', 'switch_role', 'bind_main', 'diagnose'];
  if (needSession.includes(action)) {
    const session = sessionOf(state);
    if (!session?.accessToken) {
      return { content: '还没绑定账号，先发 /异环登录 <手机号> → /异环验证 <验证码>。', isError: true };
    }
    const currentRole = str(session.roleId) || str(s.roleId);

    if (action === 'roles') {
      let found;
      try {
        found = await discoverRole(session, deviceId, { autoBind: false });
      } catch (error) {
        return { content: `拉角色列表失败：${error?.message ?? error}`, isError: true };
      }
      const roles = Array.isArray(found.roles) ? found.roles : [];
      if (!roles.length) {
        return {
          content: `这个塔吉多账号下没查到异环角色（接口：${(found.tried || []).join(' ')}）。\n`
            + '去塔吉多 App「我的 → 绑定角色」绑一次异环角色，再发 /异环登录 重登；或者直接 /异环设置role <roleId>。',
          isError: true
        };
      }
      const lines = [`异环角色 ${roles.length} 个：`];
      roles.forEach((r, i) => {
        const mark = String(r.roleId) === String(currentRole) ? ' ← 当前用的' : (String(r.roleId) === String(found.bindRoleId) ? '（塔吉多主绑定）' : '');
        lines.push(`${i + 1}. ${r.roleName || '(无名)'}　roleId=${shownId(r.roleId)}${mark}`);
      });
      lines.push('换号：/异环切换 <序号或 roleId>；想把某个角色设成塔吉多主绑定：先切过去再发 /异环主绑定。');
      writeWorkLog(`login 列角色 ${roles.length} 个（当前 ${shownId(currentRole)}）`);
      return { content: lines.join('\n') };
    }

    if (action === 'switch_role') {
      const key = str(args.role_id);
      if (!key) return { content: '用法：/异环切换 2（序号）或 /异环切换 123456789012（roleId）。', isError: true };
      let roles = Array.isArray(session.roles) ? session.roles : [];
      if (!roles.length) {
        try {
          const found = await discoverRole(session, deviceId, { autoBind: false });
          roles = found.roles || [];
        } catch { /* 拉不到就只按 roleId 处理 */ }
      }
      const byIndex = /^\d{1,2}$/.test(key) ? roles[Number(key) - 1] : null;
      const hit = byIndex || roles.find((r) => String(r.roleId) === key) || (/^\d{6,}$/.test(key) ? { roleId: key, roleName: '' } : null);
      if (!hit) return { content: `没找到「${key}」这个角色。发 /异环角色 看看有哪些。`, isError: true };
      const next = { ...state };
      next.session = { ...session, roleId: hit.roleId, roleName: hit.roleName || session.roleName, updatedAt: Date.now() };
      saveState(next);
      try { fs.rmSync(currentCacheFile(), { force: true }); } catch { /* 清理旧缓存失败不阻断切号 */ }
      writeWorkLog(`login 切换角色 -> ${shownId(hit.roleId)}`);
      return { content: `已切到 ${hit.roleName || '(无名)'}（roleId=${shownId(hit.roleId)}）。之后的练度/抽卡都按这个号查。` };
    }

    if (action === 'bind_main') {
      const target = str(args.role_id) || currentRole;
      if (!target) return { content: '还不知道要绑哪个角色，先发 /异环角色 看一眼。', isError: true };
      if (args.confirm !== true && String(args.confirm) !== 'true') {
        return { content: `会在塔吉多里把 roleId=${shownId(target)} 设成异环的**主绑定角色**（顺带推进 bind_role 日任务）。确认的话发：/异环主绑定` };
      }
      try {
        const ok = await bindMainRole(session.accessToken, GAME_ID_YIHUAN, target, deviceId);
        const next = { ...state };
        next.session = { ...session, bindRoleId: ok ? target : session.bindRoleId };
        saveState(next);
        writeWorkLog(`login 设主绑定 role=${shownId(target)} 结果=${ok ? '成功' : '服务端未确认'}`);
        return { content: ok ? `已经把 roleId=${shownId(target)} 设成塔吉多主绑定角色。` : '请求发出去了，但服务端没回成功，可能这个角色已经绑过或接口有限制。' };
      } catch (error) {
        writeWorkLog(`login 设主绑定失败 :: ${str(error?.message).slice(0, 80)}`);
        return { content: `设主绑定失败：${error?.message ?? error}`, isError: true };
      }
    }

    if (action === 'diagnose') {
      // 只把「结构与打码值」写进日志，不进群、不进模型上下文
      const lines = [];
      const probe = async (label, fn) => {
        try {
          const v = await fn();
          lines.push(`${label}: OK ${JSON.stringify(summarizeShape(v)).slice(0, 900)}`);
        } catch (error) {
          lines.push(`${label}: FAIL ${str(error?.message).slice(0, 120)}`);
        }
      };
      await probe('getGameRoles', () => fetchGameRoles(session.accessToken, GAME_ID_YIHUAN, deviceId));
      await probe('getGameBindRole', () => tajiduoRequest('/apihub/api/getGameBindRole', {
        query: { uid: session.centerUid, gameId: GAME_ID_YIHUAN }, token: session.accessToken
      }));
      await probe('getGameRecordCard', () => fetchRecordCards(session.accessToken, session.centerUid, deviceId));
      await probe('roleHome', () => fetchRoleHome(session.accessToken, currentRole, deviceId));
      writeWorkLog(`login 诊断（role=${shownId(currentRole)} tgdUid=${shownId(session.centerUid)}）\n${lines.join('\n')}`);
      return { content: `诊断跑完了：结果（结构 + 打码值）已经写进查询日志，不会发到群里。当前角色 roleId=${shownId(currentRole)}。` };
    }
  }

  if (action === 'send') {
    const curAct = getActiveActor();
    if (curAct && !isOwnerNow({}, curAct) && !canAddUser()) {
      return { content: `这台机器上已经绑了 ${settings().maxUsers} 个号了（上限可改），暂时不再接受新绑定。`, isError: true };
    }
    const phone = str(args.phone).replace(/\D/g, '');
    if (s.areaCodeId === '1' && !/^1\d{10}$/.test(phone)) {
      return { content: `手机号看起来不对（${phone ? maskPhone(phone) : '空'}）。给我 11 位的大陆手机号，或者改技能的「区号 ID」设置。`, isError: true };
    }
    if (phone.length < 6) return { content: '手机号是空的或太短，发不了验证码。', isError: true };
    let sendInfo = null;
    try {
      sendInfo = await laohuSendCode(phone, s.areaCodeId, deviceId);
    } catch (error) {
      writeWorkLog(`login 发验证码失败 ${maskPhone(phone)} :: ${error?.message ?? error}`);
      return { content: `发验证码失败：${error?.message ?? error}`, isError: true };
    }
    const next = { ...state, deviceId };
    // pending 里必须留一次完整手机号（下一步登录要用），但设了 TTL：
    // 过期即删，绑成功后立刻删，解绑也删 —— 不让号码长期躺在磁盘上。
    next.pending = { phone, areaCodeId: s.areaCodeId, sentAt: Date.now() };
    saveState(next);
    writeWorkLog(`login 已发验证码 ${maskPhone(phone)}（服务端：${sendInfo?.message || 'ok'}；pending ${s.pendingTtlMinutes} 分钟过期）`);
    return {
      content: `验证码已经发到 ${maskPhone(phone)} 了${sendInfo?.message ? `（服务端回：${sendInfo.message}）` : ''}。`
        + `收到后 ${s.pendingTtlMinutes} 分钟内告诉我那几位数字，我拿它登录并绑定。`
    };
  }

  if (action === 'verify') {
    const code = str(args.code).replace(/\D/g, '');
    const pending = prunePending(state, s);
    const phone = str(args.phone).replace(/\D/g, '') || str(pending?.phone).replace(/\D/g, '');
    if (!phone) {
      return {
        content: `没有正在进行的绑定（发码记录超过 ${s.pendingTtlMinutes} 分钟会自动清掉，手机号不在本机留存）。请重新发一次验证码：给手机号，我调 action=send。`,
        isError: true
      };
    }
    if (!/^\d{4,8}$/.test(code)) return { content: '验证码看起来不对（应该是几位数字）。', isError: true };

    const areaCodeId = str(pending?.areaCodeId) || s.areaCodeId;
    let laohu;
    try {
      // 参考实现会先做一次 checkPhoneCaptcha 再登录；失败就直接上报（不改动验证码状态）
      await laohuCheckCode(phone, areaCodeId, code, deviceId);
      laohu = await laohuLoginBySms(phone, areaCodeId, code, deviceId);
    } catch (precheckError) {
      // 预校验失败有可能是这条短信本来就不需要预校验，再直接登录一次（同一个码，不重复发短信）
      try {
        laohu = await laohuLoginBySms(phone, areaCodeId, code, deviceId);
      } catch (error) {
        const reason = error?.message ?? precheckError?.message ?? error;
        writeWorkLog(`login 验证失败 ${maskPhone(phone)} :: ${reason}`);
        return { content: `短信验证码登录没成功：${reason}。可以让我重发一次验证码再试。`, isError: true };
      }
    }

    let session;
    try {
      session = await tajiduoUserCenterLogin(laohu.token, laohu.userId, deviceId);
    } catch (error) {
      writeWorkLog(`login 换塔吉多登录态失败 ${maskPhone(phone)} :: ${error?.message ?? error}`);
      return { content: `老虎账号登录成功了，但换塔吉多登录态失败：${error?.message ?? error}`, isError: true };
    }

    // 认一下异环 roleId（v1.3.2：角色列表 → 主绑定 → 战绩卡 三路合并，见 discoverRole）
    let found = { roleId: '', roleName: '', serverName: '', roles: [], bindRoleId: '', autoBound: false, tried: [] };
    try {
      found = await discoverRole(session, deviceId, { autoBind: s.autoBindMainRole !== false });
    } catch (error) {
      warn(`认 roleId 失败（不影响登录本身）：${error?.message ?? error}`);
    }
    // v1.8.2：只有“同一个塔吉多账号（centerUid 一致）”且“旧 roleId 确实在该账号的角色列表里”时，
    // 才沿用之前选好的角色；否则一律采用本次登录刚认出的角色，避免把残留的别人 roleId 带进新登录态。
    const prevSess = sessionOf(state);
    const sameAccount = !prevSess?.centerUid || !session.centerUid
      || str(prevSess.centerUid) === str(session.centerUid);
    const prevRoleCandidate = sameAccount ? (str(prevSess?.roleId) || str(s.roleId)) : '';
    const foundRoles = Array.isArray(found.roles) ? found.roles : [];
    const prevBelongsHere = !!prevRoleCandidate && (
      foundRoles.length > 0
        ? foundRoles.some((r) => str(r.roleId) === prevRoleCandidate)
        : (!!found.roleId && prevRoleCandidate === found.roleId)
    );
    const keepPrev = sameAccount && prevBelongsHere;
    const roleId = keepPrev ? prevRoleCandidate : (found.roleId || prevRoleCandidate || '');
    const matchedInFound = foundRoles.find((r) => str(r.roleId) === roleId);
    const roleName = matchedInFound?.roleName
      || (keepPrev ? (str(prevSess?.roleName) || found.roleName) : found.roleName);

    const next = { deviceId };
    next.session = {
      ...session,
      laohuToken: laohu.token,
      laohuUserId: laohu.userId,
      phoneMasked: maskPhone(phone),
      roleId,
      roleName,
      serverName: found.serverName || '',
      roles: found.roles,
      bindRoleId: found.bindRoleId || '',
      roleAutoBound: found.autoBound === true,
      updatedAt: Date.now(),
      boundAt: Date.now()
    };
    saveState(next);
    if (str(prevSess?.roleId) && str(prevSess.roleId) !== roleId) {
      try { fs.rmSync(currentCacheFile(), { force: true }); } catch { /* ignore */ }
    }
    // v1.6.0：第一次绑定的人认作主人（后面「只给主人用」的口令按这个判断）
    try {
      const own = loadState();
      const la = getLastActor();
      if (!own.ownerId && la?.id) {
        own.ownerId = la.id;
        saveState(own);
        writeWorkLog(`login 记录主人 QQ=${la.id}`);
      }
    } catch { /* 记不上不影响绑定 */ }
    writeWorkLog(`login 绑定成功 ${maskPhone(phone)} role=${shownId(roleId) || '(未识别)'} 角色数=${found.roles?.length ?? 0} 自动主绑定=${found.autoBound ? '是' : '否'} 认号路径[${(found.tried || []).join(' ')}] tgdUid=${shownId(session.centerUid)}`);

    // 绑定成功 = 新的登录态：把自动签到的「等重绑」标记清掉，并顺手把今天的社区签到补上
    try {
      const fresh = loadState();
      fresh.autoSign = { ...(fresh.autoSign || {}), needsRebind: false, attempts: 0, lastAttemptAt: 0 };
      saveState(fresh);
    } catch { /* 清标记失败不影响绑定 */ }
    let autoSignNote = '';
    try {
      const auto = await runCommunityAutoSign('after-bind');
      if (auto.ok && auto.skipped === 'already') autoSignNote = '· 今天的社区/游戏签到之前已经签过了';
      else if (auto.ok) autoSignNote = `· 顺手把今天的签到做了（${auto.message || '社区 + 游戏'}）${auto.reward ? `：${auto.reward}` : ''}`;
      else if (auto.skipped === 'no-session') autoSignNote = '';
      else autoSignNote = `· 今天的自动签到没做成（${str(auto.message).slice(0, 60)}），明天 00:01 我会再试`;
    } catch { /* 自动签到失败不该影响绑定结果 */ }

    const lines = [
      '绑定成功 🎉',
      `· 手机号 ${maskPhone(phone)}`,
      `· 塔吉多 uid ${shownId(session.centerUid)}`,
      `· 异环角色 ${roleName || '(未识别)'}${roleId ? `（roleId=${shownId(roleId)}）` : ''}`
    ];
    if (Array.isArray(found.roles) && found.roles.length > 1) {
      lines.push(`· 这个号在异环下有 ${found.roles.length} 个角色，我先用「${roleName || found.roles[0].roleName}」：`);
      for (const r of found.roles.slice(0, 6)) lines.push(`   - ${r.roleName || '(无名)'}（${shownId(r.roleId)}）`);
      lines.push('   想换号就发 /异环切换 <roleId 或序号>');
    }
    if (found.autoBound) lines.push('· 已顺手把「' + (roleName || '这个角色') + '」设成塔吉多主绑定角色');
    if (autoSignNote) lines.push(autoSignNote);
    if (!roleId) {
      lines.push('· 没认出 roleId：这个塔吉多账号下没有异环角色，或者角色列表接口没返回。');
      lines.push('  如果确定有号，去塔吉多 App「我的 → 绑定角色」绑一次异环角色，再发 /异环登录 重新登一遍即可；');
      lines.push('  也可以直接把 roleId 发我：/异环设置role <数字>。');
    }
    lines.push('现在可以直接问我练度了（总览 / 某个角色的弧盘和空幕搭配都能查）。');
    return { content: lines.join('\n') };
  }

  return { content: `不认识的 action「${action}」。能用的是：send / verify / status / logout / set_role。`, isError: true };
}

/**
 * 绑定口令的入口（清单 commandRoute → yihuan_bind，hidden + ownerOnly）：
 *   /异环登录 <手机号>   → 发验证码
 *   /异环验证 <验证码>   → 完成绑定
 *   /异环登录状态        → 看绑定状态
 *
 * 这条路由的核心指令直达执行，**不经过模型**（orchestrator 里 session.model 会写成
 * "(指令直达·未调用模型)"），所以手机号不会被塞进提示词、也就不会随对话发给模型服务商。
 * 参数从 ctx.commandRoute.args 拿（工具被直接调用时参数是空的，只有这里带着原文）。
 */
async function doBindCommand(ctx = {}) {
  const route = ctx?.commandRoute || {};
  const command = str(route.command);
  const arg = str(route.args);
  const first = arg.split(/\s+/).filter(Boolean)[0] || '';
  // v1.7.0：命令表里每组带 action（send/verify/status/roles/switch_role/bind_main/set_role/multi/diagnose），
  // 新加的别名只要挂在同组就直接走同一动作，不用再在下面猜正则。找不到就退回老的正则判断。
  const action = str(commandGroupOf(command)?.action);

  if (action === 'multi' || (!action && /多人/.test(command))) {
    return await guarded(ctx, async () => {
      const next = /^(开|开启|on|true|1)$/i.test(first) ? true : (/^(关|关闭|off|false|0)$/i.test(first) ? false : null);
      const st = loadState();
      if (next === null) {
        return {
          content: `【多用户】现在${multiUserOn() ? '允许' : '不允许'}其他人绑定自己的号使用`
            + `（已绑 ${listUserActors().length} / 上限 ${settings().maxUsers} 个）。\n`
            + '切换：/异环多人 开 或 /异环多人 关（只给主人）'
        };
      }
      st.multiUser = next;
      const la = getLastActor();
      const act = getActiveActor();
      if (!st.ownerId && (la?.id || actorOf(ctx).id)) st.ownerId = la?.id || actorOf(ctx).id;
      saveState(st);
      writeWorkLog(`多用户开关 -> ${next ? '开' : '关'}（by ${act?.id || 'owner'}）`);
      return { content: next
        ? '已允许其他人绑定自己的塔吉多账号使用这些功能：他们发 /异环登录 <手机号> → /异环验证 <验证码> 就行，各自的数据互不影响。'
        : '已关闭：现在只有主人能用（其他人发指令会被告知"只开放给主人"）。' };
    }, { ownerOnly: true });
  }
  if (action === 'status' || (!action && /状态/.test(command))) return await doLogin({ action: 'status' }, { viaCommand: true });
  if (action === 'diagnose' || (!action && /诊断/.test(command))) return await guarded(ctx, () => doLogin({ action: 'diagnose' }, { viaCommand: true }), { ownerOnly: true });
  if (action === 'roles' || (!action && /角色列表|角色一览|有哪些角色|角色$/.test(command))) return await doLogin({ action: 'roles' }, { viaCommand: true });
  if (action === 'switch_role' || (!action && /切换/.test(command))) {
    if (!first) return { content: '用法：/异环切换 2（角色列表里的序号）或 /异环切换 123456789012。发 /异环角色 看列表。', isError: true };
    return await doLogin({ action: 'switch_role', role_id: first }, { viaCommand: true });
  }
  if (action === 'bind_main' || (!action && /主绑定/.test(command))) {
    return await guarded(ctx, () => doLogin({ action: 'bind_main', confirm: !!first && first === 'confirm' }, { viaCommand: true }), { ownerOnly: true });
  }
  if (action === 'set_role' || (!action && /设置role/i.test(command))) {
    if (!first) return { content: '用法：/异环设置role 123456789012', isError: true };
    return await guarded(ctx, () => doLogin({ action: 'set_role', role_id: first }, { viaCommand: true }), { ownerOnly: true });
  }
  if (action === 'verify' || (!action && /验证/.test(command))) {
    if (!first) {
      return { content: '用法：/异环验证 <收到的短信验证码>，例如 /异环验证 123456。', isError: true };
    }
    return await doLogin({ action: 'verify', code: first }, { viaCommand: true });
  }
  if (!first) {
    return { content: '用法：/异环登录 <手机号>，例如 /异环登录 13800000000。（这条口令不经过模型，号码不会进提示词）', isError: true };
  }
  return await doLogin({ action: 'send', phone: first }, { viaCommand: true });
}

/** 临时用某个 token 发一次请求（绑定时认 roleId 用，不进 session）。 */async function withTempToken(fn, token, deviceId) {
  tajiduoRequest.deviceId = deviceId;
  return await fn(token);
}

// ─────────────────────────────── 抽卡：doGacha ───────────────────────────────

async function doGacha(args = {}, ctx = null) {
  const s = settings();
  const started = Date.now();
  const state = loadState();
  const session = sessionOf(state);
  if (!session?.accessToken) {
    writeWorkLog('gacha 未绑定');
    return {
      content: '还没绑定异环/塔吉多账号，看不到抽卡记录。绑定走群里的口令：/异环登录 <手机号> → /异环验证 <验证码>。',
      isError: true
    };
  }
  const deviceId = deviceIdOf(state);
  const roleId = str(args.role_id) || s.roleId || str(session.roleId);
  const records = Math.round(clampNum(args.records, 3, 1, 10));

  try {
    const summary = await withSession((t) => fetchGachaSummary(t, deviceId));

    // 名字映射：先用角色面板缓存；没有就顺手拉一次（面板数据本来也要缓存）
    const cache = loadCache();
    let characters = roleId ? cacheGet(cache, 'characters', roleId, s.characterTtlMinutes) : null;
    if (!Array.isArray(characters) || !characters.length) {
      try {
        if (roleId) {
          characters = await withSession((t) => fetchCharacters(t, roleId, deviceId));
          cachePut(cache, 'characters', roleId, characters);
        }
      } catch (error) {
        writeWorkLog(`gacha 取名映射失败 :: ${str(error?.message).slice(0, 60)}`);
      }
    }
    const nameMap = buildNameMap(characters || []);
    const pools = pick(summary, 'gachaDetails', 'gachadetails', 'pools');
    const poolCount = Array.isArray(pools) ? pools.length : 0;
    const text = renderGacha(summary, nameMap, records);
    writeWorkLog(`gacha OK role=${shownId(roleId)} 卡池数=${poolCount} 映射名=${nameMap.size} 耗时=${Date.now() - started}ms 输出=${text.length}字`);

    if (args.card !== false && canSendCard(ctx)) {
      // 抽卡总结卡：按角色逐条（立绘 + 第几抽 + 红黄绿条 + 欧非徽章），版式对齐异环工坊。
      const index = await yhIndexSafe();
      const cardPools = await buildGachaSummaryCardData(summary, nameMap, index);
      const totalDraws = cardPools.reduce((a, p) => a + (Number(p.drawCount) || 0), 0);
      const totalFive = cardPools.reduce((a, p) => a + (Number(p.rareCount) || 0), 0);
      const gTitle = luck.globalLuckTitle(cardPools.map((p) => ({
        tab: p.tab, drawCount: p.drawCount, rareCount: p.rareCount, average: p.average
      })));
      const shot = await sendCard(ctx, gachaSummaryCard({
        profile: {
          // 抽卡接口本身不返回角色名，缺了就从面板缓存里补（同一个 roleId 的总览）
          name: str(pick(summary, 'rolename', 'roleName', 'role_name')) || (() => {
            try {
              const homeCached = roleId ? cacheGet(loadCache(), 'roleHome', roleId, 24 * 60) : null;
              return str(pick(homeCached, 'rolename', 'roleName', 'name'));
            } catch { return ''; }
          })(),
          uid: shownId(str(pick(summary, 'roleid', 'roleId'))),
          updated: nowText()
        },
        globalTitle: gTitle,
        totals: {
          draws: totalDraws,
          five: totalFive,
          cost: 160 * totalDraws,
          avg: totalFive ? (totalDraws / totalFive).toFixed(1) : '--'
        },
        pools: cardPools,
        notes: ['立绘与词条口径来自异环工坊/塔吉多 CDN', '数据来自塔吉多抽卡缓存'],
        generatedAt: nowText()
      }), 'gacha');
      if (shot.ok) {
        return {
          content: `${text}\n（抽卡总结已经画成图片发到聊天里了；不用再把这些数字复述一遍。）`,
          _directText: `抽卡图发你了：${gTitle.name}（${totalDraws} 抽 · ${totalFive} 金）`
        };
      }
    }
    return { content: text };
  } catch (error) {
    const isAuth = error instanceof AuthError;
    writeWorkLog(`gacha 失败 ${isAuth ? 'AUTH' : 'ERR'} ${error?.message ?? error}（${Date.now() - started}ms）`);
    return {
      content: isAuth
        ? `看抽卡记录失败：${error.message}。需要重新绑定（群里发 /异环登录 <手机号>）。`
        : `看抽卡记录时出错：${error?.message ?? error}`,
      isError: true
    };
  }
}

// ─────────────────────────────── 签到：doSign ───────────────────────────────
//
// 一次签到要做两件事，分开报，不要混成一句：
//   ① 塔吉多社区/App 签到（communityId=2）——给社区经验和塔塔币
//   ② 异环游戏签到（gameId=1289，要 roleId）——给游戏内物品
// 先查状态再签，已签就不重复打接口（服务端也会挡，但少一次请求少一次风控概率）。
// 奖励来源按可信度排序：签到接口自己返回的 reward/message → 今日 reward_records → 奖励表。

// ─────────────────────────── 自动签到（社区每日）───────────────────────────
//
// 需求：每天 00:01 自动把塔吉多社区签到做掉，不用人喊。
//
// 实现要点（都踩过坑才这么写）：
//   · 宿主没有给 Skill 定时器/推送 API（createSkillApi 只有 registerTool/config/log/...），
//     所以自己用 setInterval 每分钟 tick 一次：到点就签，错过（关机/睡眠）就在下次 tick 补。
//   · tick 里先比较「现在 ≥ 当天 HH:MM」+「今天还没成功过」，所以睡眠唤醒、跨天、重启都能自愈，
//     不需要算 setTimeout 的精确毫秒（那个一睡就废）。
//   · 失败重试有节奏：30 分钟一次、每天最多 5 次，避免接口抽风时把风控喂饱。
//   · 跟 /异环签到 做同样的事：社区签到（社区经验/塔塔币）+ 游戏签到（每天一次免费领取）；各自先查状态再签，已签不重复。
//   · 结果只写日志 + state，不主动发群：宿主没给 Skill 发消息的入口，
//     下次有人说话 / 发 /异环签到 时会把「今天 00:01 自动签过了」一并报出来。

let autoSignTimer = null;
let autoSignBootTimer = null;
let autoSignRunning = false;

function pad2(x) {
  return String(x).padStart(2, '0');
}

function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseAutoTime(text) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(str(text));
  if (!m) return { h: 0, m: 1 };
  return { h: Number(m[1]), m: Number(m[2]) };
}

/** 开关：state 里的手动覆盖优先于设置里的默认值（设置面板改起来要重启，口令改立即生效）。 */
function autoSignEnabledNow() {
  const st = loadState();
  const ov = st?.autoSign?.enabled;
  if (typeof ov === 'boolean') return ov;
  return settings().autoSignEnabled !== false;
}

function recordAutoSign(patch) {
  const st = loadState();
  st.autoSign = { ...(st.autoSign || {}), ...patch, updatedAt: Date.now() };
  saveState(st);
  return st.autoSign;
}

/**
 * 跑一次社区签到。已经签过就只记录不重复打接口。
 * @returns {Promise<{ok:boolean, skipped?:string, reward?:string, message?:string}>}
 */
async function runCommunityAutoSign(reason = 'schedule') {
  if (autoSignRunning) return { ok: false, skipped: 'running' };
  autoSignRunning = true;
  const today = dayKey();
  try {
    const st = loadState();
    const session = sessionOf(st);
    if (!session?.accessToken) {
      writeWorkLog(`autosign 跳过（未绑定）reason=${reason}`);
      return { ok: false, skipped: 'no-session' };
    }
    const deviceId = deviceIdOf(st);
    const s = settings();
    const parts = [];   // 社区 / 游戏 各自的结果，最后拼一句
    const rewards = [];

    // ① 塔吉多社区签到（社区经验 + 塔塔币）
    let communityState = null;
    try {
      communityState = await withSession((t) => fetchCommunitySignState(t, TAJIDUO_COMMUNITY_YIHUAN, deviceId));
    } catch (error) {
      writeWorkLog(`autosign 社区状态查询失败 :: ${str(error?.message).slice(0, 60)}`);
    }
    if (communityState === true) {
      parts.push('社区已签');
    } else {
      const res = await withSession((t) => communitySignIn(t, TAJIDUO_COMMUNITY_YIHUAN, deviceId));
      const reward = extractSignReward(res) || (() => {
        const exp = numOf(pick(res, 'exp', 'experience'));
        const coin = numOf(pick(res, 'goldCoin', 'goldcoin', 'coin'));
        const bits = [];
        if (exp) bits.push(`社区经验 ${exp}`);
        if (coin) bits.push(`塔塔币 ${coin}`);
        return bits.join(' · ');
      })();
      if (reward) rewards.push(`社区 ${reward}`);
      parts.push('社区 ✅');
    }

    // ② 异环游戏签到（和 /异环签到 一样，每天一次免费领取）
    const roleId = str(session.roleId) || str(s.roleId);
    if (roleId) {
      let gameState = null;
      try {
        gameState = await withSession((t) => fetchGameSignState(t, GAME_ID_YIHUAN, deviceId));
      } catch (error) {
        writeWorkLog(`autosign 游戏状态查询失败 :: ${str(error?.message).slice(0, 60)}`);
      }
      const todaySigned = pick(gameState, 'todaySign', 'todaysign');
      if (todaySigned === true || String(todaySigned) === 'true') {
        parts.push('游戏已签');
      } else {
        try {
          const res = await withSession((t) => gameSignIn(t, roleId, GAME_ID_YIHUAN, deviceId));
          const reward = extractSignReward(res);
          if (reward) rewards.push(`游戏 ${reward}`);
          parts.push('游戏 ✅');
        } catch (error) {
          parts.push('游戏 ❌');
          writeWorkLog(`autosign 游戏签到失败 :: ${str(error?.message).slice(0, 80)}`);
        }
      }
    } else {
      parts.push('游戏跳过（无 roleId）');
    }

    const message = parts.join(' · ');
    const reward = rewards.join('；');
    const allDone = !parts.some((p) => p.includes('❌'));
    recordAutoSign({ lastDay: today, lastAt: Date.now(), ok: allDone, message, reward, attempts: 0, reason, needsRebind: false });
    writeWorkLog(`autosign ${allDone ? '✅' : '⚠️'} ${today} ${message}${reward ? ` 奖励=${reward}` : ''}（reason=${reason}）`);
    return { ok: allDone, reward, message, skipped: allDone && parts.every((p) => p.includes('已签')) ? 'already' : undefined };
  } catch (error) {
    const st = loadState();
    const prev = st.autoSign || {};
    const attempts = (Number(prev.attempts) || 0) + 1;
    const isAuth = error instanceof AuthError;
    recordAutoSign({
      // 登录态失效 = 今天这件事做不成了：按"今天已处理"记，熔断所有在跑的实例
      // （旧实例只认 lastDay + ok，不写这个它们会每分钟重试一次刷日志）
      lastDay: isAuth ? today : (prev.lastDay === today ? today : prev.lastDay || ''),
      lastAttemptAt: Date.now(),
      ok: isAuth ? true : false,
      needsRebind: isAuth ? true : Boolean(prev.needsRebind),
      message: isAuth
        ? '登录态失效，今天的自动签到暂停（重新绑定后立刻补签）'
        : str(error?.message ?? error).slice(0, 120),
      attempts: isAuth ? 0 : attempts
    });
    writeWorkLog(`autosign ❌ 失败（第 ${attempts} 次${isAuth ? '，登录态失效，暂停自动签到' : ''}）:: ${str(error?.message).slice(0, 100)}`);
    return { ok: false, message: str(error?.message ?? error) };
  } finally {
    autoSignRunning = false;
  }
}

/** 每分钟看一眼：到点了、今天还没成就签；失败要隔 30 分钟再试。 */
async function autoSignTick() {
  try {
    // v1.6.0：多用户时每个已绑定的号各跑一遍（主人的 state.json + users/*.json）
    const actors = [null, ...listUserActors()];
    for (const actor of actors) {
      await withActor(actor, () => autoSignTickForCurrent());
    }
  } catch (error) {
    warn(`autosign tick 异常：${error?.message ?? error}`);
  }
}

/** 只针对"当前身份"的自动签到判断。 */
async function autoSignTickForCurrent() {
  try {
    if (!autoSignEnabledNow()) return;
    const st = loadState();
    if (!sessionOf(st)?.accessToken) return;
    const { h, m } = parseAutoTime(settings().autoSignTime);
    const now = new Date();
    const target = new Date(now);
    target.setHours(h, m, 0, 0);
    if (now < target) return;                    // 还没到点

    const today = dayKey(now);
    const last = st.autoSign || {};
    if (last.needsRebind) return;                    // 登录态失效：等重新绑定再说
    if (last.lastDay === today && last.ok) return;   // 今天已经成了
    const attempts = Number(last.attempts) || 0;
    if (attempts >= 5) return;                       // 今天试太多次了，明天再说
    if (last.lastAttemptAt && Date.now() - Number(last.lastAttemptAt) < 30 * 60_000) return;  // 失败退避 30 分钟

    await runCommunityAutoSign(last.lastDay === today ? 'retry' : 'catchup');
  } catch (error) {
    warn(`autosign tick 异常：${error?.message ?? error}`);
  }
}

const AUTOSIGN_GLOBAL_KEY = '__yihuan_panel_autosign__';

function startAutoSignWatcher() {
  // 热重载路径不保证调用 dispose（loader 里有一条"保留旧实例"的分支），
  // 所以用 globalThis 上的句柄把上一个实例的定时器掐掉，否则每分钟会有 N 个实例一起 tick
  try {
    const prev = globalThis[AUTOSIGN_GLOBAL_KEY];
    if (prev?.timer) clearInterval(prev.timer);
    if (prev?.boot) clearTimeout(prev.boot);
  } catch { /* ignore */ }
  if (autoSignTimer) return;
  // unref：定时器不该把宿主进程钉住（Electron 退出时别等我们）
  autoSignTimer = setInterval(() => { void autoSignTick(); }, 60_000);
  autoSignTimer.unref?.();
  // 启动 5 秒后先跑一次：关机/重启错过了 00:01 也能补上
  autoSignBootTimer = setTimeout(() => { void autoSignTick(); }, 5_000);
  autoSignBootTimer.unref?.();
  try { globalThis[AUTOSIGN_GLOBAL_KEY] = { timer: autoSignTimer, boot: autoSignBootTimer, at: Date.now(), version: BUILD_TAG }; } catch { /* ignore */ }
  {
    const key = '__yihuan_panel_autosign_log_at__';
    const prev = Number(globalThis[key] || 0);
    if (Date.now() - prev > 10 * 60_000) {
      globalThis[key] = Date.now();
      log(`异环自动签到已挂上：每天 ${settings().autoSignTime}（社区 + 游戏；错过会在下次启动/每分钟 tick 补）`);
    }
  }
}

function stopAutoSignWatcher() {
  if (autoSignTimer) { clearInterval(autoSignTimer); autoSignTimer = null; }
  if (autoSignBootTimer) { clearTimeout(autoSignBootTimer); autoSignBootTimer = null; }
}

function renderAutoSignStatus() {
  const st = loadState();
  const cfgNow = settings();
  const enabled = autoSignEnabledNow();
  const last = st.autoSign || {};
  const { h, m } = parseAutoTime(cfgNow.autoSignTime);
  const next = new Date();
  next.setHours(h, m, 0, 0);
  if (next <= new Date()) next.setDate(next.getDate() + 1);

  const lines = [
    `【异环自动签到】${enabled ? '开着' : '关着'}（每天 ${pad2(h)}:${pad2(m)} 自动签到：社区 + 游戏）`,
    `· 下次执行：${nowText(next)}`
  ];
  if (!sessionOf(st)?.accessToken) lines.push('· 还没绑定账号，自动签到不会跑（发 /异环登录 + /异环验证）');
  if (last.lastAt) {
    const mark = last.needsRebind ? '⏸' : (last.ok ? '✅' : '❌');
    lines.push(`· 上次执行：${nowText(new Date(Number(last.lastAt)))} ${mark} ${last.message || ''}${last.reward ? `（${last.reward}）` : ''}`);
  } else {
    lines.push('· 还没执行过');
  }
  if (last.lastAttemptAt && last.ok === false) {
    lines.push(`· 上次失败尝试：${nowText(new Date(Number(last.lastAttemptAt)))}，今天已试 ${Number(last.attempts) || 0} 次`);
  }
  if (last.needsRebind) {
    lines.push('· ⚠️ 登录态已失效，自动签到暂时停着；发 /异环登录 + /异环验证 重新绑定后会自动恢复，并当场补签今天');
  }
  lines.push('· 内容跟 /异环签到 一样：塔吉多社区 + 异环游戏签到；错过 00:01 会在下次启动/每分钟检查时补上');
  lines.push('· 想关掉：/异环自动签到 关；想改时间：技能设置里「自动签到时间」');
  return lines.join('\n');
}

function setAutoSignEnabled(on) {
  const st = loadState();
  st.autoSign = { ...(st.autoSign || {}), enabled: on === true };
  saveState(st);
  writeWorkLog(`autosign 开关 -> ${on ? '开' : '关'}`);
  return { content: `自动签到已${on ? '打开' : '关闭'}。${on ? `每天 ${settings().autoSignTime} 会自动做社区签到。` : ''}` };
}

async function doSign(args = {}, ctx = null) {
  const s = settings();
  const mode = ['sign', 'status', 'rewards', 'resign', 'auto'].includes(str(args.action)) ? str(args.action) : 'sign';
  const started = Date.now();

  // 自动签到：只看状态 / 开关（不涉及塔吉多接口，没绑定也能看）
  if (mode === 'auto') {
    if (args.on === true || String(args.on) === 'true' || String(args.on) === '开') return setAutoSignEnabled(true);
    if (args.on === false || String(args.on) === 'false' || String(args.on) === '关') return setAutoSignEnabled(false);
    return { content: renderAutoSignStatus() };
  }

  const state = loadState();
  const session = sessionOf(state);
  if (!session?.accessToken) {
    writeWorkLog(`sign 未绑定 mode=${mode}`);
    return {
      content: '还没绑定异环/塔吉多账号，无法签到。请先私聊发送 /异环登录 <手机号> → /异环验证 <验证码> 完成绑定。',
      isError: true
    };
  }
  const deviceId = deviceIdOf(state);
  const roleId = str(args.role_id) || s.roleId || str(session.roleId);
  const lines = [];
  // 同一份结果两种呈现：lines 给文字/模型，items 给卡片模板。
  // 只在"已经有结论"的分支 push，避免卡片上出现半截状态。
  const items = [];
  const logBits = [`mode=${mode}`];

  try {
    // ① 社区（App）签到
    const communityId = TAJIDUO_COMMUNITY_YIHUAN;
    if (mode === 'sign' || mode === 'status') {
      const communitySigned = await withSession((t) => fetchCommunitySignState(t, communityId, deviceId));
      if (communitySigned) {
        lines.push('· 塔吉多社区签到：今天已经签过了');
        items.push({ title: '塔吉多社区签到', result: '今天已经签过了', state: '' });
        logBits.push('社区=已签');
      } else if (mode === 'sign') {
        const res = await withSession((t) => communitySignIn(t, communityId, deviceId));
        const exp = numOf(pick(res, 'exp', 'experience'));
        const coin = numOf(pick(res, 'goldCoin', 'goldcoin', 'coin'));
        const got = [exp !== null ? `社区经验 +${exp}` : '', coin !== null ? `塔塔币 +${coin}` : ''].filter(Boolean);
        lines.push(`· 塔吉多社区签到：✅ 完成${got.length ? `，获得 ${got.join('、')}` : '（服务端没报具体奖励）'}`);
        items.push({ title: '塔吉多社区签到', result: got.length ? `完成，获得 ${got.join('、')}` : '完成（服务端没报奖励）', state: 'ok' });
        logBits.push(`社区=新签(exp=${exp ?? '-'},coin=${coin ?? '-'})`);
      } else {
        lines.push('· 塔吉多社区签到：今天还没签');
        items.push({ title: '塔吉多社区签到', result: '今天还没签', state: 'no' });
        logBits.push('社区=未签');
      }
    }

    // ② 游戏签到
    if (mode === 'sign' || mode === 'status') {
      if (!roleId) {
        lines.push('· 异环游戏签到：没认出角色 ID（roleId），签不了 —— 可以让我先查一次练度，或者手动设 roleId。');
        items.push({ title: '异环游戏签到', result: '没认出 roleId，签不了', state: 'no' });
        logBits.push('游戏=无roleId');
      } else {
        const gstate = await withSession((t) => fetchGameSignState(t, GAME_ID_YIHUAN, deviceId));
        const today = pick(gstate, 'todaySign', 'todaysign') === true || String(pick(gstate, 'todaySign', 'todaysign')) === 'true';
        const stateText = renderSignState(gstate);

        let rewardText = '';
        let signedNow = false;
        if (!today && mode === 'sign') {
          const res = await withSession((t) => gameSignIn(t, roleId, GAME_ID_YIHUAN, deviceId));
          signedNow = true;
          rewardText = extractSignReward(res);
        }

        // 用"今日已领取记录"补全奖励（比接口文案更准）
        let todayItems = [];
        try {
          const records = await withSession((t) => fetchSignRewardRecords(t, GAME_ID_YIHUAN, deviceId));
          todayItems = records.filter((r) => isSameDay(pick(r, 'createTime', 'createtime')));
        } catch (error) {
          logBits.push(`记录取失败=${str(error?.message).slice(0, 40)}`);
        }
        if (!rewardText && todayItems.length) rewardText = renderItems(todayItems);

        const head = signedNow ? '✅ 签到完成' : '今天已经签过了';
        const rewardTail = signedNow
          ? (rewardText ? `，获得 ${rewardText}` : '')
          : (rewardText ? `（今天领到的是 ${rewardText}）` : '');
        lines.push(`· 异环游戏签到：${head}${rewardTail}${stateText ? `（${stateText}）` : ''}`);
        items.push({ title: '异环游戏签到', result: `${head}${rewardTail}`, state: signedNow ? 'ok' : '' });
        if (signedNow && todayItems.length) lines.push(`  - 已领取记录：${renderItems(todayItems)}`);
        logBits.push(`游戏=${signedNow ? '新签' : today ? '已签' : '未签'}(奖励=${rewardText || '-'})`);
      }
    }

    // 奖励表 / 领取历史
    if (mode === 'rewards' || mode === 'sign') {
      if (roleId) {
        try {
          const table = await withSession((t) => fetchSignRewards(t, GAME_ID_YIHUAN, roleId, deviceId));
          if (table.length) lines.push(`· 签到奖励表（本期）：${renderItems(table, 10)}`);
        } catch (error) {
          logBits.push(`奖励表失败=${str(error?.message).slice(0, 40)}`);
        }
      }
      try {
        const records = await withSession((t) => fetchSignRewardRecords(t, GAME_ID_YIHUAN, deviceId));
        if (records.length) {
          const recent = records.slice(0, 6).map((r) => {
            const name = str(pick(r, 'name')) || '物品';
            const num = numOf(pick(r, 'num'));
            const when = numOf(pick(r, 'createTime', 'createtime'));
            let timeText = '';
            if (when !== null) {
              const ms = when > 1e12 ? when : when * 1000;
              const d = new Date(ms);
              timeText = `${d.getMonth() + 1}/${d.getDate()}`;
            }
            return `${timeText ? `${timeText} ` : ''}${name}${num !== null && num > 0 ? `×${num}` : ''}`;
          });
          lines.push(`· 最近领到的签到奖励：${recent.join('、')}`);
        }
      } catch (error) {
        logBits.push(`领取记录失败=${str(error?.message).slice(0, 40)}`);
      }
    }

    // 补签
    if (mode === 'resign') {
      let info = {};
      try {
        info = await withSession((t) => fetchResignInfo(t, GAME_ID_YIHUAN, deviceId));
      } catch (error) {
        logBits.push(`补签信息失败=${str(error?.message).slice(0, 40)}`);
      }
      const infoText = renderResignInfo(info);
      const cost = numOf(pick(info, 'cost')) ?? 200;
      if (args.confirm !== true) {
        lines.push(`· 补签信息：${infoText || '（没取到）'}`);
        lines.push(`  补签一次要花 ${cost} 补签币。如需确认补签请带确认参数后再执行。`);
        logBits.push('补签=待确认');
      } else if (!roleId) {
        lines.push('· 补签：没认出 roleId，补不了。');
        logBits.push('补签=无roleId');
      } else {
        await withSession((t) => gameResign(t, roleId, GAME_ID_YIHUAN, deviceId));
        lines.push(`· 补签：✅ 完成（消耗 ${cost} 补签币）${infoText ? `｜ ${infoText}` : ''}`);
        logBits.push('补签=已执行');
      }
    }

    if (!lines.length) lines.push('没有可做的事情（action 不认识或没有数据）。');
    // 自动签到的战果也报一句，免得可可以为没跑
    {
      const autoState = loadState().autoSign || {};
      if (autoState.lastDay === dayKey() && autoState.lastAt) {
        lines.push(`· 自动签到：今天 ${nowText(new Date(Number(autoState.lastAt))).slice(11)} ${autoState.ok ? '✅' : '❌'} ${autoState.message || ''}${autoState.reward ? `（${autoState.reward}）` : ''}`);
      }
    }
    lines.push(`（数据时间 ${nowText()}，roleId=${shownId(roleId) || '未识别'}）`);
    const text = lines.join('\n');
    writeWorkLog(`sign OK ${logBits.join(' ')} 耗时=${Date.now() - started}ms`);

    if (args.card !== false && canSendCard(ctx) && items.length) {
      const shot = await sendCard(ctx, signCard({
        items,
        notes: [],
        generatedAt: nowText(),
        mode,
        roleId: shownId(roleId)
      }), 'sign');
      if (shot.ok) {
        const done = items.filter((i) => i.state === 'ok').length;
        return {
          content: `${text}\n（签到结果已经画成图片发到聊天里了；不用再复述一遍。）`,
          _directText: `签到图发你了：${done ? `${done} 项已完成` : '今天的状态都在图上'}`
        };
      }
    }
    return { content: text };
  } catch (error) {
    const isAuth = error instanceof AuthError;
    writeWorkLog(`sign 失败 ${logBits.join(' ')} ${isAuth ? 'AUTH' : 'ERR'} ${error?.message ?? error}`);
    return {
      content: isAuth
        ? `签到没做成：${error.message}。需要重新绑定（yihuan_login action=send 走一次短信验证码）。`
        : `签到过程出错：${error?.message ?? error}`,
      isError: true
    };
  }
}

// ─────────────────────────────── 角色攻略：doGuide ───────────────────────────────
//
// 数据全来自异环工坊的 one-chart-config（公开、不要登录态），所以群里谁问都能答，
// 跟"薄荷自己的号"无关。不发图时给文字版，发图时给一图流卡片。

function renderGuideText(char, oneChart) {
  const name = str(char?.name) || '未知角色';
  const head = charTags(char);

  const lines = [`【角色攻略】${name}${head.length ? `（${head.join(' · ')}）` : ''}`];

  const teams = Array.isArray(oneChart?.teams) ? oneChart.teams : [];
  for (const t of teams) {
    const members = (Array.isArray(t.members) ? t.members : []).map((m) => {
      const subs = (Array.isArray(m.subs) ? m.subs : []).map((x) => str(x.name)).filter(Boolean);
      return `${str(m.name)}${subs.length ? `（${subs.join('/')}）` : ''}`;
    });
    lines.push(`· 队伍 ${str(t.name) || ''}：${members.join(' / ') || '—'}`);
  }

  const points = oneChart?.skills?.skillPoints;
  if (Array.isArray(points) && points.length) {
    lines.push(`· 技能加点：${points.map((p) => `${str(p.name)} ${str(p.desc)}`).join(' ＞ ')}`);
  }

  const awaken = Array.isArray(oneChart?.skills?.awakeningRecommendations) ? [...oneChart.skills.awakeningRecommendations] : [];
  awaken.sort((a, b) => (Number(a.sort) || 99) - (Number(b.sort) || 99));
  if (awaken.length) {
    lines.push(`· 觉醒推荐：${awaken.slice(0, 6).map((a) => `${str(a.name)}（${str(a.tag)}）`).join('、')}`);
  }

  const weapons = Array.isArray(oneChart?.weapons) ? oneChart.weapons : [];
  if (weapons.length) {
    lines.push(`· 弧盘：${weapons.map((w) => `${str(w.value)}（${str(w.name)}）`).join('、')}`);
  }

  const ac = oneChart?.airCurtain;
  if (ac && typeof ac === 'object') {
    const bits = [];
    if (ac.desc) bits.push(str(ac.desc));
    const plans = Array.isArray(ac.plans) ? ac.plans.map((p) => str(p.cassette)).filter(Boolean) : [];
    if (plans.length) bits.push(`套装 ${plans.join('/')}`);
    if (ac.mainAttributes) bits.push(`主词条 ${str(ac.mainAttributes)}`);
    if (ac.subAttributes) bits.push(`副词条 ${str(ac.subAttributes)}`);
    if (bits.length) lines.push(`· 空幕：${bits.join(' ｜ ')}`);
  }

  if (oneChart?.version) lines.push(`· ${str(oneChart.version)}`);
  return lines.join('\n');
}

async function doGuide(args = {}, ctx = null) {
  const started = Date.now();
  const wanted = str(args.character) || str(args.name);
  try {
    const index = await yh.characterIndex();
    if (!index.list.length) {
      return { content: '异环工坊的角色索引没拉到（工坊接口暂时不通），攻略查不了。', isError: true };
    }

    // 没给名字：给一张「有哪些角色」的图，并列出名字让用户挑
    if (!wanted) {
      const list = index.list.slice(0, 24);
      const cells = [];
      let imgBudget = 18; // 索引图别嵌太多图：26 张全嵌进去 HTML 会到 400KB+
      for (const c of list) {
        let img = null;
        if (imgBudget > 0) {
          img = await charThumb(c.itemId, 84);
          if (img) imgBudget -= 1;
        }
        cells.push({
          name: str(c.name),
          sub: [c.rarity ? `${c.rarity}星` : '', str(c.attribute)].filter(Boolean).join(' · '),
          img
        });
      }
      const names = list.map((c) => str(c.name)).filter(Boolean);
      const text = `【角色攻略】工坊现在有 ${index.list.length} 个角色的攻略。\n发名字就能查一图流，比如：${names.slice(0, 10).join('、')}…`;
      if (args.card !== false && canSendCard(ctx)) {
        const shot = await sendCard(ctx, guideIndexCard({ characters: cells, notes: ['数据来自异环工坊'], generatedAt: nowText() }), 'guide-index');
        if (shot.ok) {
          return { content: `${text}\n（角色表已经画成图片发到聊天里了。）`, _directText: `角色攻略索引发你了：${index.list.length} 个角色` };
        }
      }
      return { content: text };
    }

    const char = yh.findCharacterByName(index, wanted);
    if (!char) {
      return { content: `工坊的角色索引里没有「${wanted}」。可能名字不一样，或者这个角色还没进攻略库。`, isError: true };
    }

    const oneChart = await yh.oneChartOf(char.itemId);
    if (!oneChart) {
      return { content: `「${str(char.name)}」的一图流还没做（工坊那边是空的）。`, isError: true };
    }

    const text = renderGuideText(char, oneChart);
    writeWorkLog(`guide OK ${str(char.name)}(${char.itemId}) 耗时=${Date.now() - started}ms 输出=${text.length}字`);

    if (args.card !== false && canSendCard(ctx)) {
      const art = await charThumb(char.itemId, 300);
      const shot = await sendCard(ctx, guideCard({
        character: char, oneChart, art, notes: ['数据来自异环工坊 one-chart-config'], generatedAt: nowText()
      }), 'guide');
      if (shot.ok) {
        return {
          content: `${text}\n（一图流已经画成图片发到聊天里了；不用再把上面这段复述一遍。）`,
          _directText: `${str(char.name)}的角色攻略图发你了`
        };
      }
    }
    return { content: text };
  } catch (error) {
    writeWorkLog(`guide 失败 :: ${str(error?.message ?? error).slice(0, 100)}`);
    return { content: `查角色攻略时出错：${error?.message ?? error}`, isError: true };
  }
}

// ─────────────────────────────── 命令一览：doHelp ───────────────────────────────
//
// `/异环帮助`、`/异环help`、`/异环命令` 都走这里（清单里的 commandRoute 直达，不经过模型）。
// v1.7.0 起命令表搬到 skills/yihuan-panel/commands.json（分组 + 每组下面挂若干口令）：
//   · 这张图按它排版，加一行命令图片里就多一个胶囊；
//   · 加载时把它同步成 skill.json 的 commandRoute，所以新加的口令真的能触发；
//   · 下面的 HELP_COMMANDS 只在 commands.json 读不到时兜底，正常不参与。
// 表里的 ownerOnly 只用于分组标注——真正的权限判断在核心（ownerOnly 路由非主人静默忽略）。

const HELP_COMMANDS = [
  {
    group: '绑定（人人都能绑自己的号）',
    items: [
      { cmd: '/异环登录 <手机号>', desc: '给这个手机号发短信验证码（号码不经过模型）' },
      { cmd: '/异环验证 <验证码>', desc: '提交验证码，完成塔吉多绑定' },
      { cmd: '/异环登录状态', desc: '看当前绑的是哪个手机号/角色（打码显示）' }
    ]
  },
  {
    group: '账号与角色',
    items: [
      { cmd: '/异环角色', desc: '列出这个塔吉多账号下的全部异环角色（含塔吉多主绑定标记）' },
      { cmd: '/异环切换 <序号或roleId>', desc: '换一个角色查（多号/多角色时用）' },
      { cmd: '/异环主绑定', desc: '把当前角色设成塔吉多主绑定（会推进 bind_role 日任务），要先发一次确认' },
      { cmd: '/异环多人', desc: '开关「允不允许别人绑自己的号用这些功能」（只给主人；加 开 / 关）' },
      { cmd: '/异环诊断', desc: '接口自检：角色列表/绑定/战绩卡各返回什么，结果只写日志不发群（只给主人）' }
    ]
  },
  {
    group: '日常查询',
    items: [
      { cmd: '/异环签到', desc: '社区签到 + 游戏签到一次做完，报今天拿了什么奖励' },
      { cmd: '/异环自动签到', desc: '看每天 00:01 自动签到（社区 + 游戏）的开关与上次结果（加「关」/「开」可切换）' },
      { cmd: '/异环抽卡分析', desc: '抽卡总结图：每个五星一条（立绘 + 第几抽 + 红黄绿条 + 欧非徽章）' },
      { cmd: '/异环抽卡总结', desc: '同上（别名）' },
      { cmd: '/异环练度', desc: '玩家总览一张图：等级/体力/成就/探索/资产' },
      { cmd: '/角色练度', desc: '角色练度总览图（头像 + 等级 + 工坊评分评级）' },
      { cmd: '/角色练度 <角色名>', desc: '该角色的练度一图流：总分/280、评级、目标分、五件驱动词条' },
      { cmd: '/异环攻略', desc: '角色攻略索引图（有哪些角色可以查）' },
      { cmd: '/异环攻略 <角色名>', desc: '某个角色的一图流：队伍/技能加点/觉醒/弧盘/空幕' },
      { cmd: '/异环帮助', desc: '就是这张表（别名：/异环help、/异环命令、/异环菜单）' }
    ]
  },
  {
    group: '不用斜杠也行',
    items: [
      { cmd: '@我 抽卡分析', desc: '「抽卡分析」「抽卡总结」「你抽卡运气怎么样」' },
      { cmd: '@我 角色练度 早雾', desc: '「看看XX毕业度」「XX练度如何」' },
      { cmd: '@我 早雾攻略', desc: '「XX怎么配队」「XX带什么武器/空幕」' }
    ]
  }
];

// ── commands.json：命令表的唯一数据源 ────────────────────────────────────────
//
// 一次编辑，两处生效：
//   · 帮助图（/异环帮助）按它排版 —— 分组标题 / 说明 / 口令胶囊；
//   · 口令路由（核心的 commandRoute 只认 skill.json）在加载时按它重写。
// 只有 commands.json 内容变了（sha1 与 skill.json 里的 commandsHash 不同）才写 skill.json，
// 所以手工改过 skill.json 不会被无条件覆盖；写入会触发核心热重载，1~2 秒后新口令可用。

const COMMAND_FILE_NOTE = '加/改口令：在控制台插件设置里填「自定义口令」（一行一条：口令=功能），保存即生效';

/** 一条命令可以是字符串，也可以是 { cmd: '/xxx', desc: '同义口令' }。 */
function commandEntry(entry) {
  if (typeof entry === 'string') return { text: str(entry), desc: '' };
  if (entry && typeof entry === 'object') {
    return {
      text: str(pick(entry, 'cmd', 'command', 'text', '命令')),
      desc: str(pick(entry, 'desc', 'description', '说明'))
    };
  }
  return null;
}

/** 显示用「/异环登录 <手机号>」→ 路由用「异环登录」：去掉开头的斜杠，只取第一个空格前。 */
function routeCommandOf(textValue) {
  const first = str(textValue).split(/\s+/)[0] || '';
  return first.replace(/^[/／＼\\]+/, '').trim();
}

let commandBookCache = { key: '', book: null };

/**
 * 设置里的「自定义口令」→ [{ command, target }]。
 * 一行一条，写法 `/我的异环角色 = 角色查询`（= / ＝ / ： / → 都认），# 开头是注释。
 * 口令只取第一个空格前、去掉开头的斜杠，和命令表里其它口令同一套规则。
 */
function parseCustomCommands(textValue) {
  const out = [];
  // 一行一条；单行里用 ; / ； 分隔也认（设置面板还是单行输入框时也能填）
  for (const piece of str(textValue).split(/\r?\n|[;；]/)) {
    const raw = piece.trim();
    if (!raw || raw.startsWith('#')) continue;
    const hit = raw.match(/^([^=＝:：→]+?)\s*[=＝:：→]\s*(.+)$/);
    if (!hit) continue;
    const command = routeCommandOf(hit[1]);
    const target = str(hit[2]);
    if (!command || !target || command.length > 32) continue;
    out.push({ command, target });
  }
  return out;
}

/**
 * 把自定义口令挂到对应分组上 —— 挂上去就两处一起生效：
 * 帮助图按 groups 排版，提前会多一个胶囊；路由按 groups 折 commandRoute，新口令也能直达。
 * target 可写分组 id（roles）、分组名（角色查询）或工具 id（yihuan_bind），认不出来就跳过并记下来。
 */
function applyCustomCommands(book, textValue) {
  const extras = parseCustomCommands(textValue);
  if (!book || !extras.length) return { book, extras, ignored: [] };
  const groups = book.groups.map((g) => ({ ...g, commands: g.commands.slice() }));
  const ignored = [];
  for (const item of extras) {
    const key = item.target.toLowerCase();
    const target = groups.find((g) => !g.natural && g.id.toLowerCase() === key)
      || groups.find((g) => !g.natural && g.title.toLowerCase() === key)
      || groups.find((g) => !g.natural && g.tool.toLowerCase() === key)
      || groups.find((g) => !g.natural && (g.title.includes(item.target) || str(g.desc).includes(item.target)));
    const live = target ? groups.find((g) => g.id === target.id) : null;
    if (!live) { ignored.push(item); continue; }
    if (live.commands.some((c) => routeCommandOf(c.text) === item.command)) continue;
    live.commands.push({ text: `/${item.command}`, desc: '自定义' });
  }
  return { book: { ...book, groups }, extras, ignored };
}

/** 读命令表 + 把设置里的自定义口令并进来（按「文件 mtime + 自定义口令」缓存）。读不到返回 null。 */
function loadCommandBook() {
  try {
    const stat = fs.statSync(COMMANDS_FILE);
    const customs = str(settings().customCommands);
    const cacheKey = `${stat.mtimeMs}|${customs}`;
    if (commandBookCache.book && commandBookCache.key === cacheKey) return commandBookCache.book;
    const raw = fs.readFileSync(COMMANDS_FILE, 'utf8').replace(/^\uFEFF/, '');
    const json = JSON.parse(raw);
    const groups = (Array.isArray(json.groups) ? json.groups : []).map((g, i) => {
      const commands = (Array.isArray(g?.commands) ? g.commands : [])
        .map(commandEntry)
        .filter((c) => c && c.text);
      return {
        id: str(g?.id) || `g${i + 1}`,
        title: str(g?.title) || `分组 ${i + 1}`,
        desc: str(g?.desc),
        tool: str(g?.tool),
        action: str(g?.action),
        ownerOnly: g?.ownerOnly === true,
        hidden: g?.hidden === true,
        // natural = 只是"不用斜杠也行"的示例，不参与路由
        natural: g?.natural === true || !str(g?.tool),
        commands
      };
    });
    const book = {
      title: str(json.title) || '异环 · 命令一览',
      subtitle: str(json.subtitle),
      footer: str(json.footer),
      groups,
      raw,
      mtimeMs: stat.mtimeMs
    };
    // 设置里的自定义口令并进来；认不出目标的那几条记在 ignoredCustom 上（同步时写日志）
    const applied = applyCustomCommands(book, customs);
    applied.book.ignoredCustom = applied.ignored;
    commandBookCache = { key: cacheKey, book: applied.book };
    return applied.book;
  } catch (error) {
    if (error?.code !== 'ENOENT') writeWorkLog(`commands.json 读不出来：${error?.message ?? error}`);
    return null;
  }
}

/** 按「工具 + 权限标记」把命令表折成核心要的 commandRoute（长命令由核心自己排前面）。 */
function desiredCommandRoutes(book) {
  const order = [];
  const buckets = new Map();
  const seen = new Set();   // 同一个口令只挂一个工具：自定义口令撞了内置的，以内置为先
  for (const group of book?.groups || []) {
    if (group.natural || !group.tool) continue;
    const key = `${group.tool}|${group.ownerOnly ? 1 : 0}|${group.hidden ? 1 : 0}`;
    if (!buckets.has(key)) {
      buckets.set(key, { tool: group.tool, ownerOnly: group.ownerOnly, hidden: group.hidden, commands: [] });
      order.push(key);
    }
    const bucket = buckets.get(key);
    for (const c of group.commands) {
      const route = routeCommandOf(c.text);
      if (!route || route.length > 32) continue;
      if (seen.has(route)) continue;
      seen.add(route);
      bucket.commands.push(route);
    }
  }
  return order.map((k) => buckets.get(k))
    .filter((b) => b.commands.length)
    .map((b) => ({
      commands: b.commands,
      tool: b.tool,
      ...(b.ownerOnly ? { ownerOnly: true } : {}),
      ...(b.hidden ? { hidden: true } : {})
    }));
}

/** 这条口令属于命令表里的哪一组（绑定类工具靠 group.action 决定动作，不再靠正则猜）。 */
function commandGroupOf(command) {
  const book = loadCommandBook();
  const needle = str(command);
  if (!book || !needle) return null;
  for (const group of book.groups) {
    if (group.natural || !group.tool) continue;
    if (group.commands.some((c) => routeCommandOf(c.text) === needle)) return group;
  }
  return null;
}

/** topic 给了就只留匹配的分组/命令（比如 `/异环帮助 抽卡`）。 */
function filterCommandGroups(book, topic) {
  const key = str(topic).toLowerCase();
  if (!key) return book.groups;
  return book.groups
    .map((group) => ({
      ...group,
      commands: group.commands.filter((c) => `${group.title} ${c.text} ${c.desc}`.toLowerCase().includes(key))
    }))
    .filter((group) => group.commands.length);
}

/** 渲染命令表；topic 给了就只留匹配的行（比如 `/异环帮助 抽卡`）。 */
function renderHelp(topic = '') {
  const book = loadCommandBook();
  if (!book) {
    // 命令表文件丢了：退回内置旧表，至少还能告诉人有哪些口令
    const key = str(topic).toLowerCase();
    const lines = ['【异环工坊 · 命令一览】', ''];
    for (const section of HELP_COMMANDS) {
      const rows = section.items.filter((it) => !key || `${it.cmd} ${it.desc}`.toLowerCase().includes(key));
      if (!rows.length) continue;
      lines.push(`▍${section.group}`);
      for (const it of rows) lines.push(`  ${it.cmd}　—　${it.desc}`);
      lines.push('');
    }
    lines.push('（commands.json 没读到，上面是内置的旧表。）');
    return { text: lines.join('\n').trim(), groups: [], total: 0 };
  }
  const groups = filterCommandGroups(book, topic);
  const total = groups.reduce((n, g) => n + g.commands.length, 0);
  const lines = [`【${book.title}】`, str(topic) ? `（筛选：${topic}）` : (book.subtitle || '前面加 / 就是口令。'), ''];
  for (const group of groups) {
    lines.push(`▍${group.title}${group.desc ? `　—　${group.desc}` : ''}`);
    lines.push(`  ${group.commands.map((c) => c.text).join('　')}`);
    lines.push('');
  }
  if (!groups.length) lines.push(`没找到跟「${topic}」有关的命令。发 /异环帮助 看全部。`);
  if (book.footer) lines.push(book.footer);
  return { text: lines.join('\n').trim(), groups, total };
}

async function doHelp(args = {}, ctx = null) {
  const topic = str(ctx?.commandRoute?.args) || str(args.topic) || str(args.command);
  const { text, groups, total } = renderHelp(topic);
  const book = loadCommandBook();

  // 帮助图：固定模板 + commands.json 的内容。发不出去就退回文字（发图是增强，不是依赖）。
  let shot = null;
  if (book && canSendCard(ctx)) {
    shot = await sendCard(ctx, helpCard({
      title: book.title,
      subtitle: book.subtitle,
      footer: book.footer,
      groups,
      total,
      topic,
      generatedAt: nowText(),
      editHint: COMMAND_FILE_NOTE
    }), 'help');
  }
  writeWorkLog(`help 输出${topic ? `（筛选=${topic}）` : ''} ${total}条 图片=${shot?.ok ? `${shot.width}x${shot.height}` : '未发（失败或上下文不支持）'}`);

  if (shot?.ok) {
    // 图已经发出去了：_directText 留空，指令直达就不会再补一条重复的文字
    return { content: `${text}\n（这张命令表已经画成图片发到聊天里了；不用再复述一遍。）`, _directText: '' };
  }
  return { content: text, _directText: text };
}

// ─────────────────────────────── AGY 哈基米控制台适配出口 ───────────────────────────────

let coreInitialized = false;
let runtimeConfigSnapshot = {};

export function updateCoreConfig(nextCfg) {
  if (nextCfg && typeof nextCfg === 'object') {
    runtimeConfigSnapshot = { ...nextCfg };
  }
}

export async function initCore({ config = null, log: logFn = null, warn: warnFn = null, fetch: customFetch = null } = {}) {
  if (config && typeof config === 'object') {
    runtimeConfigSnapshot = { ...config };
  }
  cfg = () => runtimeConfigSnapshot;
  if (typeof logFn === 'function') log = logFn;
  if (typeof warnFn === 'function') warn = warnFn;
  if (typeof customFetch === 'function') fetchImpl = (...a) => customFetch(...a);

  if (coreInitialized) return;
  coreInitialized = true;

  yh.yhInit({ fetch: (...a) => fetchImpl(...a), log });
  imgInit({ fetch: (...a) => fetchImpl(...a) });
  initSecretBox();
  startAutoSignWatcher();
  try { migrateStateToEncrypted(); } catch {}
  try { verifyStateReadable(); } catch {}
  await tightenDataDir();

  {
    const key = '__yihuan_panel_boot_log_at__';
    const prev = Number(globalThis[key] || 0);
    if (Date.now() - prev > 10 * 60_000) {
      globalThis[key] = Date.now();
      log(`异环练度插件已加载（${BUILD_TAG}）：数据目录 ${DIR}`);
    }
  }
}

export function getCommandBook() {
  return loadCommandBook();
}

export async function dispatchCoreCommand(ctx, commandName, argsStr = '') {
  const cleanCmd = routeCommandOf(commandName);
  const cleanArgs = str(argsStr);
  const group = commandGroupOf(cleanCmd);
  const enrichedCtx = {
    ...ctx,
    commandRoute: {
      command: cleanCmd,
      args: cleanArgs,
    },
  };

  if (cleanCmd === '异环解绑') {
    const r = await guarded(enrichedCtx, () => doLogin({ action: 'logout' }, { viaCommand: true }));
    return { ...r, _directText: r.content, sensitive: true };
  }

  if (!group) {
    return null;
  }

  if (group.tool === 'yihuan_bind') {
    const r = await guarded(enrichedCtx, () => doBindCommand(enrichedCtx));
    return { ...r, _directText: r.content, sensitive: ['send', 'verify'].includes(group.action) };
  }

  if (group.tool === 'yihuan_sign') {
    const raw = {};
    if (/自动签/.test(cleanCmd) || group.id === 'auto-sign') {
      raw.action = 'auto';
      if (cleanArgs) {
        if (/^(开|开启|on|true|1)$/i.test(cleanArgs)) raw.on = true;
        else if (/^(关|关闭|off|false|0)$/i.test(cleanArgs)) raw.on = false;
      }
    }
    return await guarded(enrichedCtx, () => doSign(raw, enrichedCtx));
  }

  if (group.tool === 'yihuan_gacha') {
    return await guarded(enrichedCtx, () => doGacha({}, enrichedCtx));
  }

  if (group.tool === 'yihuan_panel') {
    const raw = {};
    if (cleanArgs) raw.character = cleanArgs;
    if (/^角色练度|^异环角色练度|^角色面板|^异环角色面板/.test(cleanCmd) || group.id === 'character-panel') {
      raw.scope = 'characters';
    } else if (/^异环练度/.test(cleanCmd) || group.id === 'overview') {
      raw.scope = 'overview';
      raw.refresh = true;
    }
    if (raw.character && (!raw.scope || raw.scope === 'overview')) raw.scope = 'characters';
    return await guarded(enrichedCtx, () => doPanel(raw, enrichedCtx));
  }

  if (group.tool === 'yihuan_guide') {
    const raw = cleanArgs ? { character: cleanArgs } : {};
    return await guarded(enrichedCtx, () => doGuide(raw, enrichedCtx));
  }

  if (group.tool === 'yihuan_help') {
    return await doHelp({ topic: cleanArgs }, enrichedCtx);
  }

  return null;
}

export async function runAutoSignTick() {
  return await autoSignTick();
}

export function getStatusSnapshot() {
  const st = ownerState();
  const sess = sessionOf(st);
  return {
    version: BUILD_TAG,
    dataDir: DIR,
    cryptoKind: secretBox ? (secretBox.kind || 'enabled') : 'plaintext',
    ownerBound: Boolean(sess?.accessToken),
    ownerPhoneMasked: sess?.phone ? maskPhone(sess.phone) : '',
    ownerRoleIdMasked: sess?.roleId ? shownId(sess.roleId) : '',
    multiUser: multiUserOn(),
    boundUsersCount: listUserActors().length,
    autoSignEnabled: autoSignEnabledNow(),
    autoSignTime: settings().autoSignTime,
    lastAutoSign: st?.autoSign?.lastAt ? {
      day: st.autoSign.lastDay || '',
      ok: Boolean(st.autoSign.ok),
      message: st.autoSign.message || '',
      reward: st.autoSign.reward || '',
    } : null,
  };
}

export function dispose() {
  stopAutoSignWatcher();
}

export const __internals = {
  DATA_DIR, DIR, SKILL_DIR,
  md5, aesEncrypt, tajiduoDs, laohuSign, laohuCommonFields,
  renderOverview, renderCharacterDetail, characterLine, findCharacter,
  renderSignState, renderResignInfo, renderItems, extractSignReward, isSameDay,
  renderGacha, buildNameMap, pityGuess, itemLabel,
  maskPhone, maskId, shownId, prunePending, settings, doPanel, doLogin, doSign, doGacha, doBindCommand,
  doGuide, renderGuideText, buildGachaSummaryCardData, buildProficiencyCard, buildScoreMap,
  discoverRole, fetchGameRoles, bindMainRole, summarizeShape, renderHelp, doHelp,
  runCommunityAutoSign, autoSignTick, startAutoSignWatcher, stopAutoSignWatcher,
  loadCommandBook, desiredCommandRoutes, commandGroupOf, filterCommandGroups,
  routeCommandOf, COMMANDS_FILE, COMMAND_FILE_NOTE,
  parseCustomCommands, applyCustomCommands,
  renderAutoSignStatus, setAutoSignEnabled, autoSignEnabledNow,
  yhIndexSafe, yhWeightsSafe, charThumb, sortPools,
  luck, yh, buildWeightMap, calcTotalScore, explainEquip, getScoreTargets, HIGHLIGHT_THRESHOLD,
  setSecretBox: (box) => { secretBox = box; },
  secretBoxKind: () => (secretBox ? (secretBox.kind || 'custom') : 'none'),
  __setAclDone: (v) => { aclDone = v === true; },
  isAclDone: () => aclDone,
  loadState, saveState,
  helpCard, overviewCard, charactersCard, gachaCard, signCard, gachaSummaryCard, guideIndexCard, guideCard, proficiencyCard,
};
