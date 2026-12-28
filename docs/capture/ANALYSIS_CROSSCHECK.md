# 交叉验证（4 份独立留影）

样本（全部 `ver=1`、`stfs=46`）：
- `2_steps.ndjson`（3 chunk，plyr=1）
- `valut_bat.ndjson`（9 chunk，plyr=1）—— `9paint bat.har` 与 `valut bat.har` 指向**同一个 UGC**（`<UGC-A>`），
  重组结果逐字节相同（sha256 `ea47c8e1…`），**不是新样本**，已去重
- `dawn_bat.ndjson`（11 chunk，plyr=1）
- `real_valut_bat.ndjson`（10 chunk，**plyr=2**）—— 摆件全在第 2 名玩家身上，第 1 名玩家整份没有 plac

`9paint bat.har` 与 `valut bat.har` 是同一个 UGC 文件，内容逐字节相同，**不是新样本**。

---

## 1. 掩码规则：9 种全部通过

掩码是**位图**，popcount == 字段数，字段按位序排列：

| 位 | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| 含义 | t | name | pos | r0 | r1 | r2 | slot | flag | F8(4.5) | scale |

| 掩码 | popcount | 字段数 | 置位 | 布局 |
|---|---|---|---|---|
| `1` | 1 | 1 | 0 | t（其余全部继承上一条 → 重复摆放） |
| `190` | 6 | 6 | 1,2,3,4,5,7 | name,pos,r0,r1,r2,flag（**无 t**） |
| `191` | 7 | 7 | 0,1,2,3,4,5,7 | t,name,pos,r0,r1,r2,flag |
| `254` | 7 | 7 | 1,2,3,4,5,6,7 | name,pos,r0,r1,r2,slot,flag（**无 t**） |
| `255` | 8 | 8 | 0..7 | t,name,pos,r0,r1,r2,slot,flag |
| `1407` | 9 | 9 | 0,1,2,3,4,5,6,8,10 | t,name,pos,r0,r1,r2,slot,F8,scale |
| `1473` | 5 | 5 | 0,6,7,8,10 | t,slot,flag,F8,scale |
| `1505` | 6 | 6 | 0,5,6,7,8,10 | t,r2("0,0,0"),slot,flag,F8,scale |
| `1533` | 9 | 9 | 0,2,3,4,5,6,7,8,10 | t,pos,r0,r1,r2(全"0,0,0"),slot,flag,F8,scale |

四份包合计 100 条 plac，**popcount == 字段数，0 例外**。

### 1.1 bit0 = t 存在，且**可以省略**

`190 = 191 - bit0`、`254 = 255 - bit0`。省略的 t 不是"没有时间"，而是**继承上一条 entry 的 t**
（和位图省略是同一套 delta 编码）。`real_valut` 里 5 条无 t 的 entry，继承后和 dawn 的写法完全吻合
（取消与二次摆件同 t），5/5 成立。

### 1.2 `[1, t]` 不是心跳，是**又摆了一次**

`[1,t]` 只写了 t，位置/朝向/slot/flag 与**上一条 entry 完全相同**，所以编码器把它们全省了。
证据：`plac=[1407,1,1]` 这种块里，重复的 pos 在真机里本来就出现过（`5 条同 t 对`都重复写 pos），
说明客户端不是"能省就省"，而是这份 delta 编码规则就是这么定的。

### 1.3 保活（keepalive）有三档，互相嵌套

```
1473 = {t, slot, flag=1, 4.5, scale}
1505 = 1473 | bit5        → 多写一个 r2="0,0,0"
1533 = 1505 | bit2|3|4    → 再把 pos,r0,r1 也写成 "0,0,0"
```
`1505-1473=32`（bit5）、`1533-1505=28`（bit2|3|4），正好是位差。
三者语义相同：**本 chunk 不新摆，只承认"这个 slot 还活着"**。

## 2. 规律验证结果

