# 光遇 libBootloader.so 逆向定位手册（IDA）

> 目的：**版本更新后 10 分钟内重新找到所有关键偏移**。
> 适用：国际服 / 国服（网易）`libBootloader.so`（arm64-v8a，已 strip，OpenSSL 静态链接）。
>
> 本文所有数字都经过实测验证；标 ⚠ 的是我踩过的坑。

---

## 0. 速查表（TL;DR）

### 0.1 国际服（Sky: Children of the Light）

| 版本 | 文件大小 | `Content-Length` 唯一 xref | `hookBodyCopy` | hook 指纹 | `SSL_write` |
|---|---|---|---|---|---|
| 0.29.x | — | `0x28A7414`（sub_28A6814） | `0x28A69BC` | `e8430091f8830091` | `0x29F7CA8` |
| 0.35.0 (423272) | — | — | `0x2994F90`（sub_2994E18） | `830240b9e0833691` | `0x2AE6568` |
| **0.35.6 (433304)** | 51,289,488 | `0x2A2A530`（sub_2A2A398） | **`0x2A2A510`** | **`830240b9e0833691`** | **`0x2B7C848`** |

**请求对象布局（0.29 → 0.35.6 从未变过）**

```
req = X20 - 0xC9C4          // hook 时 X20 指向 length 字段
req + 0x1C4   → 请求行 + headers（NUL 结尾字符串）
req + 0x9C4   → body 缓冲区（容量 0xC000 = 49152）
req + 0xC9C4  → body 长度 u32   ← LDR W3,[X20] 读的就是它
```

### 0.2 国服（网易）

| 项 | 值 |
|---|---|
| 文件大小 | 67,475,200 |
| `ssl/ssl_lib.c` 字符串 | `0x617A7D` |
| `Content-Length` 字符串 | `0x66A6F3`（唯一 xref @ `0x330D448`） |
| **HttpClient 状态机** | `sub_330D270`（size 0x1CB4） |
| **hookBodyCopy** | **`0x330D42C`**（`LDR W3,[X22,X8]`，X8=0xFC94） |
| hook 指纹 | `c36a68b800402491` |
| 请求项取法 | `X22 = entry + 0x30` → `req = X22 - 0x30` |
| header | `req + 0x4C4` = `X22 + 0x494` |
| body | `req + 0xCC4` = `X22 + 0xC94` |
| body 长度 | `req + 0xFCC4` = `X22 + 0xFC94` |
| body 容量 | `0xF000` |
| 请求项步长 | `0x8A5A8`；`entry = a1 + 0x230 + idx*0x8A5A8` |
| `SSL_write` | `0x347FA18`（指纹 `ff8300d1fd7b01a9`，与国际服相同）<br>⚠ 国服该函数 `ERR_put_error` 的 **func 码是 223**，而国际服正统 SSL_write 是 **208**；国服构建改过码表。判定以「**被游戏 TLS 写封装 `sub_33C7580` 调用**」为准（详见 §2 手法 B） |
| `ERR_put_error` | `sub_353F3CC`（参数：lib=20, func, reason, file, line） |
| **httpBodyHandle（加密前钩子）★** | **`0x11EAA4C`**（指纹 `a9bb7bfda90167fc`） |
| RC4 加密 | `sub_33CA79C`（经 `sub_33CAC54` JUMPOUT） |
| RC4 S 盒初态 | `HttpClient + 0x27AF48`（十进制 2600776，1032 字节） |
| base64 编码 | `sub_325E8DC` / `sub_325EA6C`（表 `0x5F544C`） |
| 请求入队 | `sub_330EF50`（加密回调 `[obj+0x660]`、上下文 `[obj+0x670]`） |
| HttpClient worker 入口 | `sub_33E1430`（回调 `[v9+16]`） |
| `recording_data` 字符串 | `0x685A33`（xref 集中在 `0x11C76CC`~`0x11C9240`） |
| create / update URL | `0x656329` / `0x6913A0` |

**国服 0.16.9（build 431979-obt_77172_netease_CN，67,475,200→实际 0x40D0700 ≈ 67.5MB）实测**：

| 项 | 旧版 | **0.16.9 新版** |
|---|---|---|
| hookBodyCopy 指纹 `c36a68b800402491` | `0x330D42C` | **仍唯一命中 `0x33AB43C`**（状态机 `sub_33AB280`） |
| 状态机 | `sub_330D270` | `sub_33AB280`（步长 0x8A568、entry+0x230、header +0x494、body +0xCC4、len +0xFC94、容量 0xF000 **全部不变**） |
| httpBodyHandle `a9bb7bfda90167fc` | `0x11EAA4C` | **0 命中（函数已变）** |
| **★ 新 hook 点：请求入队函数** | — | **`sub_33ACF60`**（指纹 `fd7bbaa9fc6f01a9`） |
| 新 hook 参数 | — | `x0`=HttpClient，`x1`=URL 字符串对象（**+0x90**=path），`x2`=请求项（**+0x610**=明文 body 指针，**+0x618**=长度） |
| `recording_data` 字符串 | `0x685A33` | `0x6A2774`（无 ADRP/RELA 直接引用——新版字符串寻址变化，别再指望扫引用） |
| URL getter | — | create_url getter `0x120539C`、请求 JSON 构造器 `sub_12053D8`（`recording_id`/`recording_data` 键在此） |
| SSL_write | `0x347FA18` | **未定位**（错误表运行时填充，func 码静态全 0；ssl_lib.c 错误簇平移到 0x351Exxx） |

