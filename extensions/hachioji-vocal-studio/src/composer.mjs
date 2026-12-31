import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readHostAgyPreferences } from './config.mjs';

export const SONG_STYLES = Object.freeze({
  jpop: {
    id: 'jpop',
    label: '元气日系二次元 (J-Pop)',
    defaultBpm: 132,
    key: 'C major',
    melodyScale: [64, 65, 67, 69, 71, 72, 74, 76],
    pianoProgram: 1,   // Bright Acoustic Piano
    guitarProgram: 27, // Clean Electric Guitar
    bassProgram: 33,   // Electric Bass (finger)
    padProgram: 48,    // String Ensemble 1
    drumStyle: 'pop',
    preferredProgressions: ['royal4536', 'golden4536251', 'canon', 'pop1645'],
  },
  folk: {
    id: 'folk',
    label: '治愈轻民谣 (Acoustic Folk)',
    defaultBpm: 96,
    key: 'G major',
    melodyScale: [62, 64, 66, 67, 69, 71, 72, 74],
    pianoProgram: 0,   // Acoustic Grand Piano
    guitarProgram: 25, // Acoustic Guitar (steel)
    bassProgram: 32,   // Acoustic Bass
    padProgram: 89,    // Warm Pad
    drumStyle: 'light',
    preferredProgressions: ['canon', 'pop1645', 'minorLyric', 'royal4536'],
  },
  synthpop: {
    id: 'synthpop',
    label: '赛博电音 (Synth-Pop)',
    defaultBpm: 124,
    key: 'A minor / C major',
    melodyScale: [64, 67, 69, 71, 72, 74, 76, 79],
    pianoProgram: 5,   // Electric Piano 2
    guitarProgram: 28, // Muted Electric Guitar
    bassProgram: 38,   // Synth Bass 1
    padProgram: 94,    // Pad 7 (halo)
    drumStyle: 'edm',
    preferredProgressions: ['citypop', 'minorLyric', 'royal4536', 'golden4536251'],
  },
  piano: {
    id: 'piano',
    label: '温柔抒情钢琴 (Piano Ballad)',
    defaultBpm: 84,
    key: 'F major',
    melodyScale: [62, 64, 65, 67, 69, 70, 72, 74],
    pianoProgram: 0,   // Acoustic Grand Piano
    guitarProgram: 24, // Nylon Acoustic Guitar
    bassProgram: 32,   // Acoustic Bass
    padProgram: 48,    // String Ensemble 1
    drumStyle: 'soft',
    preferredProgressions: ['canon', 'minorLyric', 'golden4536251', 'citypop'],
  },
});

// 6 套流行/二次元和弦进行（支持真随机选取）
const CHORD_PROGRESSIONS = Object.freeze({
  royal4536: {
    name: '日系王道 4536',
    chords: [
      { root: 65, bass: 41, notes: [65, 69, 72] }, // F
      { root: 67, bass: 43, notes: [67, 71, 74] }, // G
      { root: 64, bass: 40, notes: [64, 67, 71] }, // Em
      { root: 69, bass: 45, notes: [69, 72, 76] }, // Am
    ],
  },
  canon: {
    name: '卡农经典进行',
    chords: [
      { root: 60, bass: 36, notes: [60, 64, 67] }, // C
      { root: 67, bass: 43, notes: [67, 71, 74] }, // G
      { root: 69, bass: 45, notes: [69, 72, 76] }, // Am
      { root: 64, bass: 40, notes: [64, 67, 71] }, // Em
      { root: 65, bass: 41, notes: [65, 69, 72] }, // F
      { root: 60, bass: 36, notes: [60, 64, 67] }, // C
      { root: 65, bass: 41, notes: [65, 69, 72] }, // F
      { root: 67, bass: 43, notes: [67, 71, 74] }, // G
    ],
  },
  golden4536251: {
    name: '4536251 黄金进行',
    chords: [
      { root: 65, bass: 41, notes: [65, 69, 72] }, // F
      { root: 67, bass: 43, notes: [67, 71, 74] }, // G
      { root: 64, bass: 40, notes: [64, 67, 71] }, // Em
      { root: 69, bass: 45, notes: [69, 72, 76] }, // Am
      { root: 62, bass: 38, notes: [62, 65, 69] }, // Dm
      { root: 67, bass: 43, notes: [67, 71, 74] }, // G
      { root: 60, bass: 36, notes: [60, 64, 67] }, // C
      { root: 60, bass: 36, notes: [60, 64, 67] }, // C
    ],
  },
  pop1645: {
    name: '1645 流行经典',
    chords: [
      { root: 60, bass: 36, notes: [60, 64, 67] }, // C
      { root: 69, bass: 45, notes: [69, 72, 76] }, // Am
      { root: 65, bass: 41, notes: [65, 69, 72] }, // F
      { root: 67, bass: 43, notes: [67, 71, 74] }, // G
    ],
  },
  minorLyric: {
    name: '小调抒情 6415',
    chords: [
      { root: 69, bass: 45, notes: [69, 72, 76] }, // Am
      { root: 65, bass: 41, notes: [65, 69, 72] }, // F
      { root: 60, bass: 36, notes: [60, 64, 67] }, // C
      { root: 67, bass: 43, notes: [67, 71, 74] }, // G
    ],
  },
  citypop: {
    name: 'City-Pop 都会七和弦',
    chords: [
      { root: 65, bass: 41, notes: [65, 69, 72, 76] }, // Fmaj7
      { root: 64, bass: 40, notes: [64, 68, 71, 74] }, // E7
      { root: 69, bass: 45, notes: [69, 72, 76, 79] }, // Am7
      { root: 60, bass: 36, notes: [60, 64, 67, 70] }, // C7
    ],
  },
});