| 规律 | 2steps | valut | dawn | 合计 |
|---|---|---|---|---|
| R0 popcount == 字段数 | ✓ | ✓ | ✓ | 53/53 |
| R0b 每 chunk plac ≤ 4 | ✓(4) | ✓(4) | ✓(4) | ✓ |
| R1 1505/1533.slot == 上一 chunk cage slot | 1/1 | 3/3 | 3/3 | **7/7** |
| R2 255.slot 有对应实例或指向下一段 cage | 2/2 | 3/3 | 3/3 | **8/8** |
| R3 同刻（取消 + 二次放置）传送 | 1 | 2 | 3 | **6 次** |
| R4 保活（重复 1407 同 slot 同 pos） | 无 | ✓ | ✓ | 2/3 |
| R5 玩家位移紧跟传送 chunk | 无 | ✓ | ✓ | 2/3 |

- 2steps 的 R4/R5 不成立，是因为那份留影**只动摆件、录制者没站上去**，属于场景差异。
- R1 是本次交叉验证**最强**的规律：7/7。

---

## 3. dawn 的传送过程（3 次）

```
c0  1407 cage slot89 @ (66.44,-0.79,449.48)     t=1.09
    191 cancel -pos                              t=2.63  ┐ 同刻
    191 move seq（不点名）t=2.63                          ┘ = 传送
c1  1533 slot89 全零 flag=1                      t=0.01   ← 续租 slot89（keepalive 最啰嗦的一档，见 §1.3）
    seqs.sse=[7,0.02,89]
    → 玩家 Δ253（c0 67,1,451 → c1 55.8,0.93,198.97）

c2  1407 cage slot92 @ (55.68,-0.47,198.15)      t=0.8
    191 cancel -pos                              t=2.12  ┐ 同刻
    255 move seq slot89                          t=2.12  ┘ = 传送
    191 cancel -pos                              t=2.42
c3  （无 plac）  → 玩家 Δ478（55.8,0.93,198.97 → 154,102,-258）

c4  （无 plac）
c5  1407 cage slot102 @ (152.79,100.52,-265.82)  t=2.97
c6  1505 seq slot102 @ "0,0,0" flag=1            t=1.25
    255 move seq slot89                          t=0
    191 cancel -pos                              t=0.39
c7  1407 cage slot89 @ (412.06,114.34,-20.52)    t=1.23
    191 cancel -pos                              t=2.11  ┐ 同刻
    191 move seq                                 t=2.11  ┘ = 传送
    191 cancel -pos                              t=2.4
c8  （无 plac）  → 玩家 Δ222

c9  1407 chest slot98 @ (215.77,3.47,-40.89)     t=2.83   ← 用 Chest 也行
c10 1505 seq slot98 @ "0,0,0" flag=1             t=1.62
    255 move seq slot89                          t=0
```

---

## 4. 新发现（必须写进脚本）

### 4.1 chunk 可以完全没有 plac

dawn 的 c3/c4/c8 **没有 `plac` 字段**（只有 `phdr/sts/shts/ofts/flam`）。
对应 README 说的"通过 3.5 空间放置的物品，只有一个 chunk 记录放置，下个 chunk 为空"。

→ 脚本要支持"某些 chunk 不写 plac"。

### 4.2 新增字段 `flam` / `emo` / `anms`

dawn 每 chunk 都有 `flam: [[7,0,93,true]]`，c1 还有 `emo`。
→ 脚本**不要碰这些字段**（原样透传）。

### 4.3 slot 会复用

dawn c7 又用回了 slot 89（c0/c1 用过）。说明 slot 是"实例号池"，回收后重用，
不是全局唯一递增。

### 4.4 传送段的 255 有两种指向

- **指向已存在的音乐台实例**（dawn c2/c6/c10：slot 89）
- **提前点名下一段要放的笼子**（valutbat c1/c5、2steps c1：slot 90/94/91）

→ 脚本要区分：移动音乐台用 `255 seq slot=<seq slot>`；
预置下一段笼子用 `255 cage slot=<new slot>`。

### 4.5 chest 与 cage 行为一致

dawn c9 用 `PuzzleChest`，和 cage 完全同构。

---

## 5. 对 v11 方案的影响

原方案基本成立，补充 3 点：

1. **新增 keepalive 条目**（`1473`/`1505`/`1533` 三档，见 §1.3）：`[1505, t, "0,0,0", slot, 1, 4.5, SCALE]` 是最常用的一档
2. **支持空 chunk**（不写 plac 字段）
3. **`flam`/`emo`/`anms` 原样透传**，不要删

