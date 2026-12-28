/* ============================================================================
 * sky_recording_forge_v9_cn.js — 光遇·国服(网易) 留影"传送电梯"伪造工具
 *
 * v9_cn（适配国服 0.16.9 / build 431979-obt_77172_netease_CN）：
 *   0.【hook 点迁移】旧版加密回调 sub_11EAA4C 的指纹在新版 0 命中（函数已变）。
 *     改用同链路上的等价站点 —— 请求入队函数 sub_33ACF60：
 *       HttpClient 状态机(sub_33AB280) 取请求 -> 入队函数(sub_33ACF60)：
 *         args[0] = HttpClient*
 *         args[1] = URL 字符串对象，+0x90 处是 url path（C 字符串，以 '/' 开头）
 *         args[2] = 请求项：+0x610 = 明文 body 指针，+0x618 = 明文 body 长度
 *       随后 BLR X27 调用加密回调（RC4+base64，客户端自己做）。
 *     ★ 在入队函数入口就地改写 [args[2]+0x610] 的明文 recording_data，
 *       加密由客户端完成 —— 与 v8_cn 方案完全等价，只是站点前移。
 *     指纹：sub_33ACF60 前 8 字节 = fd7bbaa9fc6f01a9（STP X29,X30,[SP,#-0x60]!）
 *   1.【结构偏移确认】与 v8_cn 时代一致，全部未变：
 *       hookBodyCopy 指纹 c36a68b800402491 唯一命中 0x33AB43C（状态机内）
 *       请求项步长 0x8A568、entry+0x230、header entry+0x494、body entry+0xCC4、
 *       body 长度 entry+0xFC94、body 容量 0xF000 —— 状态机逐条核对通过
 *   2.【SSL_write 观察点】新版 OpenSSL 错误表运行时填充，func 码静态不可得，
 *      暂置 0（logSsl 默认关闭，不影响改写）。待动态 hook BLR X27 拿回调
 *      地址后可补。
 *   3.【分玩家配置 / 分玩家条目构造 / 冗余整理】均与 v8_cn 一致，不改
 *
 * 核心原则（与 v7.1 一致，不改）：
 *   - 报文里有多少 plyr 就保持多少，phdr / ofts / id 一律不碰
 *   - plyr[0]   : 只改 plac（有配置且该 chunk 有数据才写，否则保留原样）；sts 不动
 *   - plyr[1..] : sts 无条件替换（按报文原始 plyr0.sts 长度）；plac 有数据才写
 *   - 配置玩家数 > 报文玩家数：不新增，日志提示
 *   - 报文玩家数 > 配置玩家数：多余 plyr 照改 sts，plac 保留原样
 *
 * 配置文件示例：
 *   posJitter = 0.02            ← 全局（plyrN 之前）
 *   skipChunks = 1
 *   plyr0 / plyr0:              ← 冒号可选
 *   carryChunks = 2             ← 只对 plyr0
 *   1,1,1,chest                 ← 坐标逗号或空格均可
 *   2 2 2
 *   plyr1:
 *   skipChunks = 0              ← 只对 plyr1
 *   4,4,4,cage
 *   5   5   5
 * ============================================================================ */
'use strict';