⚠ **0.16.9 定位教训**：
- 新版全链路**无一条 BL 直接调用**（getter/构造器/状态机/入队全是间接调用），静态追调用链死路；
- **`"body"` 独立字符串（`0x55E6AC`）的 ADRP 引用唯一命中 `0x11AEC8`** 附近的反序列化函数——不是加密回调，别被带偏；
- **`"plyr"` 字符串（`0x69193D`）引用唯一在 `0x271D160`**——是通用 JSON 库，不是上传路径；
- **正解**：hookBodyCopy 指纹定位状态机 → 状态机 kSendingBody 直接从 `entry+0xCC4` 发 body（说明加密在构建期）→ 在状态机同区扫 `LDR X,[X,#0x660]` + `BLR` 模式 → 命中入队函数 `sub_33ACF60`（`0x33AD2CC` 处 `LDR X27,[X26,#0x660]`→`BLR X27`，与旧版入队 `sub_330EF50` 结构逐指令一致）。

### 0.3 证书校验补丁点（`patch_ssl.py` 用）

| 版本 | `SSL_CTX_set_verify` | `SSL_set_verify` | 指令字节（两者跨版本不变） |
|---|---|---|---|
| 国际服 0.35.0 (423272) | `0x2AE5790` | `0x2AE7E60` | `01 60 05 b9…` / `01 60 01 b9…` |
| **国际服 0.35.6 (433304)** | **`0x2B7BA70`** | **`0x2B7E140`** | 同上 |

补丁方式：首字节 `0x01`(W1) → `0x1F`(WZR)，即 `STR WZR,[X0,#imm]` 强制 `verify_mode = 0`。

**唯一可用的 8 字节搜索模式**（4 字节会有假阳性：实测 `1f6001b9` 有 5 处巧合）：

```
SSL_CTX_set_verify :  01 60 05 b9  42 00 00 b4      (STR W1,[X0,#0x560] ; CBZ X2)
SSL_set_verify     :  01 60 01 b9  02 c8 00 f9      (STR W1,[X0,#0x160] ; STR X2,[X0,#0x190])
```

---

## 1. 基础准备

### 1.1 加载

```
IDA 加载 libBootloader.so → arm64 → 全部默认勾选 → 等待自动分析完成
imagebase = 0x0（普通 ET_DYN，无重定位基址偏移）
```

**已知路径**

| 版本 | 路径 |
|---|---|
| 国际服 0.35.6 | `<LOCAL_ROOT> (433304).apk\lib\arm64-v8a\libBootloader.so` |
| 国际服旧版 | `<LOCAL_ROOT> |
| 国服（网易） | `<LOCAL_ROOT> APK） |

⚠ **坑 1**：IDA 里段名全显示成 `____...____.note.gnu.build_id`，这是段名表损坏，**不影响分析**，忽略即可。

⚠ **坑 2**：文件很大（50~67MB），`strings` 缓存可能没建好。直接查字符串用 Python grep，比 IDA 快得多。

### 1.2 ELF 文件偏移 ↔ 虚拟地址（最重要的一步）

**所有 hex 搜索拿到的都是文件偏移，必须先换算成 vaddr 才能喂给 IDA。**

```python
import struct
d = open("libBootloader.so", "rb").read()

phoff     = struct.unpack_from("<Q", d, 0x20)[0]
phentsize = struct.unpack_from("<H", d, 0x36)[0]
phnum     = struct.unpack_from("<H", d, 0x38)[0]

segs = []
for i in range(phnum):
    o = phoff + i * phentsize
    t, fl = struct.unpack_from("<II", d, o)
    if t != 1:                      # 只要 PT_LOAD
        continue
    off, va, pa, fsz, msz, al = struct.unpack_from("<QQQQQQ", d, o + 8)
    segs.append((off, va, fsz, fl))
    print("LOAD off=0x%x vaddr=0x%x filesz=0x%x flags=%d" % (off, va, fsz, fl))

def o2v(o):                         # file offset -> vaddr
    for off, va, fsz, _ in segs:
        if off <= o < off + fsz:
            return va + (o - off)

def v2o(v):                         # vaddr -> file offset
    for off, va, fsz, _ in segs:
        if va <= v < va + fsz:
            return off + (v - va)
```

实测段布局：

| 版本 | .text(exec) 段 | 换算关系 |
|---|---|---|
| 国服 | `off=0xF4A000 vaddr=0xF4E000` | **`vaddr = off + 0x4000`** |
| 国际服 0.35.6 | `off=0xD0E000 vaddr=0xD12000` | **`vaddr = off + 0x4000`** |

