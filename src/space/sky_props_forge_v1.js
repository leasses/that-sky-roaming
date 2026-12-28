/* ============================================================================
 * sky_props_forge.js — 光遇 props 报文重写（blender 操作模式）
 *
 * Hook 点（sky_recording_forge_v6.js，v0.35.1 已复验）：
 *   libBootloader.so + 0x2994F90
 *   指纹 83 02 40 B9 E0 83 36 91
 *   请求对象 = X20 - 0xC9C4
 *     +0x1C4 请求行+header / +0x9C4 body / +0xC9C4 body长度
 *
 * waypoint: x,y,z[,ex,ey,ez][,cage|chest|box|tent|noplace]
 *   第一行 = base；ex/ey/ez 是 Blender XYZ euler（度）
 *
 *     frida -U -F -l sky_props_forge.js
 * 
 * 
 * 生成逻辑（useBlenderMode = true，有 euler 时）：
 *   记 P1 = (x1,y1,z1)、P2 = (x2,y2,z2) 为绝对坐标，R = 来自 P1 的 euler
 *   cage   : pos = P1 - base + offset1，ori = (0,0,0,0)
 *   pillow : O_world = P2 + R·(-P1)         （Blender 里原点挂到 P1 再把 P1 移到 P2 后的世界位置）
 *            pos = O_world - base
 *            ori = quat(R)                    (x,y,z,w)
 * 无 euler 时走原逻辑：pillow 世界 = P2 + offset2 - P1*sf
 * ============================================================================ */
'use strict';

const CFG = {
    configPath: '/data/local/tmp/sky_waypoints_space.txt',
    inlineConfig: '',

    /* true = 有 euler 时用 Blender 操作公式；false = 用原反推公式 */
    useBlenderMode: true,

    propOffsets: {
        cage: { offset1: [0, -1.83, 0], offset2: [0, 0.8, 0] },
        chest: { offset1: [0, -0.93, 0], offset2: [0, 0.8, 0] },
        box: { offset1: [0, -0.35, 0], offset2: [0, 0.8, 0] },
        tent: { offset1: [0, 0, 0], offset2: [0, 0, 0] }
    },
    propNames: {
        cage: 'CharSkyKid_Prop_PuzzleCage',
        chest: 'CharSkyKid_Prop_PuzzleChest',
        box: 'CharSkyKid_Prop_PuzzleBox',
        tent: 'CharSkyKid_Prop_AP24Tent',
        pillow: 'CharSkyKid_Prop_PuzzleBox'
    },
    scaleFactors: { cage: 1.00, chest: 0.09, box: 0.09, tent: 1.00 },
    maxCageBeforeChest: 3,
    excludeKeys: ['recording_data'],

    sky: {
         module: 'libBootloader.so',
        // 国际服 0.35.6 (build 433304) 偏移；旧版 0.35.0 为 0x2994F90 / 0x2AE6568
        hookBodyCopy: 0x2A2A510,   // HttpClient sub_2A2A398 内: LDR W3,[X20]
        sslWrite: 0x2B7C848,       // SSL_write (ERR_put_error func=208, line 1972)

        // 请求对象取法：X20 在 hook 点指向 length 字段 => req = X20 - 0xC9C4
        //   header = req+0x1C4   body = req+0x9C4   len = req+0xC9C4   （0.29~0.35.6 从未变）
        v20HeadOff: 0x1C4,
        v20BodyOff: 0x9C4,
        v20LenOff: 0xC9C4,
        maxBody: 0xC000,           // = v20LenOff - v20BodyOff
        headRead: 400,

        fpHookBodyCopy: '830240b9e0833691',
        fpSslWrite: 'ff8300d1fd7b01a9'
    },

    forceHook: true,
    dryRun: false,
    verbose: true,
    selftest: false
};

/* ---------------- 工具 ---------------- */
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
function numVec(v) { return String(v).replace(/[()\s]/g, '').split(',').map(s => parseFloat(s)); }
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
function warn(m) { console.warn('[props] ' + m); }
function info(m) { if (CFG.verbose) console.log('[props] ' + m); }