const MELODY_MOTIFS = Object.freeze([
  [2, 3, 4, 5, 4, 3, 2, 1, 2, 3, 4, 2],
  [4, 5, 6, 5, 4, 3, 4, 5, 6, 7, 5, 4],
  [3, 4, 5, 6, 5, 4, 2, 3, 4, 3, 2, 1],
  [5, 6, 7, 6, 5, 4, 5, 4, 3, 2, 3, 2],
  [0, 2, 4, 5, 4, 2, 3, 5, 6, 5, 4, 3],
  [7, 6, 5, 4, 5, 6, 4, 3, 2, 4, 3, 2],
  [2, 4, 5, 7, 6, 5, 4, 2, 3, 5, 4, 2],
  [1, 2, 4, 3, 5, 6, 5, 3, 4, 2, 1, 0],
]);

const AUDIO_EXTS = new Set(['.mp3', '.wav', '.flac', '.ogg', '.m4a']);
const SF_EXTS = new Set(['.sf3', '.sf2']);

function createRng(seedInput) {
  let state = Number.isInteger(seedInput)
    ? (seedInput >>> 0)
    : ((crypto.randomBytes(4).readUInt32BE(0) ^ (Date.now() & 0xffffffff)) >>> 0);
  if (state === 0) state = 0x9e3779b9;
  const next = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  const pick = (arr) => arr[Math.floor(next() * arr.length) % arr.length];
  const shuffle = (arr) => {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(next() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };
  return { seed: state, next, pick, shuffle };
}

function walkFiles(dirPath, maxDepth = 3, depth = 0, out = []) {
  if (!dirPath || depth > maxDepth || !fs.existsSync(dirPath)) return out;
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    const full = path.join(dirPath, ent.name);
    if (ent.isFile()) {
      out.push(full);
    } else if (ent.isDirectory() && depth < maxDepth) {
      walkFiles(full, maxDepth, depth + 1, out);
    }
  }
  return out;
}

function findFluidsynthInPath() {
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  const target = process.platform === 'win32' ? 'fluidsynth.exe' : 'fluidsynth';
  try {
    const res = spawnSync(cmd, [target], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 3000,
    });
    if (res.status === 0 && res.stdout) {
      const first = res.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      if (first && fs.existsSync(first)) return first;
    }
  } catch {
    // ignore
  }
  return '';
}

