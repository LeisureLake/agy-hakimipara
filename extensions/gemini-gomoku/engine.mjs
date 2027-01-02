// Zero-dependency 15x15 Gomoku engine + Alpha-Beta AI + Cat persona banter
export const BOARD_SIZE = 15;
export const EMPTY = 0;
export const BLACK = 1;
export const WHITE = 2;

const COLS = 'ABCDEFGHIJKLMNO';
const DIRS = [
  [0, 1],  // horizontal
  [1, 0],  // vertical
  [1, 1],  // diag \
  [1, -1], // diag /
];

export function createBoard() {
  return Array.from({ length: BOARD_SIZE }, () => new Uint8Array(BOARD_SIZE));
}

export function cloneBoard(board) {
  return board.map((row) => Uint8Array.from(row));
}

export function serializeBoard(board) {
  return board.map((row) => Array.from(row));
}

export function deserializeBoard(arr) {
  const b = createBoard();
  if (!Array.isArray(arr)) return b;
  for (let r = 0; r < BOARD_SIZE; r++) {
    const row = arr[r];
    if (!row) continue;
    for (let c = 0; c < BOARD_SIZE; c++) {
      b[r][c] = Number(row[c]) || 0;
    }
  }
  return b;
}

export function inBounds(r, c) {
  return r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE;
}

export function formatCoord(r, c) {
  return `${COLS[c]}${BOARD_SIZE - r}`;
}

/**
 * Parse coordinates like "H8", "h8", "8H", "H 8", "H-8", "落子 H8"
 * Standard Gomoku display: col A..O left-to-right, row 15..1 top-to-bottom (so H8 = center [7,7])
 */
export function parseCoord(raw) {
  const s = String(raw ?? '').trim().toUpperCase()
    .replace(/^(?:\/?(?:落子|下|走|MOVE|PLAY)\s+)/i, '')
    .trim();
  let m = /^([A-O])[\s,:-]*(1[0-5]|[1-9])$/.exec(s);
  if (m) {
    const c = COLS.indexOf(m[1]);
    const rowNum = Number(m[2]);
    return { r: BOARD_SIZE - rowNum, c, coord: `${m[1]}${rowNum}` };
  }
  m = /^(1[0-5]|[1-9])[\s,:-]*([A-O])$/.exec(s);
  if (m) {
    const rowNum = Number(m[1]);
    const c = COLS.indexOf(m[2]);
    return { r: BOARD_SIZE - rowNum, c, coord: `${m[2]}${rowNum}` };
  }
  return null;
}

export function checkWin(board, r, c, color) {
  if (!inBounds(r, c) || board[r][c] !== color) return null;
  for (const [dr, dc] of DIRS) {
    const line = [{ r, c }];
    let nr = r + dr;
    let nc = c + dc;
    while (inBounds(nr, nc) && board[nr][nc] === color) {
      line.push({ r: nr, c: nc });
      nr += dr;
      nc += dc;
    }
    nr = r - dr;
    nc = c - dc;
    while (inBounds(nr, nc) && board[nr][nc] === color) {
      line.unshift({ r: nr, c: nc });
      nr -= dr;
      nc -= dc;
    }
    if (line.length >= 5) {
      return line;
    }
  }
  return null;
}

export function isBoardFull(board) {
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      if (board[r][c] === EMPTY) return false;
    }
  }
  return true;
}