⚠ **坑 3（我犯过最严重的错）**：搜索结果直接当 vaddr 用，导致在 IDA 里查到完全无关的函数。
**永远先 `o2v()` 再查。** 验证技巧：`readByteArray` 读出来应该是指令（`d1/a9/91/94/b9` 开头），不是乱码。

---

## 2. 核心技术手法（8 种，按可靠性排序）

### 手法 A：指纹直接扫描 ★★★★★（最优先）

**这是跨版本最可靠的手段。** `hookBodyCopy` 的 8 字节指纹在 0.35.0 → 0.35.6 完全没变。

```python
pat = bytes.fromhex("830240b9e0833691")   # LDR W3,[X20] ; ADD X0,SP,#...  （国际服）
# 国服用: "c36a68b800402491"  -> LDR W3,[X22,X8] ; ADD X0,X0,#0x910
hits = []
s = 0
while True:
    i = d.find(pat, s)
    if i < 0: break
    hits.append(o2v(i)); s = i + 1
print(hits)     # 0.35.6 实测：只有 1 处 -> 0x2A2A510  ★唯一命中即答案
```

**实测结论**：
- 国际服 `830240b9e0833691` 在 0.35.6 全库**只出现 1 次**，位置就是 hook 点。
- 国服 `c36a68b800402491` 同理。
- 指纹在所有含 build 里都唯一 ⇒ **优先用指纹，找不到再走下面的流程**。

### 手法 B：错误文件字符串 + 函数签名（找 SSL_write）★★★★★

OpenSSL 静态编进 so（`libssl.so` 是空的），**没有导出符号**，只能靠错误机制定位。

```python
i = d.find(b"ssl/ssl_lib.c")        # 国服 0x617A7D / 国际服 0x542542
```

然后 IDA 里 `xrefs_to(该地址)`，会得到 40~50 个候选函数（ssl_lib.c 里每个带错误路径的函数都引用它）。

**筛选三步**：
1. 看签名：`SSL_write` 是 `int(SSL*, const void*, int)`，即 `(a1, a2, a3)` 三参数；
2. 看错误调用：函数里应有 `ERR_put_error(20, func, reason, "ssl/ssl_lib.c", line)`；
3. 看内部调用：`SSL_write` 调 `ssl_write_internal`，后者通过 `s->method + 56` 间接调 `ssl3_write`。

实测对照：

| 版本 | 函数 | func | reason | line | 结论 |
|---|---|---|---|---|---|
| 国服 | `sub_347FA18` | 223 | 271 | 1781 | SSL_write 候选 |
| 国际服 0.35.6 | `sub_2B7C288` | 223 | 271 | 1781 | SSL_write 候选 |
| 国际服 0.35.6 | **`sub_2B7C848`** | **208** | 271 | **1972** | **SSL_write ✓** |

⚠ **坑 4**：**func 码 208 = `SSL_F_SSL_WRITE`，223 是另一个（early_data 系）**。
判定口诀：**先看调用者** —— `SSL_write` 会被"应用层 TLS 发送封装"调用：

```
国服   : sub_347FA18  ← sub_33C7580    （游戏 TLS 写封装，0x718 字节）
intl   : sub_2B7C848  ← sub_2AAD408    （薄封装 0x90 字节，调 SSL_write 后查 SSL_get_error）
```

`sub_2AAD408` 结构（国际服 0.35.6）就是判据本身：
```c
v4 = SSL_write(*v3, a2, a3);        // 0x2aad440
v7 = SSL_get_error(*v3);
if (v7 == 2 || v7 == 3) return 0;   // WANT_READ / WANT_WRITE
if (v7) return -1;
return v4;
```

### 手法 C：`Content-Length` 唯一引用（找 HttpClient）★★★★★

HttpClient 里 `Content-Length` 全程序**只被引用一次**，这是最干净的锚点。

```python
# 1. 找到字符串（注意可能有 2 处，取被代码引用的那个）
i = d.find(b"Content-Length")
o2v(i)

# 2. IDA: xrefs_to(vaddr)  -> 得 sub_XXXXXXX（HttpClient 状态机）
# 3. 反编译 / 反汇编，寻找 "读 body 长度算 Content-Length" 的三连：
#      LDR  W3, [X20]        ← ★ hook 点
#      ADRL X2, "%d"
#      BL   snprintf
#      ADD  X0, X1, #0x1C4   ← header 缓冲区偏移
#      ADRL X1, "Content-Length"
```

实测：

| 版本 | `Content-Length` | 状态机 | 三连位置 | hook 点 |
|---|---|---|---|---|
| 国服 | `0x66A6F3` | `sub_330D270` | `0x330D42C`~`0x330D45C` | **`0x330D42C`** |
| intl 0.35.6 | `0x58A86A` | `sub_2A2A398` | `0x2A2A510`~`0x2A2A540` | **`0x2A2A510`** |

