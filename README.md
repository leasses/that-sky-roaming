# Sky Recording & Props Forge

一个用于 **Sky: Children of the Light（光遇）** 留影（recording）与空间道具报文研究/改写的逆向工程项目。项目包含 Frida 注入脚本、Python 主机端、脱敏后的抓包样本、逆向定位笔记和版本化配置。

> 本项目仅用于学习、逆向研究和安全研究。请勿用于作弊、破坏他人体验或违反游戏服务条款。使用本项目即表示你只在自己的设备与账号上承担责任。

---

## 目录结构

```text
.
├── README.md
├── requirements.txt
├── .gitignore
├── docs/
│   ├── RECORDING_BASICS.md          # 留影脚本基础说明
│   ├── IDA_NOTES.md                 # libBootloader.so 逆向定位手册
│   ├── capture/
│   │   ├── README.md                # 脱敏抓包样本说明
│   │   ├── SANITIZATION.md          # 数据脱敏说明
│   │   ├── ANALYSIS.md
│   │   ├── ANALYSIS_CROSSCHECK.md
│   │   ├── ANALYSIS_SLOT.md
│   │   ├── ANALYSIS_TELEPORT.md
│   │   └── fixtures/                # 脱敏后的 HAR / NDJSON 样本
│   └── versions/
│       ├── RECORDING_V8_CN.md
│       └── RECORDING_V9_CN.md
├── src/
│   ├── recording/
│   │   ├── sky_recording_forge_v11.js   # 国际服 0.35.6 当前版本
│   │   ├── sky_recording_forge_v9_cn.js # 国服 0.16.9 当前版本
│   │   ├── sky_host.py
│   │   └── configs/                     # 留影 waypoint 配置
│   └── space/
│       ├── sky_props_forge_v5_cn.js     # 国服空间道具当前版本
│       ├── space_host.py
│       └── space_cfg/                   # 空间点位配置
├── scripts/
│   ├── start_record.bat                 # 自动启动留影 host
│   └── start_space.bat                  # 自动启动空间道具 host
└── tools/
    └── sanitize_captures.py             # 抓包数据脱敏脚本
```

---

## 快速开始

### 环境

- Windows
- Python 3
- `frida` Python 包
- Android platform-tools（`adb`）
- 已 root 的测试设备
- 与 `pip` 中 `frida` 版本匹配的 `frida-server`

```bash
pip install -r requirements.txt
# 或：pip install frida
```

### 启动留影改写

```bat
scripts\start_record.bat
```

脚本会：

1. 检查 `adb`、`python`、`frida`。
2. 检查设备与 root 权限。
3. 启动 `/data/local/tmp/frida-server`。
4. 进入 `src/recording` 并运行 `sky_host.py`。
5. 根据前台应用名自动选择国际服/国服脚本。

### 启动空间道具改写

```bat
scripts\start_space.bat
```

脚本会：

1. 检查环境与设备。
2. 启动 `frida-server`。
3. 进入 `src/space` 并运行 `space_host.py`。
4. 加载 `sky_props_forge_v5_cn.js` 并管理 `space_cfg/*.txt`。

---

## 当前入口

| 功能 | 脚本 | 说明 |
|---|---|---|
| 留影·国际服 0.35.6 | `src/recording/sky_recording_forge_v11.js` | 当前留影主脚本 |
| 留影·国服 0.16.9 | `src/recording/sky_recording_forge_v9_cn.js` | 国服加密前改写脚本 |
| 空间道具·国服 | `src/space/sky_props_forge_v5_cn.js` | 当前空间道具主脚本 |
| 留影 host | `src/recording/sky_host.py` | 设备连接、脚本加载、配置切换 |
| 空间 host | `src/space/space_host.py` | 设备连接、点位计划管理 |

旧版本脚本与当前版本一起保存在 `src/recording/` 和 `src/space/`；`sky_host.py` / `space_host.py` 默认只加载当前版本。

---

## 文档

- [docs/RECORDING_BASICS.md](docs/RECORDING_BASICS.md) — 留影脚本基础说明
- [docs/IDA_NOTES.md](docs/IDA_NOTES.md) — `libBootloader.so` 逆向定位手册
- [docs/capture/README.md](docs/capture/README.md) — 脱敏抓包样本说明
- [docs/capture/SANITIZATION.md](docs/capture/SANITIZATION.md) — 数据脱敏说明
- [docs/versions/RECORDING_V8_CN.md](docs/versions/RECORDING_V8_CN.md) — 国服 v8 方案
- [docs/versions/RECORDING_V9_CN.md](docs/versions/RECORDING_V9_CN.md) — 国服 v9 hook 方案

---

## 数据脱敏

`docs/capture/fixtures/` 中的 HAR 与 NDJSON 样本已经过脱敏：

- 玩家 ID、会话令牌、UGC ID、设备/追踪标识已替换为占位符。
- 本地绝对路径已从文档中移除。
- 样本仍保留报文结构、坐标、道具条目和分析结论，用于研究。

详见 [docs/capture/SANITIZATION.md](docs/capture/SANITIZATION.md)。

---

## 仓库卫生

- 不要提交 `node_modules/`、虚拟环境、日志、临时文件或抓包原始流量。
- 不要提交 APK、so、私有证书、账号信息、设备序列号、真实玩家 ID 或会话令牌。
- 如需新增抓包样本，请先运行 `tools/sanitize_captures.py`。