其余（1505 沿用 cage slot、255 带 slot、同刻 cancel+二次放置、保活、scale=1.01、
slot 从 89/90 起、每 chunk ≤4）全部保留。

---

## 6. 补充样本：`real_valut_bat.ndjson`（10 chunk，**2 名玩家**）

UGC `<UGC-B>/<UGC-C>`，20686 B，10 chunk，`plyr` 长度 **2**。

### 6.1 【更正】plac 不是缺失，是挂在第 2 名玩家身上

之前写成"全部 10 个 chunk 都没有 plac"，那是因为只读了 `plyr[0]`。实际：

| chunk | p0（录制者） | p1（摆件者） |
|---|---|---|
| 0 | 无 plac | `1407,191,190,191` |
| 1 | 无 plac | `1407` |
| 2 | 无 plac | `1473,254,191` |
| 3 | 无 plac | `1407` |
| 4 | 无 plac | `1407,191,190,191` |
| 5 | 无 plac | `1407,1` |
| 6 | 无 plac | `1407,191,254,191` |
| 7 | 无 plac | `1407,191,254` |
| 8 | 无 plac（但有 seqs） | `1473` |
| 9 | 无 plac | `1407` |

**"整份留影可以完全没有 plac" 这条结论本身仍然成立**，但证据要换成 dawn 的 c3/c4/c8
（那三个 chunk 是真的空）。real_valut 只能证明"某个玩家可以整份没有 plac"。

> 对脚本的影响：`forgeBody` 只改写 `plyr[0]`。遇到 `plyr>1` 的报文，必须把其余玩家的 `plac` 清空，
> 否则会把原留影的摆件一起带上去。

### 6.2 `seqs` 的真正触发条件

42 个 (chunk, 玩家) 组合统计：

| 有 keepalive(1505/1473/1533) | 有 SS 二次摆件 | seqs 非空 |
|---|---|---|
| ✓ | ✓ | ✓ |
| ✓ | ✗ | ✓（valut c5、dawn c1 的 1533、real_valut c8p1） |
| ✗ | ✓ | ✓（2steps c2、dawn c0/c2/c7、valut c4、real_valut c0/c4/c6/c7） |
| ✗ | ✗ | ✗（全部空 chunk 与纯摆件 chunk） |

即 **`seqs` 非空 ⟺ (有 keepalive) 或 (有 SS 二次摆件)**。
唯一例外：`real_valut` c8 的 p0，没 plac 却有 seqs（1/42）。

所以：
- ✓ "有 1505 → 必有 seqs"
- ✗ "有 seqs → 必有 1505"（反例：dawn c0 只有 SS；real_valut c8 只有 1473）
- ✗ "有 seqs → 必有 SS"（反例：valut c5、dawn c1、real_valut c8p1）

### 6.3 `anms` 是独立字段

c6 `anms:[[9,0.13,1]]`，c9 `anms:[[9,3.04,1]]`，与 plac 无关。脚本原样透传即可。

### 6.4 `phdr` 的字段会变

本包 `phdr = {twbc,wbc,ecm,ec,it=2,e,in,id}`，而转让包是 `it:255`、无 `in`。
→ 脚本**不要重写 phdr**。

### 6.5 `sts[0]` 长度会变

本包 sts[0] 有 4/6/7/8 项（`[4207,pos,dir,dir2,quat,0,0,1]` 之类），与玩家和 chunk 都有关。
→ 脚本不要假设固定长度。

---

## 7. 传送 chunk 的全量普查（15 个）

判定：chunk 里出现 **空 name 的取消 entry** 或 **name="SequencerStation" 的二次摆件**，即为传送 chunk。

| 文件 | chunk | 首条 | slot | 上一块摆放的 slot |
|---|---|---|---|---|
| 2steps | c1 | keepalive `1505` | 90 | 90 ✓ |
| 2steps | c2 | place `1407` | 91 | — |
| valut | c1 | keepalive `1505` | 92 | 92 ✓ |
| valut | c4 | place `1407` | 90 | — |
| valut | c8 | keepalive `1505` | 94 | 94 ✓ |
| dawn | c0 | place `1407` | 89 | — |
| dawn | c2 | place `1407` | 92 | — |
| dawn | c6 | keepalive `1505` | 102 | 102 ✓ |
| dawn | c7 | place `1407` | 89 | — |
| dawn | c10 | keepalive `1505` | 98 | 98 ✓ |
| real_valut | c0 | place `1407` | 90 | — |
| real_valut | c2 | keepalive `1473` | 97 | 97 ✓ |
| real_valut | c4 | place `1407` | 90 | — |
| real_valut | c6 | place `1407` | 93 | — |
| real_valut | c7 | place `1407` | 91 | — |