国服那段的原始汇编（用于理解结构）：
```
0x330d420: MOV W8, #0xFC94
0x330d42c: LDR W3, [X22, X8]      ; W3 = body 长度        ★
0x330d434: ADRL X2, "%d"
0x330d43c: BL   snprintf          ; snprintf(buf,16,"%d",W3)
0x330d444: ADD X0, X22, #0x494    ; header 缓冲区
0x330d448: ADRL X1, "Content-Length"
0x330d454: BL   add_header
0x330d45c: BL   追加 "\r\n\r\n"
```

### 手法 D：结构体偏移反推（确认 header/body/len 三偏移）★★★★

从状态机反编译里找三处 `ADD Xn, Xbase, #imm`：

```c
// 国际服 0.35.6（sub_2A2A398）
ADD X20, X0, X8      ; X8=0xC9C4  -> length
ADD X0, X25, #0x1C4  ; header
ADD X8, X25, #0x9C4  ; body
// 国服（sub_330D270）
ADD X22, X25(entry), #0x30
ADD X0,  X22, #0x494 ; header = X22+0x494
ADD X22, #0xCC4      ; body   = entry+0xCC4 = X22+0xC94
```

**验证法 1（偏移自洽，最强的静态自检）**：

```
maxBody  ==  len偏移 − body偏移
国际服： 0xC9C4 − 0x09C4 = 0xC000   ✓
国服  ： 0xFCC4 − 0x0CC4 = 0xF000   ✓
```

只要这三个数满足这个关系，基本可以确定全对。**下次更新优先验证这一条。**

**验证法 2（运行时）**：hook 后读 header 缓冲区，应以 `"POST /service/recording/... HTTP/1.1"` 开头；
读 body 长度应等于请求头里 `Content-Length` 的值。

### 手法 E：ADRP + ADD 扫描（找字符串/表的代码引用）★★★★

搜 `LEA` 等价物。**注意 ADRP 掩码**：

```python
def find_xrefs(d, target, seg_start, seg_end):
    """返回 [(file_offset, target_vaddr)]，target 为 data vaddr"""
    tpage = target & ~0xFFF
    tlow  = target & 0xFFF
    out = []
    for fo in range(seg_start, seg_end - 8, 4):
        insn = struct.unpack_from("<I", d, fo)[0]
        if (insn & 0xFF000000) != 0x90000000:      # ADRP（★必须 0xFF，我一开始用 0x9F 出了 268 个误报）
            continue
        rd     = insn & 0x1F
        imm    = (((insn >> 5) & 0x7FFFF) << 2) | ((insn >> 29) & 0x3)
        if imm & 0x100000:
            imm -= 0x200000
        pc     = (fo + 0x4000) & ~0xFFF              # 注意 pc 要用 vaddr 的页基址
        if pc + (imm << 12) != tpage:
            continue
        nxt = struct.unpack_from("<I", d, fo + 4)[0]
        if (nxt & 0x7F000000) == 0x11000000:         # ADD Xd,Xn,#imm12
            rn, rd2 = (nxt >> 5) & 0x1F, nxt & 0x1F
            if rn == rd2 and ((nxt >> 22) & 3) == 0 and ((nxt >> 10) & 0xFFF) == tlow:
                out.append(fo)
    return out
```

⚠ **坑 5**：掩码写成 `0x9F000000` 会把 `LDR/ADD` 等误判成 ADRP（我因此得到 268 个假命中）。
**必须 `0xFF000000 == 0x90000000`**，并且要用下一条 ADD 的 imm12 做二次校验。

### 手法 F：`MOVZ + MOVK` 扫描（找常量）★★★

用于找结构体步长、magic number 等。

```python
def find_u32_const(d, val, seg_start, seg_end):
    lo, hi = val & 0xFFFF, (val >> 16) & 0xFFFF
    for rd in range(31):
        for base_op1, base_op2 in ((0x52800000, 0x72A00000),   # 32-bit MOVZ/MOVK
                                   (0xD2800000, 0xF2A00000)):  # 64-bit
            pat = struct.pack("<II", base_op1 | (lo << 5) | rd,
                                       base_op2 | (hi << 5) | rd)
            ...搜索...
```

实战：`0x8A5A8`（国服请求项步长）就是这样找到的 → 7 处命中都在 HttpClient 区域。

⚠ **坑 6**：搜常量会撞到 dlmalloc 等分配器（它们也用类似常量）。**命中位置必须落在预期区域内**才算数。

### 手法 G：错误函数名表（确认 func 码 ↔ 函数名）★★★

OpenSSL 的 `ERR_STRING_DATA` 表：`{char* str, int* code_ptr, 0x403}`，每 24 字节一项。

```python
# 先找字符串，再找指向它的指针，再解引用第二个字段
i = d.find(b"SSL_write"); va = o2v(i)
j = d.find(struct.pack("<Q", va))          # 表项
code = rd32(struct.unpack_from("<Q", d, j + 8)[0])
```

实测（国服 `0x49D000` 区域）：
```
0x49d000: "SSL_write"               code=0x0379faf8
0x49d018: "SSL_write_early_data"
0x49d030: "ssl_write_internal"
0x49d048: "SSL_write_ex"
0x49d060: "state_machine"
```

