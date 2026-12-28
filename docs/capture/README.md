# 脱敏抓包样本

本目录包含用于研究的留影抓包样本与重组结果。样本已经过脱敏，不包含真实玩家 ID、会话令牌、UGC ID、设备标识或本地路径。

---

## 文件

```text
fixtures/
├── 2 steps.har
├── 9paint bat.har
├── dawn bat.har
├── real valut bat.har
├── valut bat.har
└── _recon/
    ├── 2_steps.ndjson
    ├── dawn_bat.ndjson
    ├── real_valut_bat.ndjson
    └── valut_bat.ndjson
```

- `*.har`：ProxyPin 导出的 HTTP Archive。
- `_recon/*.ndjson`：从 HAR 的 `206 Range` 响应中按 `Content-Range` 重组后的服务器存储格式样本。

---

## 样本说明

| 样本 | 说明 |
|---|---|
| `2 steps.har` / `_recon/2_steps.ndjson` | 手动制作、传送验证成功的留影，3 个 chunk |
| `9paint bat.har` | 与 `valut bat.har` 指向同一个 UGC，重组结果逐字节相同 |
| `dawn bat.har` / `_recon/dawn_bat.ndjson` | 多次传送样本，含 `seqs` / `flam` 等字段 |
| `real valut bat.har` / `_recon/real_valut_bat.ndjson` | 2 名玩家样本，摆件挂在第 2 名玩家身上 |
| `valut bat.har` / `_recon/valut_bat.ndjson` | 9 chunk 传送样本 |

---

## 分析文档

- [ANALYSIS.md](ANALYSIS.md)
- [ANALYSIS_CROSSCHECK.md](ANALYSIS_CROSSCHECK.md)
- [ANALYSIS_SLOT.md](ANALYSIS_SLOT.md)
- [ANALYSIS_TELEPORT.md](ANALYSIS_TELEPORT.md)

---

## 脱敏说明

所有样本在入库前均已脱敏。详见 [SANITIZATION.md](SANITIZATION.md)。
