# 用 slot id 重建传送过程 + 脚本改造方案

数据：`_recon/2_steps.ndjson`、`_recon/valut_bat.ndjson`（手动制作、传送全部生效）。

---

## 1. 五条已验证的规律

### 规律 1：1505 的 slot = 上一个 chunk 的 cage slot（4/4）

| 包 | cage 放置 | 下一 chunk 的 1505 |
|---|---|---|
| 2steps | c0: 1407 slot=**90** | c1: 1505 slot=**90** |
| valutbat | c0: 1407 slot=**92** | c1: 1505 slot=**92** |
| valutbat | c4: 1407 slot=**90** | c5: 1505 slot=**90** |
| valutbat | c7: 1407 slot=**94** | c8: 1505 slot=**94** |

**含义：1505 是"把上一段放好的 cage，在同一个 slot 上换成音乐台"**。
所以它不带 name / pos / 前两行基向量——实例已经存在，只是换了类型；位置由同 chunk 的
move 给出，音乐数据由 `seqs` 给出。这就是它 `vec3="0,0,0"`、`flag=1` 的原因。

### 规律 2：255 的 slot = 下一个 chunk 要落位的 cage slot（3/3）

| 包 | 传送 chunk 的 255 | 下一 chunk 的 1407 |
|---|---|---|
| 2steps | c1: 255 cage slot=**91** | c2: 1407 slot=**91** |
| valutbat | c1: 255 cage slot=**90** | c2: 1407 slot=**90** |
| valutbat | c5: 255 cage slot=**94** | c6: 1407 slot=**94** |

**含义：255 用 slot 把"下一段要站的笼子"提前定位到目的地**，下一 chunk 再用 1407 落位。

### 规律 3：传送 = 同一 chunk 内"取消放置"与"二次放置"t 相同

| 包 | chunk | 取消放置 t | 二次放置 t | 类型 |
|---|---|---|---|---|
| 2steps | c2 | 2.11 | 2.10 | 255 seq slot=90 |
| valutbat | c1 | 0.24 | 0.24 | 255 cage slot=90 |
| valutbat | c4 | 2.04 | 2.04 | 191 seq（不点名） |

### 规律 4：cage 保活 = 每个 chunk 重发同 slot 同坐标的 1407

valutbat c2/c3/c4 都是 `1407 slot=90 @ (-85.41,382.64,22.79)`；
c6/c7 都是 `1407 slot=94 @ (-421.42,422.07,-36.59)`。

### 规律 5：玩家位移发生在"传送 chunk 的下一个 chunk"

- valutbat c1（传送）→ c2 玩家 Δ(253.2, 2.1, -265.9)
- valutbat c4（传送）→ c5 玩家 Δ(-335.2, 39.0, -61.4)
- 2steps 玩家全程不动（录制者没站上去）

---

## 2. 一次完整传送（valutbat c0→c2）

```
c0  [1407] 一次摆件  PuzzleCage slot=92 @ (-339.47,380.83,290.24)
    [1]    tick

c1  [1505] 同 slot 转音乐台 slot=92 @ "0,0,0"  flag=1  + seqs
    [191]  move SequencerStation  t=0
    [191]  cancel (-pos)          t=0.24   ┐ 同 t
    [255]  move PuzzleCage slot=90 t=0.24  ┘ = 传送；把 slot90 定位到目的地
    → 玩家被带走

c2  [1407] 落位 PuzzleCage slot=90 @ (-85.41,382.64,22.79)   ← 目的地
    [1]    tick ×2
    → 玩家 Δ(253, 2, -266)
```

第二次传送（c4→c6）同理：c4 里 `cancel + 191move seq` 同 t=2.04 触发传送，
c5 用 `255 slot=94` 定位新笼子，c6 用 `1407 slot=94` 落位，玩家 Δ(-335,39,-61)。

---

## 3. 脚本改造方案（v11）

### 3.1 条目构造器（6 种，全部按掩码）

