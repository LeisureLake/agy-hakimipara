import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { permitted } from '../src/v5/qzone-guard.mjs';
import { cliHome } from '../src/v5/qzone-cli.js';
import { qzoneCliOnly, qzoneAgent } from '../src/v5/qzone-media.js';
import { executeAgyCliPrintTurn } from '../src/v5/agy-cli-print.js';
import { withLocalImages } from '../src/v5/studio-fallback.js';

test('Only explicit CLI mode selects the new adapter', () => {
    assert.ok(qzoneCliOnly({ backendMode: 'agy-cli' }));
    for (const backendMode of ['client-ls', 'auto', undefined])
        assert.equal(qzoneCliOnly({ backendMode }), false);
    assert.equal(cliHome({ botAgyHome: { enabled: true, effectiveHome: './example' } }), path.resolve('example'));
});

test('Feed inputs cannot grant access to other files, tools or agents', () => {
    const file = fileURLToPath(import.meta.url);
    const check = (name, args, image = false) => permitted({ name, args }, { image, files: [file] });
    assert.ok(check('read_file', { Path: file }));
    assert.ok(!check('read_file', { Path: process.execPath }));
    assert.ok(!check('read_file', { Path: file, TargetFile: process.execPath }));
    for (const tool of ['run_command', 'call_mcp_tool', 'write_file', 'browser_click_element'])
        assert.ok(!check(tool, {}, true));
    assert.ok(!check('invoke_subagent', { TypeName: 'image-generator' }));
    assert.ok(!check('invoke_subagent', { TypeName: 'other' }, true));
    assert.ok(check('invoke_subagent', { TypeName: 'image-generator' }, true));
    assert.ok(!check('generate_image', {}, false));
    assert.ok(!check('generate_image', { ImagePaths: [process.execPath] }, true));
    assert.ok(check('generate_image', { ImagePaths: [file] }, true));
});

test('CLI uses auto permissions, a fresh conversation and stream-json', async () => {
    const result = await executeAgyCliPrintTurn({
        autoMode: true, binaryPath: 'agy', promptText: 'sample',
        spawnImpl(bin, args) {
            assert.ok(!args.includes('--dangerously-skip-permissions'));
            assert.ok(!args.includes('--conversation'));
            assert.equal(args[args.indexOf('--mode') + 1], 'auto');
            assert.ok(args.includes('stream-json'));
            const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
            queueMicrotask(() => {
                child.stdout.end(JSON.stringify({ event: 'result', result: {
                    status: 'SUCCESS', conversation_id: 'abc', response: '{"decision":"skip"}',
                } }) + '\n');
                child.emit('close', 0);
            });
            return child;
        },
    });
    assert.equal(result.conversationId, 'abc');
    assert.equal(JSON.parse(result.response).decision, 'skip');
});

test('Malformed model output fails and media workspace is removed', async () => {
    let dir;
    const agent = qzoneAgent('mock', async ({ workspaceDir }) => {
        dir = workspaceDir;
        return { response: 'not JSON' };
    });
    await assert.rejects(agent.chatJson({ userPrompt: 'test' }));
    await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
    await assert.rejects(withLocalImages([], async workspace => {
        dir = workspace;
        throw Error('timeout');
    }), /timeout/);
    await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
});

test('Native CLI failure keeps text-only fallback and does not select another provider', async () => {
    const { createQzonePosting } = await import('../src/bridge/v5-companion-qzone.js');
    const { resolveDynamicQzoneImages } = createQzonePosting({
        ROOT: process.cwd(), STATE_DIR: process.cwd(), log() {},
        getCfg: () => ({ agy: { backendMode: 'agy-cli', binaryPath: 'invalid-executable' } }),
    }, {}, {}, {});
    const files = await resolveDynamicQzoneImages({
        qCfg: { postNativeImage: true, postImageMode: 'dynamic' }, content: '测试',
    });
    assert.deepEqual(files, []);
});
