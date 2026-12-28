/* ============================================================================
 * sky_recording_forge_v5.js — 光遇(Sky) 留影"传送电梯"伪造工具
 *
 * 核心设计（chunk 驱动）：
 *   chunk 0 (create):  [ place(P1) ]                          ← 让玩家站上去
 *   chunk 1:           [ carry(P1), cancel, move(P2), cancel ] ← 从 P1 传送到 P2
 *   chunk 2:           [ place(P2) ]                          ← 让玩家站上去
 *   chunk 3:           [ carry(P2), cancel, move(P3), cancel ]
 *   chunk 4:           [ place(P3) ]
 *   ...
 *   chunk 2n-3 (最后): [ cancel, move(Pn), cancel ]            ← 去掉 carry
 *
 * 每个 chunk 最多 4 个 plac 条目。
 * 流程: 读配置 -> 读点位 -> 构建 chunk 事件流 -> 生成 plac -> 挂 hook。
 * frida -U -F -l sky_recording_forge_old.js
 *
 * 注意 (v0.35.1 build 423272, 2026-10-16 复验: 以下 hook 点/偏移/指纹与 v0.35.0 逐一比对全部一致, 数值未变):
 *   hook 点从旧版 sub_28A6814 内的 0x28A69BC, 换到新 HttpClient sub_2994E18 内
 *   的 0x2994F90 (LDR W3,[X20] 处)。⚠ 此刻 X0(args[0]) 已被 0x2994F8C 的 memset
 *   破坏(= 刚清零的栈 buffer), 请求对象必须取 X20 - 0xC9C4:
 *       req = this.context.x20.sub(v20LenOff)
 *   (X25/X19 也是请求对象, 仅供诊断对照; 用 args[0] 会读到空串且永不命中):
 *       req+0x1C4 = 请求行 + header 区
 *       req+0x9C4 = body 缓冲区 (容量 0xC000)
 *       req+0xC9C4 = body 长度 (u32) = X20
 *   请求对象偏移不变, 只是主 hook 点换了位置。可选 SSL_write 观察点 @ 0x2AE6568。
 *   配合 patch_ssl_frida.js 运行时关证书校验(不改 so)。
 * ============================================================================ */
'use strict';

/* ============================== 1. 配置 ============================== */
const CFG = {
    configPath: '/data/local/tmp/sky_waypoints.txt',
    inlineConfig: '',

    /* —— 放置偏移(按道具类型 cage/chest/box) —— */
    propOffsets: {
        cage: { offset1: [0, -1.83, 0], offset2: [0, 0.8, 0] },  // PuzzleCage
        chest: { offset1: [0, -0.93, 0], offset2: [0, 0.8, 0] },  // PuzzleChest
        box: { offset1: [0, -0.35, 0], offset2: [0, 0.8, 0] },   // PuzzleBox
        tent: { offset1: [0, 0, 0], offset2: [0, 0, 0] }   // AP24Tent
    },

    /* —— 道具名(按类型) —— */
    propNames: {
        cage: 'PuzzleCage',
        chest: 'PuzzleChest',
        box: 'PuzzleBox',
        tent: 'AP24Tent',
    },

    scaleFactors: {
        cage: 1.00,
        chest: 0.09,
        box: 0.09,
        tent: 1.00
    },

    /* —— 随机抖动 —— */
    posJitter: 0.02,             // 坐标抖动(米/轴)
    rotJitterDeg: 0,             // 欧拉角抖动(度)
    carryJitter: 0.01,           // carry 条目位置微抖

    /* —— 基准欧拉角(度) —— */
    baseEuler: [0, 0, 0],

    /* —— plac 条目参数 —— */
    placeId: 1407,
    actId: 191,
    propVar: 78,
    propF8: 4.5,
    propScale: '1,1,1',
    cancelTail: 1,
    moveTail: 0,

    /* —— chunk 内事件步进(秒) —— */
    eventStride: 0.5,
    eventStrideJitter: 0.4,

    skipChunks: 1,

    /* —— 目标端点 —— */
    endpoints: [
        '/service/recording/api/v2/create',
        '/service/recording/api/v2/update'
    ],

    /* —— Sky libBootloader.so 内的 hook 点 (v0.35.1 已复验, 与 0.35.0 一致) —— */
    sky: {
        module: 'libBootloader.so',
        hookBodyCopy: 0x2994F90,   // HttpClient sub_2994E18 内, LDR W3,[X20] 处
        sslWrite: 0x2AE6568,       // OpenSSL SSL_write/SSL_write_ex (可选观察点)

        // 请求对象布局在新版本中保持不变 (X25=req):
        v20HeadOff: 0x1C4,         // +452   请求行 + header 区
        v20BodyOff: 0x9C4,         // +2500  body 缓冲区
        v20LenOff: 0xC9C4,         // +51652 body 长度(u32)
        maxBody: 0xC000,
        headRead: 400,

        // 0x2994F90 处指令 = LDR W3,[X20] (83 02 40 B9)
        fpHookBodyCopy: '830240b9e0833691',
        // 0x2AE6568 (SSL_write) 首 8 字节与旧版相同
        fpSslWrite: 'ff8300d1fd7b01a9'
    },

    forceHook: true,               // so 被 patch 过时跳过指纹校验
    logSsl: false,
    dryRun: false,
    verbose: true
};