/* ============================== 1. 配置 ============================== */
const CFG = {
    configPath: '/data/local/tmp/sky_waypoints.txt',
    inlineConfig: '',

    propOffsets: {
        cage: { offset1: [0, -1.83, 0], offset2: [0, 0.8, 0] },
        chest: { offset1: [0, -0.93, 0], offset2: [0, 0.8, 0] },
        box: { offset1: [0, -0.35, 0], offset2: [0, 0.8, 0] },
        tent: { offset1: [0, 0, 0], offset2: [0, 0, 0] }
    },

    propNames: {
        cage: 'PuzzleCage',
        chest: 'PuzzleChest',
        box: 'PuzzleBox',
        tent: 'AP24Tent',
    },

    scaleFactors: { cage: 1.00, chest: 0.09, box: 0.09, tent: 1.00 },

    posJitter: 0.02,
    rotJitterDeg: 0,
    carryJitter: 0.01,
    baseEuler: [0, 0, 0],

    placeId: 1407,
    actId: 191,
    propVar: 78,          // v7 弃用，见 playerBaseId（保留字段避免旧配置报警）
    playerBaseId: 78,     // 玩家0=78(v6同值)，buildAllPlayers 里 = 78+玩家序号
    propF8: 4.5,
    propScale: '1,1,1',
    cancelTail: 1,
    moveTail: 0,

    eventStride: 0.5,
    eventStrideJitter: 0.4,
    skipChunks: 1,
    carryChunks: 2,       // 每个点位额外多塞几个 place chunk（控制该点位停留时间）

    endpoints: [
        '/service/recording/api/v2/create',
        '/service/recording/api/v2/update'
    ],

    sky: {
        module: 'libBootloader.so',
        // 国服 0.16.9 (431979-obt_77172_netease_CN)【加密前 hook】：
        //   sub_33ACF60 = 请求入队函数（状态机 sub_33AB280 的调用方）：
        //     args[0] = HttpClient 上下文
        //     args[1] = URL 字符串对象（+0x90 = url path，C 字符串）
        //     args[2] = 请求项（+0x610 = 明文 body 指针，+0x618 = 明文 body 长度）
        //   ★ 在此函数入口改写明文 recording_data；
        //     之后 BLR X27 调加密回调（RC4 + base64），客户端自己完成。
        hookEnqueue: 0x33ACF60,
        sslWrite: 0,                    // 新版未静态定位（错误表运行时填充），观察点暂关
        maxBody: 0x200000,              // 明文 body 长度上限（保守）

        fpHookEnqueue: 'fd7bbaa9fc6f01a9',   // sub_33ACF60 前 8 字节
        fpSslWrite: 'ff8300d1fd7b01a9'       // 旧版 SSL_write 序言（保留备用）
    },

    forceHook: true,
    logSsl: false,
    dryRun: false,
    debugBody: true,    // 打印加密前明文（前 500 字符），便于核对
    verbose: true
};

