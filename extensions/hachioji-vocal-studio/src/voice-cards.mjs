import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJson } from './job-store.mjs';

const CARD_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const ALLOWED_PITCH_MODES = new Set(['auto_high', 'auto_mid', 'manual']);
const ALLOWED_VC_ENGINES = new Set(['seed_vc', 'rvc']);
const ALLOWED_TTS_ENGINES = new Set(['f5_tts', 'edge_rvc']);
const ALLOWED_REF_EXTS = new Set(['.wav', '.mp3', '.flac']);
const MAX_REF_AUDIO_BYTES = 10 * 1024 * 1024;

const DEFAULT_CARD_FIELDS = Object.freeze({
  author: 'local',
  tags: [],
  description: '',
  modelId: '',
  recipe: null,
  vcEngine: 'rvc',
  ttsEngine: 'edge_rvc',
  refAudioPath: '',
  refText: '',
  seedVcSteps: 30,
  seedVcCfg: 0.7,
  comfortPitchMode: 'auto_high',
  targetF0Hz: 520,
  manualPitch: 0,
  indexRate: 0.65,
  protect: 0.33,
  dereverb: true,
  deEssStrength: 0.45,
  airBoostDb: 2.0,
  roomReverb: 0.18,
  warmthDb: 0.0,
  targetLufs: -14.0,
  vocalGainDb: 1.5,
  instGainDb: -1.5,
});

const BUILTIN_COMMUNITY_CARDS = Object.freeze([
  {
    id: 'community-genki-miku',
    name: '元气甜美初音',
    author: 'Hachioji Studio',
    tags: ['元气', '甜美', '高音', '清亮'],
    description: '高通透明亮声线，适合 J-Pop、术力口与轻快元气曲目，自动拉升至舒适高音域。',
    modelId: '',
    recipe: null,
    comfortPitchMode: 'auto_high',
    targetF0Hz: 540,
    manualPitch: 0,
    indexRate: 0.68,
    protect: 0.33,
    dereverb: true,
    deEssStrength: 0.48,
    airBoostDb: 2.8,
    roomReverb: 0.16,
    warmthDb: 0.4,
    targetLufs: -13.5,
    vocalGainDb: 1.8,
    instGainDb: -1.6,
    source: 'builtin-community',
  },
  {
    id: 'community-soft-neko',
    name: '软萌气声猫娘',
    author: 'Hachioji Studio',
    tags: ['软萌', '气声', '贴耳', '猫娘'],
    description: '柔和气声与轻暖中频，强化清音保护与齿音柔化，清唱与抒情曲目极具贴耳感。',
    modelId: '',
    recipe: null,
    comfortPitchMode: 'auto_high',
    targetF0Hz: 505,
    manualPitch: 0,
    indexRate: 0.58,
    protect: 0.42,
    dereverb: true,
    deEssStrength: 0.58,
    airBoostDb: 3.1,
    roomReverb: 0.22,
    warmthDb: 1.4,
    targetLufs: -14.0,
    vocalGainDb: 1.6,
    instGainDb: -1.8,
    source: 'builtin-community',
  },
  {
    id: 'community-ethereal-diva',
    name: '清冷空灵歌姬',
    author: 'Hachioji Studio',
    tags: ['清冷', '空灵', '空气感', '大厅混响'],
    description: '高空气感与通透房间残响，略减中低频厚度，呈现清澈空灵的电子歌姬质感。',
    modelId: '',
    recipe: null,
    comfortPitchMode: 'auto_high',
    targetF0Hz: 560,
    manualPitch: 0,
    indexRate: 0.72,
    protect: 0.30,
    dereverb: true,
    deEssStrength: 0.42,
    airBoostDb: 3.5,
    roomReverb: 0.32,
    warmthDb: -1.0,
    targetLufs: -14.5,
    vocalGainDb: 1.4,
    instGainDb: -1.2,
    source: 'builtin-community',
  },
  {
    id: 'community-warm-oneesan',
    name: '温柔治愈御姐',
    author: 'Hachioji Studio',
    tags: ['温柔', '治愈', '中音', '温暖'],
    description: '自然中音域与温暖中低频润色，适合民谣、慢板情歌与夜晚治愈系清唱。',
    modelId: '',
    recipe: null,
    comfortPitchMode: 'auto_mid',
    targetF0Hz: 390,
    manualPitch: 0,
    indexRate: 0.64,
    protect: 0.36,
    dereverb: true,
    deEssStrength: 0.44,
    airBoostDb: 1.1,
    roomReverb: 0.20,
    warmthDb: 2.2,
    targetLufs: -14.0,
    vocalGainDb: 1.5,
    instGainDb: -1.5,
    source: 'builtin-community',
  },
]);

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function clampNum(value, fallback, min, max, integer = false) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.min(max, Math.max(min, n));
  return integer ? Math.round(clamped) : Number(clamped.toFixed(3));
}