⚠ **坑 7**：第二个字段是**指针**不是码值；若解引用得 0，说明该字段在 `.data.rel.ro` 运行时填充，此时改用"手法 B 的调用者判据"。

### 手法 H：`STRING` / `MOV` 内联构造（找短字符串拼装）★★

短字符串（如 `"body"`）可能不存 rodata 而直接 `MOVZ/MOVK` 拼进寄存器：

```python
# "body" = 0x79646F62 ; "user" = 0x72657375
# MOVZ Xd,#lo16 ; MOVK Xd,#hi16,LSL#16
```
实测这两个在国服**都没有**命中 —— 说明国服 JSON 是用**库函数**（`sub_3350838` = 设 key/value）拼的，不是内联。学到：**先试，没有就换思路，别死磕**。

### 手法 I：SSL 校验 setter（`SSL_CTX_set_verify` / `SSL_set_verify`）★★★

这两个函数**没有任何错误路径**，所以错误串、错误表都定位不到。唯一可靠判据是**指令形状**：

```c
void SSL_CTX_set_verify(SSL_CTX *ctx, int mode, cb) {
    ctx->verify_mode = mode;                       // STR W1,[X0,#0x560]
    if (cb) ctx->default_verify_callback = cb;     // CBZ X2 ; STR X2,[X0,#0x568]
}
void SSL_set_verify(SSL *s, int mode, cb) {
    s->verify_mode = mode;                         // STR W1,[X0,#0x160]
    s->verify_callback = cb;                       // STR X2,[X0,#0x190]
}
```

**扫描代码**（注意掩码必须是 `0xFFC00000`，别锁死 imm）：

```python
def is_str_w1_x0(i): return (i & 0xFFC00000) == 0xB9000000 and (i & 0x1F) == 1 and ((i >> 5) & 0x1F) == 0
def is_str_x2_x0(i): return (i & 0xFFC00000) == 0xF9000000 and (i & 0x1F) == 2 and ((i >> 5) & 0x1F) == 0

for fo in range(exec_start, exec_end, 4):
    i = rd32(fo)
    if not is_str_w1_x0(i):
        continue
    imm = ((i >> 10) & 0xFFF) * 4
    if not is_str_x2_x0(rd32(fo + 4)):
        continue
    print("候选 0x%x  imm=0x%x imm2=0x%x  bytes=%s"
          % (o2v(fo), imm, ((rd32(fo+4) >> 10) & 0xFFF) * 8, struct.pack("<I", i).hex(' ')))
```

**0.35.6 实测结果**（198 处 `STR W1,[X0,#imm]`，其中「紧跟 `STR X2,[X0]`」只有 5 处，真正要的就 2 处）：

```
0x2B7BA70  imm=0x560  imm2=0x190  bytes=01 60 05 b9   → SSL_CTX_set_verify  ★
0x2B7E140  imm=0x160  imm2=0x190  bytes=01 60 01 b9   → SSL_set_verify      ★
```

**用 8 字节做搜索模式**（4 字节有 2~5 处假阳性，见 §0.3），这样 `patch_ssl.py` 可以完全按字节定位、跨版本通用。

⚠ **坑 12**：指令掩码写错会全灭。最初我用 `0xFFFFFC00`（把 imm12 也锁成 0）扫描，结果**一个候选都没有**，
误以为函数形式变了。正确掩码是 `0xFFC00000`（只比 opcode+Rn+Rt）。

---

## 3. 国服加密破解（最有价值的发现）

### 3.1 现象

国服上传的 body 不是明文 JSON：

```json
{ "user": "...", "body": "<base64 密文>" }
```

- base64 解码后熵 ≈ 7.83（强加密）
- 同一会话内所有请求（create/update/get/ugc）**密文前 64 字节完全相同** ⇒ 固定 IV / keystream
- 不同会话密文不同 ⇒ **S 盒按会话动态生成**

### 3.2 定位过程（关键：动态调用栈）

libBootloader 里的 `EVP_EncryptUpdate` / `EVP_EncodeBlock` **运行时从未被触发**（我先 hook 了它们，零命中）。
说明加密走的是**注册到 HttpClient 对象上的函数指针回调**。

**突破口**：hook 请求入队函数 `sub_330EF50` 里的这一句：

```asm
0x330f288: LDR X27, [X26, #0x660]   ; X27 = 加密回调函数指针
0x330f290: LDR W8,  [X21, #0x618]   ; 原始 body 长度
0x330f294: LDR X23, [X26, #0x670]   ; X23 = 回调上下文
0x330f2ac: LDR X2,  [X21, #0x610]   ; X2  = 原始 body 指针（明文！）
0x330f2b8: MOV X0, X23
0x330f2bc: BLR X27                  ; ★★ 调用加密回调
0x330f2c0: LDRSW X20, [SP, #n]      ; 返回的新长度
0x330f2d0: BL memcpy                ; 密文拷回请求项
```

Frida hook `0x330F2BC`，打印 `X27` 并解析到模块+偏移 → **`libBootloader+0x11EAA4C`**。

### 3.3 加密函数全貌