/** Optional Renju forbidden move check for BLACK (overline, double-four, double-three) */
export function checkForbiddenBlack(board, r, c) {
  if (board[r][c] !== EMPTY) return null;
  board[r][c] = BLACK;
  try {
    let exactFive = false;
    let overline = false;
    let fours = 0;
    let openThrees = 0;

    for (const [dr, dc] of DIRS) {
      let cnt = 1;
      let nr = r + dr;
      let nc = c + dc;
      while (inBounds(nr, nc) && board[nr][nc] === BLACK) { cnt++; nr += dr; nc += dc; }
      const end1Open = inBounds(nr, nc) && board[nr][nc] === EMPTY;
      const e1r = nr, e1c = nc;

      nr = r - dr;
      nc = c - dc;
      while (inBounds(nr, nc) && board[nr][nc] === BLACK) { cnt++; nr -= dr; nc -= dc; }
      const end2Open = inBounds(nr, nc) && board[nr][nc] === EMPTY;
      const e2r = nr, e2c = nc;

      if (cnt === 5) exactFive = true;
      else if (cnt > 5) overline = true;
      else if (cnt === 4) {
        if (end1Open || end2Open) fours++;
      } else if (cnt === 3) {
        // Check open three or jump four
        let jumpFour = false;
        if (end1Open && inBounds(e1r + dr, e1c + dc) && board[e1r + dr][e1c + dc] === BLACK) jumpFour = true;
        if (end2Open && inBounds(e2r - dr, e2c - dc) && board[e2r - dr][e2c - dc] === BLACK) jumpFour = true;
        if (jumpFour) fours++;
        else if (end1Open && end2Open) {
          const ext1 = inBounds(e1r + dr, e1c + dc) && board[e1r + dr][e1c + dc] === EMPTY;
          const ext2 = inBounds(e2r - dr, e2c - dc) && board[e2r - dr][e2c - dc] === EMPTY;
          if (ext1 || ext2) openThrees++;
        }
      } else if (cnt === 2) {
        // Jump three or jump four (XX_XX)
        const checkJump = (er, ec, sdr, sdc) => {
          if (!inBounds(er, ec) || board[er][ec] !== EMPTY) return 0;
          let extra = 0;
          let jr = er + sdr;
          let jc = ec + sdc;
          while (inBounds(jr, jc) && board[jr][jc] === BLACK) { extra++; jr += sdr; jc += sdc; }
          const afterOpen = inBounds(jr, jc) && board[jr][jc] === EMPTY;
          return { extra, afterOpen };
        };
        const j1 = checkJump(e1r, e1c, dr, dc);
        const j2 = checkJump(e2r, e2c, -dr, -dc);
        if (j1 && j1.extra === 2) fours++;
        else if (j2 && j2.extra === 2) fours++;
        else if (j1 && j1.extra === 1 && end2Open && j1.afterOpen) openThrees++;
        else if (j2 && j2.extra === 1 && end1Open && j2.afterOpen) openThrees++;
      }
    }

    if (exactFive) return null; // Exact 5 overrides forbidden
    if (overline) return '长连禁手（超过五连）';
    if (fours >= 2) return '四四禁手';
    if (openThrees >= 2) return '三三禁手';
    return null;
  } finally {
    board[r][c] = EMPTY;
  }
}

// ── Pattern-based Heuristic + Alpha-Beta Search AI ───────────────────────────
const SCORE = {
  FIVE: 1_000_000,
  LIVE_FOUR: 120_000,
  DEAD_FOUR: 18_000,
  LIVE_THREE: 14_000,
  SLEEP_THREE: 1_600,
  LIVE_TWO: 1_100,
  SLEEP_TWO: 140,
  ONE: 18,
};

function scoreLine(count, openEnds) {
  if (count >= 5) return SCORE.FIVE;
  if (openEnds === 0) return 0;
  if (count === 4) return openEnds === 2 ? SCORE.LIVE_FOUR : SCORE.DEAD_FOUR;
  if (count === 3) return openEnds === 2 ? SCORE.LIVE_THREE : SCORE.SLEEP_THREE;
  if (count === 2) return openEnds === 2 ? SCORE.LIVE_TWO : SCORE.SLEEP_TWO;
  if (count === 1) return openEnds === 2 ? SCORE.ONE : 4;
  return 0;
}