```js
const SCALE = '1.01,1.01,1.01';

// 一次摆件
placeEntry(t,name,pos,basis,slot) =>
  [1407, t, name, v3(pos), v3(basis[0]),v3(basis[1]),v3(basis[2]), slot, 4.5, SCALE]

// 音乐台落位（同 slot 换类型）
seqPlaceEntry(t,slot) =>
  [1505, t, '0,0,0', slot, 1, 4.5, SCALE]

// 取消放置
cancelEntry(t,pos,basis) =>
  [191, t, '', v3(neg(pos)), v3(neg(basis[0])),v3(neg(basis[1])),v3(neg(basis[2])), 1]

// 二次放置（不点名实例）
actEntry(t,name,dpos,dbasis) =>
  [191, t, name, v3(dpos), v3(dbasis[0]),v3(dbasis[1]),v3(dbasis[2]), 0]

// 二次放置（点名实例）
actSlotEntry(t,name,dpos,dbasis,slot) =>
  [255, t, name, v3(dpos), v3(dbasis[0]),v3(dbasis[1]),v3(dbasis[2]), slot, 0]

// 空 tick
tickEntry(t) => [1, t]
```

### 3.2 chunk 状态机（每 chunk ≤ 4 条）

```
chunk A   放置段
  [placeEntry(cage, P1, basis, slot=A)]
  [tick]

chunk B   传送段（关键：cancel.t == 二次放置.t）
  [seqPlaceEntry(slot=A)]                        ← 沿用 A 的 slot
  [actEntry('SequencerStation', O - P1, dbasis)] ← 可选
  [cancelEntry(-P1, -basis)]      t = tX
  [actSlotEntry('PuzzleCage', P2 - base, dbasis, slot=B)]  t = tX   ← 同 t
  + plyr.seqs

chunk C   落位段
  [placeEntry(cage, P2, basis, slot=B)]
  [tick]
```

### 3.3 seqs 模板（必须写）

```js
plyr[i].seqs = [{
  sse: [[7, t_1505, slot_seq, 'SequencerStation']],
  mss: { beat_count: 16,
         states: [
           { blocks: ['0','0','0','0'], instr: [1,256,512,769] },
           { blocks: ['0','0','0','0'], instr: [1,256,512,769] }
         ] }
}]
```

### 3.4 slot 分配

- 从 90 起，每次"新笼子" +1（真实出现 90/91/92/94，不连续也行）
- 传送时：`slot_seq = 上一段 cage 的 slot`（规律 1），`slot_next = 新分配`（规律 2）

### 3.5 与现有 v10 的逐项差异

| # | v10 现状 | 应改为 | 依据 |
|---|---|---|---|
| 1 | 音乐台移动用 `191` | 用 `255`（带 slot） | 规律 2 |
| 2 | 无 `1505` | 传送 chunk 首条加 1505，slot 沿用上一段 cage | 规律 1 |
| 3 | 无 `seqs` | 写 `seqs`（sse/mss） | 1505 必配 seqs |
| 4 | 无保活 | 每 chunk 重发存活 cage 的 1407 | 规律 4 |
| 5 | `scale='1,1,1'` | `'1.01,1.01,1.01'` | 全部真实条目 |
| 6 | `slot=78` 固定 | 90 起递增 | 真实 90/91/92/94 |
| 7 | tp chunk 末尾多一条 cancel | 去掉（真实传送段后面不 cancel） | 三处传送样本 |
| 8 | `carryChunks=2` 会超 4 条 | 保证每 chunk ≤ 4 | README「plac 最多 4 项」 |
| 9 | cancel 与 move 已同 t | 保持（这点 v10 是对的） | 规律 3 |

### 3.6 二次放置的坐标

沿用 space forge 公式（游戏内已验证）：

```
O = P2 + R·(−P1 × defaultScale × correctScale) + (0, 1.5, 0)
条目 pos = O − base
```

不要改成"绝对坐标"，真实包里 255 的 pos 明显是相对 base 的位移。

---

## 4. 仍未定死

1. `1505` 的 `flag=1` 与取消的 `flag=1` 是否同一含义。
2. `vec3="0,0,0"` 占的是哪个语义槽（bit5）。
3. 传送段是否必须同时有 1505（2steps c2 的传送 chunk 就没有 1505，1505 在 c1）。
4. slot 是否跨留影唯一（90 在两个包里都出现过）。
