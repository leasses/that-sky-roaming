/* ============================================================================
 * sky_recording_forge_v11.js — 光遇留影"传送"伪造 · 国际服 0.35.6
 *
 * ============================================================================
 * 一、v11 的目标：生成和真机抓包**结构一致**的 plac，而不是拼凑
 *
 * 基于 3 份真实留影（2steps / valut / dawn，共 53 条 plac）验证出的规律：
 *   1. plac 每条第一个数字是**掩码**，popcount(掩码) == 后面字段数（53/53）
 *   2. 一次摆件 = 1407；延续 = 1505；取消 = 191("")；二次摆件 = 191(name)/255
 *   3. 1505 的 slot == 上一段 cage 的 slot（7/7）；1505 不与 1407 同 chunk
 *   4. 传送 = 同一个 chunk 内「取消放置」与「二次摆件」的 t 相同（6/6）
 *   5. seqs 只在涉及 SequencerStation 时出现；有 1505 必有 seqs
 *   6. 坐标是相对 chunk base 的 diff；取消 = -当前变换（退回原点）
 *   7. 每 chunk plac ≤ 4；客户端从不省略字段（同 t 也照写）
 *   8. scale 恒为 "1.01,1.01,1.01"；propF8 恒 4.5
 *
 * ============================================================================
 * 二、v11 相对 v10 的改动
 *
 *   1. 【chunk 类型化】一个传送 = 若干 carry chunk + 一个 hop chunk
 *        carry : [1407 一次摆件] + [1, t]        ← 双帧，随机时间间隔
 *        hop   : [1505 延续] + [191 取消] + [255 二次摆件(SS)]，后两条同 t
 *   2. 【点位绑定的确定性旋转】
 *        旋转不再每次随机，而是用点位坐标做 hash 当 key：
 *        同一个点永远得到同一个 Y 旋转（0~360）和同一组 X/Z 抖动。
 *   3. 【补 1505】延续帧，slot 沿用当前 cage，位置占位 "0,0,0"
 *   4. 【补 255】二次摆件带 slot（v10 全用 191，不点名）
 *   5. 【补 seqs】涉及 SS 的 chunk 写入音乐数据（sse + mss）
 *   6. 【补 shts】plyr.shts 统一写 null（真机恒为 null）
 *   7. 【scale】"1,1,1" -> "1.01,1.01,1.01"
 *   8. 【slot】固定 78 -> 从 90 起递增
 *   9. 【道具】一次摆件只保留 cage / chest，二次摆件固定 SequencerStation
 *        （tent / box 已移除，cagecarry / chestcarry 作为点位标签保留）
 *  10. 【carry chunk】保留原有的 carryChunks 设计（不动）
 *  11. 【旋转】一次摆件与二次摆件都用点位 hash 决定的 Y 转角（0~360，确定性）；
 *        旋转只进 basis，**不参与位移** —— 一次摆件的位置恒为 p1 + offset1
 *
 * ============================================================================
 * 三、条目字段含义（生成时逐字段写，不搬静态数字）
 *
 *   掩码 = 动作类型；popcount(掩码) 必须等于字段数：
 *     1    = 0b000000000001 → [t]                                        1 字段
 *     191  = 0b000010111111 → [t, name, pos, b0, b1, b2, flag]           7 字段
 *     255  = 0b000011111111 → [t, name, pos, b0, b1, b2, slot, flag]     8 字段
 *     1505 = 0b010111100001 → [t, "0,0,0", slot, 1, 4.5, scale]          6 字段
 *     1407 = 0b010101111111 → [t, name, pos, b0, b1, b2, slot, 4.5, scale] 9 字段
 *
 *   各字段：
 *     t      chunk 内秒数（同 t = 同帧发生）
 *     name   道具类名；取消放置时为空串 ""
 *     pos    位置，**相对本 chunk 的 base**（base = 本 chunk 第一条 1407/1505 的位置）
 *     b0..b2 朝向基的三行（列向量约定，R = Rz·Ry·Rx）
 *     slot   实例号（一次摆件分配；二次摆件用于点名）
 *     4.5    propF8（道具固定参数）
 *     scale  道具缩放，恒 "1.01,1.01,1.01"
 *     flag   1 = 取消/延续类，0 = 摆放/移动类
 *
 * ============================================================================
 * 四、用法
 *     frida -U -F -l sky_recording_forge_v11.js
 *     配置：encoding="utf-8" 的 plan 文本（见下）
 *
 *   waypoint: x,y,z[,ex,ey,ez][,cage|chest|cagecarry|chestcarry|noplace]
 *     第一行 = base；坐标逗号或空格均可
 *     cage / chest           摆件后从这一点传送
 *     cagecarry / chestcarry 只摆件、不传送（摆完就走，和 v9 一样）
 *     noplace                整段跳过
 *   mode=ss|stick 仅影响 SS 的缩放表（默认 ss=0.09）
 *   offset2 = 二次摆件抬高（就是原来的 secondLift）
 * ============================================================================ */
'use strict';

