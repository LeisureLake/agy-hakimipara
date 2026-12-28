import { fallbackChannel } from '../runtime-error-telemetry.js';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const WEBRIGE_INNO_APP_ID = '{6FC1C8AC-DD8B-445D-8F32-F75F11A322B0}_is1';
function compareSemverLike(a = '', b = '') {
    const pa = String(a || '')
        .split(/[^0-9]+/)
        .filter(Boolean)
        .map(Number);
    const pb = String(b || '')
        .split(/[^0-9]+/)
        .filter(Boolean)
        .map(Number);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i += 1) {
        const va = pa[i] || 0;
        const vb = pb[i] || 0;
        if (va !== vb)
            return va - vb;
    }
    return 0;
}
function isExecutableFile(p) {
    if (!p)
        return false;
    try {
        const st = fs.statSync(p);
        return st.isFile() && st.size > 0;
    }
    catch {
        return false;
    }
}
function readDriverVersionFromMetadataFile(metaFile) {
    try {
        if (!fs.existsSync(metaFile))
            return '';
        const raw = fs.readFileSync(metaFile, 'utf8');
        const m = /^Version:\s*([0-9][0-9A-Za-z._-]*)/m.exec(raw);
        return m ? String(m[1]).trim() : '';
    }
    catch {
        return '';
    }
}
function probeWechatAutoDriverVersion(installRoot, pythonExe) {
    const candidates = [];
    if (pythonExe) {
        const pyDir = path.dirname(pythonExe);
        candidates.push(path.join(pyDir, 'Lib', 'site-packages'), path.join(path.dirname(pyDir), 'lib'));
    }
    if (installRoot) {
        const vendorMeta = path.join(installRoot, 'vendor', 'wechatauto', 'dist-info', 'METADATA');
        const directVer = readDriverVersionFromMetadataFile(vendorMeta);
        if (directVer)
            return directVer;
        candidates.push(path.join(installRoot, 'runtime', 'python', 'Lib', 'site-packages'), path.join(installRoot, 'python', 'Lib', 'site-packages'));
    }
    for (const spDir of candidates) {
        try {
            if (!fs.existsSync(spDir))
                continue;
            const entries = fs.readdirSync(spDir);
            for (const name of entries) {
                if (/^wechatauto(?:[-_]replica)?-.*\.dist-info$/i.test(name)) {
                    const ver = readDriverVersionFromMetadataFile(path.join(spDir, name, 'METADATA'));
                    if (ver)
                        return ver;
                }
                if (/^python\d+\.\d+$/i.test(name)) {
                    const nestedSp = path.join(spDir, name, 'site-packages');
                    if (fs.existsSync(nestedSp)) {
                        for (const sub of fs.readdirSync(nestedSp)) {
                            if (/^wechatauto(?:[-_]replica)?-.*\.dist-info$/i.test(sub)) {
                                const ver = readDriverVersionFromMetadataFile(path.join(nestedSp, sub, 'METADATA'));
                                if (ver)
                                    return ver;
                            }
                        }
                    }
                }
            }
        }
        catch (cause) {
            fallbackChannel.publish('whale-bridge-launcher:lookup:probeWechatAutoDriverVersion.readdirSync', cause);
        }
    }
    return '';
}
/**
 * 只读检查某个目录是否是有效的 `whale_girl` 或 `Webrige` 安装目录。
 */