`sub_11EAA4C`（`httpBodyHandle`）：

```c
// a1 = HttpClient 上下文, a2 = 请求对象, s_1 = 明文 body, a4 = 长度指针
v8 = json_parse(s_1);                       // 解析明文
sub_1D23EB8(v32, s_2, "user");              // 取 user 字段
sub_33E8CAC(a1 + 2098624, s1, 0x80);        // 取当前登录 user 比对
if (user 匹配 && path != "/account/auth/login") {
    memcpy(dest, (a1 + 2600776), 1032);     // ★ 取 RC4 S 盒初态（1032 = 0x408 字节）
    sub_33CAC54(dest, s_1, *a4, s_1);       // ★ RC4 加密（原地）
    sub_325E80C(v27);                       // base64 状态初始化
    v22 = sub_325E8DC(s_1, *a4, s, v27);    // ★ base64 编码
    sub_325EA6C(&s[v22], v27);              // base64 收尾
    设置 JSON "body" = s;                    // 重新拼 JSON
    *a4 = strlen(s_3);
}
```

**RC4 实现**（`sub_33CA79C`，经 `sub_33CAC54` 的 JUMPOUT 跳板）：

```asm
0x33ca7cc: ADD  W12, W8, #1        ; i = (i+1) & 0xFF
0x33ca7dc: LDR  W13, [X9, X12]     ; S[i]
0x33ca7e0: ADD  W11, W13, W11      ; j = (j + S[i]) & 0xFF
0x33ca7ec: LDR  W15, [X9, X14]     ; S[j]
0x33ca7f0: STR  W15, [X9, X12]     ; S[i] = S[j]
0x33ca7f8: STR  W13, [X9, X14]     ; S[j] = tmp
0x33ca80c: LDR  W12, [X9, W12, UXTW#2]  ; S[S[i]+S[j]]   （32 位元素）
0x33ca810: EOR  W12, W13, W12      ; out = in ^ keystream
```

**结论：RC4 流密码，32 位 S 盒（256×4 字节）+ i/j 计数器 = 1032 字节状态，密钥流按会话生成后缓存在 `HttpClient+0x27AF48`。**

### 3.4 最优解法：不破解加密，改"加密前"

```
明文 body（含 recording_data）
   ↓  ★ hook 这里：sub_11EAA4C 入口
   │    args[1] = 请求对象（+144 = url path）
   │    args[2] = 明文 body 指针   ← 就地改写 recording_data
   │    args[3] = 长度指针         ← 同步更新
   ↓
RC4 加密 ─── 客户端自己做
   ↓
base64  ──── 客户端自己做
   ↓
{"user":"...","body":"<base64>"} 入队发送
```

**完全不需要实现 RC4 / base64**，也**不需要碰 S 盒**。这是最优解。

### 3.5 国服明文 body 结构（实测抓取）

```json
{
  "user": "<uuid>", "user_id": "<uuid>", "session": "<hex32>",
  "chunk": 1,
  "recording_id": "<uuid>",
  "recording_data": {
    "ver": 1, "stid": "<uuid>", "ssu":"1970-01-01T00:00:00.000Z",
    "ppsp": "(-29.174,86.212,-1.017)", "chln": 4, "chet": 8.0317583,
    "stfs": ["ps","or",...,"en"],          // 47 个（国际服 46 个，多 "en"）
    "strs": [],
    "plyr": [{
      "phdr": { ... },
      "sts": [ ... ],
      "ofts": [ ... ],
      "plac":  [[1407,0,"AP08Brazier_01","-20.35,85.48,-13.65",
                 "-0.43,0.32,0.84","0.22,0.94,-0.25","-0.88,0.07,-0.47",79,4.5,"1,1,1"]],
      "flam":  [[7,0,80,true]],
      "placs": [[3,0,79]]                  // ★ 国服特有：简短放置状态记录
    }]
  },
  "recording_end": 0
}
```

**关键结论**：
- 国服 `plac` 条目格式**与国际服完全一致**（10 元素：`[1407, t, 道具名, pos, basis×3, var, 4.5, scale]`）
- `placs` / `flam` 是**国服额外字段**，改 `plac` 时**保留原样不动**
- `chunk` 号在**明文顶层**，可直接用

---

## 4. Frida 动态定位手法

### 4.1 抓调用栈：定位"谁调用了这个函数"

```js
Interceptor.attach(addr, {
  onEnter(args) {
    // ★ 必须把 context 传进去；普通函数里 this.context 是 undefined
    const bt = Thread.backtrace(this.context, Backtracer.FUZZY);
    for (const a of bt) {
      const off = a.sub(base);
      let rel = (off.toInt32() > 0 && off.toInt32() < mod.size)
              ? mod.name + '+' + off.toInt32().toString(16) : a.toString();
      console.log(rel, DebugSymbol.fromAddress(a).name || '');
    }
  }
});
```

⚠ **坑 8**：把 backtrace 逻辑抽成普通函数 `function dump(){ Thread.backtrace(this.context) }` → 报
`TypeError: cannot read property 'context' of undefined`。**必须 `dump(this.context)` 传参。**