/* ============================== 1. 配置 ============================== */
const CFG = {
    configPath: '/data/local/tmp/sky_waypoints.txt',
    inlineConfig: '',

    /* 一次摆件偏移
     *   offset1 = 摆件相对点位的偏移
     *   offset2 = 二次摆件的抬高（就是原来单列的 secondLift，space forge 公式里的 (0,1.5,0)） */
    propOffsets: {
        cage:  { offset1: [0, -1.83, 0], offset2: [0, 1.5, 0] },
        chest: { offset1: [0, -0.93, 0], offset2: [0, 1.5, 0] }
    },
    /* 一次摆件类名（只保留这两种） */
    propNames: {
        cage: 'PuzzleCage',
        chest: 'PuzzleChest'
    },
    /* 二次摆件固定为音乐台 */
    secondPropName: 'SequencerStation',

    /* 二次摆件的缩放（space forge 表：ss=0.09） */
    secondScale: 0.09,
    correctScale: 1.0,

    /* 道具固定参数（4.5 / 1.01,1.01,1.01 / 各种掩码 / flag）已内联到 §3 的
     * 条目构造函数里，要改直接去那边改，这里不再单列配置项。 */

    /* slot 分配：真机采样是 89/90/91/92/94/98/102，从 90 起递增 */
    slotStart: 90,
    slotStride: 1,

    /* 旋转：点位 hash 作 key，确定性 */
    rotJitterDeg: 0,                // X/Z 抖动幅度（0 = 只做 Y）
    baseEuler: [0, 0, 0],
    yawFullRange: true,             // Y 用 0~360

    /* chunk 结构 */
    skipChunks: 1,                  // 开头空 chunk 数
    carryChunks: 2,                 // 每个传送前的 carry chunk 数（保留原设计）
    placeTimeMax: 1.2,              // carry 里 1407 的 t 上限
    placeGapMin: 0.3,               // 1407 之后重复摆放的最小间隔
    placeGapMax: 1.8,               // 最大间隔
    chunkTimeMax: 3.9,              // 单块 t 上限（真机采样最大 3.82）
    /* carry chunk 里 1407 之后重复摆放几次
     * 真机 plac=[1,t] 不是"心跳"，而是又一次摆放——其余字段与上一条完全相同
     * （同一位置/朝向/slot），所以编码器把它们省略了，只剩 t。
     * 采样：valut c2 = 2 次，valut c0 / real_valut c5 = 1 次，dawn c5 = 0 次。 */
    carryRepeatMin: 1,
    carryRepeatMax: 2,
    hopTimeMax: 2.4,                // hop 里 1505 的 t 上限
    /* hop chunk 的 base 形式：
     *   'auto'  = 前面有 carry chunk（cage 已经在上一块摆好）→ 1505 延续
     *             没有 carry chunk（carryChunks=0，本块是首块）→ 1407 一次摆件
     *   'place' = 强制 1407 打头
     *   'cont'  = 强制 1505 打头
     * 真机 15 个传送块：9 条 1407 打头、6 条 1505/1473 打头，
     * 且 6/6 的 1505.slot == 上一块摆放的 slot。 */
    hopBase: 'auto',
    /* hop 之后是否再发一个延续 chunk（真机 dawn c1/c6/c10 有） */
    contAfterHop: 1,
    contSlotUsesCage: true,         // 延续 chunk 的 slot = 当前 cage 的 slot
    trailingCancel: 1,              // hop 末尾是否再发一条 cancel（真机 3/6 有）
    jitterT: 0.01,                  // 同刻判定：两条 t 完全一致

    /* seqs 模板参数（音乐台音乐数据） */
    seqsBeatCount: 16,
    seqsInstr: [1, 256, 512, 769],
    seqsBlock: '0',

    endpoints: [
        '/service/recording/api/v2/create',
        '/service/recording/api/v2/update'
    ],
    sky: {
        module: 'libBootloader.so',
        hookBodyCopy: 0x2A2A510,   // 国际服 0.35.6
        sslWrite: 0x2B7C848,
        v20HeadOff: 0x1C4,
        v20BodyOff: 0x9C4,
        v20LenOff: 0xC9C4,
        maxBody: 0xC000,
        headRead: 400,
        fpHookBodyCopy: '830240b9e0833691',
        fpSslWrite: 'ff8300d1fd7b01a9'
    },
    forceHook: true,
    logSsl: false,
    dryRun: false,
    verbose: true,
    selftest: false
};

/* ============================== 2. 工具 ============================== */
function fmt(n) {
    if (!isFinite(n)) n = 0;
    let s = n.toFixed(2).replace(/\.?0+$/, '');
    if (s === '' || s === '-') s = '0';
    return s;
}
function fmt4(n) {
    if (!isFinite(n)) n = 0;
    let s = n.toFixed(4).replace(/\.?0+$/, '');
    if (s === '' || s === '-') s = '0';
    return s;
}
function v3(v) { return fmt(v[0]) + ',' + fmt(v[1]) + ',' + fmt(v[2]); }
function v4(v) { return fmt4(v[0]) + ',' + fmt4(v[1]) + ',' + fmt4(v[2]) + ',' + fmt4(v[3]); }
function num(t) { return Number(fmt(t)); }

const V = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    neg: (a) => [-a[0], -a[1], -a[2]],
    scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s]
};

const R = {
    uni: (lo, hi) => lo + Math.random() * (hi - lo),
    int: (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1))
};

/* ---- 点位 hash：同一个点永远得到同一组旋转 ---- */
function pointKey(p) {
    // 用坐标（保留 2 位）作为 key，避免浮点抖动导致不同 hash
    return fmt(p[0]) + '|' + fmt(p[1]) + '|' + fmt(p[2]);
}
function hashStr(s) {
    // FNV-1a 32bit
    let h = 2166136261 >>> 0;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
}
function hashUnit(h, salt) {
    // xorshift-mix，把 (hash, salt) 映射到 [0,1)
    let x = (h ^ Math.imul(salt | 0, 0x9E3779B1)) >>> 0;
    x ^= x >>> 16; x = Math.imul(x, 0x7FEB352D) >>> 0;
    x ^= x >>> 15; x = Math.imul(x, 0x846CA68B) >>> 0;
    x ^= x >>> 16;
    return (x >>> 0) / 4294967296;
}

/* ---- 线性代数：R = Rz·Ry·Rx（与 space forge 逐列一致） ---- */
function matMul(A, B) {
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++)
            C[i][j] = A[i][0] * B[0][j] + A[i][1] * B[1][j] + A[i][2] * B[2][j];
    return C;
}
function matVec(M, v) {
    return [
        M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
        M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
        M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2]
    ];
}
function blenderEulerToMatrix(ex, ey, ez) {
    const d = Math.PI / 180;
    const ax = ex * d, ay = ey * d, az = ez * d;
    const cx = Math.cos(ax), sx = Math.sin(ax);
    const cy = Math.cos(ay), sy = Math.sin(ay);
    const cz = Math.cos(az), sz = Math.sin(az);
    const Rz = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]];
    const Ry = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]];
    const Rx = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]];
    return matMul(matMul(Rz, Ry), Rx);
}