function resolveCandidateFluidsynthDirs(paths) {
  const candidates = [];
  if (paths?.fluidsynthRuntimeDir) {
    candidates.push(path.resolve(paths.fluidsynthRuntimeDir));
  }
  if (paths?.dataDir) {
    candidates.push(path.join(path.resolve(paths.dataDir), 'fluidsynth-runtime'));
    candidates.push(
      path.join(
        path.resolve(paths.dataDir),
        'state',
        'plugin-sandbox-home',
        'fluidsynth-composer',
        '.gemini',
        'agy-hakimipara',
        'fluidsynth-runtime',
      ),
    );
  }
  const seen = new Set();
  return candidates.filter((d) => {
    const key = d.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function listComposerTracks(paths) {
  const dirs = resolveCandidateFluidsynthDirs(paths);
  const tracks = [];
  const seen = new Set();

  for (const baseDir of dirs) {
    const outDir = path.join(baseDir, 'output');
    if (!fs.existsSync(outDir)) continue;
    let entries;
    try {
      entries = fs.readdirSync(outDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (!AUDIO_EXTS.has(ext)) continue;
      const filePath = path.join(outDir, ent.name);
      const key = filePath.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        const stat = fs.statSync(filePath);
        tracks.push({
          id: ent.name,
          name: path.basename(ent.name, ext),
          filePath,
          ext,
          sizeMB: Number((stat.size / (1024 * 1024)).toFixed(2)),
          updatedAt: stat.mtime.toISOString(),
        });
      } catch {
        // ignore unreadable
      }
    }
  }

  tracks.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return tracks;
}

export function inspectFluidsynthRuntime(paths) {
  const dirs = resolveCandidateFluidsynthDirs(paths);
  let activeDir = dirs[0] || '';
  let fluidsynthBin = '';
  const soundfonts = [];

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    if (!activeDir || !fs.existsSync(activeDir)) {
      activeDir = dir;
    }

    const binCandidates = [
      path.join(dir, 'bin', 'fluidsynth.exe'),
      path.join(dir, 'fluidsynth.exe'),
      path.join(dir, 'bin', 'fluidsynth'),
      path.join(dir, 'fluidsynth'),
    ];
    for (const cand of binCandidates) {
      try {
        if (!fluidsynthBin && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          fluidsynthBin = cand;
          activeDir = dir;
        }
      } catch {
        // ignore
      }
    }

    if (!fluidsynthBin) {
      const files = walkFiles(path.join(dir, 'bin'), 5);
      const foundBin = files.find((f) => {
        const base = path.basename(f).toLowerCase();
        return base === 'fluidsynth.exe' || base === 'fluidsynth';
      });
      if (foundBin) {
        fluidsynthBin = foundBin;
        activeDir = dir;
      }
    }

    const sfFiles = [
      ...walkFiles(path.join(dir, 'soundfonts'), 2),
      ...walkFiles(dir, 1),
    ].filter((f) => SF_EXTS.has(path.extname(f).toLowerCase()));

    for (const sf of sfFiles) {
      if (soundfonts.some((s) => s.filePath.toLowerCase() === sf.toLowerCase())) continue;
      try {
        const stat = fs.statSync(sf);
        soundfonts.push({
          name: path.basename(sf),
          filePath: sf,
          sizeMB: Number((stat.size / (1024 * 1024)).toFixed(1)),
        });
      } catch {
        // ignore
      }
    }
  }

  if (!fluidsynthBin) {
    fluidsynthBin = findFluidsynthInPath();
  }

  soundfonts.sort((a, b) => {
    const aMuse = /musescore/i.test(a.name) ? 1 : 0;
    const bMuse = /musescore/i.test(b.name) ? 1 : 0;
    if (aMuse !== bMuse) return bMuse - aMuse;
    return b.sizeMB - a.sizeMB;
  });

  const soundfontPath = soundfonts[0]?.filePath || '';
  const tracks = listComposerTracks(paths);
  const ready = Boolean(fluidsynthBin && soundfontPath);

  return {
    available: ready,
    ready,
    runtimeDir: activeDir,
    fluidsynthBin,
    soundfontPath,
    soundfonts,
    trackCount: tracks.length,
    hint: ready
      ? `已连接 FluidSynth SoundFont (${path.basename(soundfontPath)})`
      : '未检测到本地 FluidSynth/SoundFont，将自动使用内置 Python 多轨合成器兜底渲染伴奏',
  };
}

function normalizeStyleId(rawStyle) {
  const s = String(rawStyle || '').trim().toLowerCase();
  if (SONG_STYLES[s]) return s;
  if (/(民谣|木吉他|吉他|folk|acoustic)/i.test(s)) return 'folk';
  if (/(电音|赛博|电子|synth|edm|cyber)/i.test(s)) return 'synthpop';
  if (/(钢琴|抒情|慢歌|治愈|ballad|piano)/i.test(s)) return 'piano';
  return 'jpop';
}

function buildRandomizedTitleAndLyrics(theme, styleId, phraseCount, rng) {
  const cleanTheme = String(theme || '').trim().replace(/[《》"'【】]/g, '');
  const imageryPool = {
    jpop: ['夏夜烟火', '星河列车', '柑橘汽水', '云端纸飞机', '薄荷微风', '彩虹屋顶', '樱花信号'],
    folk: ['午后窗台', '雨后松林', '旧吉他弦', '晚霞单车', '山谷咖啡', '橘色路灯', '秋日信笺'],
    synthpop: ['霓虹潮汐', '赛博星轨', '午夜频段', '电子极光', '光年暗号', '蓝调脉冲', '像素银河'],
    piano: ['月光玻璃', '静谧雪夜', '微光琴键', '温柔海浪', '旧时光册', '星尘梦境', '晚风呢喃'],
  };

  const verbs = ['轻轻奔跑', '悄悄发光', '温柔靠岸', '自由飞翔', '慢慢融化', '闪烁跳动', '随风飘荡', '静静守望'];
  const endings = [
    '把此刻心动写成专属曲调',
    '让星光陪着旋律一起微笑',
    '在耳畔点亮一万个温柔记号',
    '把所有烦恼交给晚风吹跑',
    '让每个音符都像糖果冒泡',
    '陪你走过漫长又闪耀的今朝',
    '把未说出口的心事唱成歌谣',
    '让温暖回声在银河尽头环绕',
    '在灯火阑珊处轻轻与你拥抱',
    '将梦境折成翅膀飞向拂晓',
  ];
  const connectors = ['沿着', '穿过', '乘着', '听着', '拥抱', '追逐', '守着', '捧起'];
  const titleSuffixes = ['物语', '协奏曲', '小夜曲', '信号', '回响', '日记', '幻想', '诗篇'];

  const styleImageries = rng.shuffle(imageryPool[styleId] || imageryPool.jpop);
  const coreWord = (cleanTheme || styleImageries[0]).slice(0, 6);
  const generatedTitle = cleanTheme
    ? `${cleanTheme.slice(0, 14)} · ${rng.pick(titleSuffixes)}`
    : `${styleImageries[0]}的${rng.pick(titleSuffixes)}`;

  const pickedEndings = rng.shuffle(endings);
  const pickedConns = rng.shuffle(connectors);
  const pickedVerbs = rng.shuffle(verbs);

  const lines = [];
  for (let i = 0; i < phraseCount; i += 1) {
    const img = i === 0 ? coreWord : styleImageries[i % styleImageries.length];
    if (i % 2 === 0) {
      lines.push(`${pickedConns[i % pickedConns.length]}${img}${pickedVerbs[i % pickedVerbs.length]}`);
    } else {
      lines.push(pickedEndings[i % pickedEndings.length]);
    }
  }

  return { title: generatedTitle, lines };
}

function extractSyllables(line) {
  const cleaned = String(line || '')
    .replace(/[，。！？、,.!?;；:："'()（）\[\]【】《》\s]/g, '')
    .trim();
  if (!cleaned) return [];
  return Array.from(cleaned);
}

function buildVocalMelodyFromLines(lines, styleSpec, rng) {
  const scale = styleSpec.melodyScale;
  const motifPool = rng.shuffle(MELODY_MOTIFS);
  const phrases = [];
  const vocalMelody = [];
  const beatsPerPhrase = 8;
  let cursorBeat = 4;

  for (let pIdx = 0; pIdx < lines.length; pIdx += 1) {
    const text = String(lines[pIdx] || '').trim();
    const syllables = extractSyllables(text);
    const motif = motifPool[pIdx % motifPool.length];
    const octaveShift = rng.next() > 0.8 ? 1 : 0;
    const phraseStart = cursorBeat;
    const singSpan = 6.5;
    const count = Math.max(1, syllables.length);
    const step = Number((singSpan / count).toFixed(3));
    const notes = [];

    for (let i = 0; i < count; i += 1) {
      const deg = (motif[i % motif.length] + octaveShift) % scale.length;
      const pitch = scale[deg];
      const startBeat = Number((phraseStart + i * step).toFixed(3));
      const isLast = i === count - 1;
      const durationBeats = Number((isLast ? Math.min(1.5, step * 1.35) : step * 0.92).toFixed(3));
      const lyric = syllables[i] || '啦';
      const note = {
        pitch,
        startBeat,
        durationBeats,
        lyric,
        phraseIndex: pIdx,
      };
      notes.push(note);
      vocalMelody.push(note);
    }

    phrases.push({
      index: pIdx,
      text,
      startBeat: phraseStart,
      endBeat: phraseStart + beatsPerPhrase,
      notes,
    });
    cursorBeat += beatsPerPhrase;
  }

  const totalBeats = cursorBeat + 4;
  return { phrases, vocalMelody, totalBeats };
}

function buildSixTrackAccompaniment(styleSpec, progression, totalBeats, rng) {
  const totalBars = Math.ceil(totalBeats / 4);
  const pianoNotes = [];
  const guitarNotes = [];
  const bassNotes = [];
  const drumNotes = [];
  const padNotes = [];
  const chords = progression.chords;
  const arpVariant = Math.floor(rng.next() * 3);

  for (let bar = 0; bar < totalBars; bar += 1) {
    const chord = chords[bar % chords.length];
    const barStart = bar * 4;
    const tri = chord.notes;

    // 1. Piano track (ch 0)
    if (styleSpec.id === 'piano' || arpVariant === 1) {
      const arp = [tri[0] - 12, tri[0], tri[1], tri[2 % tri.length]];
      for (let step = 0; step < 8; step += 1) {
        pianoNotes.push({
          pitch: arp[step % arp.length],
          startBeat: barStart + step * 0.5,
          durationBeats: 0.9,
          velocity: step % 4 === 0 ? 74 : 60,
        });
      }
    } else {
      for (let beat = 0; beat < 4; beat += 1) {
        for (const n of tri) {
          pianoNotes.push({
            pitch: n,
            startBeat: barStart + beat,
            durationBeats: 0.78,
            velocity: beat % 2 === 0 ? 76 : 64,
          });
        }
      }
    }

    // 2. Guitar track (ch 1)
    const guitarOffsets = styleSpec.id === 'folk'
      ? [0, 1.5, 2, 3, 3.5]
      : (styleSpec.id === 'synthpop' ? [0.5, 1.5, 2.5, 3.5] : [0, 1, 2.5, 3.5]);
    for (const off of guitarOffsets) {
      const pickNote = tri[Math.floor((off * 2) % tri.length)];
      guitarNotes.push({
        pitch: pickNote,
        startBeat: barStart + off,
        durationBeats: 0.65,
        velocity: off === 0 ? 72 : 60,
      });
      if (styleSpec.id === 'folk') {
        guitarNotes.push({
          pitch: tri[(Math.floor(off * 2) + 1) % tri.length],
          startBeat: barStart + off + 0.03,
          durationBeats: 0.6,
          velocity: 58,
        });
      }
    }

    // 3. Bass track (ch 2)
    if (styleSpec.id === 'synthpop') {
      for (let eighth = 0; eighth < 8; eighth += 1) {
        bassNotes.push({
          pitch: eighth % 2 === 0 ? chord.bass : chord.bass + 12,
          startBeat: barStart + eighth * 0.5,
          durationBeats: 0.42,
          velocity: 84,
        });
      }
    } else if (styleSpec.id === 'jpop') {
      for (const offset of [0, 1.5, 2, 3.5]) {
        bassNotes.push({
          pitch: chord.bass,
          startBeat: barStart + offset,
          durationBeats: 0.85,
          velocity: 82,
        });
      }
    } else {
      bassNotes.push({ pitch: chord.bass, startBeat: barStart, durationBeats: 1.9, velocity: 72 });
      bassNotes.push({ pitch: chord.bass, startBeat: barStart + 2, durationBeats: 1.9, velocity: 68 });
    }

    // 4. Pad / Strings track (ch 3)
    for (const n of tri) {
      padNotes.push({
        pitch: n,
        startBeat: barStart,
        durationBeats: 3.9,
        velocity: 52,
      });
    }

    // 5. Drums track (ch 9)
    if (styleSpec.drumStyle === 'edm') {
      for (let beat = 0; beat < 4; beat += 1) {
        drumNotes.push({ pitch: 36, startBeat: barStart + beat, durationBeats: 0.25, velocity: 90 });
        drumNotes.push({ pitch: 42, startBeat: barStart + beat + 0.5, durationBeats: 0.2, velocity: 64 });
      }
      drumNotes.push({ pitch: 38, startBeat: barStart + 1, durationBeats: 0.25, velocity: 84 });
      drumNotes.push({ pitch: 38, startBeat: barStart + 3, durationBeats: 0.25, velocity: 86 });
    } else if (styleSpec.drumStyle === 'soft') {
      drumNotes.push({ pitch: 36, startBeat: barStart, durationBeats: 0.25, velocity: 58 });
      drumNotes.push({ pitch: 37, startBeat: barStart + 2, durationBeats: 0.2, velocity: 52 });
      drumNotes.push({ pitch: 42, startBeat: barStart + 1, durationBeats: 0.2, velocity: 42 });
      drumNotes.push({ pitch: 42, startBeat: barStart + 3, durationBeats: 0.2, velocity: 42 });
    } else if (styleSpec.drumStyle === 'light') {
      drumNotes.push({ pitch: 36, startBeat: barStart, durationBeats: 0.25, velocity: 70 });
      drumNotes.push({ pitch: 36, startBeat: barStart + 2.5, durationBeats: 0.25, velocity: 64 });
      drumNotes.push({ pitch: 37, startBeat: barStart + 1, durationBeats: 0.2, velocity: 60 });
      drumNotes.push({ pitch: 37, startBeat: barStart + 3, durationBeats: 0.2, velocity: 62 });
      for (let beat = 0; beat < 4; beat += 1) {
        drumNotes.push({ pitch: 42, startBeat: barStart + beat, durationBeats: 0.2, velocity: 48 });
      }
    } else {
      drumNotes.push({ pitch: 36, startBeat: barStart, durationBeats: 0.25, velocity: 86 });
      drumNotes.push({ pitch: 36, startBeat: barStart + 2, durationBeats: 0.25, velocity: 82 });
      drumNotes.push({ pitch: 36, startBeat: barStart + 2.5, durationBeats: 0.25, velocity: 74 });
      drumNotes.push({ pitch: 38, startBeat: barStart + 1, durationBeats: 0.25, velocity: 82 });
      drumNotes.push({ pitch: 38, startBeat: barStart + 3, durationBeats: 0.25, velocity: 84 });
      for (let eighth = 0; eighth < 8; eighth += 1) {
        drumNotes.push({
          pitch: 42,
          startBeat: barStart + eighth * 0.5,
          durationBeats: 0.18,
          velocity: eighth % 2 === 0 ? 62 : 48,
        });
      }
    }
  }

  return [
    { id: 'piano', name: 'Piano', label: '钢琴和弦', channel: 0, program: styleSpec.pianoProgram, isDrum: false, notes: pianoNotes },
    { id: 'guitar', name: 'Guitar', label: '清脆吉他', channel: 1, program: styleSpec.guitarProgram, isDrum: false, notes: guitarNotes },
    { id: 'bass', name: 'Bass', label: '低音贝斯', channel: 2, program: styleSpec.bassProgram, isDrum: false, notes: bassNotes },
    { id: 'drums', name: 'Drums', label: '节奏鼓组', channel: 9, program: 0, isDrum: true, notes: drumNotes },
    { id: 'pad', name: 'Pad', label: '弦乐铺底', channel: 3, program: styleSpec.padProgram, isDrum: false, notes: padNotes },
  ];
}

function assembleSongPlan({ title, theme, styleId, bpm, lines, rng }) {
  const styleSpec = SONG_STYLES[styleId] || SONG_STYLES.jpop;
  const randomBpmDelta = Math.floor(rng.next() * 9) - 4;
  const finalBpm = Number.isFinite(Number(bpm)) && Number(bpm) >= 60 && Number(bpm) <= 200
    ? Math.round(Number(bpm))
    : Math.max(68, Math.min(180, styleSpec.defaultBpm + randomBpmDelta));

  const progKey = rng.pick(styleSpec.preferredProgressions);
  const progression = CHORD_PROGRESSIONS[progKey] || CHORD_PROGRESSIONS.royal4536;
  const { phrases, vocalMelody, totalBeats } = buildVocalMelodyFromLines(lines, styleSpec, rng);
  const accompaniment = buildSixTrackAccompaniment(styleSpec, progression, totalBeats, rng);
  const estimatedDurationSec = Number(((totalBeats / finalBpm) * 60).toFixed(1));
  const cleanTitle = String(title || theme || '原创曲').trim().replace(/[《》]/g, '').slice(0, 48) || '原创曲';

  return {
    seed: rng.seed,
    title: cleanTitle,
    theme: String(theme || cleanTitle).trim(),
    style: styleSpec.id,
    styleLabel: styleSpec.label,
    progressionName: progression.name,
    key: styleSpec.key,
    bpm: finalBpm,
    timeSignature: '4/4',
    totalBeats,
    estimatedDurationSec,
    lyrics: lines.join('\n'),
    phrases,
    trackIds: ['vocals', 'piano', 'guitar', 'bass', 'drums', 'pad'],
    vocalMelody,
    accompaniment,
  };
}

export function buildAgySongPrompt({ theme, style, bpm, clipMode } = {}) {
  const styleId = normalizeStyleId(style);
  const styleSpec = SONG_STYLES[styleId];
  const lineCount = clipMode === 'full' ? 8 : 4;
  return [
    '你是专业华语二次元作词与编曲师。请围绕以下主题创作一首全新、有画面感的原创中文歌名与歌词：',
    `- 主题灵感：${String(theme || '星光与猫猫').trim()}`,
    `- 曲风：${styleSpec.label}（建议 BPM: ${bpm || styleSpec.defaultBpm}）`,
    `- 乐句数量：${lineCount} 句（每句 8~13 个汉字，押韵顺口、适合女声歌唱，不要复用陈词滥调）`,
    '',
    '请仅返回如下 JSON（可置于 ```json 代码块中，不要调用外部工具）：',
    '{"title": "歌名", "style": "jpop|folk|synthpop|piano", "bpm": 132, "lyrics": ["第一句", "第二句", "..."]}',
  ].join('\n');
}

export function parseSongPlanFromText(text, fallbackOpts = {}) {
  const raw = String(text || '').trim();
  if (!raw) {
    return { ok: false, error: '待解析内容为空' };
  }

  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence ? fence[1].trim() : raw;
  let parsed = null;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        parsed = JSON.parse(candidate.slice(start, end + 1));
      } catch {
        parsed = null;
      }
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: '未能从文本中提取有效 JSON 词曲方案' };
  }

  const styleId = normalizeStyleId(parsed.style || fallbackOpts.style);
  const bpm = Number(parsed.bpm || fallbackOpts.bpm) || SONG_STYLES[styleId].defaultBpm;
  let lines = [];
  if (Array.isArray(parsed.lyrics)) {
    lines = parsed.lyrics.map((l) => String(l || '').trim()).filter(Boolean);
  } else if (typeof parsed.lyrics === 'string') {
    lines = parsed.lyrics.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  }

  if (lines.length === 0) {
    return { ok: false, error: 'JSON 中缺少有效 lyrics 歌词内容' };
  }

  const rng = createRng();
  const songPlan = assembleSongPlan({
    title: parsed.title || fallbackOpts.theme || '原创曲',
    theme: fallbackOpts.theme || parsed.title || '',
    styleId,
    bpm,
    lines: lines.slice(0, 16),
    rng,
  });

  return { ok: true, songPlan };
}

async function tryAgyDirectSongPlan({ promptText, paths, timeoutMs = 25_000 }) {
  const agyPrefs = readHostAgyPreferences(paths || {});
  let realHome = '';
  try {
    realHome = os.userInfo().homedir;
  } catch {
    realHome = os.homedir();
  }
  const daemonDir = path.join(realHome, '.gemini', 'antigravity', 'daemon');
  if (!fs.existsSync(daemonDir)) return null;

  let files = [];
  try {
    files = fs
      .readdirSync(daemonDir)
      .filter((f) => /\.json$/i.test(f))
      .map((f) => {
        const full = path.join(daemonDir, f);
        let mtime = 0;
        try { mtime = fs.statSync(full).mtimeMs; } catch {}
        return { full, mtime, isHub: /^hub_/i.test(f) ? 1 : 0 };
      })
      .sort((a, b) => (b.isHub !== a.isHub ? b.isHub - a.isHub : b.mtime - a.mtime));
  } catch {
    return null;
  }

  let endpoint = null;
  for (const item of files.slice(0, 12)) {
    try {
      const raw = JSON.parse(fs.readFileSync(item.full, 'utf8'));
      const port = Number(raw?.httpPort);
      const csrf = String(raw?.csrfToken || '').trim();
      if (!port || !csrf) continue;
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1200);
      try {
        const res = await fetch(`http://127.0.0.1:${port}/exa.language_server_pb.LanguageServerService/GetWorkspaceInfos`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-antigravity-csrf-token': csrf,
            'x-codeium-csrf-token': csrf,
          },
          body: '{}',
          signal: ctrl.signal,
        });
        if (res.ok) {
          endpoint = { port, csrf };
          break;
        }
      } finally {
        clearTimeout(t);
      }
    } catch {
      // skip
    }
  }
  if (!endpoint) return null;

  const headers = {
    'Content-Type': 'application/json',
    'Connect-Protocol-Version': '1',
    'x-antigravity-csrf-token': endpoint.csrf,
    'x-codeium-csrf-token': endpoint.csrf,
  };
  const body = {
    title: '[Hachioji 原创词曲]',
    tags: ['hachioji-compose'],
    prompt: [{ text: promptText }],
  };
  if (agyPrefs.model) body.model = agyPrefs.model;
  if (agyPrefs.effort) body.effort = agyPrefs.effort;

  const createRes = await fetch(`http://127.0.0.1:${endpoint.port}/product.v1.ConversationService/CreateConversation`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  if (!createRes.ok) return null;
  const created = await createRes.json().catch(() => null);
  const convId = created?.conversation?.id || created?.conversationId || created?.id || '';
  if (!convId) return null;

  const deadline = Date.now() + timeoutMs;
  let latestText = '';
  let sawRunning = false;
  while (Date.now() < deadline) {
    try {
      const trajRes = await fetch(`http://127.0.0.1:${endpoint.port}/exa.language_server_pb.LanguageServerService/GetCascadeTrajectory`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ cascadeId: convId }),
      });
      if (trajRes.ok) {
        const traj = await trajRes.json().catch(() => null);
        const st = String(traj?.status || traj?.trajectory?.status || '').toUpperCase();
        if (st.includes('RUNNING') || st.includes('QUEUED')) sawRunning = true;
        const steps = Array.isArray(traj?.trajectory?.steps) ? traj.trajectory.steps : [];
        for (const step of steps) {
          const pr = step?.plannerResponse || step?.planner_response;
          const txt = String(pr?.modifiedResponse || pr?.response || pr?.text || '').trim();
          if (txt) latestText = txt;
        }
        if ((st.includes('IDLE') || st.includes('DONE')) && (latestText || sawRunning)) {
          break;
        }
      }
    } catch {
      // ignore poll error
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  return latestText || null;
}