### 4.2 hook memcpy 抓"谁在构造敏感数据"

```js
Interceptor.attach(Module.findExportByName('libc.so', 'memcpy'), {
  onEnter(args) {
    const len = args[2].toInt32();
    if (!(len > 200 && len < 100000)) return;
    // ★ 只读前 8 字节做判断，不要一上来读 96 字节
    const b = new Uint8Array(args[1].readByteArray(8));
    const hit = b[0]===0x7b && b[1]===0x22 && b[2]===0x75; // {"u
    if (!hit) return;
    ...
  }
});
```

⚠ **坑 9（导致游戏卡死）**：memcpy 是超热函数。第一版每次都 `readByteArray(96)` + 跑 `Thread.backtrace(FUZZY)`，
**游戏直接卡死**。修正三件套：
1. 先读 4~8 字节做快速判断，不命中立刻 `return`；
2. **加命中计数器，只打印前 N 次**（`if (++n > 5) return;`）；
3. `FUZZY` backtrace 只在真正打印时才跑。

### 4.3 "函数指针回调"发现法

当 hook 库函数（EVP/memcpy）全无命中时，说明目标用了**回调注册**。找它的模式：

```asm
LDR  X27, [Xobj, #0x660]   ; 取函数指针
LDR  X23, [Xobj, #0x670]   ; 取上下文
MOV  X0, X23
BLR  X27                   ; ★ 间接调用
```

对策：hook `BLR` 那条指令，打印 `X27` + `Process.findModuleByAddress(X27)` 得到真实函数位置。

### 4.4 字符串读取的坑

⚠ **坑 10**：`ptr.readUtf8String(len)` 遇到 NUL 字节直接抛
`Error: can't decode byte 0x00 in position 32`。
**改用**：
```js
const u8 = new Uint8Array(ptr.readByteArray(len));
let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
```
⚠ **坑 11**：路径用 `readCString(256)` 会超读到相邻字符串（日志里出现一坨 `\ufffd` 乱码）。
**用 `readCString(64)` 并 `.split('\x00')[0]`**。

---

## 5. 下次版本更新 SOP（照做即可）

```
□ 1. 解包新 APK，取 lib/arm64-v8a/libBootloader.so
□ 2. IDA 加载，等自动分析完成（imagebase 应为 0）
□ 3. 跑 §1.2 的 ELF 脚本，确认 exec 段换算关系（通常 vaddr = off + 0x4000）
□ 4. 【找 hookBodyCopy】直接扫指纹：
       国际服  bytes.fromhex("830240b9e0833691")
       国服    bytes.fromhex("c36a68b800402491")
     → 唯一命中即答案（0.16.9 实测唯一：0x33AB43C）
     → 若 0 命中，走 §2 手法 C（Content-Length 唯一 xref），
       再在状态机里找 "LDR W3,[X]; ADRL "%d"; BL snprintf" 三连
□ 5. 【确认三偏移】在状态机反编译里找
       国际服 req+0x1C4 / +0x9C4 / +0xC9C4   （历史上从未变）
       国服   req+0x4C4 / +0xCC4 / +0xFCC4   （req = X22-0x30）
     0.16.9：header+0x494 / body+0xCC4 / len+0xFC94（相对 entry+X22），
     验证法 1（len−body=容量 0xF000）仍自洽
□ 6. 【找 SSL_write】（仅 logSsl 观察用，可选）
       搜 b"ssl/ssl_lib.c" → xrefs_to → 筛 3 参数 + ERR_put_error(func=208) 的那个
       再用"调用者是 TLS 薄封装"二次确认（§2 手法 B）
       ⚠ 0.16.9：错误表运行时填充，func 码静态全 0，此法失效——
         改动态：hook 状态机 kSendingBody 的 TLS 写封装拿真实 SSL_write
□ 7. 【国服专属】找加密前 hook 点（★ 0.16.9 新流程）
       a. 扫 httpBodyHandle 旧指纹 bytes.fromhex("a9bb7bfda90167fc")
          → 0 命中 = 加密回调已变，走 b
       b. 状态机同区扫 "LDR X,[X,#0x660] + BLR" 模式（8 条内配对）
          → 命中入队函数（0.16.9: sub_33ACF60 @ 0x33AD2CC 附近）
       c. 反代入队函数确认参数：
          x1 = URL 字符串对象（+0x90 = path），x2 = 请求项
          （+0x610 = 明文 body 指针，+0x618 = 明文长度）
       d. 验证：hook 入口，args[2]+0x610 读出来应是 {"user":"...","recording_data":...
□ 8. 【验证】用 `../src/recording/sky_recording_forge_v9_cn.js` 挂上去，
       看日志 "[forge] hook @ ... fp=fd7bbaa9fc6f01a9" 的 fp 与预期一致，
       且录制时能打出 "明文 body"/"改写 x -> yB"
□ 9. 更新 CFG.sky 里的数字（hookEnqueue 偏移、指纹），跑离线自测
       node --check ../src/recording/sky_recording_forge_v9_cn.js
□ 10.【证书校验补丁，可选】按 §2 手法 I 找 SSL_CTX_set_verify / SSL_set_verify，
        用 patch_ssl.py 更新 PATTERNS/PATCHED 的 8 字节模式，
        跑 `python patch_ssl.py libBootloader.so --verify` 应命中 2 处
```