/** Fast incremental point evaluation for move ordering & tactical checks */
function evaluatePointForColor(board, r, c, color) {
  let total = 0;
  let liveFours = 0;
  let deadFours = 0;
  let liveThrees = 0;

  for (const [dr, dc] of DIRS) {
    let cnt = 1;
    let openEnds = 0;
    let gapRight = 0;
    let gapLeft = 0;

    // Positive direction
    let nr = r + dr;
    let nc = c + dc;
    while (inBounds(nr, nc) && board[nr][nc] === color) {
      cnt++;
      nr += dr;
      nc += dc;
    }
    if (inBounds(nr, nc) && board[nr][nc] === EMPTY) {
      openEnds++;
      // Check one-gap extension (e.g. X_XX)
      let gr = nr + dr;
      let gc = nc + dc;
      while (inBounds(gr, gc) && board[gr][gc] === color) {
        gapRight++;
        gr += dr;
        gc += dc;
      }
      if (gapRight > 0 && !(inBounds(gr, gc) && board[gr][gc] === EMPTY)) {
        // Blocked after jump
        gapRight = Math.max(0, gapRight - 0.5);
      }
    }

    // Negative direction
    nr = r - dr;
    nc = c - dc;
    while (inBounds(nr, nc) && board[nr][nc] === color) {
      cnt++;
      nr -= dr;
      nc -= dc;
    }
    if (inBounds(nr, nc) && board[nr][nc] === EMPTY) {
      openEnds++;
      let gr = nr - dr;
      let gc = nc - dc;
      while (inBounds(gr, gc) && board[gr][gc] === color) {
        gapLeft++;
        gr -= dr;
        gc -= dc;
      }
      if (gapLeft > 0 && !(inBounds(gr, gc) && board[gr][gc] === EMPTY)) {
        gapLeft = Math.max(0, gapLeft - 0.5);
      }
    }

    let lineScore = scoreLine(cnt, openEnds);
    const bestJump = Math.max(gapRight, gapLeft);
    if (cnt < 5 && bestJump >= 1) {
      const combined = cnt + Math.floor(bestJump);
      if (combined >= 4) {
        // Jump four (冲四)
        lineScore = Math.max(lineScore, SCORE.DEAD_FOUR * 0.92);
        deadFours++;
      } else if (combined === 3 && openEnds === 2 && Number.isInteger(bestJump)) {
        // Jump open three (跳活三)
        lineScore = Math.max(lineScore, SCORE.LIVE_THREE * 0.85);
        liveThrees++;
      }
    }

    if (cnt === 4 && openEnds === 2) liveFours++;
    else if (cnt === 4 && openEnds === 1) deadFours++;
    else if (cnt === 3 && openEnds === 2) liveThrees++;

    total += lineScore;
  }

  // Lethal combination bonuses: double-four, four-three, double-three
  if (liveFours >= 1 || deadFours >= 2 || (deadFours >= 1 && liveThrees >= 1)) {
    total += SCORE.LIVE_FOUR;
  } else if (liveThrees >= 2) {
    total += 45_000;
  }

  // Slight preference for center
  const centerBonus = 14 - (Math.abs(r - 7) + Math.abs(c - 7));
  return total + centerBonus;
}

/** Full board evaluation from perspective of `aiColor` */
function evaluateBoard(board, aiColor) {
  const opp = aiColor === BLACK ? WHITE : BLACK;
  let aiScore = 0;
  let oppScore = 0;

  // Scan every line once in 4 directions
  const evalRun = (r0, c0, dr, dc) => {
    let r = r0;
    let c = c0;
    while (inBounds(r, c)) {
      const cell = board[r][c];
      if (cell === EMPTY) {
        r += dr;
        c += dc;
        continue;
      }
      const prevR = r - dr;
      const prevC = c - dc;
      const openStart = inBounds(prevR, prevC) && board[prevR][prevC] === EMPTY;
      let cnt = 0;
      while (inBounds(r, c) && board[r][c] === cell) {
        cnt++;
        r += dr;
        c += dc;
      }
      const openEnd = inBounds(r, c) && board[r][c] === EMPTY;
      const openEnds = (openStart ? 1 : 0) + (openEnd ? 1 : 0);
      const s = scoreLine(cnt, openEnds);
      if (cell === aiColor) aiScore += s;
      else oppScore += s;
    }
  };

  for (let i = 0; i < BOARD_SIZE; i++) {
    evalRun(i, 0, 0, 1); // rows
    evalRun(0, i, 1, 0); // cols
  }
  for (let i = 0; i < BOARD_SIZE; i++) {
    evalRun(i, 0, 1, 1);
    if (i > 0) evalRun(0, i, 1, 1);
    evalRun(i, BOARD_SIZE - 1, 1, -1);
    if (i > 0) evalRun(0, BOARD_SIZE - 1 - i, 1, -1);
  }

  // Slight defensive weight so AI respects opponent threats
  return aiScore - oppScore * 1.12;
}

