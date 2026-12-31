import { composeTtsSignal } from './tts-runtime.js';
import { vertexContent } from './vertex-client.js';
function wave(part) {
    const mime = String(part.mimeType || part.mime_type || '').toLowerCase();
    const pcm = Buffer.from(String(part.data || ''), 'base64');
    if (pcm.length < 256 || pcm.length > 16 * 1024 * 1024)
        throw new Error('Vertex AI 音频大小异常');
    const result = { buffer: pcm, ext: '.wav', mimeType: 'audio/wav' };
    if (pcm.toString('ascii', 0, 4) === 'RIFF' && pcm.toString('ascii', 8, 12) === 'WAVE')
        return result;
    const rate = Number(/rate=([0-9]+)/.exec(mime)?.[1] || 24000);
    if (!/^audio\/(l16|pcm|x-raw)(;|$)/.test(mime) || ![24000, 48000].includes(rate) || pcm.length % 2)
        throw new Error('Vertex AI 音频格式不支持');
    const wav = Buffer.alloc(44);
    wav.write('RIFF');
    wav.writeUInt32LE(36 + pcm.length, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(pcm.length, 40);
    return { ...result, buffer: Buffer.concat([wav, pcm]) };
}
export async function vertexSpeech(text, cfg, transport, caller) {
    const signal = composeTtsSignal(caller, 45_000);
    const location = cfg.geminiLocation || 'global';
    const model = cfg.geminiModel || 'gemini-3.8-flash-tts';
    if (!['global', 'us', 'eu'].includes(location) || !/^gemini-3\.8-flash(-lite)?-tts$/.test(model))
        throw new Error('Vertex AI 语音模型或区域不支持');
    const body = JSON.stringify({ contents: [{ role: 'user', parts: [{ text }] }], generationConfig: {
            responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: cfg.geminiVoice || 'Kore' } },
        } });
    const response = await vertexContent(model, location, body, transport, signal, '语音');
    const json = await response.json().catch(() => { throw new Error('Vertex AI 语音响应异常'); });
    const parts = json.candidates?.[0]?.content?.parts || [];
    const audio = parts.map(p => p.inlineData || p.inline_data).find(p => p?.data);
    if (!audio)
        throw new Error('Vertex AI 未返回语音');
    return wave(audio);
}