/* ---- 点位绑定的确定性朝向 ----
 * 同一个点位永远得到同一组旋转（点位 hash 作 key），不同点位 Y 不同。
 * 注意：旋转只进 basis，**不参与位移计算** —— 一次摆件的位置永远是
 * p1 + offset1（世界空间相加），和它自己的 Y 转角无关。
 */
function yawForPoint(p, cfg) {
    const h = hashStr(pointKey(p));
    if (cfg.yawFullRange) return cfg.baseEuler[1] + hashUnit(h, 11) * 360;          // Y：base + 0~360
    return cfg.baseEuler[1] + (hashUnit(h, 11) * 2 - 1) * cfg.rotJitterDeg;          // Y：base ± jitter
}
function basisForPoint(p, cfg) {
    const h = hashStr(pointKey(p));
    const yaw = yawForPoint(p, cfg);
    const jx = cfg.baseEuler[0] + (hashUnit(h, 12) * 2 - 1) * cfg.rotJitterDeg;
    const jz = cfg.baseEuler[2] + (hashUnit(h, 13) * 2 - 1) * cfg.rotJitterDeg;
    return blenderEulerToMatrix(jx, yaw, jz);
}

/* ============================== 3. 条目构造（逐字段） ============================== */

/* ------------------------------------------------------------------
 * 条目构造函数 —— 道具固定参数全部内联在这里，要调直接改这几个函数。
 * 掩码是位图，popcount 必须等于字段数（见 ANALYSIS_CROSSCHECK.md §1）。
 * ------------------------------------------------------------------ */

/** 一次摆件：1407，9 字段 = t, name, pos, b0, b1, b2, slot, F8, scale */
function placeEntry(t, name, pos, basis, slot) {
    return [
        1407,               // 掩码
        num(t),             // t
        name,               // 道具名：PuzzleCage / PuzzleChest
        v3(pos),            // pos（世界空间，与 basis 无关）
        v3(basis[0]),       // b0
        v3(basis[1]),       // b1
        v3(basis[2]),       // b2
        slot,               // slot
        4.5,                // propF8（道具固定参数）
        '1.01,1.01,1.01'    // scale（真机恒为 1.01）
    ];
}

/** 延续：1505，6 字段 = t, r2, slot, flag, F8, scale */
function contEntry(t, slot) {
    return [
        1505,               // 掩码
        num(t),             // t
        '0,0,0',            // r2 占位（延续，不改位置）
        slot,               // slot：沿用当前 cage
        1,                  // flag：延续类 = 1
        4.5,                // propF8
        '1.01,1.01,1.01'    // scale
    ];
}

/** 取消放置：191 ""，7 字段 = t, name, pos, b0, b1, b2, flag */
function cancelEntry(t, pos, basis) {
    return [
        191,                // 掩码
        num(t),             // t
        '',                 // name 空串 = 取消
        v3(V.neg(pos)),     // -pos
        v3(V.neg(basis[0])),
        v3(V.neg(basis[1])),
        v3(V.neg(basis[2])),
        1                   // flag = 1
    ];
}

/** 二次摆件（不点名）：191 name，7 字段 */
function moveEntry(t, name, dpos, dbasis) {
    return [
        191,                // 掩码
        num(t),             // t
        name,               // SequencerStation
        v3(dpos),
        v3(dbasis[0]),
        v3(dbasis[1]),
        v3(dbasis[2]),
        0                   // flag = 0
    ];
}

/** 二次摆件（点名）：255 name，8 字段 */
function moveSlotEntry(t, name, dpos, dbasis, slot) {
    return [
        255,                // 掩码
        num(t),             // t
        name,               // SequencerStation
        v3(dpos),
        v3(dbasis[0]),
        v3(dbasis[1]),
        v3(dbasis[2]),
        slot,               // slot：点名实例
        0                   // flag = 0
    ];
}

/** 重复摆放同一摆件：只写 t，其余字段全部省略
 *
 *  真机 plac 里的 [1, t] 不是"心跳/空帧"，而是"再放一次"：
 *  位置、朝向、slot、flag 与上一条 entry 完全相同，所以编码器把它们全省了。
 *  反证同一套省略规则：mask=190/254 就是 191/255 省掉 bit0(t)，
 *  real_valut 里 5/5 条省略 t 的 entry 继承上一条的 t 都讲得通。
 */
function repeatEntry(t) {
    return [1, num(t)];
}

/* ============================== 4. 配置解析 ============================== */
/* 点位标签（和 v9 一致）：
 *   cage / chest            正常点：先摆件（carry），再从这一点传送
 *   cagecarry / chestcarry  只在这一段摆件，不传送 —— 人走过它、把笼子留在那
 *   noplace                 整段跳过，什么都不发
 */
const META = ['cage', 'chest', 'cagecarry', 'chestcarry', 'noplace'];
const META_PROP = {
    cage: 'cage', chest: 'chest',
    cagecarry: 'cage', chestcarry: 'chest', noplace: 'cage'
};
function propKeyOf(meta) { return META_PROP[meta] || 'cage'; }
function isCarryOnly(meta) { return meta === 'cagecarry' || meta === 'chestcarry'; }