export function inspectExternalBridgeDir(rawDir) {
    const clean = String(rawDir || '')
        .trim()
        .replace(/^["']+|["']+$/g, '');
    if (!clean)
        return null;
    let root = path.resolve(clean);
    try {
        const st = fs.statSync(root);
        if (st.isFile()) {
            root = path.dirname(root);
        }
        else if (!st.isDirectory()) {
            return null;
        }
    }
    catch {
        return null;
    }
    const hasBridgeModulesInDir = (dir) => Boolean(dir &&
        fs.existsSync(path.join(dir, 'engine.py')) &&
        (fs.existsSync(path.join(dir, '__main__.py')) || fs.existsSync(path.join(dir, 'app.py'))));
    const hasBridgeAtRoot = (dir) => Boolean(hasBridgeModulesInDir(path.join(dir, 'bridge')) ||
        (hasBridgeModulesInDir(dir) &&
            (fs.existsSync(path.join(dir, 'bridge_log.py')) || fs.existsSync(path.join(dir, 'config.py')))));
    // 若用户直接填到了 .../bridge 子目录或 .../runtime/python 子目录，自动向上归一到软件根目录
    if (path.basename(root).toLowerCase() === 'bridge' && hasBridgeModulesInDir(root)) {
        root = path.dirname(root);
    }
    else if (path.basename(root).toLowerCase() === 'python' &&
        (hasBridgeAtRoot(path.dirname(root)) || hasBridgeAtRoot(path.dirname(path.dirname(root))))) {
        root = hasBridgeAtRoot(path.dirname(root)) ? path.dirname(root) : path.dirname(path.dirname(root));
    }
    let bridgeParentDir = '';
    let bridgePkgDir = '';
    if (hasBridgeModulesInDir(path.join(root, 'bridge'))) {
        bridgeParentDir = root;
        bridgePkgDir = path.join(root, 'bridge');
    }
    else if (hasBridgeModulesInDir(path.join(root, 'transport-source', 'bridge'))) {
        bridgeParentDir = path.join(root, 'transport-source');
        bridgePkgDir = path.join(root, 'transport-source', 'bridge');
    }
    else if (hasBridgeModulesInDir(root) &&
        (fs.existsSync(path.join(root, 'bridge_log.py')) || fs.existsSync(path.join(root, 'config.py')))) {
        bridgeParentDir = root;
        bridgePkgDir = root;
    }
    if (!bridgeParentDir || !bridgePkgDir)
        return null;
    const isWebrige = Boolean(fs.existsSync(path.join(root, 'Webrige.exe')) ||
        fs.existsSync(path.join(root, 'webrige.py')) ||
        fs.existsSync(path.join(root, 'bridge_entry.py')) ||
        fs.existsSync(path.join(root, 'python', 'python.exe')) ||
        fs.existsSync(path.join(root, 'python', 'bin', 'python3')));
    const isWhaleGirl = Boolean(fs.existsSync(path.join(root, 'WhaleLauncher.exe')) ||
        fs.existsSync(path.join(root, 'WhaleGirl.exe')) ||
        fs.existsSync(path.join(root, 'runtime', 'python', 'python.exe')) ||
        fs.existsSync(path.join(root, 'runtime', 'python', 'bin', 'python3')));
    const pythonCandidates = [
        path.join(root, 'python', 'python.exe'),
        path.join(root, 'runtime', 'python', 'python.exe'),
        path.join(root, 'python', 'bin', 'python3'),
        path.join(root, 'python', 'bin', 'python'),
        path.join(root, 'runtime', 'python', 'bin', 'python3'),
        path.join(root, 'runtime', 'python', 'bin', 'python'),
        path.join(root, '.venv', 'Scripts', 'python.exe'),
        path.join(root, 'venv', 'Scripts', 'python.exe'),
        path.join(root, '.venv', 'bin', 'python3'),
        path.join(root, '.venv', 'bin', 'python'),
    ];
    const pythonExe = pythonCandidates.find(isExecutableFile) || '';
    if (!pythonExe)
        return null;
    const flavor = isWebrige && !isWhaleGirl
        ? 'webrige'
        : isWhaleGirl && !isWebrige
            ? 'whale_girl'
            : pythonExe.includes(`${path.sep}runtime${path.sep}`)
                ? 'whale_girl'
                : 'webrige';
    const wechatautoVersion = probeWechatAutoDriverVersion(root, pythonExe);
    const hasBgSender = fs.existsSync(path.join(bridgePkgDir, 'bg_sender.py'));
    const hasStickerMixin = fs.existsSync(path.join(bridgePkgDir, 'sticker_mixin.py'));
    const hasVoiceMixin = fs.existsSync(path.join(bridgePkgDir, 'voice_mixin.py'));
    return {
        ok: true,
        flavor,
        label: flavor === 'webrige' ? 'Webrige' : 'whale_girl',
        installRoot: root,
        bridgeParentDir,
        bridgePkgDir,
        pythonExe,
        wechatautoVersion: wechatautoVersion || '',
        driverVersion: wechatautoVersion || '',
        capabilities: {
            bgSender: hasBgSender,
            stickers: hasStickerMixin,
            voice: hasVoiceMixin,
        },
        id: createHash('sha256').update(`${flavor}:${root}`).digest('hex').slice(0, 10),
    };
}
function queryWindowsUninstallLocations() {
    if (process.platform !== 'win32')
        return [];
    const found = [];
    const regRoots = [
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
        'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
        'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    ];
    for (const base of regRoots) {
        try {
            const exactKey = `${base}\\${WEBRIGE_INNO_APP_ID}`;
            const out = execFileSync('reg', ['query', exactKey, '/v', 'InstallLocation'], {
                encoding: 'utf8',
                timeout: 1200,
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'ignore'],
            });
            const m = /InstallLocation\s+REG_SZ\s+(.+)/i.exec(out);
            if (m?.[1]?.trim())
                found.push(m[1].trim());
        }
        catch (cause) {
            fallbackChannel.publish('whale-bridge-launcher:fallback:queryWindowsUninstallLocations.execFileSync', cause);
        }
    }
    return found;
}
/**
 * 扫描本机已安装的 `whale_girl` / `Webrige` 目录列表。
 */
export function detectExternalWechatBridges({ customDir = '', preferredFlavor = 'auto', extraSearchDirs = [], includeSystemScan = true, } = {}) {
    const rawCandidates = [];
    const seenResolved = new Set();
    const pushCandidate = (p) => {
        const s = String(p || '').trim();
        if (!s)
            return;
        rawCandidates.push(s);
    };
    if (customDir)
        pushCandidate(customDir);
    for (const d of Array.isArray(extraSearchDirs) ? extraSearchDirs : [])
        pushCandidate(d);
    if (includeSystemScan) {
        const home = os.homedir();
        const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
        const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
        const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
        for (const regDir of queryWindowsUninstallLocations())
            pushCandidate(regDir);
        const standardParents = [
            path.join(localAppData, 'Programs'),
            localAppData,
            programFiles,
            programFilesX86,
            home,
            path.join(home, 'Desktop'),
            path.join(home, 'Downloads'),
            path.join(home, 'Documents'),
        ];
        const directNames = ['Webrige', 'webrige', 'whale-girl', 'whale_girl', 'WhaleGirl', 'whale-girl-win'];
        for (const parent of standardParents) {
            for (const dn of directNames) {
                pushCandidate(path.join(parent, dn));
            }
            try {
                if (fs.existsSync(parent)) {
                    for (const entry of fs.readdirSync(parent)) {
                        if (/^(?:whale[-_]?girl|webrige)/i.test(entry)) {
                            pushCandidate(path.join(parent, entry));
                        }
                    }
                }
            }
            catch (cause) {
                fallbackChannel.publish('whale-bridge-launcher:lookup:detectExternalWechatBridges.readdirSync', cause);
            }
        }
        if (process.platform === 'win32') {
            for (const drive of ['C:', 'D:', 'E:', 'F:', 'G:']) {
                const driveRoot = `${drive}\\`;
                try {
                    if (!fs.existsSync(driveRoot))
                        continue;
                    for (const entry of fs.readdirSync(driveRoot)) {
                        if (/^(?:whale[-_]?girl|webrige)/i.test(entry)) {
                            pushCandidate(path.join(driveRoot, entry));
                        }
                    }
                    for (const sub of ['Programs', 'Tools', 'Softwares', 'AI']) {
                        const subDir = path.join(driveRoot, sub);
                        if (!fs.existsSync(subDir))
                            continue;
                        for (const entry of fs.readdirSync(subDir)) {
                            if (/^(?:whale[-_]?girl|webrige)/i.test(entry)) {
                                pushCandidate(path.join(subDir, entry));
                            }
                        }
                    }
                }
                catch (cause) {
                    fallbackChannel.publish('whale-bridge-launcher:lookup:detectExternalWechatBridges.readdirSync', cause);
                }
            }
        }
    }
    const detected = [];
    const normalizedCustom = customDir ? path.resolve(String(customDir).trim()) : '';
    for (const cand of rawCandidates) {
        const info = inspectExternalBridgeDir(cand);
        if (!info)
            continue;
        const realKey = info.installRoot.toLowerCase();
        if (seenResolved.has(realKey))
            continue;
        seenResolved.add(realKey);
        info.isCustomMatch = Boolean(normalizedCustom &&
            (info.installRoot === normalizedCustom || normalizedCustom.startsWith(info.installRoot + path.sep)));
        detected.push(info);
    }
    detected.sort((a, b) => {
        if (a.isCustomMatch !== b.isCustomMatch)
            return a.isCustomMatch ? -1 : 1;
        if (preferredFlavor && preferredFlavor !== 'auto') {
            const aPref = a.flavor === preferredFlavor;
            const bPref = b.flavor === preferredFlavor;
            if (aPref !== bPref)
                return aPref ? -1 : 1;
        }
        const verCmp = compareSemverLike(b.wechatautoVersion, a.wechatautoVersion);
        if (verCmp !== 0)
            return verCmp;
        if (a.flavor !== b.flavor)
            return a.flavor === 'webrige' ? -1 : 1;
        return a.installRoot.localeCompare(b.installRoot);
    });
    return detected;
}
