# 国服 v8_cn — 加密破解 + 加密前改写方案

针对**国服（网易）`libBootloader.so`**（`<LOCAL_ROOT>

---

## 1. 国服请求加密机制（已完全破解）

### 1.1 请求体结构

国服上传请求不是明文 JSON，而是：

```json
{
  "user": "...",
  "user_id": "...",
  "session": "...",
  "chunk": 1,
  "recording_id": "...",
  "recording_data": { ... 明文 ... },
  "recording_end": 0
}
```

经过 **httpBodyHandle 回调**后变成：

```json
{ "user": "...", "body": "<base64(RC4(整个明文body))>" }
```

### 1.2 加密链路（IDA 定位）

| 组件 | 位置 | 说明 |
|---|---|---|
| **httpBodyHandle 回调** | `libBootloader+0x11EAA4C` | 上传前统一处理请求体 |
| 参数 | `x1`=请求对象(+144 是 path)，`x2`=明文 body，`x3`=长度指针 | |
| **RC4 加密** | `sub_33CA79C`（经 `sub_33CAC54` 跳转） | 标准 RC4，32 位 S 盒变体（i/j 计数器 + 256×4B S 盒 = 1032B） |
| **S 盒初始状态** | `HttpClient+0x27B0C8`（1032 字节） | 每次录制会话动态生成 → 会话间密文不同 |
| **base64 编码** | `sub_325E8DC` / `sub_325EA6C` | 标准 base64（表 `0x5f544c`） |
| SSL_write（可选观察） | `0x347FA18` | 与之前一致 |

### 1.3 关键字段

国服 `recording_data.plyr[i]` 同时有：

- **`plac`**：完整放置条目，格式**与国际服完全一致**（`[1407, t, "道具名", "x,y,z", 基矩阵×3, 变体, 4.5, "scale"]`）→ **本工具改写这里**
- `placs` / `flam`：简短状态记录（`[3,0,79]` 等）→ **保留原样**
- `sts` / `ofts` / `phdr`：保留原样

---

## 2. v8_cn forge 方案：加密前改写

```
游戏构造明文 body（含 recording_data）
   ↓
sub_11EAA4C 入口  ★★★ hook 在这里
   │   改写 recording_data.plyr[i].plac（更新长度）
   ↓
RC4 加密（sub_33CA79C）—— 客户端自己完成
   ↓
base64（sub_325E8DC）—— 客户端自己完成
   ↓
{"user":"...","body":"<base64>"} 入队发送
```

**不需要实现 RC4/base64**，客户端会加密我们改写后的明文。

### hook 参数（onEnter(args)）

| 参数 | 含义 |
|---|---|
| `args[1]` | 请求对象，`+144` = url path（C 字符串） |
| `args[2]` | 明文 body 指针（RC4 加密前） |
| `args[3]` | 长度指针（u32） |

### 指纹

`sub_11EAA4C` 前 8 字节：`a9bb7bfda90167fc`

---

## 3. 文件

- `../../archive/recording/sky_recording_forge_v8_cn.js` — 国服 forge（加密前改写版）
- 历史诊断/自测脚本未随当前版本保留；如需离线自测，请使用当前 `../../src/recording/sky_recording_forge_v11.js` 或 `../../src/recording/sky_recording_forge_v9_cn.js` 的自测入口。

```bash
node --check ../../archive/recording/sky_recording_forge_v8_cn.js
```

## 4. 备注

- 国服 `recording_data` 的 `stfs` 比国际服多一个 `"en"`（47 个字段），但本工具不碰它。
- 改写 `plac` 时 `placs`/`flam` 保持原样；若实测服务端校验 `placs` 与 `plac` 一致性，再同步生成。
- 国服 `chunk` 号在明文顶层 `chunk` 字段，forgeBody 直接使用（与国际服一致）。