**更新顺序建议**：先跑 `patch_ssl.py --verify`（字节搜索，能自动认版本）；
再跑 forge（指纹匹配，0.35.6 上 `830240b9e0833691` 应唯一命中）。

---

## 6. 踩坑总清单

| # | 坑 | 后果 | 正确做法 |
|---|---|---|---|
| 1 | IDA 段名全是 `note.gnu.build_id` | 以为文件损坏 | 忽略，不影响 |
| 2 | 用 `strings` 命令找大文件字符串 | 慢/缺失 | 用 Python `d.find()` |
| 3 | **file offset 当 vaddr** | 查到完全无关函数，浪费数小时 | **必须先 `o2v()`** |
| 4 | func 码 223 当 SSL_write | 挂错观察点 | 208 = `SSL_F_SSL_WRITE`；用调用者二次确认 |
| 5 | ADRP 掩码用 `0x9F000000` | 268 个误报 | 用 `0xFF000000 == 0x90000000` + ADD imm12 校验 |
| 6 | 搜常量撞 dlmalloc | 跟着 dlmalloc 挖了很久 | 命中必须落在预期段/区域内 |
| 7 | 错误表第二字段当码值 | 得 0 | 它是指针，要解引用；运行时填充则换判据 |
| 8 | `Thread.backtrace(this.context)` 写在普通函数里 | `undefined` 报错 | `dump(this.context)` 传参 |
| 9 | memcpy hook 无条件 backtrace | **游戏卡死** | 先 8 字节预筛 + 限次 + 惰性 backtrace |
| 10 | `readUtf8String` 遇 NUL | 抛异常 | `readByteArray` + 手动拼 |
| 11 | `readCString(256)` 超读 | 日志乱码 | `readCString(64).split('\x00')[0]` |
| 12 | **指令掩码写错**（`0xFFFFFC00` vs `0xFFC00000`） | 候选**一个都没有**，误判"函数形式变了" | 用 `0xFFC00000` 只比 opcode+Rn+Rt |
| 13 | 只静态搜 EVP 找加密 | 永远找不到 | 加密可能是**函数指针回调**，要动态抓 |
| 14 | jump 到 `JUMPOUT` 就放弃 | 以为函数是空的 | 跟到目标地址（如 `sub_33CAC54` → `0x33CA7B0`）|
| 15 | 补丁字节模式只用 4 字节 | 已打补丁时 9 处误报 | **用 8 字节**（含下一条指令），实测唯一 |
| 16 | **0.16.9 全链路无 BL 直接调用** | 扫 getter/构造器/状态机的调用者全是 0 命中，空转一小时 | 直接改扫"特征指令模式"：`LDR X,[X,#0x660]`+`BLR` 配对 → 入队函数；字符串 ADRP 引用唯一命中处（`"body"`@0x55E6AC→0x11AEC8、`"plyr"`@0x69193D→0x271D160）都是干扰项，是反序列化/通用 JSON 库 |
| 17 | 用"唯一字符串引用"猜加密回调 | 命中消息反序列化函数，带偏 | 加密回调的判据是 **+0x660 槽 + BLR**，不是字符串引用；入队函数里 `[X21+0x610]`=body、+0x618=len 三件套才是铁证 |

---

## 7. 相关文件

| 文件 | 说明 |
|---|---|
| `../src/recording/sky_recording_forge_v11.js` | 国际服 forge，适配 **0.35.6 (433304)** |
| `../src/recording/sky_recording_forge_v9_cn.js` | 国服 forge，**适配 0.16.9 (431979)**：hook 请求入队函数 `sub_33ACF60` |
| `../archive/recording/sky_recording_forge_v8.js` | 国际服旧版 forge（hook HttpClient body 拷贝点） |
| `../archive/recording/sky_recording_forge_v8_cn.js` | 国服旧版 forge（hook **加密前** `httpBodyHandle`） |
| `../archive/recording/sky_recording_forge_v9.js` | 早期国际服/国服实验版本，保留作历史参考 |
| `../src/recording/sky_host.py` | 主机端：自动识别国服（应用名含"光"）/ 手动 `cn` `intl` 切换 / `l` 序号选配置 |
| `../src/space/sky_props_forge_v5_cn.js` | 国服空间道具 forge |
| `../src/space/space_host.py` | 空间道具主机端 |
| `patch_ssl.py` | SSL 证书校验补丁脚本（未随当前仓库提交） |
*最后验证：2026-11，国际服 0.35.6 (433304) / 国服 build（67.4MB）。*
*指纹 `830240b9e0833691` 在 0.35.0 → 0.35.6 保持稳定，是当前最可靠锚点。*
*SSL 校验 setter 的**指令字节**跨版本未变，因此 `patch_ssl.py` 可按字节搜索、无需逐版本改地址。*
