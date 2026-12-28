import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DEFAULT_MOD_REPO, DEFAULT_MOD_BRANCH } from './extension-package.js';
export const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export function maskGithubToken(token) {
    const raw = String(token || '').trim();
    if (!raw)
        return '';
    if (raw.length <= 10)
        return '****';
    return `${raw.slice(0, 6)}••••${raw.slice(-4)}`;
}
export function probeGhCliToken(execFn = execFileSync) {
    try {
        const out = execFn('gh', ['auth', 'token'], {
            encoding: 'utf8',
            timeout: 2800,
            stdio: ['ignore', 'pipe', 'ignore'],
            windowsHide: true,
        });
        const tok = String(out || '').trim();
        return tok.length >= 16 ? tok : '';
    }
    catch {
        return '';
    }
}
export function createPublishSettings({ rememberProtectedCredential, settingsFile, probeGhTokenFn, }) {
    function readSavedSettings() {
        if (!settingsFile)
            return { repo: DEFAULT_MOD_REPO, branch: DEFAULT_MOD_BRANCH, githubToken: '' };
        try {
            if (!fs.existsSync(settingsFile)) {
                return { repo: DEFAULT_MOD_REPO, branch: DEFAULT_MOD_BRANCH, githubToken: '' };
            }
            const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8').replace(/^\uFEFF/, ''));
            const repo = REPO_SLUG_RE.test(String(raw?.repo || '').trim())
                ? String(raw.repo).trim()
                : DEFAULT_MOD_REPO;
            const branch = String(raw?.branch || DEFAULT_MOD_BRANCH).trim() || DEFAULT_MOD_BRANCH;
            const tok = String(raw?.githubToken || '').trim();
            if (tok && typeof rememberProtectedCredential === 'function') {
                rememberProtectedCredential(tok);
            }
            return { repo, branch, githubToken: tok };
        }
        catch {
            return { repo: DEFAULT_MOD_REPO, branch: DEFAULT_MOD_BRANCH, githubToken: '' };
        }
    }
    function writeSavedSettings(next) {
        if (!settingsFile)
            return;
        const payload = {
            repo: REPO_SLUG_RE.test(String(next?.repo || '').trim())
                ? String(next.repo).trim()
                : DEFAULT_MOD_REPO,
            branch: String(next?.branch || DEFAULT_MOD_BRANCH).trim() || DEFAULT_MOD_BRANCH,
            githubToken: String(next?.githubToken || '').trim(),
            updatedAt: new Date().toISOString(),
        };
        if (payload.githubToken && typeof rememberProtectedCredential === 'function') {
            rememberProtectedCredential(payload.githubToken);
        }
        fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
        const tmp = `${settingsFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        try {
            fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(tmp, settingsFile);
        }
        catch (error) {
            fs.rmSync(tmp, { force: true });
            throw error;
        }
    }
    function resolveAuthToken(explicitToken = '') {
        const direct = String(explicitToken || '').trim();
        if (direct) {
            if (typeof rememberProtectedCredential === 'function')
                rememberProtectedCredential(direct);
            return { token: direct, source: 'input', maskedToken: maskGithubToken(direct) };
        }
        const saved = readSavedSettings();
        if (saved.githubToken) {
            return {
                token: saved.githubToken,
                source: 'saved',
                maskedToken: maskGithubToken(saved.githubToken),
            };
        }
        const envTok = String(process.env.HAKIMIPARA_GITHUB_TOKEN || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
        if (envTok) {
            if (typeof rememberProtectedCredential === 'function')
                rememberProtectedCredential(envTok);
            return { token: envTok, source: 'env', maskedToken: maskGithubToken(envTok) };
        }
        const ghTok = typeof probeGhTokenFn === 'function' ? String(probeGhTokenFn() || '').trim() : '';
        if (ghTok) {
            if (typeof rememberProtectedCredential === 'function')
                rememberProtectedCredential(ghTok);
            return { token: ghTok, source: 'gh-cli', maskedToken: maskGithubToken(ghTok) };
        }
        return { token: '', source: 'none', maskedToken: '' };
    }
    function getPublishConfig() {
        const saved = readSavedSettings();
        const auth = resolveAuthToken();
        return {
            ok: true,
            repo: saved.repo,
            branch: saved.branch,
            defaultRepo: DEFAULT_MOD_REPO,
            defaultBranch: DEFAULT_MOD_BRANCH,
            hasSavedToken: Boolean(saved.githubToken),
            authSource: auth.source,
            authConfigured: Boolean(auth.token),
            maskedToken: auth.maskedToken,
            tokenCreateUrl: [
                'https:',
                '',
                'github' + '.com',
                'settings',
                'tokens',
                'new?description=AGY-Hakimi-Mod-Publisher&scopes=public_repo',
            ].join('/'),
        };
    }
    function updatePublishConfig({ repo, branch, githubToken, clearToken = false } = {}) {
        const prev = readSavedSettings();
        const nextRepo = repo !== undefined && String(repo).trim() ? String(repo).trim() : prev.repo;
        if (!REPO_SLUG_RE.test(nextRepo)) {
            return {
                ok: false,
                status: 400,
                error: '目标 GitHub 仓库格式须为 owner/repo（例如 LeisureLake/agy-hakimipara）',
            };
        }
        const nextBranch = branch !== undefined && String(branch).trim() ? String(branch).trim() : prev.branch;
        if (!/^[A-Za-z0-9._/-]{1,80}$/.test(nextBranch) || nextBranch.includes('..')) {
            return { ok: false, status: 400, error: '目标分支名称格式无效' };
        }
        let nextToken = prev.githubToken;
        if (clearToken)
            nextToken = '';
        else if (typeof githubToken === 'string' && githubToken.trim()) {
            nextToken = githubToken.trim();
        }
        writeSavedSettings({ repo: nextRepo, branch: nextBranch, githubToken: nextToken });
        return getPublishConfig();
    }
    return {
        readSavedSettings,
        writeSavedSettings,
        resolveAuthToken,
        getPublishConfig,
        updatePublishConfig,
    };
}
