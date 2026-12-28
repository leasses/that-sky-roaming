# 国服 v9 — 适配 0.16.9 (build 431979-obt_77172_netease_CN) 入队函数 hook

针对**国服（网易）新版本** `libBootloader.so`（`<LOCAL_ROOT>

---

## 1. 旧 hook 为什么失效

v8_cn 的 hook 点是加密回调 `sub_11EAA4C`（指纹 `a9bb7bfda90167fc`）。
0.16.9 里该指纹**全库 0 命中** —— 加密回调函数已变（新版全链路无 BL 直接调用，静态追不到）。

## 2. 新 hook 点：请求入队函数 sub_33ACF60

定位链（全部实测，详见 `../IDA_NOTES.md` §0.2 与 §5 SOP）：

```
hookBodyCopy 指纹 c36a68b800402491 → 唯一命中 0x33AB43C
  └─ HttpClient 状态机 sub_33AB280（结构偏移全部不变）
       ├─ kSendingBody 直接从 entry+0xCC4 发 body → 加密在"构建期"完成
       └─ 同区扫 "LDR X,[X,#0x660] + BLR" 模式
            └─ 命中入队函数 sub_33ACF60 @ 0x33AD2CC
                 （与旧版入队 sub_330EF50 逐指令同构：
                   X27=[X26+0x660] 回调、X23=[X26+0x670] 上下文、
                   X2=[X21+0x610] 明文 body、BLR X27）
```

**参数布局（onEnter(args)）**：

| 参数 | 含义 |
|---|---|
| `args[0]` | HttpClient 上下文 |
| `args[1]` | URL 字符串对象，**+0x90 = url path**（C 字符串，与旧版 httpBodyHandle 的 +144 巧合一致） |
| `args[2]` | 请求项：**+0x610 = 明文 body 指针**（★ 加密前），**+0x618 = 明文 body 长度**（u32） |

**指纹**：`sub_33ACF60` 前 8 字节 `fd7bbaa9fc6f01a9`（`STP X29,X30,[SP,#-0x60]!`）

## 3. 为什么这个站点可行

```
游戏构造明文 body（含 recording_data）
   ↓
sub_33ACF60 入口  ★★★ hook 在这里
   │   改写 [args[2]+0x610] 明文 recording_data + 更新 +0x618
   ↓
memcpy body → entry+0xCC4
   ↓
BLR X27 加密回调（RC4 + base64）—— 客户端自己完成
   ↓
状态机从 entry+0xCC4 发出
```

与 v8_cn 方案完全等价：仍在加密前改明文，客户端自己加密。**不需要实现 RC4/base64**。

## 4. 与 v8_cn 的差异

| 项 | v8_cn | v9 |
|---|---|---|
| hook 函数 | sub_11EAA4C（加密回调） | **sub_33ACF60（入队函数，回调前最后明文站点）** |
| 偏移 | 0x11EAA4C | **0x33ACF60** |
| 指纹 | a9bb7bfda90167fc | **fd7bbaa9fc6f01a9** |
| args[2] | 明文 body 指针直接给 | 需 `reqItem.add(0x610).readPointer()` 解引用 |
| body 长度 | args[3] 指针 | `reqItem.add(0x618).readU32()` |
| 路径 | reqObj+144 | **urlObj+0x90**（防御式：失败则扫 URL 对象找 `/service/recording`） |
| SSL_write | 0x347FA18 | **未定位**（错误表运行时填充，func 码静态全 0；观察点默认关） |
| 其余 | — | **完全不变**（分玩家配置 / 条目构造 / 状态机 / RPC） |

## 5. 验证

```bash
node --check ../../src/recording/sky_recording_forge_v9_cn.js
```

自测覆盖：hook 挂载（指纹匹配）、recording 请求识别、plac 替换（1407 条目）、
长度字段同步（333 → 418B）、非 recording 路径零改写。

## 6. 备注

- body 缓冲按原长度分配；改写变长时打 warn（`改写后变长`）。正常配置下
  plac 条目长度与原记录相近，不会溢出；若实测变长溢出，再考虑提前扩容。
- 加密回调本体（RC4 S 盒）未再定位 —— 不影响改写方案；如需观察 SSL 流量，
  动态 hook `0x33AD2CC` 处的 `BLR X27` 拿回调地址可补 SSL_write 观察点。
- `scan_*.py` 系列脚本是本次定位过程的可复现工具（指纹扫描 / ADRP 引用 /
  RELA 解析 / 回调模式扫描），下次版本更新可照 `../IDA_NOTES.md` §5 SOP 重跑。