function sanitizeCardId(rawId) {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return CARD_ID_RE.test(cleaned) ? cleaned : '';
}

function normalizeTags(tags) {
  if (Array.isArray(tags)) {
    return tags
      .map((t) => String(t || '').trim().slice(0, 24))
      .filter(Boolean)
      .slice(0, 8);
  }
  if (typeof tags === 'string') {
    return tags
      .split(/[,，、\s]+/)
      .map((t) => t.trim().slice(0, 24))
      .filter(Boolean)
      .slice(0, 8);
  }
  return [];
}

export function normalizeVoiceCard(raw, fallbackId = '') {
  const src = raw && typeof raw === 'object' ? raw : {};
  const id = sanitizeCardId(src.id || fallbackId);
  const comfortPitchMode = ALLOWED_PITCH_MODES.has(String(src.comfortPitchMode || '').trim())
    ? String(src.comfortPitchMode).trim()
    : DEFAULT_CARD_FIELDS.comfortPitchMode;

  const refAudioPath = String(src.refAudioPath || '').trim();
  const refText = String(src.refText || '').trim().slice(0, 300);
  const rawVcEngine = String(src.vcEngine || '').trim().toLowerCase();
  const rawTtsEngine = String(src.ttsEngine || '').trim().toLowerCase();
  const vcEngine = ALLOWED_VC_ENGINES.has(rawVcEngine)
    ? rawVcEngine
    : (refAudioPath ? 'seed_vc' : 'rvc');
  const ttsEngine = ALLOWED_TTS_ENGINES.has(rawTtsEngine)
    ? rawTtsEngine
    : (refAudioPath ? 'f5_tts' : 'edge_rvc');

  return {
    id,
    name: String(src.name || id || '未命名音色卡').trim().slice(0, 64),
    author: String(src.author || DEFAULT_CARD_FIELDS.author).trim().slice(0, 48),
    tags: normalizeTags(src.tags),
    description: String(src.description || '').trim().slice(0, 240),
    modelId: String(src.modelId || '').trim().slice(0, 64),
    recipe: src.recipe && typeof src.recipe === 'object' ? src.recipe : null,
    vcEngine,
    ttsEngine,
    refAudioPath,
    refText,
    seedVcSteps: clampNum(src.seedVcSteps, DEFAULT_CARD_FIELDS.seedVcSteps, 10, 60, true),
    seedVcCfg: clampNum(src.seedVcCfg, DEFAULT_CARD_FIELDS.seedVcCfg, 0.1, 1.5, false),
    comfortPitchMode,
    targetF0Hz: clampNum(src.targetF0Hz, DEFAULT_CARD_FIELDS.targetF0Hz, 150, 1100, true),
    manualPitch: clampNum(src.manualPitch, DEFAULT_CARD_FIELDS.manualPitch, -12, 12, true),
    indexRate: clampNum(src.indexRate, DEFAULT_CARD_FIELDS.indexRate, 0, 1, false),
    protect: clampNum(src.protect, DEFAULT_CARD_FIELDS.protect, 0, 0.5, false),
    dereverb: src.dereverb === undefined ? DEFAULT_CARD_FIELDS.dereverb : Boolean(src.dereverb),
    deEssStrength: clampNum(src.deEssStrength, DEFAULT_CARD_FIELDS.deEssStrength, 0, 1, false),
    airBoostDb: clampNum(src.airBoostDb, DEFAULT_CARD_FIELDS.airBoostDb, -6, 10, false),
    roomReverb: clampNum(src.roomReverb, DEFAULT_CARD_FIELDS.roomReverb, 0, 0.8, false),
    warmthDb: clampNum(src.warmthDb, DEFAULT_CARD_FIELDS.warmthDb, -6, 6, false),
    targetLufs: clampNum(src.targetLufs, DEFAULT_CARD_FIELDS.targetLufs, -24, -8, false),
    vocalGainDb: clampNum(src.vocalGainDb, DEFAULT_CARD_FIELDS.vocalGainDb, -12, 12, false),
    instGainDb: clampNum(src.instGainDb, DEFAULT_CARD_FIELDS.instGainDb, -12, 12, false),
    source: String(src.source || 'local').trim().slice(0, 64),
    updatedAt: String(src.updatedAt || new Date().toISOString()).trim(),
  };
}