function applyCfg(cfg, k, v) {
    switch (k) {
        case 'mode': {
            // ss = 0.09（默认）；stick 目前也按 0.09 处理（只关心 ss）
            cfg.secondScale = 0.09;
            break;
        }
        case 'correctScale': cfg.correctScale = parseFloat(v); break;
        case 'rotJitterDeg': cfg.rotJitterDeg = parseFloat(v); break;
        case 'carryChunks': cfg.carryChunks = parseInt(v, 10); break;
        case 'contAfterHop': cfg.contAfterHop = parseInt(v, 10); break;
        case 'hopBase': {
            const s = String(v).toLowerCase();
            cfg.hopBase = (s === 'place' || s === 'cont') ? s : 'auto';
            break;
        }
        case 'carryRepeatMin': cfg.carryRepeatMin = parseInt(v, 10); break;
        case 'chunkTimeMax': cfg.chunkTimeMax = parseFloat(v); break;
        case 'carryRepeatMax': cfg.carryRepeatMax = parseInt(v, 10); break;
        case 'trailingCancel': cfg.trailingCancel = parseInt(v, 10); break;
        case 'skipChunks': cfg.skipChunks = parseInt(v, 10); break;
        case 'slotStart': cfg.slotStart = parseInt(v, 10); break;
        case 'offset1': case 'offset1Cage': cfg.propOffsets.cage.offset1 = numVec(v); break;
        case 'offset2': case 'offset2Cage': cfg.propOffsets.cage.offset2 = numVec(v); break;
        case 'offset1Chest': cfg.propOffsets.chest.offset1 = numVec(v); break;
        case 'offset2Chest': cfg.propOffsets.chest.offset2 = numVec(v); break;
        case 'dryRun': cfg.dryRun = /^(1|true|yes)$/i.test(v); break;
        case 'verbose': cfg.verbose = /^(1|true|yes)$/i.test(v); break;
        case 'selftest': cfg.selftest = /^(1|true|yes)$/i.test(v); break;
        default: break;
    }
}
function numVec(v) { return String(v).replace(/[()\s]/g, '').split(',').map(s => parseFloat(s)); }

function parseWaypoints(text) {
    const wps = [];
    for (let raw of String(text).replace(/\r/g, '').split('\n')) {
        const line = raw.split('//')[0].trim();
        if (!line) continue;
        const eq = line.indexOf('=');
        if (eq > 0 && !/^-?\d/.test(line)) {
            try { applyCfg(CFG, line.slice(0, eq).trim(), line.slice(eq + 1).trim()); }
            catch (e) { warn('配置项忽略: ' + line); }
            continue;
        }
        const parts = line.split(/[,\s]+/).filter(s => s.length > 0);
        const x = parseFloat(parts[0]), y = parseFloat(parts[1]), z = parseFloat(parts[2]);
        if (!isFinite(x) || !isFinite(y) || !isFinite(z)) { warn('无法解析: ' + line); continue; }
        let idx = 3, euler = null, meta = 'cage';
        if (idx < parts.length && isFinite(parseFloat(parts[idx]))) {
            const ex = parseFloat(parts[idx]), ey = parseFloat(parts[idx + 1]), ez = parseFloat(parts[idx + 2]);
            if (isFinite(ex) && isFinite(ey) && isFinite(ez)) { euler = [ex, ey, ez]; idx += 3; }
            else idx += 1;
        }
        for (let i = idx; i < parts.length; i++) {
            const s = parts[i].toLowerCase();
            if (META.indexOf(s) >= 0) { meta = s; break; }
        }
        wps.push([x, y, z, meta, euler]);
    }
    return wps;
}
function readConfigText() {
    if (CFG.inlineConfig) return CFG.inlineConfig;
    try {
        const f = new File(CFG.configPath, 'r');
        const s = f.readText(); f.close(); return s;
    } catch (e) { warn('读取配置失败 ' + CFG.configPath + ' : ' + e); return ''; }
}

/* ============================== 5. chunk 构造 ============================== */

/** 二次摆件位置（space forge 公式，绝对坐标）
 *  O = P2 + offset2 + R·(-P1·scale)
 *  P1 = 一次摆件位置，P2 = 传送目的地，offset2 就是抬高（原来的 secondLift）
 */
function secondPlacePos(p1, p2, propKey, basis, cfg) {
    const offs = cfg.propOffsets[propKey] || cfg.propOffsets.cage;
    const scaled = V.scale(p1, cfg.secondScale * cfg.correctScale);
    const r = matVec(basis, V.neg(scaled));
    return [
        p2[0] + offs.offset2[0] + r[0],
        p2[1] + offs.offset2[1] + r[1],
        p2[2] + offs.offset2[2] + r[2]
    ];
}

/** carry chunk：[1407 一次摆件] + 1~2 次重复摆放（[1,t]）
 *
 *  重复摆放的 entry 与 1407 完全同位置/同朝向/同 slot，只换 t，
 *  所以真机把它编码成 [1, t]（其余字段全省略）。
 */
function buildCarryChunk(cfg, p1, basis, slot) {
    const tPlace = R.uni(0, cfg.placeTimeMax);
    const key = propKeyOf(p1[3]);
    const name = cfg.propNames[key];
    const offs = cfg.propOffsets[key];
    const pos = V.add([p1[0], p1[1], p1[2]], offs.offset1);   // 世界空间，不乘 basis

    const plac = [placeEntry(tPlace, name, pos, basis, slot)];

    const lo = Math.max(0, cfg.carryRepeatMin | 0);
    const hi = Math.max(lo, cfg.carryRepeatMax | 0);
    const reps = R.int(lo, hi);
    const ROOM = cfg.chunkTimeMax;                    // 单块时长上限（真机采样最大 3.82）
    let t = tPlace;
    for (let i = 0; i < reps; i++) {
        const room = ROOM - t;
        if (room <= 0.1) break;                       // 放不下就不重复了
        const gap = Math.min(R.uni(cfg.placeGapMin, cfg.placeGapMax), room);
        t = t + Math.max(0.08, gap);
        plac.push(repeatEntry(t));
    }

    return { plac, seqs: null, type: 'carry' };
}

/** hop chunk：传送帧（真机有两种 base 形式，由 baseMode 决定）
 *
 *  baseMode='place'（本块是这个 segment 的第一块，cage 本块才摆）：base = 笼子位置
 *     [1407 一次摆件 P1]      t = t0
 *     [191 取消 -P1]          t = tX
 *     [255 二次摆件 SS]       t = tX   ← 同刻 = 传送
 *
 *  baseMode='cont'（前面已有 carry chunk 摆过 cage）：base = "0,0,0"，坐标即绝对
 *     [1505 延续 slotA]       t = t0   ← slotA 必须 = 上一块摆放的 slot（真机 6/6）
 *     [191 取消 -P1]          t = tX
 *     [255 二次摆件 SS]       t = tX
 *
 *  + seqs（涉及 SS 必带）
 */
