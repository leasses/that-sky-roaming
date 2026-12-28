# -*- coding: utf-8 -*-
"""sky_space_host.py — Sky props forge（space 模式）主机端

职责（参考 recording/sky_host.py）：
  1. 连接设备、attach 游戏进程、加载 sky_props_forge_v3_cn.js
  2. 管理 space_cfg 下的 plan 文件（waypoints 文本）
  3. 下发 plan：读取文件全文 ->脚本 exports_sync.reload(text)
     （脚本内部 sets CFG.inlineConfig 并重跑 main，生成 prop 列表）
  4. 交互命令：l(列plan) | 序号 | use <文件> | plan(看生成结果) |
               selftest | stats | quit

用法：先把游戏切到前台，再运行（配合根目录 start_space.bat）。
"""
import pathlib
import sys
import frida

CONF = pathlib.Path("space_cfg")
JS = pathlib.Path("sky_props_forge_v5_cn.js")   # 国服 0.16.9 props 改写

script = None


def load_js(session, js_path):
    """卸载旧脚本并加载新脚本"""
    global script
    if script is not None:
        try:
            script.unload()
        except Exception:
            pass
    script = session.create_script(js_path.read_text(encoding="utf-8"))
    script.on("message", lambda m, d: print("[js]", m.get("payload") or m))
    script.load()
    return script


def apply_plan(name):
    """加载指定 plan 文件（文件名），下发到设备端脚本"""
    path = CONF / name
    if not path.exists():
        print(f"[host] 找不到配置: {name}")
        return False
    text = path.read_text(encoding="utf-8")
    r = script.exports_sync.reload(text)
    info = script.exports_sync.plan()
    (CONF / "active.txt").write_text(name, encoding="utf-8")
    print(f"[host] => {name}  生成={r['gen']}  stats={info['stats']}")
    return True


def list_configs():
    """返回配置目录下所有可加载 plan（排除 active.txt），按名称排序"""
    return [p.name for p in sorted(CONF.glob("*.txt")) if p.name != "active.txt"]


def main():
    global script
    if not CONF.is_dir():
        print(f"[host] 找不到 {CONF} 目录")
        return 1
    if not JS.exists():
        print(f"[host] 找不到 {JS}")
        return 1

    print("[host] 连接设备 ...")
    try:
        dev = frida.get_usb_device(timeout=10)
    except Exception as e:
        print(f"[host] 连接设备失败: {e}")
        return 1
    print(f"[host] 设备: {dev.name}")

    app = dev.get_frontmost_application()
    if not app:
        print("[host] 未获取到前台应用，请先把游戏切到前台再运行")
        return 1
    pid = app["pid"] if isinstance(app, dict) else app.pid
    name = app.get("name") if isinstance(app, dict) else app.name
    print(f"[host] 前台应用: {name} (pid={pid})")

    session = dev.attach(pid)
    load_js(session, JS)
    print(f"[host] 已加载 {JS.name}")

    active = CONF / "active.txt"
    if active.exists():
        try:
            apply_plan(active.read_text(encoding="utf-8").strip())
        except Exception as e:
            print(f"[host] 自动加载失败: {e}")

    print("[host] 命令: l(列plan) | 序号加载 | use <文件> | plan | selftest | stats | quit")
    while True:
        try:
            c = input("> ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            break
        if not c:
            continue
        low = c.lower()

        if low == "quit":
            break

        elif low == "l" or low.startswith("l "):
            files = list_configs()
            if not files:
                print("(空)")
                continue
            # 支持 l 3 直接加载
            if low.startswith("l ") and low[2:].isdigit():
                idx = int(low[2:])
                if 1 <= idx <= len(files):
                    try:
                        apply_plan(files[idx - 1])
                    except Exception as e:
                        print(f"[host] 加载失败: {e}")
                else:
                    print(f"[host] 序号超出范围 1-{len(files)}")
                continue
            try:
                active_name = (CONF / "active.txt").read_text(encoding="utf-8").strip()
            except Exception:
                active_name = ""
            for i, f in enumerate(files, 1):
                mark = "  <active>" if f == active_name else ""
                print(f"  {i}. {f}{mark}")
            print(f"[host] 输入序号 1-{len(files)} 加载")

        elif low.isdigit():
            files = list_configs()
            idx = int(low)
            if 1 <= idx <= len(files):
                try:
                    apply_plan(files[idx - 1])
                except Exception as e:
                    print(f"[host] 加载失败: {e}")
            else:
                print(f"[host] 序号超出范围 1-{len(files)}")

        elif low == "plan":
            try:
                info = script.exports_sync.plan()
                for g in info["generated"]:
                    print(f"  {g['kind']:6} {g['name']}  pos=({g['pos']})  ori=({g['ori']})")
                print(f"  stats={info['stats']}")
            except Exception as e:
                print(f"[host] plan 失败: {e}")

        elif low == "selftest":
            try:
                script.exports_sync.selftest()
            except Exception as e:
                print(f"[host] selftest 失败: {e}")

        elif low == "stats":
            try:
                print(script.exports_sync.stats())
            except Exception as e:
                print(f"[host] stats 失败: {e}")

        elif low.startswith("use "):
            try:
                apply_plan(c[4:].strip())
            except Exception as e:
                print(f"[host] 切换失败: {e}")

        else:
            print("[host] 未知命令，可用: l | 序号 | use <文件> | plan | selftest | stats | quit")

    print("[host] 退出")
    return 0


if __name__ == "__main__":
    sys.exit(main())