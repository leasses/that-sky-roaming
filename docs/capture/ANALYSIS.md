# 真实抓包 vs forge 伪造 —— 差异分析

分析对象：
- `2 steps.har` → 重组为 `_recon/2_steps.ndjson`（3981 B，3 个 chunk）
- `valut bat.har` → 重组为 `_recon/valut_bat.ndjson`（11103 B，9 个 chunk）

两份都是**手动制作、传送验证成功、未使用脚本**的留影，通过 HAR 里的 GET `.ndjson`
（206 Range 分块）按 `Content-Range` 重组得到完整服务器存储格式。

> 注意：HAR 只抓到了**回放读取**（GET），没有抓到上传的 POST。但服务器是
> "原样存、原样返"，所以这份 ndjson 就是客户端上传内容的真实形态。

---

## 1. 结论速览

| 差异项 | 真实抓包 | forge v9/v10 | 风险 |
|---|---|---|---|
| `seqs` 字段 | 有 SequencerStation 的 chunk 必带 | **完全不写** | ★★★ 致命 |
| `1505` 条目 | 有（音乐台放置） | **不产出** | ★★★ 致命 |
| `255` 条目 | 有（带 baseId 的增量移动） | **不产出** | ★★☆ 高 |
| `1` 空 tick | 大量出现（10 次） | 有函数但**从不产生事件** | ★☆☆ 低 |
| 1407 `baseId` | 90 / 91 / 92 / 94 | **固定 78**（78+3i） | ★★☆ 高 |
| 1407 `scale` | 恒为 `"1.01,1.01,1.01"` | `"1,1,1"` | ★★☆ 高 |
| SequencerStation 出现方式 | 1505 放置 + seqs → 191/255 移动 | 直接 191 移动，无 1505/seqs | ★★★ 致命 |
| `propF8` | 4.5 | 4.5 | ✅ 一致 |
| 191-move `tail` | 0 | 0 | ✅ 一致 |
| 191-cancel `tail` | 1 | 1 | ✅ 一致 |
| `placeId` | 1407 | 1407 | ✅ 一致 |
| `sts[0]` | 6 元素（偶见 4），首值 103/20487 | 4 元素，首值 7 | ★☆☆ 低 |

---

## 2. 真实 plac 有 5 种条目，forge 只会 2 种

### 2.1 真实出现过的全部 id

```
1407, 1505, 191, 255, 1
```

### 2.2 各条目 schema（从真实数据归纳）

```
1407  放置拼图道具（10 元素）
      [1407, t, "PuzzleCage", "x,y,z", b0, b1, b2, baseId, 4.5, "1.01,1.01,1.01"]

1505  放置音乐台 SequencerStation（7 元素）★ forge 缺失
      [1505, t, "0,0,0", baseId, 1, 4.5, "1.01,1.01,1.01"]
      注意：pos 字段恒为字面量 "0,0,0"，第 5 项恒为 1

191   取消 / 回到原点（8 元素，tail=1）
      [191, t, "", "-x,-y,-z", -b0, -b1, -b2, 1]
191   移动（8 元素，tail=0；pos 为位移量，配合前面的 1505 锚点/取消链）
      [191, t, "SequencerStation", "x,y,z", b0, b1, b2, 0]

255   带 baseId 的增量移动（9 元素）★ forge 缺失
      [255, t, name, "dx,dy,dz", db0, db1, db2, baseId, 0]

1     空 tick（2 元素）★ forge 从不产出
      [1, t]
```

### 2.3 forge 实际产出

```
1407|len10  ✓ 结构对：[1407,t,name,pos,b0,b1,b2,78,4.5,"1,1,1"]   ← baseId/scale 值错
191|len8    ✓ cancel：[191,t,"",-pos,-b0,-b1,-b2,1]
191|len8    ✓ move  ：[191,t,name,dpos,db0,db1,db2,0]
```

**缺失：1505、255、1 三种条目。**

---

## 3. 最致命：SequencerStation 没有 `seqs`

真实数据里，**只要 chunk 里出现 SequencerStation（1505 或 255），该 chunk 的
`plyr[i].seqs` 必定存在**（12 个 chunk 中 6 个有 seqs，全部与音乐台相关）：