function buildHopChunk(cfg, p1, p2, basis, slotA, slotSS, baseMode) {
    const p1v = [p1[0], p1[1], p1[2]];
    const p2v = [p2[0], p2[1], p2[2]];
    const key = propKeyOf(p1[3]);
    const O = secondPlacePos(p1v, p2v, key, basis, cfg);   // 二次摆件绝对坐标
    const targetBasis = basisForPoint(p2, cfg);
    const db = [                                        // 朝向差 = 目标基 - 当前基
        V.sub(targetBasis[0], basis[0]),
        V.sub(targetBasis[1], basis[1]),
        V.sub(targetBasis[2], basis[2])
    ];

    const offs = cfg.propOffsets[key];
    const name = cfg.propNames[key];
    const cagePos = V.add(p1v, offs.offset1);          // 笼子的绝对位置（世界空间）

    let plac, t0, tX;
    if (baseMode === 'cont') {
        // 笼子是上一块摆的：本块不发 1407，只发 1505 续租同一个 slot
        // 真机 1505 的 t 在 0.09~2.4，而 cancel/二次摆件的 t 反而更早（0~0.39）
        t0 = R.uni(0.6, cfg.hopTimeMax);
        tX = R.uni(0, Math.min(0.5, t0 - 0.05));
        plac = [
            contEntry(t0, slotA),                                 // base = 0,0,0
            cancelEntry(tX, cagePos, basis),                           // 撤掉那口笼子（绝对）
            moveSlotEntry(tX, cfg.secondPropName, O, db, slotSS)       // 二次摆件（绝对）
        ];
    } else {
        // 本块自己摆笼子：1407 定义 base，后面都相对它
        // 真机 cancel 一定晚于 place，Δ 在 0.20~1.73
        t0 = R.uni(0, cfg.placeTimeMax);
        tX = t0 + R.uni(0.2, 1.6);
        plac = [
            placeEntry(t0, name, cagePos, basis, slotA),               // base = 笼子位置
            cancelEntry(tX, cagePos, basis),                           // -cagePos
            moveSlotEntry(tX, cfg.secondPropName, V.sub(O, cagePos), db, slotSS)  // O-base
        ];
    }

    // 尾随 cancel（真机 dawn c2/c7、2steps c2 有；用于传送后清理笼子）
    if (cfg.trailingCancel > 0) {
        plac.push(cancelEntry(tX + R.uni(0.01, 0.4), cagePos, basis));
    }

    return { plac, seqs: buildSeqs(cfg, t0, slotSS), type: 'hop' };
}

/** 延续 chunk：只有一条 1505（真机 dawn c1/c6/c10 的形式）
 *  [1505, t, "0,0,0", slot, 1, 4.5, scale] + seqs
 */
function buildContChunk(cfg, slot) {
    const t = R.uni(0, cfg.hopTimeMax);
    return {
        plac: [contEntry(t, slot)],
        seqs: buildSeqs(cfg, t, slot),
        type: 'cont'
    };
}

/** seqs：音乐台状态
 *  sse = [[7, t, slot, "SequencerStation"]]   ← 7 是 SS 事件类型的固定 id
 *  mss = { beat_count, states:[{blocks, instr}] }（空音乐也用 default 值）
 */
function buildSeqs(cfg, t, slot) {
    const states = [];
    for (let i = 0; i < 2; i++) {
        states.push({
            blocks: [cfg.seqsBlock, cfg.seqsBlock, cfg.seqsBlock, cfg.seqsBlock],
            instr: cfg.seqsInstr.slice()
        });
    }
    return [{
        sse: [[7, num(t), slot, cfg.secondPropName]],
        mss: { beat_count: cfg.seqsBeatCount, states }
    }];
}

/* ============================== 6. 整个 plan ============================== */
function buildPlan(wps, cfg) {
    const chunks = [];
    const n = wps.length;
    if (n < 2) return chunks;

    // 开头空 chunk
    for (let i = 0; i < cfg.skipChunks; i++) chunks.push({ plac: [], seqs: null, type: 'empty' });

    const pts = wps.slice(1);
    if (pts.length < 1) return chunks;

    let slot = cfg.slotStart;
    const bases = pts.map(p => basisForPoint(p, cfg));

    for (let i = 0; i < pts.length; i++) {
        const p1 = pts[i];
        const p2 = (i + 1 < pts.length) ? pts[i + 1] : pts[i];
        const basis = bases[i];

        // 该段是否跳过（noplace）
        if (p1[3] === 'noplace') continue;

        // carry chunk（保留原设计：数量可配）
        const nCarry = Math.max(0, cfg.carryChunks | 0);
        for (let c = 0; c < nCarry; c++) {
            chunks.push(buildCarryChunk(cfg, p1, basis, slot));
        }

        // cagecarry / chestcarry：摆完就走，不从这里传送（v9 同款）
        // slot 也不推进，下一段的 1505 仍然指向这一块摆的笼子
        if (isCarryOnly(p1[3])) continue;

        // 没有下一个有效点就不做传送
        if (i + 1 >= pts.length) break;
        if (p2[3] === 'noplace') continue;

        // hop chunk（传送）：二次摆件与取消同刻
        // base 形式：前面有 carry chunk（cage 已摆好）→ 1505 延续；
        //            没有 carry chunk（本块是首块）→ 1407 现摆。
        const baseMode = (cfg.hopBase === 'auto')
            ? (nCarry > 0 ? 'cont' : 'place')
            : cfg.hopBase;
        chunks.push(buildHopChunk(cfg, p1, p2, basis, slot, slot, baseMode));

        // 延续 chunk（真机 dawn c1/c6/c10 有）：1505 延续当前 cage 的 slot
        if (cfg.contAfterHop > 0) {
            for (let c = 0; c < cfg.contAfterHop; c++) chunks.push(buildContChunk(cfg, slot));
        }

        // 下一段用新的 slot（真机采样 90/91/92/94...）
        slot += cfg.slotStride;
    }

    chunks.forEach((c, i) => c.index = i);
    return chunks;
}