/* 只用于生成 plyr1+ 的 sts 首项，其他项 [0] */
const PLYR_TEMPLATE = {
    sts0: [7, "0.02,-143.3,0.12", "0.54,0,-0", "0.54,0,0"]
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

/* 多玩家解析：
 *   - plyrN 之前的 key=value  → 全局基线 baseCfg
 *   - plyrN 之后的 key=value  → 只写该玩家的 cfg 副本
 *   - 冒号可选；坐标逗号或空格均可
 */
function parseMultiPlayerConfig(text, baseCfg) {
    const players = [[]];
    const cfgs = [null];
    let cur = 0;
    let seenPlayer = false;
    const lines = String(text).replace(/\r/g, '').split('\n');
    const META = ['cage', 'chest', 'box', 'noplace', 'tent'];

    function ensureCfg(i) {
        while (cfgs.length <= i) cfgs.push(null);
        if (!cfgs[i]) cfgs[i] = JSON.parse(JSON.stringify(baseCfg));
        return cfgs[i];
    }

    for (let raw of lines) {
        const line = raw.split('//')[0].trim();
        if (!line) continue;

        const pm = /^plyr(\d+)\s*:?\s*$/i.exec(line);
        if (pm) {
            cur = parseInt(pm[1], 10);
            while (players.length <= cur) players.push([]);
            seenPlayer = true;
            ensureCfg(cur);
            continue;
        }

        const eq = line.indexOf('=');
        if (eq > 0 && !/^-?\d/.test(line)) {
            const k = line.slice(0, eq).trim();
            const v = line.slice(eq + 1).trim();
            try {
                if (seenPlayer) applyCfg(ensureCfg(cur), k, v);
                else applyCfg(baseCfg, k, v);
            } catch (e) { warn('配置项忽略: ' + line + ' (' + e + ')'); }
            continue;
        }

        const parts = line.split(/[,\s]+/).filter(s => s.length > 0);
        const x = parseFloat(parts[0]);
        const y = parseFloat(parts[1]);
        const z = parseFloat(parts[2]);
        if (!isFinite(x) || !isFinite(y) || !isFinite(z)) {
            warn('无法解析的点位: ' + line);
            continue;
        }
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
        players[cur].push([x, y, z, meta]);
    }

    for (let i = 0; i < players.length; i++) ensureCfg(i);
    return { players, cfgs };
}

function numVec(v) { return v.replace(/[()\s]/g, '').split(',').map(s => parseFloat(s)); }

function applyCfg(cfg, k, v) {
    switch (k) {
        case 'posJitter': cfg.posJitter = parseFloat(v); break;
        case 'rotJitterDeg': cfg.rotJitterDeg = parseFloat(v); break;
        case 'carryJitter': cfg.carryJitter = parseFloat(v); break;
        case 'offset1': cfg.propOffsets.cage.offset1 = numVec(v); break;
        case 'offset2': cfg.propOffsets.cage.offset2 = numVec(v); break;
        case 'offset1Cage': cfg.propOffsets.cage.offset1 = numVec(v); break;
        case 'offset2Cage': cfg.propOffsets.cage.offset2 = numVec(v); break;
        case 'offset1Chest': cfg.propOffsets.chest.offset1 = numVec(v); break;
        case 'offset2Chest': cfg.propOffsets.chest.offset2 = numVec(v); break;
        case 'offset1Box': cfg.propOffsets.box.offset1 = numVec(v); break;
        case 'offset2Box': cfg.propOffsets.box.offset2 = numVec(v); break;
        case 'propName': cfg.propNames.cage = v; break;
        case 'propNameCage': cfg.propNames.cage = v; break;
        case 'propNameChest': cfg.propNames.chest = v; break;
        case 'propNameBox': cfg.propNames.box = v; break;
        case 'baseEuler': cfg.baseEuler = numVec(v); break;
        case 'placeId': cfg.placeId = parseInt(v, 10); break;
        case 'actId': cfg.actId = parseInt(v, 10); break;
        case 'propVar': cfg.propVar = parseFloat(v); break;
        case 'playerBaseId': cfg.playerBaseId = parseInt(v, 10); break;
        case 'propF8': cfg.propF8 = parseFloat(v); break;
        case 'propScale': cfg.propScale = v; break;
        case 'cancelTail': cfg.cancelTail = parseFloat(v); break;
        case 'moveTail': cfg.moveTail = parseFloat(v); break;
        case 'eventStride': cfg.eventStride = parseFloat(v); break;
        case 'logSsl': cfg.logSsl = /^(1|true|yes)$/i.test(v); break;
        case 'dryRun': cfg.dryRun = /^(1|true|yes)$/i.test(v); break;
        case 'verbose': cfg.verbose = /^(1|true|yes)$/i.test(v); break;
        case 'skipChunks': cfg.skipChunks = parseInt(v, 10); break;
        case 'carryChunks': cfg.carryChunks = parseInt(v, 10); break;
        default: break;
    }
}

const CFG_DEFAULT = JSON.stringify(CFG);
function resetCFG() {
    const d = JSON.parse(CFG_DEFAULT);
    for (const k in d) CFG[k] = d[k];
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

/* ============================== 4. 构建 Chunk ============================== */
function buildChunks(wps, cfg) {
    const chunks = [];
    const n = wps.length;
    if (n < 2) return chunks;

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

    for (let i = 0; i < cfg.skipChunks; i++) chunks.push({ events: [] });

    for (let k = 0; k < n - 1; k++) {
        info(wps[k][0] + ',' + wps[k][1] + ',' + wps[k][2] + ', ' + wps[k][3]);
        if (wps[k][3] === 'noplace') continue;

        const propKey = wps[k][3] || 'cage';
        const propName = cfg.propNames[propKey] || cfg.propNames.cage;
        const offs = cfg.propOffsets[propKey] || cfg.propOffsets.cage;
        const scaleFactor = cfg.scaleFactors[propKey] || 1.0;

        const curtPos = positions[k];
        let nextPos = positions[k + 1];
        let curBasis = bases[k];

        const carryChunks = (cfg.carryChunks != null) ? cfg.carryChunks : 1;
        for (let j = 0; j < carryChunks; j++) {
            chunks.push({
                events: [{
                    kind: 'place',
                    pos: jitterVec(V.add(curtPos, offs.offset1), cfg.carryJitter),
                    basis: curBasis, propName
                }]
            });
        }

        const tpEvents = [];
        tpEvents.push({ kind: 'place', pos: V.add(curtPos, offs.offset1), basis: curBasis, propName });
        tpEvents.push({ kind: 'cancel' });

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

/* ============================== 5. plac 条目构造 ==============================
 * v8：均接收 cfg 参数，支持每玩家独立配置
 * ========================================================================== */
function placeEntry(cfg, t, pos, basis, propName) {
    return [cfg.placeId, Number(fmt(t)), propName, v3(pos),
    v3(basis[0]), v3(basis[1]), v3(basis[2]),
    cfg.playerBaseId, cfg.propF8, cfg.propScale];
}
function cancelEntry(cfg, t, pos, basis) {
    // v7.1: 回到 191 格式（不带 uniqueId）。关键教训：
    //   cancel 若带上 base 的 uniqueId，就会真的把 base 道具销毁，传送链断裂。
    //   v6 能传送正是因为 cancel 的 map key 对不上（不会销毁），base 存活，
    //   再由下一个 chunk 的 place（同 key）复用并移动 base 的 transform -> 抬人。
    return [cfg.actId, Number(fmt(t)), '', v3(V.neg(pos)),
    v3(V.neg(basis[0])), v3(V.neg(basis[1])), v3(V.neg(basis[2])), cfg.cancelTail];
}
function moveEntry(cfg, t, dpos, dbasis, propName) {
    // v7.1: 回到 191 格式（不带 uniqueId，key=0），与 v6 完全一致
    return [cfg.actId, Number(fmt(t)), propName, v3(dpos),
    v3(dbasis[0]), v3(dbasis[1]), v3(dbasis[2]), cfg.moveTail];
}
function moveEmptyEntry(t) { return [1, Number(fmt(t))]; }

/* ============================== 6. 状态机 + 全量 plac ============================== */
function generatePlacForChunk(chunk, initialState, cfg) {
    const plac = [];
    let cur = initialState.cur ? { pos: initialState.cur.pos.slice(), basis: initialState.cur.basis, propName: initialState.cur.propName } : null;
    let base = initialState.base ? { pos: initialState.base.pos.slice(), basis: initialState.base.basis, propName: initialState.base.propName } : null;
    let t = 0;

    for (const e of chunk.events) {
        if (e.kind === 'place') {
            t += R.uni(0, 0.2);
            cur = { pos: e.pos.slice(), basis: e.basis, propName: e.propName };
            base = { pos: e.pos.slice(), basis: e.basis, propName: e.propName };
            plac.push(placeEntry(cfg, t, e.pos, e.basis, e.propName));
            t += R.uni(2.6, 2.9);
        } else if (e.kind === 'cancel') {
            if (cur) plac.push(cancelEntry(cfg, t, base.pos, base.basis));
            cur = null;
            t += 0;
        } else if (e.kind === 'move') {
            if (!base) { warn('chunk ' + chunk.index + ': move 无 base, 跳过'); continue; }
            const dp = V.sub(e.pos, base.pos);
            const db = subBasis(e.basis, base.basis);
            plac.push(moveEntry(cfg, t, dp, db, e.propName));
            cur = { pos: e.pos.slice(), basis: e.basis, propName: e.propName };
            t += R.uni(0.3, 0.5);
        } else if (e.kind === 'moveEmpty') {
            plac.push(moveEmptyEntry(t));
        }
    }
    return { plac, state: { cur, base } };
}

function buildAllPlac(chunks, cfg) {
    const result = [];
    let state = { cur: null, base: null };
    for (const chunk of chunks) {
        const { plac, state: newState } = generatePlacForChunk(chunk, state, cfg);
        result.push({ index: chunk.index, events: chunk.events, plac });
        state = newState;
    }
    if (cfg.skipChunks < 0) result.splice(0, -cfg.skipChunks);
    return result;
}

/* ============================== 7. 打印 ============================== */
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
        if (e.length === 10) body = `place  pos=${fv(e[3])}  basis=${fb(e[4], e[5], e[6])}  prop=${e[2]}`;
        else if (e.length === 8 && e[2] === '') body = `cancel pos=${fv(e[3])}  basis=${fb(e[4], e[5], e[6])}`;
        else if (e.length === 8) body = `move   dp=${fv(e[3])}  db=${fb(e[4], e[5], e[6])}  prop=${e[2]}`;
        else body = `??? ${JSON.stringify(e)}`;
        return `      ${head}  ${body}`;
    }).join('\n');
}

/* ============================== 8. 全局状态 ============================== */
let CHUNK_PLAC = [];        // plyr0 的 plac（向后兼容）
let PLAYER_PLAC = [];       // PLAYER_PLAC[i] = 玩家 i 的 plac 数组
const HOOK_STATS = { hit: 0, seen: 0, forged: 0, skipped: 0 };
let HOOK_INSTALLED = false;

/* 按报文原始 plyr0.sts 长度生成 sts：[首项模板, [0], [0], ...] */
function buildSts(plyr0Sts) {
    const len = (plyr0Sts && plyr0Sts.length) || 40;
    const sts = [];
    for (let j = 0; j < len; j++)
        sts.push(j === 0 ? JSON.parse(JSON.stringify(PLYR_TEMPLATE.sts0)) : [0]);
    return sts;
}

/* 批量构建所有玩家的 chunk 与 plac（v8：每玩家独立 cfg） */
function buildAllPlayers(allWps, cfgs) {
    const players = [];
    let anyValid = false;
    let maxChunks = 0;
    for (let i = 0; i < allWps.length; i++) {
        const cfg = cfgs[i] || CFG;
        cfg.playerBaseId = 78 + i*3;       // 玩家0=78(与v6一致)，其他玩家 79/80...
        const wps = allWps[i];
        if (wps.length < 2) {
            warn('P' + i + ' 点位不足 2 个, 跳过');
            players.push([]);
            continue;
        }
        const chunks = buildChunks(wps, cfg);
        info('P' + i + ': ' + chunks.length + ' chunks  (skip=' + cfg.skipChunks +
            ' carry=' + cfg.carryChunks + ' baseId=' + cfg.playerBaseId + ')');
        for (const c of chunks) {
            info('  chunk ' + String(c.index).padStart(2) + ': [ ' +
                c.events.map(e => e.kind).join(' -> ') + ' ]');
        }
        const placs = buildAllPlac(chunks, cfg);
        players.push(placs);
        if (placs.length > 0) anyValid = true;
        if (placs.length > maxChunks) maxChunks = placs.length;
    }
    return { players, anyValid, maxChunks };
}

/* 应用配置文本（重建 PLAYER_PLAC，不动 hook） */
function planFromText(text) {
    resetCFG();
    const parsed = parseMultiPlayerConfig(text, CFG);
    const built = buildAllPlayers(parsed.players, parsed.cfgs);
    PLAYER_PLAC = built.players;
    CHUNK_PLAC = PLAYER_PLAC[0] || [];
    installHooks();
    return {
        players: PLAYER_PLAC.length,
        chunks: built.maxChunks,
        plac: PLAYER_PLAC.reduce((a, p) => a + p.reduce((b, c) => b + c.plac.length, 0), 0),
        anyValid: built.anyValid
    };
}

/* ============================== 9. Hook ============================== */
function fpOf(addr, n) {
    try {
        const b = new Uint8Array(addr.readByteArray(n));
        return Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('');
    } catch (e) { return ''; }
}
function safeReadCString(ptr, n) {
    try { return ptr.readCString(n) || ''; } catch (e) { return ''; }
}

/* v9 hook：请求入队函数 sub_33ACF60（加密回调调用前的最后一个明文站点） */
function hookEnqueue() {
    const S = CFG.sky;
    const m = Process.findModuleByName(S.module);
    if (!m) { warn('找不到模块 ' + S.module); return false; }

    const addr = m.base.add(S.hookEnqueue);
    const got = fpOf(addr, 8);
    if (got !== S.fpHookEnqueue && !CFG.forceHook) {
        warn('hook 指纹不匹配: 期望 ' + S.fpHookEnqueue + ' 实际 ' + got);
        return false;
    }
    info('hook @ ' + S.module + '+' + S.hookEnqueue.toString(16) + '  fp=' + got);

    Interceptor.attach(addr, {
        onEnter(args) {
            try {
                HOOK_STATS.hit++;
                // sub_33ACF60 (请求入队) 参数：
                //   x0 = HttpClient 上下文
                //   x1 = URL 字符串对象，+0x90 = url path（C 字符串）
                //   x2 = 请求项：+0x610 = 明文 body 指针（★ 加密前！）
                //                +0x618 = 明文 body 长度
                const urlObj = args[1];
                const reqItem = args[2];
                if (urlObj.isNull() || reqItem.isNull()) return;

                let path = safeReadCString(urlObj.add(0x90), 64);
                if (!path || path[0] !== '/') {
                    // 防御：+0x90 失败时在 URL 对象里扫 /service/recording
                    path = '';
                    try {
                        const s = safeReadCString(urlObj, 512);
                        const i = s.indexOf('/service/recording');
                        if (i >= 0) path = s.slice(i, s.indexOf('"', i) > 0 ? s.indexOf('"', i) : undefined).split('"')[0];
                    } catch (e) { path = ''; }
                }
                if (!path || !CFG.endpoints.some(ep => path.indexOf(ep) >= 0)) return;

                const bodyPtr = reqItem.add(0x610).readPointer();
                const len = reqItem.add(0x618).readU32();
                if (!(len > 0 && len < S.maxBody)) { warn('body 长度异常 ' + len); return; }

                const text = safeReadCString(bodyPtr, len);
                if (!text || text.indexOf('recording_data') === -1) return;

                HOOK_STATS.seen++;

                if (CFG.debugBody) {
                    info('明文 body(' + len + '): ' + text.slice(0, 500));
                }

                const out = forgeBody(text);
                if (!out) return;
                if (out.skipped) { HOOK_STATS.skipped++; info(out.note + '  (跳过)'); return; }

                const newLen = utf8Len(out.text);
                if (newLen >= S.maxBody) { warn('改写后过长 ' + newLen + ', 放弃'); return; }
                if (newLen > len) {
                    // body 缓冲按原长度分配，变长时先扩 2x 余量再写（保守策略）
                    warn('改写后变长 ' + len + ' -> ' + newLen + 'B（缓冲按原长分配，注意溢出）');
                }
                if (CFG.dryRun) {
                    info('[dryRun] ' + path.replace('/service/', '') + '  ' + out.note + '  ' + len + ' -> ' + newLen + 'B');
                    return;
                }
                // 加密前就地改写明文，客户端自己 RC4 + base64
                bodyPtr.writeUtf8String(out.text);
                bodyPtr.add(newLen).writeU8(0);
                reqItem.add(0x618).writeU32(newLen);

                HOOK_STATS.forged++;
                info(path.replace('/service/', '') + '  ' + out.note + '  ' + len + ' -> ' + newLen + 'B');
            } catch (e) { warn('hookEnqueue 异常: ' + e); }
        }
    });
    return true;
}

function hookSslWriteLog() {
    if (!CFG.logSsl) return false;
    const S = CFG.sky;
    if (!S.sslWrite) { warn('此版本 SSL_write 未定位，SSL 观察点关闭'); return false; }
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

function forgeBody(bodyText) {
    let body;
    try { body = JSON.parse(bodyText); } catch (e) { warn('body 不是 JSON: ' + e); return null; }
    if (!body || !body.recording_data) return null;

    const rd = body.recording_data;
    if (!rd.plyr || !rd.plyr.length)
        return { text: bodyText, note: '报文无 plyr', skipped: true };

    const k = (typeof body.chunk === 'number') ? body.chunk : 0;
    const N_reported = rd.plyr.length;
    const N_configured = PLAYER_PLAC.length;

    const d = JSON.parse(JSON.stringify(body));
    const p = d.recording_data.plyr;

    let note = 'chunk ' + k;
    let changed = false;

    // sts：plyr[1..] 无条件改（用报文原始 plyr0.sts 长度做基准）
    if (N_reported > 1) {
        const sts = buildSts(p[0].sts);
        for (let i = 1; i < N_reported; i++) {
            p[i].sts = JSON.parse(JSON.stringify(sts));
            changed = true;
            note += ` P${i}.sts=${sts.length}`;
        }
    }

    // plac：只碰"配置有 & 报文有 & 该 chunk 有 plac"的玩家，其余原样
    const upto = Math.min(N_reported, N_configured);
    for (let i = 0; i < upto; i++) {
        const e = PLAYER_PLAC[i] && PLAYER_PLAC[i][k];
        if (e && e.plac.length) {
            p[i].plac = e.plac;
            changed = true;
            note += ` P${i}.plac=${e.plac.length}`;
        } else {
            note += ` P${i}.plac=保留`;
        }
    }

    for (let i = N_configured; i < N_reported; i++)
        note += ` P${i}=无配置(保留 plac)`;

    if (N_configured > N_reported)
        note += ` [配置P${N_reported}..P${N_configured - 1}未新增]`;

    if (!changed) return { text: bodyText, note, skipped: true };
    return { text: JSON.stringify(d), note };
}

/* ============================== 10. 主流程 ============================== */
function installHooks() {
    if (HOOK_INSTALLED) { info('hook 已挂载过, 跳过'); return true; }
    const ok = hookEnqueue();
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
    console.log('[forge]  sky_recording_forge_v9.0 — 国服 0.16.9 分玩家配置版');
    console.log('[forge] ============================================================');
    console.log('');

    /* ---- Step 1 ---- */
    head('Step 1/5  读取配置');
    info('配置文件: ' + CFG.configPath);
    const cfgText = readConfigText();
    if (!cfgText) { warn('手机端配置为空，等待 host 下发（hook 照常挂载）'); }
    else info('配置读取成功, ' + cfgText.length + ' 字节');

    /* ---- Step 2 ---- */
    head('Step 2/5  解析点位');
    resetCFG();
    const parsed = parseMultiPlayerConfig(cfgText || '', CFG);
    const allWps = parsed.players;
    const allCfgs = parsed.cfgs;
    info('玩家数: ' + allWps.length);
    for (let i = 0; i < allWps.length; i++) {
        info('  P' + i + ': ' + allWps[i].length + ' 个点位  (skip=' +
            allCfgs[i].skipChunks + ' carry=' + allCfgs[i].carryChunks + ')');
        for (let j = 0; j < allWps[i].length; j++) {
            info('    (' + v3(allWps[i][j]) + ') prop=' + allWps[i][j][3]);
        }
    }

    /* ---- Step 3 ---- */
    head('Step 3/5  构建 chunk 事件流');
    if (allWps.some(w => w.length >= 2)) {
        const built = buildAllPlayers(allWps, allCfgs);
        PLAYER_PLAC = built.players;
        CHUNK_PLAC = PLAYER_PLAC[0] || [];
        info('总 chunk 数 (max): ' + built.maxChunks);

        /* ---- Step 4 ---- */
        head('Step 4/5  生成 plac');
        for (let i = 0; i < PLAYER_PLAC.length; i++) {
            info('--- P' + i + ' (' + PLAYER_PLAC[i].length + ' chunks) ---');
            for (const c of PLAYER_PLAC[i]) {
                info('chunk ' + c.index + '  (' + c.plac.length + ' 条)');
                if (c.plac.length) console.log(formatPlac(c.plac));
            }
        }
        const needSecs = built.maxChunks * 4 + 2;
        info('');
        info('建议录制时长: 至少 ' + needSecs + ' 秒 (' + built.maxChunks + ' 个 chunk)');
        info('placeId=' + CFG.placeId + '  actId=' + CFG.actId);
    } else {
        info('无有效玩家配置，跳过 chunk 构建');
    }

    /* ---- Step 5 ---- */
    head('Step 5/5  挂载 hook');
    if (CFG.dryRun) info('dryRun 模式: 只打印不改写');
    installHooks();

    console.log('');
    console.log('[forge] ============================================================');
    console.log('[forge]  就绪 — 现在进游戏开始录制留影');
    console.log('[forge] ============================================================');
    console.log('');
}

/* ============================== 11. RPC ============================== */
rpc.exports = {
    plan: function () {
        return {
            players: PLAYER_PLAC.map((p, i) => ({
                index: i,
                chunks: p.length,
                plac: p.reduce((a, c) => a + c.plac.length, 0)
            })),
            chunks: CHUNK_PLAC.map(c => ({ index: c.index, events: c.events.map(e => e.kind), plac: c.plac.length })),
            stats: HOOK_STATS
        };
    },
    chunk: function (k) { return CHUNK_PLAC[k] || null; },
    stats: function () { return HOOK_STATS; },

    apply_config: function (text) { return planFromText(text); },
    applyConfig: function (text) { return planFromText(text); },   // Frida Python 侧 snake→camel 兼容

    status: function () {
        return {
            players: PLAYER_PLAC.map((p, i) => ({
                index: i, chunks: p.length,
                plac: p.reduce((a, c) => a + c.plac.length, 0)
            })),
            stats: HOOK_STATS
        };
    },

    reload: function (text) { return planFromText(text || readConfigText()); },
    set: function (k1, v1, k2, v2) {
        if (k1) applyCfg(CFG, k1, String(v1));
        if (k2) applyCfg(CFG, k2, String(v2));
        return { offset1: CFG.propOffsets.cage.offset1, offset2: CFG.propOffsets.cage.offset2 };
    }
};

setImmediate(main);