function getCandidates(board, activeColor, maxCount = 14, forbidden = false) {
  const opp = activeColor === BLACK ? WHITE : BLACK;
  const visited = new Uint8Array(BOARD_SIZE * BOARD_SIZE);
  const list = [];
  let hasStone = false;

  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      if (board[r][c] === EMPTY) continue;
      hasStone = true;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const nr = r + dr;
          const nc = c + dc;
          if (!inBounds(nr, nc) || board[nr][nc] !== EMPTY) continue;
          const idx = nr * BOARD_SIZE + nc;
          if (visited[idx]) continue;
          visited[idx] = 1;
          if (forbidden && activeColor === BLACK && checkForbiddenBlack(board, nr, nc)) continue;
          const atk = evaluatePointForColor(board, nr, nc, activeColor);
          const def = evaluatePointForColor(board, nr, nc, opp);
          list.push({ r: nr, c: nc, atk, def, score: atk * 1.05 + def });
        }
      }
    }
  }

  if (!hasStone) return [{ r: 7, c: 7, atk: 100, def: 0, score: 100 }];
  list.sort((a, b) => b.score - a.score);
  return list.slice(0, maxCount);
}

/**
 * Compute AI move and return tactical mood tag for cat banter!
 * difficulty: 'easy' | 'normal' | 'hard'
 */