**9 : 6（1407 占 60%）。**

### 7.1 两种首条不是两种风格，是"本块摆没摆笼子"

- **本块新摆 cage** → 首条 `1407`，cancel 的 t **晚于** place（Δ 0.20~1.73）。
- **沿用上一块的 cage** → 首条 `1505/1473`，`slot` **6/6 等于上一块摆放的 slot**，
  且 cancel/二次摆件的 t 反而**早于** keepalive 的 t（keepalive 0.09~2.4，cancel 0~0.39）。

传送本体永远是那一对 **`191 ""（取消） + 191/255（二次摆件）`，同 t**，两种形式都没有变化。

### 7.2 对 v11 的结论：`hopBase` 按"前面有没有 carry chunk"自动选

```
carryChunks > 0  → hop 用 1505 延续（cage 已在前面的 carry chunk 摆好）
carryChunks = 0  → hop 用 1407 现摆（本块就是首块）
```

这就是 `hopBase: 'auto'` 的规则；`'place' / 'cont'` 保留为强制覆盖。

---

## 8. v11 的改动（本轮）

1. `hopBase` 默认 `'auto'`：有 carry → `1505` 续租，无 carry → `1407` 现摆。
2. carry chunk 改成 **`1407` + 1~2 次重复摆放（`[1,t]`）**，间隔随机、受 `chunkTimeMax=3.9` 约束
   （真机采样最大 t=3.82）。原来把 `[1,t]` 当"心跳"是错的。
3. `1505` 分支的 cancel 改用**笼子的绝对位置**（原来漏了 `offset1`）。
4. t 的前后关系对齐真机：`1407` 打头时 `cancel.t > place.t`；`1505` 打头时 `cancel.t < keepalive.t`。
5. `forgeBody` 遇到 `plyr>1` 时清空其余玩家的 `plac`/`seqs`（real_valut 就是这种包）。
6. 自测从 8 项扩到"两种 base 形式 × 7 项 + 2 项全局"，全部通过。

---

## 9. v11 参数整理（第二轮）

纯代码结构，没有新样本：

1. **`secondLift` 删除** —— 它就是 `propOffsets.*.offset2`，二次摆件抬高统一取
   `O = P2 + offset2 + R·(-P1·scale)`，默认 `[0,1.5,0]`。
2. **道具固定参数内联** —— `4.5`、`"1.01,1.01,1.01"`、掩码 `1407/1505/191/255`、
   flag `1/0` 全部直接写在 `placeEntry / contEntry / cancelEntry / moveEntry /
   moveSlotEntry` 里，`CFG` 不再有 `propF8 / propScale / placeId / contId /
   actId / actSlotId / cancelTail / moveTail / contFlag` 这些项。
3. **`cagecarry` / `chestcarry` 恢复**（v9 同款）：`META` 里加回来，
   `propKeyOf()` 把它们映射到 `cage` / `chest`；`buildPlan` 里摆完 carry chunk 后
   `continue`，**不传送**，`slot` 也不推进（这样下一段 1505 仍指向这一块摆的笼子）。
4. **一次摆件也用点位 hash 的 Y 转角** —— 抽了 `yawForPoint()`，
   `yaw = baseEuler[1] + hash×360`（`yawFullRange` 关掉时改为 ±`rotJitterDeg`），
   `baseEuler[1]` 以前是被忽略的。
   旋转只进 basis，**一次摆件的位置恒为 `p1 + offset1`（世界空间相加），与转角无关**。

自测从 21 项覆盖到：popcount、每块 ≤4 条、同刻、t 前后关系、hop 首条形式、
1505 slot 连续、carry 重复次数、mask 白名单、hash 稳定、Y 转角区分度、
位置与旋转无关、offset2 抬高、cagecarry/chestcarry 行为。40 轮压测全过。