/* ============================== 7. 报文改写 ============================== */
function forgeBody(bodyText) {
    let body;
    try { body = JSON.parse(bodyText); } catch (e) { return null; }
    if (!body || !body.recording_data) return null;
    const rd = body.recording_data;
    if (!Array.isArray(rd.plyr) || !rd.plyr.length) return null;

    const k = (typeof body.chunk === 'number') ? body.chunk : 0;
    const chunk = PLAYER_CHUNKS[0] && PLAYER_CHUNKS[0][k];
    if (!chunk) return { text: bodyText, note: 'chunk ' + k + ' 无计划', skipped: true };
    if (!chunk.plac.length) return { text: bodyText, note: 'chunk ' + k + ' 空', skipped: true };

    const out = JSON.parse(JSON.stringify(body));
    const p = out.recording_data.plyr[0];

    // plac
    p.plac = chunk.plac;

    // shts：真机恒为 null
    p.shts = null;

    // seqs：只有涉及 SS 的 chunk 才有；否则移除，保持和真机一致
    if (chunk.seqs) p.seqs = chunk.seqs;
    else if (p.seqs !== undefined) delete p.seqs;

    // 其余字段（phdr/sts/ofts/anms/emo/flam/...）一律不动

    // 多人录制的兜底：真机 real_valut 样本是 plyr=2（p0 空、p1 全是 plac）。
    // 我们只伪造 p0，其余玩家的摆件必须清掉，否则会把原留影的摆件一起带上去。
    let extra = '';
    for (let i = 1; i < out.recording_data.plyr.length; i++) {
        const q = out.recording_data.plyr[i];
        if (q.plac && q.plac.length) q.plac = [];
        if (q.seqs !== undefined) delete q.seqs;
    }
    if (out.recording_data.plyr.length > 1) extra = ' 清空其余 ' + (out.recording_data.plyr.length - 1) + ' 名玩家 plac';

    return {
        text: JSON.stringify(out),
        note: 'chunk ' + k + ' plac=' + chunk.plac.length + (chunk.seqs ? ' +seqs' : '') + extra
    };
}

/* ============================== 8. Hook ============================== */
let HOOK_INSTALLED = false;
const HOOK_STATS = { hit: 0, seen: 0, forged: 0, skipped: 0 };
let PLAYER_CHUNKS = [];

function fpOf(addr, n) {
    try {
        const b = new Uint8Array(addr.readByteArray(n));
        return Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('');
    } catch (e) { return ''; }
}
function safeReadCString(ptr, n) { try { return ptr.readCString(n) || ''; } catch (e) { return ''; } }

function hookBodyCopy() {
    const S = CFG.sky;
    const m = Process.findModuleByName(S.module);
    if (!m) { warn('找不到模块 ' + S.module); return false; }
    const addr = m.base.add(S.hookBodyCopy);
    const got = fpOf(addr, 8);
    if (got !== S.fpHookBodyCopy && !CFG.forceHook) { warn('指纹不匹配: ' + got); return false; }
    info('hook @ ' + S.module + '+' + S.hookBodyCopy.toString(16) + '  fp=' + got);

    Interceptor.attach(addr, {
        onEnter(args) {
            try {
                const ctx = this.context;
                HOOK_STATS.hit++;
                const req = ctx.x20.sub(S.v20LenOff);
                if (req.isNull()) return;
                const line = safeReadCString(req.add(S.v20HeadOff), S.headRead);
                if (!line) return;
                const pm = /^[A-Z]+ (\S+)/.exec(line);
                const path = pm ? pm[1] : '';
                if (!path || !CFG.endpoints.some(ep => path.indexOf(ep) >= 0)) return;

                const bodyBuf = req.add(S.v20BodyOff);
                const lenPtr = ctx.x20;
                const len = lenPtr.readU32();
                if (!(len > 0 && len < S.maxBody)) return;
                const text = bodyBuf.readUtf8String(len);
                if (!text || text.indexOf('recording_data') === -1) return;

                HOOK_STATS.seen++;
                const out = forgeBody(text);
                if (!out) return;
                if (out.skipped) { HOOK_STATS.skipped++; info(out.note + '  (跳过)'); return; }

                const newLen = utf8Len(out.text);
                if (newLen >= S.maxBody) { warn('改写后过长 ' + newLen); return; }
                if (CFG.dryRun) { info('[dryRun] ' + out.note + '  ' + len + ' -> ' + newLen + 'B'); return; }
                bodyBuf.writeUtf8String(out.text);
                bodyBuf.add(newLen).writeU8(0);
                lenPtr.writeU32(newLen);
                HOOK_STATS.forged++;
                info(out.note + '  ' + len + ' -> ' + newLen + 'B');
            } catch (e) { warn('hookBodyCopy 异常: ' + e); }
        }
    });
    return true;
}
function installHooks() {
    if (HOOK_INSTALLED) return true;
    HOOK_INSTALLED = hookBodyCopy();
    if (HOOK_INSTALLED) info('改写 hook 已挂载 — 生效');
    else warn('★ 改写 hook 未挂载 !! 不会生效 ★');
    return HOOK_INSTALLED;
}

function utf8Len(s) {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 0x80) n += 1;
        else if (c < 0x800) n += 2;
        else if (c >= 0xD800 && c <= 0xDBFF) { n += 4; i++; }
        else n += 3;
    }
    return n;
}
function warn(m) { console.warn('[forge] ' + m); }
function info(m) { if (CFG.verbose) console.log('[forge] ' + m); }
function head(m) { console.log('[forge] ===== ' + m + ' ====='); }