export function listLocalModels(paths) {
  const modelsDir = paths?.modelsDir;
  if (!modelsDir || !fs.existsSync(modelsDir)) return [];

  const results = [];
  const entries = fs.readdirSync(modelsDir, { withFileTypes: true });

  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;

    if (ent.isDirectory()) {
      const subDir = path.join(modelsDir, ent.name);
      let files = [];
      try {
        files = fs.readdirSync(subDir, { withFileTypes: true });
      } catch {
        continue;
      }

      const pthFile = files.find((f) => f.isFile() && f.name.toLowerCase().endsWith('.pth'));
      if (!pthFile) continue;

      const indexFile = files.find((f) => f.isFile() && f.name.toLowerCase().endsWith('.index'));
      const meta = readJsonSafe(path.join(subDir, 'model.json')) || {};
      const pthPath = path.join(subDir, pthFile.name);
      const indexPath = indexFile ? path.join(subDir, indexFile.name) : '';

      let sizeMB = 0;
      try {
        const stat = fs.statSync(pthPath);
        sizeMB = Number((stat.size / (1024 * 1024)).toFixed(1));
      } catch {
        sizeMB = 0;
      }

      const sourceUrl = String(
        meta.sourceUrl
          || meta.pthUrl
          || (meta.repoId ? `https://huggingface.co/${meta.repoId}` : ''),
      ).trim();

      results.push({
        id: ent.name,
        name: String(meta.name || ent.name).trim(),
        pthPath,
        indexPath,
        sizeMB,
        sourceUrl,
        type: String(meta.type || '').trim(),
        recipe: meta.recipe && typeof meta.recipe === 'object' ? meta.recipe : null,
      });
    } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.pth')) {
      const pthPath = path.join(modelsDir, ent.name);
      const baseName = ent.name.slice(0, -4);
      const candidateIndex = path.join(modelsDir, `${baseName}.index`);
      const indexPath = fs.existsSync(candidateIndex) ? candidateIndex : '';

      let sizeMB = 0;
      try {
        const stat = fs.statSync(pthPath);
        sizeMB = Number((stat.size / (1024 * 1024)).toFixed(1));
      } catch {
        sizeMB = 0;
      }

      results.push({
        id: baseName,
        name: baseName,
        pthPath,
        indexPath,
        sizeMB,
        sourceUrl: '',
        type: '',
        recipe: null,
      });
    }
  }

  results.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  return results;
}

function resolveVoiceCardsDir(paths) {
  if (paths?.voiceCardsDir) return path.resolve(paths.voiceCardsDir);
  if (paths?.runtimeDir) return path.join(path.resolve(paths.runtimeDir), 'voice-cards');
  return '';
}

function resolveRefVoicesDir(paths) {
  if (paths?.refVoicesDir) return path.resolve(paths.refVoicesDir);
  if (paths?.runtimeDir) return path.join(path.resolve(paths.runtimeDir), 'ref-voices');
  return '';
}

function isInsideDir(targetPath, parentDir) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(targetPath));
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

export function listRefVoices(paths) {
  const dir = resolveRefVoicesDir(paths);
  if (!dir || !fs.existsSync(dir)) return [];

  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results = [];
  for (const ent of entries) {
    if (!ent.isFile() || ent.name.startsWith('.')) continue;
    const ext = path.extname(ent.name).toLowerCase();
    if (!ALLOWED_REF_EXTS.has(ext)) continue;

    const id = path.basename(ent.name, ext);
    const refAudioPath = path.join(dir, ent.name);
    const metaPath = path.join(dir, `${id}.json`);
    const meta = readJsonSafe(metaPath) || {};

    let sizeBytes = 0;
    let updatedAt = '';
    try {
      const stat = fs.statSync(refAudioPath);
      sizeBytes = stat.size;
      updatedAt = stat.mtime.toISOString();
    } catch {
      continue;
    }

    results.push({
      id,
      name: String(meta.name || id).trim().slice(0, 64),
      refAudioPath,
      refText: String(meta.refText || meta.text || '').trim().slice(0, 300),
      ext,
      sizeBytes,
      sizeMB: Number((sizeBytes / (1024 * 1024)).toFixed(2)),
      updatedAt: String(meta.updatedAt || updatedAt),
    });
  }

  results.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  return results;
}