export async function generateSongPlan({
  theme = '',
  style = 'jpop',
  bpm = 0,
  mode = 'agy',
  lyrics = '',
  clipMode = 'chorus',
  config = {},
  paths = {},
} = {}) {
  const styleId = normalizeStyleId(style);
  const phraseCount = clipMode === 'full' ? 8 : 4;
  const cleanMode = String(mode || config?.aiTuneMode || 'agy').trim().toLowerCase();
  const customLines = String(lyrics || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 16);

  const buildRulePlan = () => {
    const rng = createRng();
    if (customLines.length > 0) {
      const title = String(theme || '').trim().replace(/[《》]/g, '').slice(0, 28)
        || `${SONG_STYLES[styleId].label.split(' ')[0]}原创曲`;
      return assembleSongPlan({ title, theme, styleId, bpm, lines: customLines, rng });
    }
    const gen = buildRandomizedTitleAndLyrics(theme, styleId, phraseCount, rng);
    return assembleSongPlan({ title: gen.title, theme, styleId, bpm, lines: gen.lines, rng });
  };

  if (cleanMode === 'agy') {
    const maybeJson = String(lyrics || theme || '').trim();
    if (maybeJson.includes('{') && maybeJson.includes('}')) {
      const parsed = parseSongPlanFromText(maybeJson, { theme, style: styleId, bpm });
      if (parsed.ok) {
        return { ok: true, mode: 'agy', needsLlm: false, songPlan: parsed.songPlan };
      }
    }

    if (customLines.length === 0) {
      const promptText = buildAgySongPrompt({ theme, style: styleId, bpm, clipMode });
      try {
        const llmText = await tryAgyDirectSongPlan({ promptText, paths, timeoutMs: 22_000 });
        if (llmText) {
          const parsed = parseSongPlanFromText(llmText, { theme, style: styleId, bpm });
          if (parsed.ok) {
            return { ok: true, mode: 'agy', needsLlm: false, songPlan: parsed.songPlan };
          }
        }
      } catch {
        // fallback to randomized local composer
      }
    }

    return {
      ok: true,
      mode: 'rule-fallback',
      needsLlm: false,
      agyPrompt: buildAgySongPrompt({ theme, style: styleId, bpm, clipMode }),
      songPlan: buildRulePlan(),
    };
  }

  if (cleanMode === 'api' && customLines.length === 0) {
    const baseUrl = String(config?.aiApiBaseUrl || '').trim().replace(/\/+$/, '');
    const apiKey = String(config?.aiApiKey || '').trim();
    const model = String(config?.aiApiModel || 'gpt-4o-mini').trim() || 'gpt-4o-mini';
    if (baseUrl && apiKey) {
      const endpoint = baseUrl.endsWith('/chat/completions')
        ? baseUrl
        : `${baseUrl}/chat/completions`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25_000);
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            temperature: 0.75,
            messages: [
              { role: 'system', content: '你是专业作词编曲师，仅输出合法 JSON。' },
              { role: 'user', content: buildAgySongPrompt({ theme, style: styleId, bpm, clipMode }) },
            ],
          }),
          signal: controller.signal,
        });
        if (res.ok) {
          const data = await res.json();
          const content = data?.choices?.[0]?.message?.content || '';
          const parsed = parseSongPlanFromText(content, { theme, style: styleId, bpm });
          if (parsed.ok) {
            return { ok: true, mode: 'api', songPlan: parsed.songPlan };
          }
        }
      } catch {
        // fallback to rule below
      } finally {
        clearTimeout(timer);
      }
    }
  }

  return {
    ok: true,
    mode: 'rule',
    songPlan: buildRulePlan(),
  };
}