/* ============================== 9. 自测 ============================== */
function selftest() {
    head('selftest v11');
    const WPS = '0,0,0\n10,0,0\n20,0,0\n';
    let bad = 0;
    const fail = (m) => { bad++; console.log('  ✗ ' + m); };
    const pass = (m) => console.log('  ✓ ' + m);

    // 两种 base 形式各跑一遍
    for (const carry of [2, 0]) {
        const cfg = Object.assign({}, CFG, { carryChunks: carry, hopBase: 'auto' });
        const sample = buildPlan(parseWaypoints(WPS), cfg);
        console.log(`  --- carryChunks=${carry} ---`);

        // 1) popcount == 字段数
        let nEntry = 0, badMask = 0;
        for (const c of sample) for (const e of c.plac) {
            nEntry++;
            const pc = [...Array(16).keys()].filter(b => e[0] & (1 << b)).length;
            if (pc !== e.length - 1) { badMask++; console.log(`    mask=${e[0]} popcount=${pc} fields=${e.length - 1}`); }
        }
        badMask ? fail(`popcount 不符 ${badMask}/${nEntry}`) : pass(`popcount==字段数 (${nEntry}/${nEntry})`);

        // 2) 每块 <= 4 条（真机上限）
        const over = sample.filter(c => c.plac.length > 4);
        over.length ? fail(`超过 4 条的块: ${over.map(c => c.index).join(',')}`) : pass('每块 plac <= 4 条');

        // 3) 传送段 cancel 与二次摆件同刻
        let hops = 0, badT = 0;
        for (const c of sample) {
            if (c.type !== 'hop') continue;
            hops++;
            const cancel = c.plac.find(e => e[0] === 191 && e[2] === '');
            const second = c.plac.find(e => e[0] === 255 || (e[0] === 191 && e[2] !== ''));
            if (!cancel || !second || cancel[1] !== second[1]) badT++;
        }
        badT ? fail(`传送同刻 ${badT}/${hops}`) : pass(`传送同刻 (${hops}/${hops})`);

        // 3b) t 的前后关系：1407 打头时 cancel 晚于 place；1505 打头时 cancel 更早
        let badOrder = 0;
        for (const c of sample) {
            if (c.type !== 'hop') continue;
            const head = c.plac[0][0], tHead = c.plac[0][1];
            const cancel = c.plac.find(e => e[0] === 191 && e[2] === '');
            if (head === 1407 && !(cancel[1] > tHead)) badOrder++;
            if (head === 1505 && !(cancel[1] < tHead)) badOrder++;
        }
        badOrder ? fail(`t 前后关系 ${badOrder}/${hops}`) : pass(`t 前后关系正确（1407→cancel 更晚，1505→cancel 更早）`);

        // 4) hop 首条形式符合 baseMode 规则
        const want = (carry > 0) ? 1505 : 1407;
        const wrong = sample.filter(c => c.type === 'hop' && c.plac[0][0] !== want);
        wrong.length
            ? fail(`hop 首条应为 ${want}，实际 ${wrong.map(c => c.plac[0][0]).join(',')}`)
            : pass(`hop 首条 = ${want}（${carry > 0 ? '有 carry → 1505 延续' : '无 carry → 1407 现摆'}）`);

        // 5) 1505.slot == 上一块摆放的 slot
        let prevSlot = null, badSlot = 0, nCont = 0;
        for (const c of sample) {
            if (!c.plac.length) continue;
            if (c.plac[0][0] === 1505) {
                nCont++;
                const s = c.plac[0][3];
                if (s !== prevSlot) badSlot++;
            }
            if (c.plac[0][0] === 1407) prevSlot = c.plac[0][7];
        }
        badSlot ? fail(`1505.slot 不连续 ${badSlot}/${nCont}`) : pass(`1505.slot == 上一块摆放 slot (${nCont}/${nCont})`);

        // 6) carry 块的重复摆放次数在 [min,max]
        const reps = sample.filter(c => c.type === 'carry').map(c => c.plac.length - 1);
        const okReps = reps.every(r => r >= CFG.carryRepeatMin && r <= CFG.carryRepeatMax);
        okReps ? pass(`carry 重复摆放 ${reps.join(',')} 次（限 ${CFG.carryRepeatMin}~${CFG.carryRepeatMax}）`)
               : fail(`carry 重复次数越界: ${reps.join(',')}`);
    }

    // 7) 只出现真机见过的 mask
    const REAL = new Set([1, 190, 191, 254, 255, 1407, 1473, 1505, 1533]);
    const sample = buildPlan(parseWaypoints(WPS), CFG);
    const masks = [...new Set(sample.flatMap(c => c.plac.map(e => e[0])))].sort((a, b) => a - b);
    const fake = masks.filter(m => !REAL.has(m));
    fake.length ? fail(`出现了真机没有的 mask: ${fake.join(',')}`) : pass(`mask 全部来自真机 ${masks.join(',')}`);

    // 8) 点位 hash 稳定性 + Y 转角
    const b1 = basisForPoint([10, 0, 0], CFG), b2 = basisForPoint([10, 0, 0], CFG);
    JSON.stringify(b1) === JSON.stringify(b2) ? pass('同点位两次 hash 一致') : fail('点位 hash 不稳定');

    const yA = yawForPoint([10, 0, 0], CFG), yB = yawForPoint([20, 0, 0], CFG), yC = yawForPoint([10, 0, 0], CFG);
    (yA === yC && yA !== yB && yA >= 0 && yA <= 360 && yB >= 0 && yB <= 360)
        ? pass(`Y hash 转角确定且按点位区分 (${yA.toFixed(1)}° vs ${yB.toFixed(1)}°)`)
        : fail(`Y hash 转角异常: ${yA} / ${yB} / ${yC}`);

    // 8b) 一次摆件的旋转只进 basis，不动位置
    const wpsY = parseWaypoints('0,0,0\n10,0,0\n20,0,0\n');
    const cfgNoY = Object.assign({}, CFG, { baseEuler: [0, 0, 0] });
    const cfgY90 = Object.assign({}, CFG, { baseEuler: [0, 90, 0] });
    const posOf = (cfg) => buildPlan(wpsY, cfg).filter(c => c.type === 'carry').map(c => c.plac[0][3]);
    const pNoY = posOf(cfgNoY), pY90 = posOf(cfgY90);
    JSON.stringify(pNoY) === JSON.stringify(pY90)
        ? pass('一次摆件的位置与旋转无关（baseEuler 改了 pos 不变）')
        : fail('一次摆件位置被旋转影响了');

    // 9) offset2 就是二次摆件抬高
    const cfg9 = Object.assign({}, CFG, { carryChunks: 0, trailingCancel: 0, hopBase: 'place' });
    const hop9 = buildPlan(wpsY, cfg9).find(c => c.type === 'hop');
    const ss9 = hop9.plac.find(e => e[0] === 255);
    const ssPos = ss9[3].split(',').map(Number);
    const p1v9 = [10, 0, 0], p2v9 = [20, 0, 0];
    const expect9 = secondPlacePos(p1v9, p2v9, 'cage', basisForPoint([10, 0, 0], cfg9), cfg9);
    const expectRel = [expect9[0] - (p1v9[0] + CFG.propOffsets.cage.offset1[0]),
                       expect9[1] - (p1v9[1] + CFG.propOffsets.cage.offset1[1]),
                       expect9[2] - (p1v9[2] + CFG.propOffsets.cage.offset1[2])];
    const near = (a, b) => Math.abs(a - b) < 0.011;
    near(ssPos[0], expectRel[0]) && near(ssPos[1], expectRel[1]) && near(ssPos[2], expectRel[2])
        ? pass('二次摆件 = P2 + offset2 + R·(-P1·scale)，抬高取 offset2')
        : fail(`二次摆件位置不符: ${ssPos.join(',')} vs ${expectRel.map(v => v.toFixed(2)).join(',')}`);

    // 10) cagecarry：只摆件、不传送（和 v9 一样）
    const cfgC = Object.assign({}, CFG, { skipChunks: 0 });
    const wpsC = parseWaypoints('0,0,0\n10,0,0,cagecarry\n20,0,0\n30,0,0\n');
    const wpsN = parseWaypoints('0,0,0\n10,0,0\n20,0,0\n30,0,0\n');
    const planC = buildPlan(wpsC, cfgC), planN = buildPlan(wpsN, cfgC);
    const carryC = planC.filter(c => c.type === 'carry').length;
    const hopC = planC.filter(c => c.type === 'hop').length;
    const hopN = planN.filter(c => c.type === 'hop').length;
    // 同一条路径，第 2 个点标成 cagecarry 后：少一次传送，carry 数量不变
    (hopC === hopN - 1 && carryC === planN.filter(c => c.type === 'carry').length)
        ? pass(`cagecarry 只摆件不传送（hop ${hopN} -> ${hopC}，carry 保持 ${carryC}）`)
        : fail(`cagecarry 行为不对（carry=${carryC}, hop=${hopC}，对照 hop=${hopN}）`);

    // 11) chestcarry 用 chest 的类名和 offset1
    const wpsCh = parseWaypoints('0,0,0\n10,0,0,chestcarry\n20,0,0\n');
    const planCh = buildPlan(wpsCh, cfgC);
    const chestCarry = planCh.filter(c => c.type === 'carry').slice(0, 2);
    const chestOk = chestCarry.length === 2 && chestCarry.every(c => c.plac[0][2] === 'PuzzleChest');
    const chestY = chestCarry.length ? parseFloat(chestCarry[0].plac[0][3].split(',')[1]) : NaN;
    (chestOk && Math.abs(chestY - (-0.93)) < 0.011)
        ? pass('chestcarry 摆 PuzzleChest，offset1 = -0.93')
        : fail(`chestcarry 不对（name/y=${chestCarry.length ? chestCarry[0].plac[0][2] : '-'} / ${chestY}）`);

    console.log(bad === 0 ? '  === 全部通过 ===' : `  === ${bad} 项失败 ===`);
}