export function saveRefVoiceFile(
  paths,
  { id = '', name = '', base64Audio = '', fileName = '', refText = '' } = {},
) {
  const dir = resolveRefVoicesDir(paths);
  if (!dir) {
    throw new Error('无法确定参考音频目录 refVoicesDir，请检查 runtimeDir 配置');
  }

  const rawB64 = String(base64Audio || '').trim();
  if (!rawB64) {
    throw new Error('缺少 base64Audio 参考音频内容');
  }

  let mimeExt = '';
  let pureB64 = rawB64;
  const dataUrlMatch = rawB64.match(/^data:audio\/([a-z0-9.+-]+);base64,([\s\S]+)$/i);
  if (dataUrlMatch) {
    const sub = dataUrlMatch[1].toLowerCase();
    if (sub.includes('mpeg') || sub.includes('mp3')) mimeExt = '.mp3';
    else if (sub.includes('flac')) mimeExt = '.flac';
    else if (sub.includes('wav') || sub.includes('wave')) mimeExt = '.wav';
    pureB64 = dataUrlMatch[2].trim();
  }

  const cleanFileName = path.basename(String(fileName || '').trim());
  const fileExt = cleanFileName ? path.extname(cleanFileName).toLowerCase() : '';
  const ext = ALLOWED_REF_EXTS.has(fileExt)
    ? fileExt
    : (ALLOWED_REF_EXTS.has(mimeExt) ? mimeExt : '.wav');
  if (!ALLOWED_REF_EXTS.has(ext)) {
    throw new Error('仅支持 .wav / .mp3 / .flac 格式的参考音频');
  }

  const rawId = String(id || '').trim()
    || (cleanFileName ? path.basename(cleanFileName, path.extname(cleanFileName)) : '')
    || String(name || '').trim()
    || `ref_${Date.now()}`;
  const cleanId = sanitizeCardId(rawId) || `ref_${Date.now()}`;
  if (!CARD_ID_RE.test(cleanId)) {
    throw new Error('参考音 ID 仅允许字母、数字、下划线和短横线（1~64 字符）');
  }

  const audioBuf = Buffer.from(pureB64, 'base64');
  if (!audioBuf || audioBuf.length === 0) {
    throw new Error('解码后的参考音频数据为空');
  }
  if (audioBuf.length > MAX_REF_AUDIO_BYTES) {
    throw new Error(
      `参考音频体积 ${(audioBuf.length / (1024 * 1024)).toFixed(1)} MB 超过 10 MB 上限`,
    );
  }

  fs.mkdirSync(dir, { recursive: true });
  const targetAudioPath = path.join(dir, `${cleanId}${ext}`);
  const targetMetaPath = path.join(dir, `${cleanId}.json`);
  if (!isInsideDir(targetAudioPath, dir) || !isInsideDir(targetMetaPath, dir)) {
    throw new Error('安全限制：禁止写入参考音频目录之外的路径');
  }

  // 清理同名不同后缀旧文件，避免列表重复
  for (const otherExt of ALLOWED_REF_EXTS) {
    if (otherExt === ext) continue;
    const stale = path.join(dir, `${cleanId}${otherExt}`);
    if (fs.existsSync(stale)) {
      try {
        fs.unlinkSync(stale);
      } catch {
        // ignore
      }
    }
  }

  const tmpPath = `${targetAudioPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, audioBuf);
  fs.renameSync(tmpPath, targetAudioPath);

  const cleanName = String(name || cleanId).trim().slice(0, 64);
  const cleanRefText = String(refText || '').trim().slice(0, 300);
  const updatedAt = new Date().toISOString();
  atomicWriteJson(targetMetaPath, {
    id: cleanId,
    name: cleanName,
    fileName: `${cleanId}${ext}`,
    refText: cleanRefText,
    updatedAt,
  });

  return {
    ok: true,
    id: cleanId,
    name: cleanName,
    refAudioPath: targetAudioPath,
    refText: cleanRefText,
    sizeBytes: audioBuf.length,
  };
}

function resolveVoiceLockPath(paths) {
  if (paths?.voiceLockFile) return path.resolve(paths.voiceLockFile);
  if (paths?.runtimeDir) return path.join(path.resolve(paths.runtimeDir), 'voice-lock.json');
  return '';
}

function resolveCardFilePath(paths, id) {
  const dir = resolveVoiceCardsDir(paths);
  const cleanId = String(id || '').trim();
  if (!dir || !CARD_ID_RE.test(cleanId)) return '';
  return path.join(dir, `${cleanId}.json`);
}

function ensureZeroShotRefCards(paths) {
  const dir = resolveVoiceCardsDir(paths);
  if (!dir) return;
  const refs = listRefVoices(paths);
  if (refs.length === 0) return;

  for (const rv of refs) {
    const cardId = sanitizeCardId(`zs-${rv.id}`) || sanitizeCardId(rv.id);
    if (!cardId) continue;
    const filePath = resolveCardFilePath(paths, cardId);
    if (!filePath || fs.existsSync(filePath)) continue;

    const card = normalizeVoiceCard({
      id: cardId,
      name: `${rv.name} · 零样本`,
      author: 'zero-shot-ref',
      tags: ['零样本', 'Seed-VC', 'F5-TTS', '5秒参考音'],
      description: '基于本地 5 秒参考音频自动生成的零样本音色卡（支持 F5-TTS 自然朗读与 Seed-VC 44.1kHz 翻唱）。',
      modelId: '',
      vcEngine: 'seed_vc',
      ttsEngine: 'f5_tts',
      refAudioPath: rv.refAudioPath,
      refText: rv.refText,
      seedVcSteps: 30,
      seedVcCfg: 0.7,
      comfortPitchMode: 'auto_mid',
      targetF0Hz: 420,
      source: 'zero-shot-ref',
    });
    atomicWriteJson(filePath, card);
  }
}

function ensureBootstrapVoiceCard(paths) {
  ensureZeroShotRefCards(paths);
  const dir = resolveVoiceCardsDir(paths);
  if (!dir) return;

  let existingCards = [];
  if (fs.existsSync(dir)) {
    try {
      existingCards = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.json') && !e.name.endsWith('.tmp'));
    } catch {
      existingCards = [];
    }
  }
  if (existingCards.length > 0) return;

  const models = listLocalModels(paths);
  const preferred = models.find((m) => m.id === 'miku-custom')
    || models.find((m) => m.id === 'hatsune-miku')
    || models[0];
  if (!preferred) return;

  const isCustom = preferred.id === 'miku-custom';
  const bootstrapCard = normalizeVoiceCard({
    id: preferred.id,
    name: isCustom ? '专属定制初音 · Miku Custom' : preferred.name,
    author: 'local-bootstrap',
    tags: isCustom ? ['专属融合', '永久锁定', '甜美初音'] : ['本地模型', '初音'],
    description: isCustom
      ? '由经典初音与 Mitchie M 初音融合定制的专属歌姬音色卡，已开启自动舒适音域与母带精修。'
      : '从本地 RVC 模型自动初始化的默认音色卡。',
    modelId: preferred.id,
    recipe: preferred.recipe || null,
    comfortPitchMode: 'auto_high',
    targetF0Hz: 520,
    manualPitch: 0,
    indexRate: 0.65,
    protect: 0.33,
    dereverb: true,
    deEssStrength: 0.45,
    airBoostDb: 2.2,
    roomReverb: 0.18,
    warmthDb: 0.4,
    targetLufs: -14.0,
    vocalGainDb: 1.5,
    instGainDb: -1.5,
    source: 'local-bootstrap',
  });

  const filePath = resolveCardFilePath(paths, bootstrapCard.id);
  if (filePath) {
    atomicWriteJson(filePath, bootstrapCard);
  }

  // 若本地存在 miku-custom 且尚未建立带 cardId 的锁定文件，则自动设为首张永久锁定音色卡
  if (isCustom) {
    const lockFile = resolveVoiceLockPath(paths);
    const curLock = lockFile ? readJsonSafe(lockFile) : null;
    if (lockFile && (!curLock || (curLock.locked && curLock.modelId === 'miku-custom' && !curLock.cardId))) {
      atomicWriteJson(lockFile, {
        locked: true,
        cardId: bootstrapCard.id,
        modelId: bootstrapCard.modelId,
        updatedAt: new Date().toISOString(),
        note: curLock?.note || '自动初始化专属定制音色卡并永久锁定',
      });
    }
  }
}

export function getVoiceCard(paths, id) {
  ensureBootstrapVoiceCard(paths);
  const filePath = resolveCardFilePath(paths, id);
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = readJsonSafe(filePath);
  if (!raw || typeof raw !== 'object') return null;
  return normalizeVoiceCard(raw, id);
}

export function saveVoiceCard(paths, card) {
  const normalized = normalizeVoiceCard(card, card?.id || card?.modelId);
  if (!normalized.id) {
    throw new Error('音色卡 ID 无效，仅允许字母、数字、下划线和短横线（1~64 字符）');
  }
  const filePath = resolveCardFilePath(paths, normalized.id);
  if (!filePath) {
    throw new Error('无法确定音色卡存储目录，请检查 runtimeDir 配置');
  }
  normalized.updatedAt = new Date().toISOString();
  atomicWriteJson(filePath, normalized);
  return normalized;
}

export function deleteVoiceCard(paths, id) {
  const filePath = resolveCardFilePath(paths, id);
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, deleted: false, error: `未找到音色卡：${id}` };
  }
  fs.unlinkSync(filePath);

  const lockFile = resolveVoiceLockPath(paths);
  const curLock = lockFile ? readJsonSafe(lockFile) : null;
  if (curLock && curLock.cardId === id) {
    atomicWriteJson(lockFile, {
      ...curLock,
      locked: false,
      cardId: '',
      updatedAt: new Date().toISOString(),
      note: '已删除关联音色卡，自动解除锁定',
    });
  }
  return { ok: true, deleted: true, id };
}

export function exportVoiceCard(paths, id) {
  const card = getVoiceCard(paths, id);
  if (!card) {
    throw new Error(`未找到可导出的音色卡：${id}`);
  }
  return {
    schema: 'hachioji-voice-card/v1',
    exportedAt: new Date().toISOString(),
    card,
  };
}

export function importVoiceCard(paths, raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) throw new Error('导入内容为空');
    obj = JSON.parse(trimmed);
  }
  if (!obj || typeof obj !== 'object') {
    throw new Error('音色卡 JSON 格式无效');
  }
  const candidate = obj.card && typeof obj.card === 'object' ? obj.card : obj;
  const id = sanitizeCardId(candidate.id || candidate.name || `card_${Date.now()}`);
  if (!id) {
    throw new Error('无法从导入内容生成合法的音色卡 ID');
  }
  return saveVoiceCard(paths, {
    ...candidate,
    id,
    source: candidate.source || 'imported',
  });
}

export function getVoiceLock(paths, config) {
  ensureBootstrapVoiceCard(paths);
  const lockFile = resolveVoiceLockPath(paths);
  if (lockFile && fs.existsSync(lockFile)) {
    const data = readJsonSafe(lockFile);
    if (data && typeof data === 'object') {
      const cardId = String(data.cardId || '').trim();
      const modelId = String(data.modelId || '').trim();
      const locked = Boolean(data.locked) && Boolean(cardId || modelId);
      return {
        locked,
        cardId,
        modelId,
        updatedAt: String(data.updatedAt || '').trim(),
        note: String(data.note || '').trim(),
      };
    }
  }

  const cfg = config && typeof config === 'object' ? config : {};
  const fallbackCardId = String(cfg.lockedCardId || '').trim();
  const fallbackModelId = String(cfg.lockedModel || '').trim();
  const fallbackLockVoice = cfg.lockVoice === undefined ? true : Boolean(cfg.lockVoice);
  return {
    locked: Boolean(fallbackLockVoice && (fallbackCardId || fallbackModelId)),
    cardId: fallbackCardId,
    modelId: fallbackModelId,
    updatedAt: '',
    note: '',
  };
}

export function setVoiceLock(paths, { locked, cardId = '', modelId = '', note = '' } = {}) {
  const lockFile = resolveVoiceLockPath(paths);
  if (!lockFile) {
    throw new Error('无法确定 voice-lock.json 路径，请检查 runtimeDir 配置');
  }

  const wantLocked = Boolean(locked);
  let cleanCardId = String(cardId || '').trim();
  let cleanModelId = String(modelId || '').trim();
  const cleanNote = String(note || '').trim().slice(0, 200);

  if (wantLocked) {
    let lockedCard = null;
    if (cleanCardId) {
      lockedCard = getVoiceCard(paths, cleanCardId);
      if (!lockedCard) {
        throw new Error(`未找到音色卡「${cleanCardId}」，无法开启锁定`);
      }
      if (!cleanModelId && lockedCard.modelId) {
        cleanModelId = lockedCard.modelId;
      }
    }
    const isZeroShotCard = Boolean(lockedCard && lockedCard.refAudioPath);
    if (cleanModelId && !isZeroShotCard) {
      const models = listLocalModels(paths);
      if (!models.some((m) => m.id === cleanModelId)) {
        throw new Error(`本地音色库中未找到模型「${cleanModelId}」，无法开启锁定`);
      }
    }
    if (!cleanCardId && !cleanModelId) {
      throw new Error('开启音色锁定时必须指定有效的 cardId 或 modelId');
    }
  }

  const record = {
    locked: wantLocked,
    cardId: cleanCardId,
    modelId: cleanModelId,
    updatedAt: new Date().toISOString(),
    note: cleanNote,
  };
  atomicWriteJson(lockFile, record);
  return record;
}

export function listVoiceCards(paths, config) {
  ensureBootstrapVoiceCard(paths);
  const dir = resolveVoiceCardsDir(paths);
  const lock = getVoiceLock(paths, config);
  const cards = [];

  if (dir && fs.existsSync(dir)) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith('.json') || ent.name.endsWith('.tmp')) continue;
      const fallbackId = ent.name.slice(0, -5);
      const raw = readJsonSafe(path.join(dir, ent.name));
      if (!raw || typeof raw !== 'object') continue;
      const card = normalizeVoiceCard(raw, fallbackId);
      if (!card.id) continue;
      cards.push({
        ...card,
        isLocked: Boolean(
          lock.locked
            && ((lock.cardId && lock.cardId === card.id)
              || (!lock.cardId && lock.modelId && lock.modelId === card.modelId)),
        ),
      });
    }
  }

  cards.sort((a, b) => {
    if (a.isLocked !== b.isLocked) return a.isLocked ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN');
  });
  return cards;
}

export function getBuiltinCommunityCards() {
  return BUILTIN_COMMUNITY_CARDS.map((c) => normalizeVoiceCard(c, c.id));
}

function isSafePublicHttpsUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return { ok: false, url: '', error: '未提供社区索引 URL' };
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, url: '', error: '社区索引 URL 格式无效' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, url: '', error: '安全限制：社区音色卡索引仅允许 HTTPS 链接' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost'
    || host === '::1'
    || host.endsWith('.local')
    || host.startsWith('127.')
    || host.startsWith('10.')
    || host.startsWith('192.168.')
    || host.startsWith('169.254.')
    || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    || /^(fc|fd|fe80)/i.test(host)
  ) {
    return { ok: false, url: '', error: `安全限制：禁止访问内网地址 (${host})` };
  }
  return { ok: true, url: parsed.toString(), error: '' };
}

function mergeCommunityLists(builtinList, remoteList) {
  const byId = new Map();
  for (const item of builtinList) {
    if (item?.id) byId.set(item.id, item);
  }
  for (const item of remoteList) {
    if (item?.id) byId.set(item.id, item);
  }
  return Array.from(byId.values());
}

export async function syncCommunityVoiceCards(paths, registryUrl = '') {
  const builtin = getBuiltinCommunityCards();
  const cacheFile = paths?.communityCacheFile
    || (paths?.runtimeDir ? path.join(paths.runtimeDir, 'community-voice-cards.json') : '');
  const cached = cacheFile ? readJsonSafe(cacheFile) : null;
  const cachedCards = Array.isArray(cached?.cards)
    ? cached.cards.map((c) => normalizeVoiceCard(c, c?.id)).filter((c) => c.id)
    : [];

  const cleanUrl = String(registryUrl || '').trim();
  if (!cleanUrl) {
    return {
      ok: true,
      synced: false,
      source: cachedCards.length > 0 ? 'cache+builtin' : 'builtin',
      cards: mergeCommunityLists(builtin, cachedCards),
      updatedAt: cached?.updatedAt || '',
      message: '已加载内置社区音色卡预设（如需拉取远端索引请在设置填写 HTTPS 社区索引 URL）',
    };
  }

  const check = isSafePublicHttpsUrl(cleanUrl);
  if (!check.ok) {
    return {
      ok: false,
      synced: false,
      source: 'builtin',
      cards: mergeCommunityLists(builtin, cachedCards),
      error: check.error,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(check.url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    const payload = await res.json();
    const rawList = Array.isArray(payload)
      ? payload
      : (Array.isArray(payload?.cards) ? payload.cards : []);
    const remoteCards = rawList
      .map((item) => normalizeVoiceCard({ ...item, source: 'community-remote' }, item?.id))
      .filter((c) => c.id)
      .slice(0, 100);

    const merged = mergeCommunityLists(builtin, remoteCards);
    const updatedAt = new Date().toISOString();
    if (cacheFile) {
      atomicWriteJson(cacheFile, {
        registryUrl: check.url,
        updatedAt,
        cards: remoteCards,
      });
    }
    return {
      ok: true,
      synced: true,
      source: 'remote+builtin',
      remoteCount: remoteCards.length,
      cards: merged,
      updatedAt,
      message: `已从社区索引同步 ${remoteCards.length} 张音色卡`,
    };
  } catch (err) {
    return {
      ok: false,
      synced: false,
      source: cachedCards.length > 0 ? 'cache+builtin' : 'builtin',
      cards: mergeCommunityLists(builtin, cachedCards),
      error: `同步社区音色卡失败，已回退本地缓存：${err?.message || err}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function readHostHakimiVoice(paths = {}) {
  const dataDir = paths?.dataDir ? path.resolve(paths.dataDir) : '';
  const cfgPath = dataDir ? path.join(dataDir, 'config.json') : '';
  const fallback = {
    found: false,
    engine: 'edge',
    voice: 'zh-CN-XiaoyiNeural',
    rate: '+0%',
    pitch: '+0Hz',
    gptsovitsRefAudio: '',
    gptsovitsPromptText: '',
    label: 'zh-CN-XiaoyiNeural (默认)',
    voiceSig: 'edge|zh-CN-XiaoyiNeural|+0%|+0Hz|',
  };
  if (!cfgPath || !fs.existsSync(cfgPath)) return fallback;
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
    const tts = raw?.socialV2?.voice?.tts || {};
    const engine = String(tts.engine || 'edge').trim() || 'edge';
    const voice = String(
      engine === 'edge'
        ? (tts.voice || 'zh-CN-XiaoyiNeural')
        : (tts[`${engine}Voice`] || tts.voice || 'zh-CN-XiaoyiNeural')
    ).trim();
    const rate = String(tts.rate || '+0%').trim();
    const pitch = String(tts.pitch || '+0Hz').trim();
    const gptsovitsRefAudio = String(tts.gptsovitsRefAudio || '').trim();
    const gptsovitsPromptText = String(tts.gptsovitsPromptText || '').trim();
    const hasLocalRef = Boolean(gptsovitsRefAudio && fs.existsSync(gptsovitsRefAudio));
    const voiceSig = [engine, voice, rate, pitch, hasLocalRef ? gptsovitsRefAudio : ''].join('|');
    const label = hasLocalRef
      ? `${path.basename(gptsovitsRefAudio)} (哈基米参考音)`
      : `${voice} (${engine}${rate && rate !== '+0%' ? ` · ${rate}` : ''}${pitch && pitch !== '+0Hz' ? ` · ${pitch}` : ''})`;
    return {
      found: true,
      engine,
      voice,
      rate,
      pitch,
      gptsovitsRefAudio: hasLocalRef ? gptsovitsRefAudio : '',
      gptsovitsPromptText,
      label,
      voiceSig,
    };
  } catch {
    return fallback;
  }
}

export function getHostVoiceSyncState(paths = {}) {
  const hostVoice = readHostHakimiVoice(paths);
  const refDir = paths?.refVoicesDir ? path.resolve(paths.refVoicesDir) : '';
  const wavPath = refDir ? path.join(refDir, 'hakimi-host-voice.wav') : '';
  const metaPath = refDir ? path.join(refDir, 'hakimi-host-voice.json') : '';
  let meta = null;
  try {
    if (metaPath && fs.existsSync(metaPath)) {
      meta = JSON.parse(fs.readFileSync(metaPath, 'utf8').replace(/^\uFEFF/, ''));
    }
  } catch {
    meta = null;
  }
  const synced = Boolean(
    wavPath && fs.existsSync(wavPath) && meta && meta.voiceSig === hostVoice.voiceSig
  );
  return {
    hostVoice,
    synced,
    refAudioPath: wavPath && fs.existsSync(wavPath) ? wavPath : '',
    refText: String(meta?.refText || hostVoice.gptsovitsPromptText || ''),
    cardId: 'zs-hakimi-host-voice',
  };
}
