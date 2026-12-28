#!/usr/bin/env node
/**
 * 自动发布 GitHub Release 说明生成与社区贡献者补全工具
 *
 * 结合：
 * 1. CHANGELOG.md 中的对应版本说明（支持跨多版本汇总）
 * 2. GitHub 官方 generate-notes 生成的已合并 PR 与 New Contributors
 * 3. 补扫区间提交与更新日志中显式引用的 `PR #NNN`（覆盖本地整合后 closed 的 PR 及跨分支合入的插件市场 PR）
 * 4. 补扫未关联已合并 PR 的直推提交与 Co-authored-by 共同作者，排除发版/维护提交
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const GITHUB_API_VERSION = '2022-11-28';
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_COMPARE_PAGES = 20;
const MAX_PR_RANGE_SPAN = 20;
const LOOKUP_CONCURRENCY = 6;
const SEMVER_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const CHANGELOG_HEADING_RE = /^##\s+(v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\s*\(([^)]*)\))?\s*$/;
function isBotLogin(login) {
    const s = String(login || '')
        .trim()
        .toLowerCase();
    if (!s)
        return true;
    if (s === 'noreply' || s === 'unknown')
        return true;
    if (s.endsWith('[bot]') || s.endsWith('-bot'))
        return true;
    return s === 'dependabot' || s === 'github-actions' || s === 'renovate' || s === 'coderabbitai';
}
export function parseSemverTag(tag) {
    const m = SEMVER_TAG_RE.exec(String(tag || '').trim());
    if (!m)
        return null;
    return {
        raw: m[0],
        major: Number(m[1]),
        minor: Number(m[2]),
        patch: Number(m[3]),
        prerelease: m[4] ? m[4].split('.') : [],
    };
}
export function isPrereleaseTag(tag) {
    const parsed = parseSemverTag(tag);
    return parsed ? parsed.prerelease.length > 0 : String(tag || '').includes('-');
}
function compareIdentifiers(a, b) {
    const aNum = /^\d+$/.test(a);
    const bNum = /^\d+$/.test(b);
    if (aNum && bNum)
        return Number(a) - Number(b);
    if (aNum)
        return -1;
    if (bNum)
        return 1;
    return a < b ? -1 : a > b ? 1 : 0;
}
export function compareSemverTags(a, b) {
    const pa = parseSemverTag(a);
    const pb = parseSemverTag(b);
    if (!pa && !pb)
        return 0;
    if (!pa)
        return -1;
    if (!pb)
        return 1;
    for (const key of ['major', 'minor', 'patch']) {
        if (pa[key] !== pb[key])
            return pa[key] - pb[key];
    }
    const aPre = pa.prerelease;
    const bPre = pb.prerelease;
    if (aPre.length === 0 && bPre.length === 0)
        return 0;
    if (aPre.length === 0)
        return 1;
    if (bPre.length === 0)
        return -1;
    const len = Math.max(aPre.length, bPre.length);
    for (let i = 0; i < len; i += 1) {
        if (i >= aPre.length)
            return -1;
        if (i >= bPre.length)
            return 1;
        const diff = compareIdentifiers(aPre[i], bPre[i]);
        if (diff !== 0)
            return diff;
    }
    return 0;
}
export function buildReleaseTitle(tag) {
    const clean = String(tag || '').trim();
    return isPrereleaseTag(clean)
        ? `AGY 哈基米控制台 ${clean} 预发布版`
        : `AGY 哈基米控制台 ${clean} 正式版`;
}
function normalizeTagKey(tag) {
    const clean = String(tag || '').trim();
    return clean.startsWith('v') ? clean : `v${clean}`;
}
export function extractChangelogSections(changelogText, tagsInRange = []) {
    const normalized = String(changelogText || '').replace(/\r\n?/g, '\n');
    const wanted = [];
    const wantedSet = new Set();
    for (const t of tagsInRange) {
        const key = normalizeTagKey(t);
        if (!wantedSet.has(key)) {
            wantedSet.add(key);
            wanted.push(key);
        }
    }
    if (wanted.length === 0)
        return '';
    const lines = normalized.split('\n');
    const sections = new Map();
    let currentKey = '';
    let currentHeading = '';
    let buffer = [];
    const flush = () => {
        if (!currentKey)
            return;
        const body = buffer.join('\n').trim();
        if (!sections.has(currentKey)) {
            sections.set(currentKey, { heading: currentHeading, body });
        }
        currentKey = '';
        currentHeading = '';
        buffer = [];
    };
    for (const line of lines) {
        const m = CHANGELOG_HEADING_RE.exec(line);
        if (m) {
            flush();
            currentKey = normalizeTagKey(m[1]);
            currentHeading = line.trim();
            continue;
        }
        if (currentKey) {
            buffer.push(line);
        }
    }
    flush();
    const matched = wanted
        .filter((key) => sections.has(key))
        .sort((a, b) => compareSemverTags(b, a))
        .map((key) => sections.get(key))
        .filter((item) => item && item.body);
    if (matched.length === 0)
        return '';
    if (matched.length === 1)
        return matched[0].body;
    return matched.map((item) => `${item.heading}\n\n${item.body}`).join('\n\n');
}
export function extractReferencedPrNumbers(text) {
    const input = String(text || '');
    const numbers = new Set();
    // 匹配 `PR #245`, `PRs #232-#235`, `PR #235, PR #243`, `PR #240, #241`, `PR #240、#241`
    const prBlockRe = /\bPRs?\s+(#[0-9]+(?:\s*(?:[-–—~]|,\s*(?:PRs?\s+)?|、\s*(?:PRs?\s+)?|\/\s*(?:PRs?\s+)?)\s*#[0-9]+)*)/gi;
    let match;
    while ((match = prBlockRe.exec(input)) !== null) {
        const block = match[1];
        // 先处理范围表达，如 `#232-#235`
        const rangeRe = /#(\d+)\s*[-–—~]\s*#(\d+)/g;
        let rangeMatch;
        while ((rangeMatch = rangeRe.exec(block)) !== null) {
            const start = Number(rangeMatch[1]);
            const end = Number(rangeMatch[2]);
            if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start > 0 && end >= start) {
                if (end - start <= MAX_PR_RANGE_SPAN) {
                    for (let n = start; n <= end; n += 1)
                        numbers.add(n);
                }
            }
        }
        // 再补充块内所有单独出现的 `#NNN`
        const singleRe = /#(\d+)/g;
        let singleMatch;
        while ((singleMatch = singleRe.exec(block)) !== null) {
            const n = Number(singleMatch[1]);
            if (Number.isSafeInteger(n) && n > 0)
                numbers.add(n);
        }
    }
    return [...numbers].sort((a, b) => a - b);
}
export function extractCoAuthorLogins(commitMessage) {
    const logins = new Set();
    const re = /^Co-authored-by:\s*[^<\r\n]*<([^>\r\n]+)>/gim;
    let match;
    while ((match = re.exec(String(commitMessage || ''))) !== null) {
        const email = match[1].trim();
        const noreplyMatch = /^(?:\d+\+)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))@users\.noreply\.github\.com$/i.exec(email);
        if (!noreplyMatch)
            continue;
        const login = noreplyMatch[1];
        if (!isBotLogin(login))
            logins.add(login);
    }
    return [...logins];
}
export function isReleaseHousekeepingCommit(subject, currentTag = '') {
    const trimmed = String(subject || '').trim();
    if (!trimmed)
        return true;
    if (/^chore\(release\):/i.test(trimmed))
        return true;
    if (/^chore(?:\([^)]*\))?:\s*release\b/i.test(trimmed))
        return true;
    if (/^release\([^)]*\):/i.test(trimmed))
        return true;
    if (/^docs\(changelog\):/i.test(trimmed))
        return true;
    if (/^chore\(bump\):/i.test(trimmed))
        return true;
    if (/^chore(?:\([^)]*\))?:\s*bump\b/i.test(trimmed))
        return true;
    if (currentTag) {
        const version = String(currentTag)
            .replace(/^v/, '')
            .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`^release\\s+v?${version}\\b`, 'i').test(trimmed))
            return true;
    }
    return false;
}
export function generatedNotesWithoutFullChangelog(notes) {
    return String(notes || '')
        .replace(/\r\n?/g, '\n')
        .replace(/^\*\*Full Changelog(?:\*\*:|:\*\*)[^\n]*(?:\n)?/gim, '')
        .trim();
}
function apiEndpoint(apiUrl, pathname) {
    const base = String(apiUrl || '')
        .trim()
        .replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) {
        throw new Error(`invalid GITHUB_API_URL: ${apiUrl}`);
    }
    return `${base}${pathname}`;
}
function requestHeaders(token) {
    return {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': GITHUB_API_VERSION,
        'User-Agent': 'agy-hakimipara-release-workflow',
    };
}
function requestSignal() {
    return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
}
async function githubFetch(url, options, fetchImpl, context) {
    try {
        return await fetchImpl(url, options);
    }
    catch (error) {
        if (options.signal?.aborted ||
            error?.name === 'AbortError' ||
            error?.name === 'TimeoutError') {
            throw new Error(`${context} timed out`, { cause: error });
        }
        throw new Error(`${context} request failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
}
async function githubJson(url, token, fetchImpl, signalFactory, context, { allowNotFound = false } = {}) {
    const response = await githubFetch(url, {
        headers: requestHeaders(token),
        signal: signalFactory(),
    }, fetchImpl, context);
    if (allowNotFound && response.status === 404)
        return null;
    if (!response.ok) {
        const detail = await response.text();
        throw new Error(`${context} failed (${response.status}): ${detail}`);
    }
    try {
        return await response.json();
    }
    catch {
        throw new Error(`${context} response was not valid JSON`);
    }
}
async function mapConcurrent(values, concurrency, mapper) {
    const results = new Array(values.length);
    let nextIndex = 0;
    async function worker() {
        while (nextIndex < values.length) {
            const index = nextIndex;
            nextIndex += 1;
            results[index] = await mapper(values[index], index);
        }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, worker));
    return results;
}
export async function fetchGeneratedNotes({ repository, tag, previousTag = '', token, apiUrl = process.env.GITHUB_API_URL || 'https://api.github.com', fetchImpl = fetch, signalFactory = requestSignal, }) {
    if (!repository || !tag || !token) {
        throw new Error('repository, tag, and token are required');
    }
    const payload = { tag_name: tag };
    if (previousTag)
        payload.previous_tag_name = previousTag;
    const response = await githubFetch(apiEndpoint(apiUrl, `/repos/${repository}/releases/generate-notes`), {
        method: 'POST',
        headers: {
            ...requestHeaders(token),
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: signalFactory(),
    }, fetchImpl, 'GitHub release-notes generation');
    if (!response.ok) {
        const detail = await response.text();
        throw new Error(`GitHub release-notes generation failed (${response.status}): ${detail}`);
    }
    let body;
    try {
        body = await response.json();
    }
    catch {
        throw new Error('GitHub release-notes response was not valid JSON');
    }
    if (typeof body.body !== 'string') {
        throw new Error('GitHub release-notes response did not contain a body');
    }
    return body.body;
}
function extractPrNumbersFromNotes(notes) {
    const set = new Set();
    const re = /(?:\/pull\/|#)(\d+)(?!\d)/g;
    let match;
    while ((match = re.exec(String(notes || ''))) !== null) {
        const n = Number(match[1]);
        if (Number.isSafeInteger(n) && n > 0)
            set.add(n);
    }
    return set;
}
function extractMentionedLoginsFromNotes(notes) {
    const list = [];
    const seen = new Set();
    const re = /by\s+@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?)(?=$|[\s.,;:)!?])/gi;
    let match;
    while ((match = re.exec(String(notes || ''))) !== null) {
        const login = match[1];
        const key = login.toLowerCase();
        if (!isBotLogin(login) && !seen.has(key)) {
            seen.add(key);
            list.push(login);
        }
    }
    return list;
}
export async function fetchSupplementalContributions({ repository, tag, previousTag = '', generatedNotes = '', changelogSection = '', token, apiUrl = process.env.GITHUB_API_URL || 'https://api.github.com', fetchImpl = fetch, signalFactory = requestSignal, warn = console.warn, }) {
    if (!repository || !tag || !token) {
        throw new Error('repository, tag, and token are required');
    }
    const baseUrl = apiEndpoint(apiUrl, `/repos/${repository}`);
    const existingPrNumbers = extractPrNumbersFromNotes(generatedNotes);
    const compareCommits = [];
    if (previousTag) {
        let lastTotalCommits = null;
        for (let page = 1; page <= MAX_COMPARE_PAGES; page += 1) {
            const comparison = await githubJson(`${baseUrl}/compare/${encodeURIComponent(previousTag)}...${encodeURIComponent(tag)}?per_page=100&page=${page}`, token, fetchImpl, signalFactory, 'GitHub compare lookup');
            if (!Array.isArray(comparison?.commits)) {
                throw new Error('GitHub compare response did not contain commits');
            }
            if (typeof comparison.total_commits === 'number') {
                lastTotalCommits = comparison.total_commits;
            }
            compareCommits.push(...comparison.commits);
            if (comparison.commits.length < 100)
                break;
        }
        if (lastTotalCommits !== null && lastTotalCommits > compareCommits.length) {
            throw new Error(`GitHub compare lookup truncated: fetched ${compareCommits.length} of ${lastTotalCommits} commits between ${previousTag} and ${tag}`);
        }
    }
    else {
        warn(`[prepare-release-notes] previousTag is empty for ${tag}; skipping compare-based direct commits and co-author scan.`);
    }
    const candidatePrSet = new Set(extractReferencedPrNumbers(changelogSection));
    const coAuthorLogins = [];
    for (const commit of compareCommits) {
        const msg = commit?.commit?.message || '';
        for (const num of extractReferencedPrNumbers(msg)) {
            candidatePrSet.add(num);
        }
        for (const login of extractCoAuthorLogins(msg)) {
            coAuthorLogins.push(login);
        }
    }
    const candidatePrNumbers = [...candidatePrSet]
        .filter((num) => !existingPrNumbers.has(num))
        .sort((a, b) => a - b);
    const integratedPrResults = await mapConcurrent(candidatePrNumbers, LOOKUP_CONCURRENCY, async (num) => {
        const pr = await githubJson(`${baseUrl}/pulls/${num}`, token, fetchImpl, signalFactory, `GitHub PR #${num} lookup`, { allowNotFound: true });
        if (!pr || pr.state !== 'closed')
            return null;
        const authorLogin = pr.user?.login || '';
        if (!authorLogin || isBotLogin(authorLogin))
            return null;
        return {
            number: pr.number || num,
            title: String(pr.title || '').trim(),
            authorLogin,
            htmlUrl: pr.html_url || `https://github.com/${repository}/pull/${num}`,
        };
    });
    const integratedPrs = integratedPrResults.filter((item) => item !== null);
    const directCommitResults = await mapConcurrent(compareCommits, LOOKUP_CONCURRENCY, async (commit) => {
        const sha = commit?.sha;
        const subject = String(commit?.commit?.message || '')
            .split('\n')[0]
            ?.trim();
        if (!sha || !subject || isReleaseHousekeepingCommit(subject, tag))
            return null;
        const pulls = await githubJson(`${baseUrl}/commits/${sha}/pulls`, token, fetchImpl, signalFactory, `GitHub commit ${sha.slice(0, 7)} PR lookup`, { allowNotFound: true });
        if (Array.isArray(pulls) && pulls.some((pull) => pull?.merged_at))
            return null;
        const authorLogin = commit.author?.login && !isBotLogin(commit.author.login) ? commit.author.login : null;
        const authorName = String(commit.commit?.author?.name || '').trim();
        return {
            sha,
            subject,
            authorLogin,
            authorName,
        };
    });
    const directCommits = directCommitResults.filter((item) => item !== null);
    const contributors = [];
    const seenContributors = new Set();
    const addContributor = (login) => {
        const clean = String(login || '').trim();
        if (!clean || isBotLogin(clean))
            return;
        const key = clean.toLowerCase();
        if (!seenContributors.has(key)) {
            seenContributors.add(key);
            contributors.push(clean);
        }
    };
    for (const login of extractMentionedLoginsFromNotes(generatedNotes))
        addContributor(login);
    for (const pr of integratedPrs)
        addContributor(pr.authorLogin);
    for (const c of directCommits)
        addContributor(c.authorLogin ?? '');
    for (const login of coAuthorLogins)
        addContributor(login);
    return { integratedPrs, directCommits, contributors };
}
function formatDirectCommitLine(repository, commit) {
    const shortSha = String(commit.sha || '').slice(0, 7);
    const shaLink = `[${shortSha}](https://github.com/${repository}/commit/${commit.sha})`;
    if (commit.authorLogin) {
        return `* ${commit.subject} by @${commit.authorLogin} (${shaLink})`;
    }
    const cleanName = String(commit.authorName || '').trim();
    if (cleanName && !isBotLogin(cleanName)) {
        return `* ${commit.subject} by ${cleanName} (${shaLink})`;
    }
    return `* ${commit.subject} (${shaLink})`;
}
function mergeIntoWhatsChanged(baseNotes, { repository, integratedPrs = [], directCommits = [] }) {
    const body = generatedNotesWithoutFullChangelog(baseNotes);
    const existingPrNumbers = extractPrNumbersFromNotes(body);
    const extraLines = [];
    for (const pr of integratedPrs) {
        if (existingPrNumbers.has(pr.number))
            continue;
        extraLines.push(`* ${pr.title} by @${pr.authorLogin} in ${pr.htmlUrl || `#${pr.number}`}`);
        existingPrNumbers.add(pr.number);
    }
    for (const commit of directCommits) {
        const shortSha = String(commit.sha || '').slice(0, 7);
        if (shortSha && body.includes(shortSha))
            continue;
        extraLines.push(formatDirectCommitLine(repository, commit));
    }
    if (extraLines.length === 0)
        return body;
    const extraBlock = extraLines.join('\n');
    if (!body)
        return `## What's Changed\n${extraBlock}`;
    const heading = /^## What's Changed\s*$/m;
    const headingMatch = heading.exec(body);
    if (!headingMatch)
        return `## What's Changed\n${extraBlock}\n\n${body}`.trim();
    const sectionStart = headingMatch.index + headingMatch[0].length;
    const followingHeading = /^## /m.exec(body.slice(sectionStart));
    const insertionPoint = followingHeading ? sectionStart + followingHeading.index : body.length;
    const before = body.slice(0, insertionPoint).trimEnd();
    const after = body.slice(insertionPoint).trimStart();
    return after ? `${before}\n${extraBlock}\n\n${after}` : `${before}\n${extraBlock}`;
}
export function composeReleaseNotes({ repository, tag, previousTag = '', changelogSection = '', generatedNotes = '', integratedPrs = [], directCommits = [], contributors = [], }) {
    const repoOwner = String(repository || '').split('/')[0] || '';
    const allContributors = [];
    const seen = new Set();
    const add = (login) => {
        const clean = String(login || '').trim();
        if (!clean || isBotLogin(clean))
            return;
        const key = clean.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            allContributors.push(clean);
        }
    };
    for (const login of contributors)
        add(login);
    for (const login of extractMentionedLoginsFromNotes(generatedNotes))
        add(login);
    for (const pr of integratedPrs)
        add(pr.authorLogin);
    for (const c of directCommits)
        add(c.authorLogin ?? '');
    const externalContributors = allContributors.filter((login) => login.toLowerCase() !== repoOwner.toLowerCase());
    const shoutoutLine = externalContributors.length > 0
        ? `> 🙌 感谢本版本参与共创的社区贡献者：${externalContributors.map((u) => `@${u}`).join('、')}`
        : '';
    const mergedDetails = mergeIntoWhatsChanged(generatedNotes, {
        repository,
        integratedPrs,
        directCommits,
    });
    const compareUrl = previousTag
        ? `https://github.com/${repository}/compare/${previousTag}...${tag}`
        : '';
    const cleanChangelog = String(changelogSection || '').trim();
    if (cleanChangelog) {
        const parts = [cleanChangelog];
        if (shoutoutLine)
            parts.push(shoutoutLine);
        const summaryHtml = compareUrl
            ? `<summary><strong>Full Changelog & 贡献明细：</strong> <a href="${compareUrl}">${previousTag}...${tag}</a></summary>`
            : `<summary><strong>Full Changelog & 贡献明细</strong></summary>`;
        parts.push(`<details>\n${summaryHtml}\n\n${mergedDetails || '_暂无更多提交明细_'}\n\n</details>`);
        return `${parts.join('\n\n')}\n`;
    }
    const parts = [];
    if (shoutoutLine)
        parts.push(shoutoutLine);
    if (mergedDetails)
        parts.push(mergedDetails);
    if (compareUrl) {
        parts.push(`**Full Changelog**: ${compareUrl}`);
    }
    return `${parts.join('\n\n')}\n`;
}
function parseCliArgs(argv) {
    const opts = {
        tag: '',
        prevTag: '',
        tagsInRange: [],
        changelog: 'CHANGELOG.md',
        output: '',
        titleOutput: '',
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        const next = argv[i + 1];
        if (arg === '--tag' && next !== undefined) {
            opts.tag = next.trim();
            i += 1;
        }
        else if (arg === '--prev-tag' && next !== undefined) {
            opts.prevTag = next.trim();
            i += 1;
        }
        else if (arg === '--tags-in-range' && next !== undefined) {
            opts.tagsInRange = next
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean);
            i += 1;
        }
        else if (arg === '--changelog' && next !== undefined) {
            opts.changelog = next.trim();
            i += 1;
        }
        else if (arg === '--output' && next !== undefined) {
            opts.output = next.trim();
            i += 1;
        }
        else if (arg === '--title-output' && next !== undefined) {
            opts.titleOutput = next.trim();
            i += 1;
        }
    }
    return opts;
}
async function main() {
    const opts = parseCliArgs(process.argv.slice(2));
    const repository = process.env.GITHUB_REPOSITORY || '';
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
    if (!opts.tag || !opts.output) {
        throw new Error('usage: node scripts/prepare-release-notes.mjs --tag <vX.Y.Z> [--prev-tag <vA.B.C>] [--tags-in-range <v1,v2>] [--changelog CHANGELOG.md] --output <file> [--title-output <file>]');
    }
    if (!parseSemverTag(opts.tag)) {
        throw new Error(`invalid SemVer tag: ${opts.tag}`);
    }
    if (!repository || !token) {
        throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN (or GH_TOKEN) are required');
    }
    let changelogText = '';
    try {
        changelogText = await fs.readFile(opts.changelog, 'utf8');
    }
    catch (err) {
        if (err?.code !== 'ENOENT')
            throw err;
    }
    const tagsInRange = opts.tagsInRange.length > 0 ? opts.tagsInRange : [opts.tag];
    const changelogSection = extractChangelogSections(changelogText, tagsInRange);
    const generatedNotes = await fetchGeneratedNotes({
        repository,
        tag: opts.tag,
        previousTag: opts.prevTag,
        token,
    });
    const { integratedPrs, directCommits, contributors } = await fetchSupplementalContributions({
        repository,
        tag: opts.tag,
        previousTag: opts.prevTag,
        generatedNotes,
        changelogSection,
        token,
    });
    const body = composeReleaseNotes({
        repository,
        tag: opts.tag,
        previousTag: opts.prevTag,
        changelogSection,
        generatedNotes,
        integratedPrs,
        directCommits,
        contributors,
    });
    await fs.writeFile(opts.output, body, 'utf8');
    if (opts.titleOutput) {
        await fs.writeFile(opts.titleOutput, `${buildReleaseTitle(opts.tag)}\n`, 'utf8');
    }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    main().catch((error) => {
        console.error(`[prepare-release-notes] ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
    });
}