/* ============================== 10. 主流程 ============================== */
function main() {
    console.log('');
    head('sky_recording_forge v11 — 结构对齐真机');
    const txt = readConfigText();
    if (!txt) { warn('配置为空（hook 照常挂载）'); }
    const wps = parseWaypoints(txt || '');
    info('配置行数: ' + wps.length);
    PLAYER_CHUNKS = [buildPlan(wps, CFG)];
    const chunks = PLAYER_CHUNKS[0];
    info('chunk 数: ' + chunks.length + '  条目总数: ' + chunks.reduce((a, c) => a + c.plac.length, 0));
    for (const c of chunks) {
        info(`  chunk ${c.index} [${c.type}] ${c.plac.length} 条` + (c.seqs ? ' +seqs' : ''));
        for (const e of c.plac) {
            const pc = [...Array(16).keys()].filter(b => e[0] & (1 << b)).length;
            info(`    ${String(e[0]).padEnd(4)} t=${e[1]}  ${pc} 字段` + (e[2] ? ' ' + e[2] : ''));
        }
    }
    if (CFG.selftest) { selftest(); return; }
    installHooks();
    console.log('[forge] 就绪');
}

/* ============================== 11. RPC ============================== */
rpc.exports = {
    plan: () => ({
        chunks: PLAYER_CHUNKS[0] ? PLAYER_CHUNKS[0].map(c => ({ index: c.index, type: c.type, entries: c.plac.length, seqs: !!c.seqs })) : [],
        stats: HOOK_STATS
    }),
    chunk: (k) => PLAYER_CHUNKS[0] ? (PLAYER_CHUNKS[0][k] || null) : null,
    stats: () => HOOK_STATS,
    selftest: () => { selftest(); return true; },
    reload: (text) => { if (text) CFG.inlineConfig = text; HOOK_INSTALLED = false; main(); return { chunks: PLAYER_CHUNKS[0] ? PLAYER_CHUNKS[0].length : 0 }; },
    set: (k1, v1, k2, v2) => {
        if (k1) applyCfg(CFG, k1, String(v1));
        if (k2) applyCfg(CFG, k2, String(v2));
        return { secondScale: CFG.secondScale, carryChunks: CFG.carryChunks };
    }
};

setImmediate(main);
