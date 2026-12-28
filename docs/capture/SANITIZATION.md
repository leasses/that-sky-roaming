# 数据脱敏说明

本仓库中的抓包样本与分析文档均已脱敏。脱敏目标是在保留报文结构、坐标、道具条目和分析结论的前提下，移除可识别个人身份或账号身份的信息。

---

## 已脱敏内容

### HAR 样本

- `user-id` / `x-user-id`：玩家 ID，替换为 `<redacted>`。
- `session` / `x-session-token` / `x-session-id`：会话令牌，替换为 `<redacted>`。
- `x-sky-level-id`：与账号/进度相关的等级 ID，替换为 `<redacted>`。
- `trace-id`：请求追踪 ID，替换为 `<redacted>`。
- `User-Agent`：设备型号信息已移除，替换为通用占位符。
- `serverIPAddress`、`_id`、`pageref`：代理与追踪元数据，替换为 `<redacted>`。
- URL 路径中的 UGC ID：替换为固定长度占位 UUID。
- 响应头中的 `Etag`、`X-Amz-*`、`Date`、`Last-Modified`：移除或替换为 `<redacted>`。

### NDJSON 样本

- `plyr[i].phdr.id`：玩家 ID，替换为占位 UUID。
- `stid`：留影 ID，替换为占位 UUID。
- URL 中的 UGC ID：替换为占位 UUID。
- `ssu`：时间戳，替换为相同长度的 `1970-01-01T00:00:00.000Z` 占位符。

### 文档

- 本地绝对路径（如 `<LOCAL_ROOT> `<LOCAL_ROOT>` 或 `<APK_DIR>`。
- 文档中出现的 UGC 短 ID 已替换为 `<UGC-A>` / `<UGC-B>` / `<UGC-C>`。
- 设备型号、账号相关声明已移除或泛化。

---

## 占位符格式

脱敏后的 UUID 保持 36 字符长度，以确保 HAR 中的 `Content-Range`、`Content-Length` 与响应体长度保持一致：

```text
c0000001-0000-4000-8000-000000000001
c0000002-0000-4000-8000-000000000002
c0000003-0000-4000-8000-000000000003
```

---

## 重新脱敏

如需新增抓包样本，请先运行：

```bash
python tools/sanitize_captures.py docs/capture/fixtures
```

该脚本会：

1. 递归处理 `.har` 文件。
2. 递归处理 `.ndjson` 文件。
3. 替换 UUID、时间戳与敏感请求头。
4. 保持 HAR 响应体长度与 `Content-Range` / `Content-Length` 一致。