// ============================================================
// 纯 Node Buffer SMF Type-1 MIDI 编译器（合并伴奏 + 5 乐器分轨）
// ============================================================

function encodeVlq(value) {
  let v = Math.max(0, Math.floor(Number(value) || 0));
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return Buffer.from(bytes);
}

function buildMidiTrackChunk(events) {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const parts = [];
  let prevTick = 0;

  for (const ev of events) {
    const delta = Math.max(0, ev.tick - prevTick);
    prevTick = ev.tick;
    parts.push(encodeVlq(delta), ev.data);
  }

  parts.push(encodeVlq(0), Buffer.from([0xff, 0x2f, 0x00]));
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(8);
  header.write('MTrk', 0, 'ascii');
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

function buildMidiBufferForTracks(bpm, accTracks) {
  const ppq = 480;
  const safeBpm = Math.max(60, Math.min(200, Number(bpm) || 120));
  const tempoUs = Math.round(60_000_000 / safeBpm);

  const chunks = [];
  const metaEvents = [
    {
      tick: 0,
      order: 0,
      data: Buffer.from([
        0xff,
        0x51,
        0x03,
        (tempoUs >> 16) & 0xff,
        (tempoUs >> 8) & 0xff,
        tempoUs & 0xff,
      ]),
    },
    {
      tick: 0,
      order: 1,
      data: Buffer.from([0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08]),
    },
  ];
  chunks.push(buildMidiTrackChunk(metaEvents));

  for (const trk of accTracks) {
    const ch = Math.max(0, Math.min(15, Number(trk.channel) || 0));
    const events = [];
    const nameBuf = Buffer.from(String(trk.name || 'Track').slice(0, 32), 'ascii');
    events.push({
      tick: 0,
      order: 0,
      data: Buffer.concat([Buffer.from([0xff, 0x03]), encodeVlq(nameBuf.length), nameBuf]),
    });

    if (!trk.isDrum && ch !== 9) {
      const prog = Math.max(0, Math.min(127, Number(trk.program) || 0));
      events.push({
        tick: 0,
        order: 1,
        data: Buffer.from([0xc0 | ch, prog]),
      });
    }

    const notes = Array.isArray(trk.notes) ? trk.notes : [];
    for (const n of notes) {
      const pitch = Math.max(0, Math.min(127, Math.round(Number(n.pitch) || 60)));
      const vel = Math.max(1, Math.min(127, Math.round(Number(n.velocity) || 72)));
      const startTick = Math.max(0, Math.round((Number(n.startBeat) || 0) * ppq));
      const durTicks = Math.max(24, Math.round((Number(n.durationBeats) || 0.5) * ppq));
      events.push({
        tick: startTick,
        order: 3,
        data: Buffer.from([0x90 | ch, pitch, vel]),
      });
      events.push({
        tick: startTick + durTicks,
        order: 2,
        data: Buffer.from([0x80 | ch, pitch, 0]),
      });
    }

    chunks.push(buildMidiTrackChunk(events));
  }

  const mthd = Buffer.alloc(14);
  mthd.write('MThd', 0, 'ascii');
  mthd.writeUInt32BE(6, 4);
  mthd.writeUInt16BE(1, 8);
  mthd.writeUInt16BE(chunks.length, 10);
  mthd.writeUInt16BE(ppq, 12);
  return { buffer: Buffer.concat([mthd, ...chunks]), trackCount: chunks.length };
}

function writeBufferAtomically(filePath, buf) {
  const resolvedOut = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  const tmpPath = `${resolvedOut}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, buf);
  fs.renameSync(tmpPath, resolvedOut);
  return resolvedOut;
}

export function compileAccompanimentMidi(songPlan, outMidiPath) {
  if (!songPlan || typeof songPlan !== 'object') {
    throw new Error('缺少有效的 songPlan，无法编译伴奏 MIDI');
  }
  const accTracks = Array.isArray(songPlan.accompaniment) ? songPlan.accompaniment : [];
  const { buffer, trackCount } = buildMidiBufferForTracks(songPlan.bpm, accTracks);
  const resolvedOut = writeBufferAtomically(outMidiPath, buffer);
  return {
    ok: true,
    midiPath: resolvedOut,
    trackCount,
    sizeBytes: buffer.length,
  };
}

export function compileTrackMidis(songPlan, outDir) {
  if (!songPlan || typeof songPlan !== 'object') {
    throw new Error('缺少有效的 songPlan，无法编译分轨 MIDI');
  }
  const resolvedDir = path.resolve(outDir);
  fs.mkdirSync(resolvedDir, { recursive: true });
  const accTracks = Array.isArray(songPlan.accompaniment) ? songPlan.accompaniment : [];
  const trackMidis = {};

  for (const trk of accTracks) {
    const id = String(trk.id || trk.name || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    if (!id) continue;
    const { buffer } = buildMidiBufferForTracks(songPlan.bpm, [trk]);
    const targetPath = path.join(resolvedDir, `${id}.mid`);
    trackMidis[id] = writeBufferAtomically(targetPath, buffer);
  }

  return {
    ok: true,
    outDir: resolvedDir,
    trackMidis,
    count: Object.keys(trackMidis).length,
  };
}