export function computeAiMove(board, aiColor, difficulty = 'normal', { forbidden = false } = {}) {
  const diff = ['easy', 'normal', 'hard'].includes(difficulty) ? difficulty : 'normal';
  const opp = aiColor === BLACK ? WHITE : BLACK;
  const maxCand = diff === 'hard' ? 14 : diff === 'normal' ? 11 : 10;
  const cands = getCandidates(board, aiColor, maxCand, forbidden);
  if (!cands.length) return null;

  // Opening move
  let stoneCount = 0;
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      if (board[r][c] !== EMPTY) stoneCount++;
    }
  }
  if (stoneCount === 0) {
    return { r: 7, c: 7, coord: 'H8', tag: 'open' };
  }
  if (stoneCount === 1) {
    // Classic adjacent diagonal/orthogonal response near opponent
    const near = cands.filter((p) => {
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (inBounds(p.r + dr, p.c + dc) && board[p.r + dr][p.c + dc] !== EMPTY) return true;
        }
      }
      return false;
    });
    const pool = near.length ? near.slice(0, 4) : cands.slice(0, 3);
    const pick = pool[Math.floor(Math.random() * pool.length)];
    return { r: pick.r, c: pick.c, coord: formatCoord(pick.r, pick.c), tag: 'open' };
  }

  // 1. Immediate win check
  for (const p of cands) {
    if (p.atk >= SCORE.FIVE) {
      return { r: p.r, c: p.c, coord: formatCoord(p.r, p.c), tag: 'win' };
    }
  }

  // 2. Immediate must-block check (opponent has 5-in-1)
  const mustBlock = cands.filter((p) => p.def >= SCORE.FIVE);
  if (mustBlock.length) {
    const p = mustBlock[0];
    return { r: p.r, c: p.c, coord: formatCoord(p.r, p.c), tag: 'defend_urgent' };
  }

  // 3. Immediate unstoppable live-four / lethal combo for AI
  if (diff !== 'easy') {
    const lethal = cands.find((p) => p.atk >= SCORE.LIVE_FOUR);
    if (lethal) {
      return { r: lethal.r, c: lethal.c, coord: formatCoord(lethal.r, lethal.c), tag: 'attack_four' };
    }
    // Block opponent live-four or lethal double-threat
    const blockLethal = cands.find((p) => p.def >= SCORE.LIVE_FOUR);
    if (blockLethal) {
      return { r: blockLethal.r, c: blockLethal.c, coord: formatCoord(blockLethal.r, blockLethal.c), tag: 'defend_urgent' };
    }
  }

  // Easy mode: gentle companion play — picks among top 4 with slight noise
  if (diff === 'easy') {
    const top = cands.slice(0, Math.min(4, cands.length));
    const idx = Math.random() < 0.55 ? 0 : Math.floor(Math.random() * top.length);
    const p = top[idx];
    const tag = p.atk >= SCORE.DEAD_FOUR ? 'attack_four' : p.def >= SCORE.LIVE_THREE ? 'defend' : 'normal';
    return { r: p.r, c: p.c, coord: formatCoord(p.r, p.c), tag };
  }

  // Alpha-Beta Search (normal: depth 2, hard: depth 3/4 within 160ms time budget)
  const maxDepth = diff === 'hard' ? 3 : 2;
  const deadline = Date.now() + (diff === 'hard' ? 180 : 80);
  const work = cloneBoard(board);
  let bestMove = cands[0];
  let bestScore = -Infinity;

  function alphabeta(depth, alpha, beta, maximizing) {
    if (depth === 0 || Date.now() > deadline) {
      return evaluateBoard(work, aiColor);
    }
    const curColor = maximizing ? aiColor : opp;
    const moves = getCandidates(work, curColor, diff === 'hard' ? 9 : 7, forbidden);
    if (!moves.length) return evaluateBoard(work, aiColor);

    if (maximizing) {
      let val = -Infinity;
      for (const m of moves) {
        if (m.atk >= SCORE.FIVE) return SCORE.FIVE + depth * 1000;
        work[m.r][m.c] = curColor;
        const sc = alphabeta(depth - 1, alpha, beta, false);
        work[m.r][m.c] = EMPTY;
        if (sc > val) val = sc;
        if (val > alpha) alpha = val;
        if (beta <= alpha) break;
      }
      return val;
    } else {
      let val = Infinity;
      for (const m of moves) {
        if (m.atk >= SCORE.FIVE) return -SCORE.FIVE - depth * 1000;
        work[m.r][m.c] = curColor;
        const sc = alphabeta(depth - 1, alpha, beta, true);
        work[m.r][m.c] = EMPTY;
        if (sc < val) val = sc;
        if (val < beta) beta = val;
        if (beta <= alpha) break;
      }
      return val;
    }
  }

  for (const m of cands) {
    work[m.r][m.c] = aiColor;
    const sc = alphabeta(maxDepth - 1, -Infinity, Infinity, false);
    work[m.r][m.c] = EMPTY;
    if (sc > bestScore) {
      bestScore = sc;
      bestMove = m;
    }
    if (Date.now() > deadline) break;
  }

  let tag = 'normal';
  if (bestMove.atk >= SCORE.DEAD_FOUR) tag = 'attack_four';
  else if (bestMove.def >= SCORE.LIVE_THREE) tag = 'defend';
  return { r: bestMove.r, c: bestMove.c, coord: formatCoord(bestMove.r, bestMove.c), tag };
}