/* ============================== 2. 工具函数 ============================== */
const R = {
    uni: (lo, hi) => lo + Math.random() * (hi - lo),
    sign: () => Math.random() * 2 - 1
};

function jitter(v, amp) { return v + R.sign() * amp; }
function jitterVec(v, amp) { return [jitter(v[0], amp), jitter(v[1], amp), jitter(v[2], amp)]; }

function fmt(n) {
    if (!isFinite(n)) n = 0;
    let s = n.toFixed(2).replace(/\.?0+$/, '');
    if (s === '' || s === '-') s = '0';
    return s;
}
function v3(v) { return fmt(v[0]) + ',' + fmt(v[1]) + ',' + fmt(v[2]); }

const V = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    neg: (a) => [-a[0], -a[1], -a[2]],
    scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s]
};
function subBasis(a, b) {
    return [V.sub(a[0], b[0]), V.sub(a[1], b[1]), V.sub(a[2], b[2])];
}

/* 欧拉角(度) -> 3x3 基矩阵(Unity Quaternion.Euler, ZXY 顺序: R = Ry*Rx*Rz) */
function eulerDegToBasis(x, y, z) {
    const d = Math.PI / 180;
    const cx = Math.cos(x * d), sx = Math.sin(x * d);
    const cy = Math.cos(y * d), sy = Math.sin(y * d);
    const cz = Math.cos(z * d), sz = Math.sin(z * d);

    const m00 = cz, m01 = -sz, m02 = 0;
    const m10 = sz, m11 = cz, m12 = 0;
    const m20 = 0, m21 = 0, m22 = 1;

    const a00 = 1, a01 = 0, a02 = 0;
    const a10 = 0, a11 = cx, a12 = -sx;
    const a20 = 0, a21 = sx, a22 = cx;

    const b00 = cy, b01 = 0, b02 = sy;
    const b10 = 0, b11 = 1, b12 = 0;
    const b20 = -sy, b21 = 0, b22 = cy;

    const n00 = a00 * m00 + a01 * m10 + a02 * m20, n01 = a00 * m01 + a01 * m11 + a02 * m21, n02 = a00 * m02 + a01 * m12 + a02 * m22;
    const n10 = a10 * m00 + a11 * m10 + a12 * m20, n11 = a10 * m01 + a11 * m11 + a12 * m21, n12 = a10 * m02 + a11 * m12 + a12 * m22;
    const n20 = a20 * m00 + a21 * m10 + a22 * m20, n21 = a20 * m01 + a21 * m11 + a22 * m21, n22 = a20 * m02 + a21 * m12 + a22 * m22;

    return [
        [b00 * n00 + b01 * n10 + b02 * n20, b00 * n01 + b01 * n11 + b02 * n21, b00 * n02 + b01 * n12 + b02 * n22],
        [b10 * n00 + b11 * n10 + b12 * n20, b10 * n01 + b11 * n11 + b12 * n21, b10 * n02 + b11 * n12 + b12 * n22],
        [b20 * n00 + b21 * n10 + b22 * n20, b20 * n01 + b21 * n11 + b22 * n21, b20 * n02 + b21 * n12 + b22 * n22]
    ];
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

function warn(msg) { console.warn('[forge] ' + msg); }
function info(msg) { if (CFG.verbose) console.log('[forge] ' + msg); }
function head(msg) { console.log('[forge] ===== ' + msg + ' ====='); }

/* ============================== 3. 配置解析 ============================== */
function parseConfig(text, cfg) {
    const waypoints = [];
    const lines = String(text).replace(/\r/g, '').split('\n');

    const META = ['cage', 'chest', 'box', 'noplace', 'tent'];

    for (let raw of lines) {
        const line = raw.split('//')[0].trim();
        if (!line) continue;

        const eq = line.indexOf('=');
        if (eq > 0 && !/^-?\d/.test(line)) {
            try { applyCfg(cfg, line.slice(0, eq).trim(), line.slice(eq + 1).trim()); }
            catch (e) { warn('配置项忽略: ' + line + ' (' + e + ')'); }
            continue;
        }

        const parts = line.split(',').map(s => s.trim());
        const x = parseFloat(parts[0]);
        const y = parseFloat(parts[1]);
        const z = parseFloat(parts[2]);
        if (!isFinite(x) || !isFinite(y) || !isFinite(z)) {
            warn('无法解析的点位: ' + line);
            continue;
        }

        // 收集第 4 位及之后的元数据(cage / chest / box / noplace)
        const metas = [];
        for (let i = 3; i < parts.length; i++) {
            const t = String(parts[i] || '').toLowerCase();
            if (t === '') continue;
            if (META.indexOf(t) >= 0) metas.push(t);
            else warn('未知元数据已忽略: "' + parts[i] + '" (行: ' + line + ')');
        }
        if (metas.length > 1) {
            warn('同一行存在多个 propname 元数据, 跳过该点位: ' + line);
            continue;
        }
        const meta = metas.length ? metas[0] : 'cage';

        waypoints.push([x, y, z, meta]);
    }
    return waypoints;
}

function numVec(v) { return v.replace(/[()\s]/g, '').split(',').map(s => parseFloat(s)); }

function applyCfg(cfg, k, v) {
    switch (k) {
        case 'posJitter': cfg.posJitter = parseFloat(v); break;
        case 'rotJitterDeg': cfg.rotJitterDeg = parseFloat(v); break;
        case 'carryJitter': cfg.carryJitter = parseFloat(v); break;

        // 兼容原键: offset1 / offset2 映射到 cage
        case 'offset1': cfg.propOffsets.cage.offset1 = numVec(v); break;
        case 'offset2': cfg.propOffsets.cage.offset2 = numVec(v); break;
        case 'offset1Cage': cfg.propOffsets.cage.offset1 = numVec(v); break;
        case 'offset2Cage': cfg.propOffsets.cage.offset2 = numVec(v); break;
        case 'offset1Chest': cfg.propOffsets.chest.offset1 = numVec(v); break;
        case 'offset2Chest': cfg.propOffsets.chest.offset2 = numVec(v); break;
        case 'offset1Box': cfg.propOffsets.box.offset1 = numVec(v); break;
        case 'offset2Box': cfg.propOffsets.box.offset2 = numVec(v); break;

        // propName 家族
        case 'propName': cfg.propNames.cage = v; break;
        case 'propNameCage': cfg.propNames.cage = v; break;
        case 'propNameChest': cfg.propNames.chest = v; break;
        case 'propNameBox': cfg.propNames.box = v; break;

        case 'baseEuler': cfg.baseEuler = numVec(v); break;
        case 'placeId': cfg.placeId = parseInt(v, 10); break;
        case 'actId': cfg.actId = parseInt(v, 10); break;
        case 'propVar': cfg.propVar = parseFloat(v); break;
        case 'propF8': cfg.propF8 = parseFloat(v); break;
        case 'propScale': cfg.propScale = v; break;
        case 'cancelTail': cfg.cancelTail = parseFloat(v); break;
        case 'moveTail': cfg.moveTail = parseFloat(v); break;
        case 'eventStride': cfg.eventStride = parseFloat(v); break;
        case 'logSsl': cfg.logSsl = /^(1|true|yes)$/i.test(v); break;
        case 'dryRun': cfg.dryRun = /^(1|true|yes)$/i.test(v); break;
        case 'verbose': cfg.verbose = /^(1|true|yes)$/i.test(v); break;
        case 'skipChunks': cfg.skipChunks = parseInt(v, 10); break;
        default: break;
    }
}

function readConfigText() {
    if (CFG.inlineConfig) return CFG.inlineConfig;
    try {
        const f = new File(CFG.configPath, 'r');
        const t = f.readText();
        f.close();
        return t;
    } catch (e) {
        warn('读取配置失败 ' + CFG.configPath + ' : ' + e);
        return '';
    }
}

/* ============================== 4. 构建 Chunk 事件流 ==============================
 * 输入: 点位 [P1, P2, ..., Pn]  (每个 P = [x, y, z, propKey])
 * 输出: chunks = [
 *   { index:0, events: [{kind:'place', pos, basis, propName}] },
 *   { index:1, events: [{kind:'carry'}, {kind:'cancel'},
 *                       {kind:'move', pos, basis, propName}, {kind:'cancel'}] },
 *   { index:2, events: [{kind:'place', pos, basis, propName}] },
 *   ...
 *   { index:2n-3, events: [{kind:'cancel'},
 *                          {kind:'move', pos, basis, propName}, {kind:'cancel'}] }  ← 最后一个无 carry
 * ]
 * ========================================================================== */
function buildChunks(wps, cfg) {
    const chunks = [];
    const n = wps.length;
    if (n < 2) return chunks;


    // 预计算每个点位的绝对位置和朝向
    const positions = [];
    const bases = [];
    for (let i = 0; i < n; i++) {
        positions.push(jitterVec(wps[i], cfg.posJitter));
        bases.push(eulerDegToBasis(
            cfg.baseEuler[0] + R.uni(-cfg.rotJitterDeg, cfg.rotJitterDeg),
            cfg.baseEuler[1] + R.uni(0, 360),
            cfg.baseEuler[2] + R.uni(-cfg.rotJitterDeg, cfg.rotJitterDeg),
        ));
    }

    // chunks < skipChunks: nothing
    for (let i = 0; i < cfg.skipChunks; i++) {
        chunks.push({
            events: []
        });
    }

    // chunks later: 交替传送/放置
    for (let k = 0; k < n - 1; k++) {
        info(wps[k][0] + ',' + wps[k][1] + ',' + wps[k][2] + ', ' + wps[k][3]);
        if (wps[k][3] === 'noplace') continue;

        // 该点位使用的道具类型与偏移
        const propKey = wps[k][3] || 'cage';
        const propName = cfg.propNames[propKey] || cfg.propNames.cage;
        const offs = cfg.propOffsets[propKey] || cfg.propOffsets.cage;
        const scaleFactor = cfg.scaleFactors[propKey] || 1.0;

        const curtPos = positions[k];
        let nextPos = positions[k + 1];
        let curBasis = bases[k];

        // 放置 chunk
        chunks.push({
            events: [{ kind: 'place', pos: V.add(curtPos, offs.offset1), basis: curBasis, propName }]
        });
        // 放置 chunk 2
        chunks.push({
            events: [{ kind: 'carry'}]
        });

        // 传送 chunk
        const tpEvents = [];
        tpEvents.push({ kind: 'place', pos: V.add(curtPos, offs.offset1), basis: curBasis, propName });
        tpEvents.push({ kind: 'cancel' });
        // if (propKey !== 'cage') tpEvents.push({ kind: 'moveEmpty' });

        nextPos = V.add(nextPos, offs.offset2)
        if (propKey === 'cage' || propKey === 'tent') {
            tpEvents.push({
                kind: 'move', pos: V.sub(nextPos, curtPos),
                basis: eulerDegToBasis(0, 0, 0), propName
            });

        } else {
            info('curtpPos=' + v3(curtPos));
            info('nextPos=' + v3(nextPos));
            info('calc=' + v3(V.add(nextPos, V.scale(curtPos, scaleFactor))));
            tpEvents.push({
                kind: 'move', pos: V.sub(nextPos, V.scale(curtPos, scaleFactor)),
                basis: eulerDegToBasis(0, 0, 0), propName: "SequencerStation"
            });
        }
        tpEvents.push({ kind: 'cancel' });
        chunks.push({ events: tpEvents });

    }

    chunks.forEach((c, i) => c.index = i);
    return chunks;
}

/* ============================== 5. plac 条目构造 ============================== */
function placeEntry(t, pos, basis, propName) {
    return [
        CFG.placeId, Number(fmt(t)), propName, v3(pos),
        v3(basis[0]), v3(basis[1]), v3(basis[2]),
        CFG.propVar, CFG.propF8, CFG.propScale
    ];
}
function cancelEntry(t, pos, basis) {
    return [
        CFG.actId, Number(fmt(t)), '', v3(V.neg(pos)),
        v3(V.neg(basis[0])), v3(V.neg(basis[1])), v3(V.neg(basis[2])),
        CFG.cancelTail
    ];
}
function moveEntry(t, dpos, dbasis, propName) {
    return [
        CFG.actId, Number(fmt(t)), propName, v3(dpos),
        v3(dbasis[0]), v3(dbasis[1]), v3(dbasis[2]),
        CFG.moveTail
    ];
}

function moveEmptyEntry(t) {
    return [
        1, Number(fmt(t))
    ];
}

/* ============================== 6. 单 chunk 状态机 -> plac ==============================
 * 状态: { cur, base }
 *   cur  = 当前在场道具的变换 (null 表示不在场)  { pos, basis, propName }
 *   base = 上一个绝对变换基准 (用于 move 增量计算)
 *
 * 事件语义:
 *   place(P): 设置 cur=P, base=P, 输出 1407 放置条目
 *   carry:    若有 cur, 在 t=0 输出 1407 延续条目(位置微抖), 更新 cur/base
 *   cancel:   若有 cur, 输出 191 取反条目; cur=null, base 保留
 *   move(P):  从 base 计算增量, 输出 191 增量条目; 更新 cur=P, base=P
 * ========================================================================== */
function generatePlacForChunk(chunk, initialState, cfg) {
    const plac = [];
    let cur = initialState.cur
        ? { pos: initialState.cur.pos.slice(), basis: initialState.cur.basis, propName: initialState.cur.propName }
        : null;
    let base = initialState.base
        ? { pos: initialState.base.pos.slice(), basis: initialState.base.basis, propName: initialState.base.propName }
        : null;

    let t = 0;

    for (const e of chunk.events) {
        if (e.kind === 'place') {
            t += R.uni(0, 0.2);
            cur = { pos: e.pos.slice(), basis: e.basis, propName: e.propName };
            base = { pos: e.pos.slice(), basis: e.basis, propName: e.propName };
            plac.push(placeEntry(t, e.pos, e.basis, e.propName));
             t += R.uni(2.6, 3.0);
        } else if (e.kind === 'carry') {
            if (!cur) continue;
            const curPropName = cur.propName;
            const cpos = jitterVec(cur.pos, cfg.carryJitter);
            plac.push(placeEntry(0, cpos, cur.basis, curPropName));
            cur = { pos: cpos, basis: cur.basis, propName: curPropName };
            base = { pos: cpos, basis: cur.basis, propName: curPropName };
            t += R.uni(2.6, 3.2);
        } else if (e.kind === 'cancel') {
            if (cur) plac.push(cancelEntry(t, base.pos, base.basis));
            cur = null;
            t += 0;
        } else if (e.kind === 'move') {
            if (!base) { warn('chunk ' + chunk.index + ': move 无 base, 跳过'); continue; }
            const dp = V.sub(e.pos, base.pos);
            const db = subBasis(e.basis, base.basis);
            plac.push(moveEntry(t, dp, db, e.propName));
            cur = { pos: e.pos.slice(), basis: e.basis, propName: e.propName };
            t += R.uni(0.3, 0.5);
        } else if (e.kind === 'moveEmpty') {
            plac.push(moveEmptyEntry(t));
        }
    }

    return { plac, state: { cur, base } };
}

/* 顺序遍历所有 chunk, 把状态沿 chunk 链传递 */
function buildAllPlac(chunks, cfg) {
    const result = [];
    let state = { cur: null, base: null };

    for (const chunk of chunks) {
        const { plac, state: newState } = generatePlacForChunk(chunk, state, cfg);
        result.push({ index: chunk.index, events: chunk.events, plac });
        state = newState;
    }

    if (cfg.skipChunks < 0) {
        result.splice(0, -cfg.skipChunks);
    }

    return result;
}

/* ============================== 7. 打印工具 ============================== */
function formatPlac(plac) {
    const f = (n, d = 3) => Number(n).toFixed(d);
    const fv = (s) => {
        const [x, y, z] = String(s).split(',').map(n => f(n));
        return `[${x}, ${y}, ${z}]`;
    };
    const fb = (r0, r1, r2) => `${fv(r0)} ${fv(r1)} ${fv(r2)}`;

    return plac.map((e, i) => {
        const head = `#${String(i).padStart(2, '0')} t=${f(e[1]).padStart(5)}`;
        let body;
        if (e.length === 10) {
            body = `place  pos=${fv(e[3])}  basis=${fb(e[4], e[5], e[6])}  prop=${e[2]}`;
        } else if (e.length === 8 && e[2] === '') {
            body = `cancel pos=${fv(e[3])}  basis=${fb(e[4], e[5], e[6])}`;
        } else if (e.length === 8) {
            body = `move   dp=${fv(e[3])}  db=${fb(e[4], e[5], e[6])}  prop=${e[2]}`;
        } else {
            body = `??? ${JSON.stringify(e)}`;
        }
        return `      ${head}  ${body}`;
    }).join('\n');
}

function formatChunkLine(c) {
    const evNames = c.events.map(e => e.kind).join(' -> ');
    return `  chunk ${String(c.index).padStart(2)}: [ ${evNames} ]   plac=${c.plac.length}`;
}

/* ============================== 8. Hook ============================== */
let CHUNK_PLAC = [];               // 预计算的 plac, 按 chunk 索引
const HOOK_STATS = { hit: 0, seen: 0, forged: 0, skipped: 0 };
let HOOK_INSTALLED = false;

function fpOf(addr, n) {
    try {
        const b = new Uint8Array(addr.readByteArray(n));
        return Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('');
    } catch (e) { return ''; }
}

function safeReadCString(ptr, n) {
    try { return ptr.readCString(n) || ''; } catch (e) { return ''; }
}

function hookBodyCopy() {
    const S = CFG.sky;
    const m = Process.findModuleByName(S.module);
    if (!m) { warn('找不到模块 ' + S.module); return false; }

    const addr = m.base.add(S.hookBodyCopy);
    const got = fpOf(addr, 8);
    if (got !== S.fpHookBodyCopy && !CFG.forceHook) {
        warn('hook 指纹不匹配: 期望 ' + S.fpHookBodyCopy + ' 实际 ' + got);
        return false;
    }
    info('hook @ ' + S.module + '+' + S.hookBodyCopy.toString(16) + '  fp=' + got);

    Interceptor.attach(addr, {
        onEnter(args) {
            try {
                /* v0.35.0 修复 (0.35.1 复验仍有效): 0x2994F90 处 X0(args[0]) 已被 memset 破坏!
                 *   0x2994F6C ADD X20, X0, X8   (X8=0xC9C4, 此时 X0 还是请求对象)
                 *   0x2994F8C BL  .memset       (X0 <- 返回值 = 刚清零的栈 buffer)
                 *   0x2994F90 LDR W3, [X20]     <- hook 点, 读 body 长度做 Content-Length
                 *   0x2994FA8 ADD X0, X25, #0x1C4 (X25 也是请求对象)
                 * 所以请求对象 = X20 - 0xC9C4, 绝不能用 args[0]。 */
                const ctx = this.context;
                HOOK_STATS.hit++;
                const req = ctx.x20.sub(S.v20LenOff);
                if (req.isNull()) return;

                const line = safeReadCString(req.add(S.v20HeadOff), S.headRead);

                // 诊断: 前 10 次命中无条件打印(无论 verbose), 之后 verbose 才打印
                // if (HOOK_STATS.hit <= 10 || CFG.verbose) {
                //     const dm = /^([A-Z]+) (\S+)/.exec(line || '');
                //     console.log('[dbg#' + HOOK_STATS.hit + '] req=' + req +
                //         '  x0=' + args[0] + '  x19=' + ctx.x19 + '  x25=' + ctx.x25 +
                //         '  ' + (dm ? dm[1] + ' ' + dm[2]
                //                    : JSON.stringify((line || '').slice(0, 60))));
                // }

                if (!line) return;

                const pm = /^[A-Z]+ (\S+)/.exec(line);
                const path = pm ? pm[1] : '';
                if (!path || !CFG.endpoints.some(ep => path.indexOf(ep) >= 0)) return;

                const bodyBuf = req.add(S.v20BodyOff);
                const lenPtr = ctx.x20;   // == req + 0xC9C4; onEnter 返回后 LDR W3,[X20]
                                          // 读到的就是这里写入的新长度 -> Content-Length 自动正确
                const len = lenPtr.readU32();
                if (!(len > 0 && len < S.maxBody)) { warn('body 长度异常 ' + len); return; }

                const text = bodyBuf.readUtf8String(len);
                if (!text || text.indexOf('recording_data') === -1) return;

                HOOK_STATS.seen++;

                const out = forgeBody(text);
                if (!out) return;
                if (out.skipped) { HOOK_STATS.skipped++; return; }

                const newLen = utf8Len(out.text);
                if (newLen >= S.maxBody) { warn('改写后过长 ' + newLen + ', 放弃'); return; }
                if (CFG.dryRun) {
                    info('[dryRun] ' + path.replace('/service/', '') + '  ' + out.note +
                        '  ' + len + ' -> ' + newLen + 'B');
                    return;
                }

                bodyBuf.writeUtf8String(out.text);
                bodyBuf.add(newLen).writeU8(0);
                lenPtr.writeU32(newLen);

                HOOK_STATS.forged++;
                info(path.replace('/service/', '') + '  ' + out.note +
                    '  ' + len + ' -> ' + newLen + 'B');
            } catch (e) {
                warn('hookBodyCopy 异常: ' + e);
            }
        }
    });
    return true;
}

function hookSslWriteLog() {
    if (!CFG.logSsl) return false;
    const S = CFG.sky;
    const m = Process.findModuleByName(S.module);
    if (!m) return false;
    const addr = m.base.add(S.sslWrite);
    const got = fpOf(addr, 8);
    if (got !== S.fpSslWrite && !CFG.forceHook) { warn('SSL_write 指纹不符: ' + got); return false; }

    Interceptor.attach(addr, {
        onEnter(args) {
            let n; try { n = args[2].toInt32(); } catch (e) { return; }
            if (!(n > 0 && n <= 0x100000)) return;
            let t; try { t = args[1].readUtf8String(n); } catch (e) { return; }
            if (!t) return;
            if (t.indexOf('recording_data') >= 0) {
                const clm = /Content-Length:\s*(\d+)/i.exec(t);
                console.log('[SSL_write] ' + n + 'B' + (clm ? '  Content-Length=' + clm[1] : ''));
            }
        }
    });
    return true;
}

/* ============================== 9. body 替换 ============================== */
function forgeBody(bodyText) {
    let body;
    try { body = JSON.parse(bodyText); } catch (e) { warn('body 不是 JSON: ' + e); return null; }
    if (!body || !body.recording_data) return null;

    const k = (typeof body.chunk === 'number') ? body.chunk : 0;
    const entry = CHUNK_PLAC[k];
    if (!entry) {
        return { text: bodyText, note: 'chunk ' + k + ' 未定义', skipped: true };
    }

    const d = JSON.parse(JSON.stringify(body));
    const rd = d.recording_data;

    if (!rd.plyr) rd.plyr = [{}];
    if (!rd.plyr[0]) rd.plyr[0] = {};

    if (entry.plac.length) rd.plyr[0].plac = entry.plac;
    else delete rd.plyr[0].plac;

    return {
        text: JSON.stringify(d),
        note: 'chunk ' + k + ' plac=' + entry.plac.length
    };
}

/* ============================== 10. 主流程 ============================== */
function installHooks() {
    if (HOOK_INSTALLED) { info('hook 已挂载过, 跳过'); return true; }
    const ok = hookBodyCopy();
    const b = hookSslWriteLog();
    HOOK_INSTALLED = ok;
    if (ok) info('改写 hook 已挂载 — 生效');
    else warn('★ 改写 hook 未挂载 !! 不会生效 ★');
    if (CFG.logSsl) info('SSL_write 观察点 ' + (b ? '已挂' : '未挂'));
    return ok;
}

function main() {
    console.log('');
    console.log('[forge] ============================================================');
    console.log('[forge]  sky_recording_forge_v6 — chunk 驱动重构版');
    console.log('[forge] ============================================================');
    console.log('');

    /* ---- Step 1: 读取配置 ---- */
    head('Step 1/5  读取配置');
    info('配置文件: ' + CFG.configPath);
    const cfgText = readConfigText();
    if (!cfgText) { warn('配置为空, 中止'); return; }
    info('配置读取成功, ' + cfgText.length + ' 字节');

    /* ---- Step 2: 解析点位 ---- */
    head('Step 2/5  解析点位');
    const wps = parseConfig(cfgText, CFG);
    info('点位数量: ' + wps.length);
    if (wps.length < 2) { warn('点位不足 2 个, 中止'); CHUNK_PLAC = []; return; }
    for (let i = 0; i < wps.length; i++) {
        info('  P' + (i + 1) + ' = (' + v3(wps[i]) + ')  prop=' + wps[i][3]);
    }

    /* ---- Step 3: 构建 chunk 事件流 ---- */
    head('Step 3/5  构建 chunk 事件流');
    const chunks = buildChunks(wps, CFG);
    info('chunk 总数: ' + chunks.length);
    for (const c of chunks) {
        const evNames = c.events.map(e => e.kind).join(' -> ');
        info('  chunk ' + String(c.index).padStart(2) + ': [ ' + evNames + ' ]');
    }

    /* ---- Step 4: 生成每个 chunk 的 plac ---- */
    head('Step 4/5  生成 plac');
    CHUNK_PLAC = buildAllPlac(chunks, CFG);
    for (const c of CHUNK_PLAC) {
        info('chunk ' + c.index + '  (' + c.plac.length + ' 条)');
        if (c.plac.length) {
            console.log(formatPlac(c.plac));
        } else {
            info('      (空)');
        }
    }

    const needSecs = CHUNK_PLAC.length * 4 + 2;
    info('');
    info('建议录制时长: 至少 ' + needSecs + ' 秒 (' + CHUNK_PLAC.length + ' 个 chunk)');
    for (const key of ['cage', 'chest', 'box']) {
        const o = CFG.propOffsets[key] || CFG.propOffsets.cage;
        info(key.padEnd(5) + '  offset1=' + v3(o.offset1) + '  offset2=' + v3(o.offset2) +
            '  prop=' + (CFG.propNames[key] || CFG.propNames.cage));
    }
    info('placeId=' + CFG.placeId + '  actId=' + CFG.actId);

    /* ---- Step 5: 挂载 hook ---- */
    head('Step 5/5  挂载 hook');
    if (CFG.dryRun) info('dryRun 模式: 只打印不改写');
    installHooks();

    console.log('');
    console.log('[forge] ============================================================');
    console.log('[forge]  就绪 — 现在进游戏开始录制留影');
    console.log('[forge]  chunk 0 会放置第一个笼子, 请跳上去');
    console.log('[forge] ============================================================');
    console.log('');
}

/* ============================== 11. RPC 导出 ============================== */
rpc.exports = {
    plan: function () {
        return {
            chunks: CHUNK_PLAC.map(c => ({
                index: c.index,
                events: c.events.map(e => e.kind),
                plac: c.plac.length
            })),
            stats: HOOK_STATS
        };
    },
    chunk: function (k) { return CHUNK_PLAC[k] || null; },
    stats: function () { return HOOK_STATS; },
    reload: function (text) {
        if (text) CFG.inlineConfig = text;
        HOOK_INSTALLED = false;
        main();
        return { chunks: CHUNK_PLAC.length };
    },
    set: function (k1, v1, k2, v2) {
        if (k1) applyCfg(CFG, k1, String(v1));
        if (k2) applyCfg(CFG, k2, String(v2));
        return { offset1: CFG.propOffsets.cage.offset1, offset2: CFG.propOffsets.cage.offset2 };
    }
};

setImmediate(main);