```json
"seqs": [{
  "sse": [[7, 0.36, 90, "SequencerStation"]],
  "mss": {
    "beat_count": 16,
    "states": [
      { "blocks": ["0","0","0","0"], "instr": [1,256,512,769] },
      { "blocks": ["0","0","0","0"], "instr": [1,256,512,769] }
    ]
  }
}]
```

- `sse[0] = [7, t, baseId, "SequencerStation"]`，其中 `t`/`baseId` 与同 chunk 的
  1505 条目**对得上**（例：1505 t=0.36 baseId=90 ↔ sse [7, 0.36, 90, ...]）。
- `mss` 是音乐台的实际音符数据：`beat_count=16`，2 个 state，
  `instr` 恒为 `[1,256,512,769]`，`blocks` 全 "0"。

**forge 的 `forgeBody` 只替换 `plyr[i].plac` 和 `plyr[i].sts`，从不写 `seqs`。**
一个"放了音乐台、却没有音乐数据"的留影，在真实游戏里根本不可能产生。

---

## 4. 事件顺序差异

真实 `2 steps` chunk1（传送段）：
```
1505 放置音乐台           t=0.36
191  移动音乐台到目标      t=0
191  cancel（送回原点）    t=0.67
255  移动 PuzzleCage 增量  t=1.57   baseId=91
+ seqs 音乐数据
```

forge 的 tp chunk：
```
1407 放置 PuzzleCage
191  cancel
191  移动 SequencerStation   ← 没有 1505 前置、没有 seqs
191  cancel
```

真实流程是"**先放音乐台（1505+seqs）→ 移动它 → cancel → 用 255 把笼子挪走**"；
forge 是"**放笼子 → cancel → 凭空移动音乐台 → cancel**"。

---

## 5. 静态字段指纹

| 字段 | 真实 | forge 默认 |
|---|---|---|
| 1407 baseId | 90, 91, 92, 94 | 78（78 + 3i） |
| 1407 scale | `1.01,1.01,1.01` | `1,1,1` |
| 1407 f8 | 4.5 | 4.5 ✅ |
| 1505 baseId | 90, 92, 94 | — |
| 255 baseId | 91, 90, 94 | — |
| sts[0] 长度 | 6（偶见 4） | 4 |
| sts[0] 首值 | 103 / 20487 | 7 |

`baseId` 在真实数据里是**随玩家/会话变化的 90~94**，forge 固定 78 是一个
跨账号恒定的魔数，很容易被关联。

---

## 6. 其他观察

- `chet`：真实按 chunk 递增约 4 秒（4.0, 8.0, 12.0, 16.0, 20.0, 24.07, 28.09,
  32.1, 33.67），forge 不设置（沿用客户端原值，一般没问题）。
- `phdr`：`{twbc, wbc, ecm, ec, e, it, id}`，forge 不碰 ✅。
- 可选字段：`strs`（如 `["JumpOnShoulders_1"]`）、`anms`、`photo` 只在个别行出现，
  forge 不碰也不会主动加。
- `ppsp`、`ssu`、`stid`、`ofts`、`shts` 原样保留 ✅。

---

## 7. 如果要修（建议优先级）

1. **补 `seqs`**：伪造 SequencerStation 时，同步写入 `plyr[i].seqs`
   （`sse` 的 t/baseId 与 1505 对齐，`mss` 用 beat_count=16、instr=[1,256,512,769]）。
2. **补 `1505`**：在移动音乐台之前先发一条 1505 放置条目。
3. **补 `255`**：把"传送/移动笼子"改用 255（带 baseId），而非只用 191。
4. **改 baseId**：默认值从 78 改为随机 90~94（按会话稳定）。
5. **改 scale**：默认 `"1.01,1.01,1.01"`。
6. 可选：补 `[1,t]` 空 tick 拉长时序，更接近真实节奏。

---

## 附：重组方法

HAR 里 `.ndjson` 是 206 Range 分块，按 `Content-Range: bytes a-b/total`
排序拼接、段间补 `\n`，即得完整文件。重组产物在 `_recon/`：
- `_recon/2_steps.ndjson`
- `_recon/valut_bat.ndjson`