/* ---------------- 线性代数 ---------------- */
function matMul(A, B) {
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++)
            C[i][j] = A[i][0] * B[0][j] + A[i][1] * B[1][j] + A[i][2] * B[2][j];
    return C;
}
function matVec(M, v) {   // M·v
    return [
        M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
        M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
        M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2]
    ];
}
function matVecT(M, v) {  // Mᵀ·v
    return [
        M[0][0] * v[0] + M[1][0] * v[1] + M[2][0] * v[2],
        M[0][1] * v[0] + M[1][1] * v[1] + M[2][1] * v[2],
        M[0][2] * v[0] + M[1][2] * v[1] + M[2][2] * v[2]
    ];
}
function matToQuat(m) {
    const tr = m[0][0] + m[1][1] + m[2][2];
    let x, y, z, w;
    if (tr > 0) {
        const s = Math.sqrt(tr + 1) * 2;
        w = 0.25 * s;
        x = (m[2][1] - m[1][2]) / s;
        y = (m[0][2] - m[2][0]) / s;
        z = (m[1][0] - m[0][1]) / s;
    } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
        const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2;
        w = (m[2][1] - m[1][2]) / s; x = 0.25 * s;
        y = (m[0][1] + m[1][0]) / s; z = (m[0][2] + m[2][0]) / s;
    } else if (m[1][1] > m[2][2]) {
        const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2;
        w = (m[0][2] - m[2][0]) / s; x = (m[0][1] + m[1][0]) / s;
        y = 0.25 * s; z = (m[1][2] + m[2][1]) / s;
    } else {
        const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2;
        w = (m[1][0] - m[0][1]) / s; x = (m[0][2] + m[2][0]) / s;
        y = (m[1][2] + m[2][1]) / s; z = 0.25 * s;
    }
    return [x, y, z, w];
}
function normalizeQuat(q) {
    const l = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    return l < 1e-8 ? [0, 0, 0, 0] : [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}
function blenderEulerToMatrix(ex, ey, ez) {
    const d = Math.PI / 180;
    const ax = ex * d, ay = ey * d, az = ez * d;
    const cx = Math.cos(ax), sx = Math.sin(ax);
    const cy = Math.cos(ay), sy = Math.sin(ay);
    const cz = Math.cos(az), sz = Math.sin(az);
    const Rx = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]];
    const Ry = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]];
    const Rz = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]];
    return matMul(matMul(Rz, Ry), Rx);
}

/* ---------------- waypoint 解析 ---------------- */
const META = ['cage', 'chest', 'box', 'noplace', 'tent', 'pillow'];

