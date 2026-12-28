# 留影脚本基础说明

本文档整理 `src/recording/` 下当前留影改写脚本的基础用法与关键概念。

---

## 当前入口

| 脚本 | 适用版本 | 说明 |
|---|---|---|
| `sky_recording_forge_v11.js` | 国际服 0.35.6 (build 433304) | 当前国际服主脚本 |
| `sky_recording_forge_v9_cn.js` | 国服 0.16.9 (build 431979-obt_77172_netease_CN) | 当前国服主脚本 |
| `sky_host.py` | — | 连接设备、加载脚本、管理配置 |

`sky_host.py` 会根据前台应用名自动选择脚本：应用名包含“光”时使用国服脚本，否则使用国际服脚本。

---

## 配置

配置文件位于 `src/recording/configs/*.txt`。

示例：

```text
1,1,1,chest
2 2 2
plyr0:
4,4,4,cage
5 5 5
```

- 坐标可以是逗号或空格分隔。
- `cage` / `chest`：从该点位传送。
- `cagecarry` / `chestcarry`：只摆件、不传送。
- `noplace`：整段跳过。
- `plyrN:` 之后的配置只作用于对应玩家。

---

## plac 条目关键概念

真实抓包中的 `plac` 条目是掩码编码格式。掩码的 popcount 等于后续字段数。

| 掩码 | 语义 | 字段 |
|---|---|---|
| `1` | 空 tick | `[t]` |
| `1407` | 一次摆件 | `[t, name, pos, b0, b1, b2, slot, 4.5, scale]` |
| `1505` | 音乐台延续/保活 | `[t, "0,0,0", slot, 1, 4.5, scale]` |
| `191` | 取消 / 二次摆件 | `[t, name, pos, b0, b1, b2, flag]` |
| `255` | 带 slot 的二次摆件 | `[t, name, pos, b0, b1, b2, slot, flag]` |

核心规律：

1. 每 chunk 的 `plac` 最多 4 条。
2. 传送触发条件是同一 chunk 内“取消放置”和“二次摆件”的 `t` 相同。
3. `1505` 的 `slot` 通常等于上一段 cage 的 `slot`。
4. `255` 的 `slot` 指向下一段要落位的 cage。
5. `seqs` 与 `SequencerStation` 强相关，涉及音乐台时必须写入。
6. `scale` 真机采样为 `"1.01,1.01,1.01"`，`propF8` 为 `4.5`。

更多分析见 [capture/](capture/) 目录。

---

## 自测

```bash
cd src/recording
node --check sky_recording_forge_v11.js
node --check sky_recording_forge_v9_cn.js
```

如需离线自测，可查看 `src/recording/` 中保留的历史版本脚本，或自行编写 stub。

---

## 相关文档

- [IDA_NOTES.md](IDA_NOTES.md)
- [capture/README.md](capture/README.md)
- [versions/RECORDING_V8_CN.md](versions/RECORDING_V8_CN.md)
- [versions/RECORDING_V9_CN.md](versions/RECORDING_V9_CN.md)
