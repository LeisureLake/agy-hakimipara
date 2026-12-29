import { fallbackChannel } from '../runtime-error-telemetry.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { resolveFfmpeg } from '../voice-core.js';
import { message } from './ncm-types.js';
function tryClipAudioWithFfmpeg(ffmpegBin, inputPath, outputPath, startSec = 0, durationSec = 0) {
    return new Promise((resolve) => {
        try {
            const args = [
                '-y',
                ...(startSec > 0 ? ['-ss', String(startSec)] : []),
                ...(durationSec > 0 ? ['-t', String(durationSec)] : []),
                '-i',
                inputPath,
                '-vn',
                '-ac',
                '1',
                '-ar',
                '22050',
                '-b:a',
                '64k',
                outputPath,
            ];
            const proc = spawn(ffmpegBin, args, { windowsHide: true, stdio: 'ignore' });
            const timer = setTimeout(() => {
                try {
                    proc.kill();
                }
                catch (cause) {
                    fallbackChannel.publish('ncm-together:cleanup:tryClipAudioWithFfmpeg.kill', cause);
                }
                resolve(false);
            }, 45000);
            proc.on('error', () => {
                clearTimeout(timer);
                resolve(false);
            });
            proc.on('exit', (code) => {
                clearTimeout(timer);
                if (code !== 0)
                    return resolve(false);
                void fs.promises.stat(outputPath).then((stat) => resolve(stat.size > 2048), () => resolve(false));
            });
        }
        catch {
            resolve(false);
        }
    });
}
async function prepareAudio({ weapiPost, cacheDir, fetchImpl, NCM_UA }, id, isUnlimited, effectiveClipSec, ffmpegPath, detail) {
    let audioFilePath = '';
    let audioMode = 'lyrics_only';
    let audioNote = '';
    try {
        const { data } = await weapiPost('/weapi/song/enhance/player/url/v1', {
            ids: JSON.stringify([Number(id)]),
            level: 'standard',
            encodeType: 'mp3',
        });
        const item = Array.isArray(data?.data)
            ? data.data[0]
            : null;
        const audioUrl = String(item?.url || '').trim();
        const isTrial = Boolean(item?.freeTrialInfo);
        if (audioUrl && cacheDir) {
            await fs.promises.mkdir(cacheDir, { recursive: true });
            const rawHex = createHash('sha256').update(`ncm-raw:${id}`).digest('hex').slice(0, 16);
            const targetTag = isUnlimited ? 'full' : `clip${effectiveClipSec}s`;
            const clipHex = createHash('sha256').update(`ncm-${targetTag}:${id}`).digest('hex').slice(0, 16);
            const rawPath = path.join(cacheDir, `aud_${rawHex}.mp3`);
            const clipPath = path.join(cacheDir, `aud_${clipHex}.mp3`);
            if (await fs.promises.stat(clipPath).then((stat) => stat.size > 2048, () => false)) {
                return {
                    audioFilePath: clipPath,
                    audioMode: isUnlimited ? 'audio_full' : `audio_clip_${effectiveClipSec}s`,
                    audioNote: isUnlimited ? '已复用本地整首完整音频缓存' : `已复用本地 ${effectiveClipSec} 秒音频切片`,
                };
            }
            const res = await fetchImpl(audioUrl, { headers: { 'User-Agent': NCM_UA } });
            if (res.ok) {
                const buf = Buffer.from(await res.arrayBuffer());
                if (buf.length > 4096) {
                    await fs.promises.writeFile(rawPath, buf);
                    const ff = resolveFfmpeg({ ffmpegPath });
                    if (isTrial) {
                        audioFilePath = rawPath;
                        audioMode = 'audio_trial_clip';
                        audioNote = 'VIP 试听片段（约 20–30 秒高潮段）';
                    }
                    else if (isUnlimited || (detail.durationSec > 0 && detail.durationSec <= effectiveClipSec)) {
                        const transcoded = await tryClipAudioWithFfmpeg(ff, rawPath, clipPath, 0, 0);
                        if (transcoded) {
                            audioFilePath = clipPath;
                            audioMode = 'audio_full';
                            audioNote = '已准备整首完整音频';
                            try {
                                await fs.promises.unlink(rawPath);
                            }
                            catch (cause) {
                                fallbackChannel.publish('ncm-together:cleanup:prepareTrackForListening.unlink', cause);
                            }
                        }
                        else if (buf.length <= 16 * 1024 * 1024) {
                            audioFilePath = rawPath;
                            audioMode = 'audio_full';
                            audioNote = '已直接准备整首标准音质完整音频';
                        }
                        else {
                            audioNote = '音频体积过大且未配置 ffmpeg，已降级为歌词模式';
                        }
                    }
                    else {
                        const totalSec = detail.durationSec || 180;
                        const startSec = Math.max(0, Math.min(Math.max(0, totalSec - effectiveClipSec), Math.round(totalSec * 0.25)));
                        const clipped = await tryClipAudioWithFfmpeg(ff, rawPath, clipPath, startSec, effectiveClipSec);
                        if (clipped) {
                            audioFilePath = clipPath;
                            audioMode = `audio_clip_${effectiveClipSec}s`;
                            audioNote = `已截取 ${effectiveClipSec} 秒音轨（${startSec}s–${startSec + effectiveClipSec}s）`;
                            try {
                                await fs.promises.unlink(rawPath);
                            }
                            catch (cause) {
                                fallbackChannel.publish('ncm-together:cleanup:prepareTrackForListening.unlink', cause);
                            }
                        }
                        else if (buf.length <= 16 * 1024 * 1024) {
                            audioFilePath = rawPath;
                            audioMode = 'audio_full';
                            audioNote = '本机未配置 ffmpeg，直接提供整首标准音质音频';
                        }
                        else {
                            audioNote = '音频体积过大且未配置 ffmpeg，已降级为歌词模式';
                        }
                    }
                }
            }
        }
    }
    catch (err) {
        audioNote = `拉取音频失败，已自动降级歌词模式（${message(err)}）`;
    }
    return { audioFilePath, audioMode, audioNote };
}
export function createTrackReader(runtime, { fetchSongDetail, fetchSongLyrics }) {
    const { state, normalizeNcmConfig, normalizeListenClipSec, getConfig } = runtime; /** 为指定歌曲准备听感分析材料：已缓存 Song ID 直接返回卡片（0 音频消耗）；未缓存则按配置准备整首完整音轨或自定义秒数切片 */
    async function prepareTrackForListening(songId, { ffmpegPath = '', clipSec = undefined } = {}) {
        const id = String(songId || '').trim();
        const currentCfg = normalizeNcmConfig(typeof getConfig === 'function' ? getConfig() : {});
        const effectiveClipSec = normalizeListenClipSec(clipSec, currentCfg.listenClipSec);
        const isUnlimited = effectiveClipSec === 0;
        const cachedCard = state.songCards[id] || null;
        if (cachedCard) {
            const detail = await fetchSongDetail(id).catch(() => ({
                songId: id,
                name: cachedCard.name || '',
                artist: cachedCard.artist || '',
                album: cachedCard.album || '',
                coverUrl: cachedCard.coverUrl || '',
                durationSec: cachedCard.durationSec || 0,
            }));
            const lyrics = await fetchSongLyrics(id).catch(() => ({ lines: [], raw: '' }));
            return {
                ok: true,
                songId: id,
                cached: true,
                detail,
                card: cachedCard,
                lyricsCount: lyrics.lines.length,
                lyricsPreview: lyrics.lines
                    .slice(0, 240)
                    .map((l) => `[${Math.floor(l.timeSec / 60)}:${String(Math.floor(l.timeSec % 60)).padStart(2, '0')}] ${l.text}`)
                    .join('\n'),
                audioFilePath: '',
                audioFile: '',
                mode: 'cached_card',
            };
        }
        const detail = await fetchSongDetail(id);
        const lyrics = await fetchSongLyrics(id);
        // 未缓存：拉取音频直链（支持整首完整转码或按秒数裁切；VIP 受限曲目降级官方试听段）
        const { audioFilePath, audioMode, audioNote } = await prepareAudio(runtime, id, isUnlimited, effectiveClipSec, ffmpegPath, detail);
        return {
            ok: true,
            songId: id,
            cached: false,
            detail,
            card: null,
            lyricsCount: lyrics.lines.length,
            lyricsPreview: lyrics.lines
                .slice(0, 240)
                .map((l) => `[${Math.floor(l.timeSec / 60)}:${String(Math.floor(l.timeSec % 60)).padStart(2, '0')}] ${l.text}`)
                .join('\n'),
            audioFilePath,
            audioFile: audioFilePath,
            mode: audioMode,
            audioNote,
        };
    }
    return prepareTrackForListening;
}