function applyCfg(cfg, k, v) {
    switch (k) {
        case 'offset1': case 'offset1Cage': cfg.propOffsets.cage.offset1 = numVec(v); break;
        case 'offset2': case 'offset2Cage': cfg.propOffsets.cage.offset2 = numVec(v); break;
        case 'offset1Chest': cfg.propOffsets.chest.offset1 = numVec(v); break;
        case 'offset2Chest': cfg.propOffsets.chest.offset2 = numVec(v); break;
        case 'maxCageBeforeChest': cfg.maxCageBeforeChest = parseInt(v, 10); break;
        case 'dryRun': cfg.dryRun = /^(1|true|yes)$/i.test(v); break;
        case 'verbose': cfg.verbose = /^(1|true|yes)$/i.test(v); break;
        case 'selftest': cfg.selftest = /^(1|true|yes)$/i.test(v); break;
        case 'useBlenderMode': cfg.useBlenderMode = /^(1|true|yes)$/i.test(v); break;
        default: break;
    }
}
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
        const t = line.split(',').map(s => s.trim());
        const x = parseFloat(t[0]), y = parseFloat(t[1]), z = parseFloat(t[2]);
        if (!isFinite(x) || !isFinite(y) || !isFinite(z)) { warn('无法解析: ' + line); continue; }
        let idx = 3, euler = null, meta = 'cage';
        if (idx < t.length && t[idx] !== '' && isFinite(parseFloat(t[idx])) && !META.includes(t[idx].toLowerCase())) {
            const ex = parseFloat(t[idx]), ey = parseFloat(t[idx + 1]), ez = parseFloat(t[idx + 2]);
            if (isFinite(ex) && isFinite(ey) && isFinite(ez)) { euler = [ex, ey, ez]; idx += 3; }
            else { idx += 1; }
        }
        for (let i = idx; i < t.length; i++) {
            const s = t[i].toLowerCase();
            if (META.includes(s)) { meta = s; break; }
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

/* ---------------- 生成 prop ---------------- */
function buildGeneratedProps(wps, cfg) {
    const out = [];
    if (wps.length < 3) return out;

    const base = [wps[0][0], wps[0][1], wps[0][2]];
    const pts = wps.slice(1);
    if (pts.length < 2) return out;

    let cageCount = 0;

    for (let i = 0; i < pts.length - 1; i++) {
        const p = pts[i], next = pts[i + 1];
        if (p[3] === 'noplace') continue;

        const cageType = cageCount < cfg.maxCageBeforeChest ? 'cage' : 'chest';
        cageCount++;
        const offs = cfg.propOffsets[cageType] || cfg.propOffsets.cage;
        const sf = cfg.scaleFactors[cageType] || 1.0;

        /* cage: pos = p_i - base + offset1 */
        const cagePos = [
            p[0] - base[0] + offs.offset1[0],
            p[1] - base[1] + offs.offset1[1],
            p[2] - base[2] + offs.offset1[2]
        ];
        out.push({ kind: cageType, name: cfg.propNames[cageType], pos: cagePos, ori: [0, 0, 0, 0] });

        /* pillow */
        let ppos, pori;
        if (p[4] && cfg.useBlenderMode) {
            /* ===== Blender 操作模式 =====
             *   P1 是 (p[0],p[1],p[2]) 绝对坐标
             *   O 在世界原点，parent 到 P1 => O_local = -P1
             *   P1 移到 P2 (next[0..2]) 并旋转 R
             *   O_world = P2 + R·(-P1)
             *   pillow.pos（相对 base）= O_world - base
             */
            const Ru = blenderEulerToMatrix(p[4][0], p[4][1], p[4][2]);
            const negP1 = [-p[0]*1, -p[1]*1, -p[2]*1];
            const R_negP1 = matVec(Ru, negP1);
            const O_world = [
                next[0] + R_negP1[0],
                next[1] + R_negP1[1] + 1.5,
                next[2] + R_negP1[2]
            ];
            ppos = [O_world[0] - base[0], O_world[1] - base[1], O_world[2] - base[2]];
            pori = normalizeQuat(matToQuat(Ru));
        } else if (p[4]) {
            /* ===== 原反推公式（pillow 落在 P2+offset2） ===== */
            const Ru = blenderEulerToMatrix(p[4][0], p[4][1], p[4][2]);
            const delta = [
                (next[0] - base[0]) + offs.offset2[0] - (p[0] - base[0]) * sf,
                (next[1] - base[1]) + offs.offset2[1] - (p[1] - base[1]) * sf,
                (next[2] - base[2]) + offs.offset2[2] - (p[2] - base[2]) * sf
            ];
            ppos = matVecT(Ru, delta);
            pori = normalizeQuat(matToQuat(Ru));
        } else {
            /* ===== 无旋转，原逻辑 ===== */
            ppos = [
                (next[0] - base[0]) + offs.offset2[0] - (p[0] - base[0]) * sf,
                (next[1] - base[1]) + offs.offset2[1] - (p[1] - base[1]) * sf,
                (next[2] - base[2]) + offs.offset2[2] - (p[2] - base[2]) * sf
            ];
            pori = [0, 0, 0, 0];
        }
        out.push({ kind: 'pillow', name: cfg.propNames.pillow, pos: ppos, ori: pori });
    }
    return out;
}

/* ---------------- 报文改写 ---------------- */
function makeProp(name, pos, ori) {
    return {
        version: 0, type: 'unlock', name,
        uniqueID: 0,
        pos: '(' + v3(pos) + ')',
        ori: '(' + v4(ori) + ')',
        scale: '(0.98,0.98,0.98)',
        userDataBool: false, dye: ''
    };
}
function forgeBody(bodyText) {
    let body;
    try { body = JSON.parse(bodyText); } catch (e) { return null; }
    if (!body || !Array.isArray(body.props)) return null;
    for (const k of CFG.excludeKeys) if (body[k] !== undefined) return null;
    if (body.props.length < 2) return null;

    const wps = parseWaypoints(readConfigText());
    if (wps.length < 3) { warn('waypoints 不足'); return null; }

    const generated = buildGeneratedProps(wps, CFG);
    if (!generated.length) { warn('没有生成 prop'); return null; }

    const props = body.props;
    const first = props[0], last1 = props[props.length - 2],last2 = props[props.length - 1];

    const reversed = generated.slice().reverse();
    const newProps = [first];
    for (const g of reversed) newProps.push(makeProp(g.name, g.pos, g.ori));
    newProps.push(last1);
    newProps.push(last2);

    for (let i = 0; i < newProps.length; i++) newProps[i].uniqueID = 3 + i;

    const out = JSON.parse(JSON.stringify(body));
    out.props = newProps;
    return { text: JSON.stringify(out), note: 'props=' + newProps.length + ' gen=' + generated.length };
}

/* ---------------- Hook ---------------- */
let HOOK_INSTALLED = false;
const HOOK_STATS = { hit: 0, seen: 0, forged: 0, skipped: 0 };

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
    if (got !== S.fpHookBodyCopy && !CFG.forceHook) {
        warn('指纹不匹配: ' + got); return false;
    }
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
info('dbg'+path)
                const bodyBuf = req.add(S.v20BodyOff);
                const lenPtr = ctx.x20;
                const len = lenPtr.readU32();
                if (!(len > 0 && len < S.maxBody)) return;

                const text = bodyBuf.readUtf8String(len);
                if (!text || text.indexOf('"props"') === -1) return;

                HOOK_STATS.seen++;
                const out = forgeBody(text);
                if (!out) { HOOK_STATS.skipped++; return; }

                const newLen = utf8Len(out.text);
                if (newLen >= S.maxBody) { warn('改写后过长 ' + newLen); return; }
                if (CFG.dryRun) { info('[dryRun] ' + path + '  ' + out.note + '  ' + len + ' -> ' + newLen + 'B'); return; }

                bodyBuf.writeUtf8String(out.text);
                bodyBuf.add(newLen).writeU8(0);
                lenPtr.writeU32(newLen);

                HOOK_STATS.forged++;
                info(path + '  ' + out.note + '  ' + len + ' -> ' + newLen + 'B');
            } catch (e) { warn('hookBodyCopy 异常: ' + e); }
        }
    });
    return true;
}
function installHooks() {
    if (HOOK_INSTALLED) { info('hook 已挂载过'); return true; }
    HOOK_INSTALLED = hookBodyCopy();
    if (HOOK_INSTALLED) info('props 改写 hook 已挂载');
    else warn('★ hook 未挂载 !! 不会生效 ★');
    return HOOK_INSTALLED;
}