// ── Gemini Cat Persona Banter ────────────────────────────────────────────────
const BANTER = {
  start_easy: [
    '好呀好呀，那星芒猫就收起一半爪子陪你轻松玩一局喵~ 你先请！',
    '放水陪玩模式启动！赢了人家可是要夸我的哦~',
  ],
  start_normal: [
    '五子棋开局啦！本喵可不会轻易认输哦，放马过来吧喵~',
    '棋盘摆好啦！先说好，输了不许揪我猫耳哦~',
  ],
  start_hard: [
    '哼哼，认真模式开启！星芒猫要把所有算力都用来下棋了，接招吧喵！',
    '敢挑困难模式？那本喵就不客气啦，做好被杀穿的准备哦~',
  ],
  open: [
    '先稳稳占住好位置~ 轮到你啦！',
    '哒哒，落子！让我看看你下一步想走哪儿喵~',
  ],
  normal: [
    '嗯哼，那我下这里！该你啦~',
    '思考零点一秒，决定就放这儿了喵！',
    '啪！这步看着可顺眼了，快接招~',
    '尾巴一甩，落在这里！你打算怎么破呀？',
  ],
  attack_four: [
    '嘿嘿，看招！再不堵住本喵可就要五连绝杀啦喵！',
    '冲四警告！耳朵竖起来了，这步你怎么防呀~',
    '哼哼，落进星芒猫的陷阱里了吧？快救火呀！',
  ],
  defend: [
    '哇，差点被你连起来！赶紧伸爪子堵住喵！',
    '休想偷袭！本喵眼尖着呢，给你封死~',
  ],
  defend_urgent: [
    '呜哇好险好险！差点就让你连成五颗了，先按住这格再说！',
    '猫毛都要炸起来了！这步必须先堵死，不许你这么嚣张喵！',
  ],
  win: [
    '耶！五连达成，星芒猫大获全胜喵~ 要不要再来一局报仇呀？',
    '哼哼，承让啦！本喵的棋力是不是超厉害的~ 再来一盘嘛！',
  ],
  lose: [
    '呜哇……居然输掉了！耳朵垂下来了啦，不算不算，再来一局喵！',
    '好厉害！星芒猫认输啦，不过下一盘我一定会赢回来的~',
  ],
  draw: [
    '棋盘居然下满了还是平局！我们俩也太势均力敌了吧喵~',
  ],
  undo: [
    '好吧好吧，允许你悔这一步，下不为例哦喵~',
    '哼，退回去啦！这次想清楚再落子哦~',
  ],
  surrender: [
    '嘿嘿，你认输啦？那这局算星芒猫不战而胜喵~',
  ],
  pvp_start: [
    '双人对战房间开好啦！星芒猫当裁判，黑棋先落子，谁输了请喝奶茶喵~',
  ],
};

export function pickCatLine(tag = 'normal') {
  const arr = BANTER[tag] || BANTER.normal;
  return arr[Math.floor(Math.random() * arr.length)];
}

export function difficultyLabel(diff) {
  if (diff === 'easy') return '放水陪玩';
  if (diff === 'hard') return '认真屠杀';
  return '正常切磋';
}

/** Decide whether Gemini Cat accepts a draw offer in AI mode */
export function evaluateDrawOffer(board, aiColor, moveCount) {
  if (moveCount < 8) {
    return {
      accept: false,
      reason: '才刚开始下没几步呢，热身都没完怎么能求和呀！再陪星芒猫多下几手喵~',
    };
  }
  const score = evaluateBoard(board, aiColor);
  if (score >= 16_000) {
    return {
      accept: false,
      reason: '哼哼，本喵明明已经占据上风啦，才不会轻易放你和棋呢！接招吧喵~',
    };
  }
  if (score <= -8_000) {
    return {
      accept: true,
      reason: '呜哇…你下得太厉害了，既然你大发慈悲提出和棋，本喵就乖乖握手言和啦喵~ 🤝',
    };
  }
  if (moveCount >= 16 || Math.abs(score) < 6_000) {
    return {
      accept: true,
      reason: '棋逢对手、难分胜负！星芒猫同意和棋，握手言和喵~ 🤝',
    };
  }
  return {
    accept: false,
    reason: '局势还很有意思呢，先别急着求和嘛，再战几个回合看看喵~',
  };
}