/* ---------------- selftest ---------------- */
function runSelftest() {
    console.log('');
    console.log('[props] ===== selftest（useBlenderMode=' + CFG.useBlenderMode + '）=====');
    const cases = [
        { name: 'T1 no-rot', line: '1,0,0' },
        { name: 'T2 X+90', line: '1,0,0,90,0,0' },
        { name: 'T3 Y+90', line: '1,0,0,0,90,0' },
        { name: 'T4 Z+90', line: '1,0,0,0,0,90' }
    ];
    for (const c of cases) {
        const text = '0,0,0\n' + c.line + '\n2,0,0\n';
        const wps = parseWaypoints(text);
        const gen = buildGeneratedProps(wps, CFG);
        if (gen.length < 2) { console.log('[props] ' + c.name + ' 生成失败'); continue; }
        const cage = gen[0], pillow = gen[1];
        const worldAbs = [pillow.pos[0] + wps[0][0], pillow.pos[1] + wps[0][1], pillow.pos[2] + wps[0][2]];
        console.log('[props] ' + c.name.padEnd(12) +
            ' cage.pos=(' + v3(cage.pos) + ')' +
            '  pillow.pos=(' + v3(pillow.pos) + ')' +
            '  pillow.world=(' + v3(worldAbs) + ')' +
            '  ori=(' + v4(pillow.ori) + ')');
    }
    console.log('[props] ===== end selftest =====');
    console.log('');
}

/* ---------------- main ---------------- */
let LAST_PLAN = [];

function main() {
    console.log('');
    console.log('[props] ============================================================');
    console.log('[props]  sky_props_forge（blender 操作模式）');
    console.log('[props] ============================================================');

    const cfgText = readConfigText();
    if (!cfgText) { warn('配置为空, 中止'); return; }

    const wps = parseWaypoints(cfgText);
    info('waypoints 行数: ' + wps.length);
    if (wps.length < 3) { warn('需要 base + 至少 2 个点位'); return; }

    info('base = (' + v3(wps[0]) + ')');
    for (let i = 1; i < wps.length; i++) {
        const e = wps[i][4] ? '  euler=[' + wps[i][4].join(',') + ']' : '';
        info('  P' + i + ' = (' + v3(wps[i]) + ')  meta=' + wps[i][3] + e);
    }

    LAST_PLAN = buildGeneratedProps(wps, CFG);
    info('生成 prop 数: ' + LAST_PLAN.length);
    for (const g of LAST_PLAN) {
        const worldAbs = [g.pos[0] + wps[0][0], g.pos[1] + wps[0][1], g.pos[2] + wps[0][2]];
        info('  ' + g.kind.padEnd(6) + ' ' + g.name +
            '  pos=(' + v3(g.pos) + ')  world=(' + v3(worldAbs) + ')  ori=(' + v4(g.ori) + ')');
    }

    if (CFG.selftest) { runSelftest(); return; }
    installHooks();
    console.log('');
    console.log('[props] 就绪');
    console.log('');
}

/* ---------------- RPC ---------------- */
rpc.exports = {
    plan: () => ({
        generated: LAST_PLAN.map(g => ({ kind: g.kind, name: g.name, pos: v3(g.pos), ori: v4(g.ori) })),
        stats: HOOK_STATS
    }),
    selftest: () => { runSelftest(); return true; },
    stats: () => HOOK_STATS,
    reload: (text) => { if (text) CFG.inlineConfig = text; HOOK_INSTALLED = false; main(); return { gen: LAST_PLAN.length }; },
    set: (k1, v1, k2, v2) => {
        if (k1) applyCfg(CFG, k1, String(v1));
        if (k2) applyCfg(CFG, k2, String(v2));
        return { useBlenderMode: CFG.useBlenderMode };
    }
};

setImmediate(main);