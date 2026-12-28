import pathlib
import sys
import frida

CONF   = pathlib.Path("configs")
JS_INTL = pathlib.Path("sky_recording_forge_v11.js")   # 国际服 0.35.6 (build 433304)
JS_CN   = pathlib.Path("sky_recording_forge_v9_cn.js") # 国服 0.16.9 (build 431979)

script  = None
js_mode = "intl"


def get_js(server):
    """返回指定服务器对应的脚本路径：cn=国服，intl=国际服"""
    return JS_CN if server == "cn" else JS_INTL


def pick_by_app(name):
    """按前台应用名自动判断：名字含"光" -> 国服，否则国际服"""
    if name and "光" in name:
        return "cn", JS_CN
    return "intl", JS_INTL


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


def apply_config(name):
    """加载指定配置文件（文件名）"""
    path = CONF / name
    if not path.exists():
        print(f"[host] 找不到配置: {name}")
        return False
    text = path.read_text(encoding="utf-8")
    r = script.exports_sync.apply_config(text)
    (CONF / "active.txt").write_text(name, encoding="utf-8")
    print(f"[host] => {name}   players={r['players']}  chunks={r['chunks']}  plac={r['plac']}")
    return True


def list_configs():
    """返回配置目录下所有可加载配置（排除 active.txt），按名称排序"""
    return [p.name for p in sorted(CONF.glob("*.txt")) if p.name != "active.txt"]


def main():
    global js_mode, script
    if not CONF.is_dir():
        print(f"[host] 找不到 {CONF} 目录")
        return 1
    if not JS_INTL.exists():
        print(f"[host] 找不到 {JS_INTL}")
        return 1
    if not JS_CN.exists():
        print(f"[host] 找不到 {JS_CN}")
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
    pid  = app["pid"]  if isinstance(app, dict) else app.pid
    name = app.get("name") if isinstance(app, dict) else app.name
    print(f"[host] 前台应用: {name} (pid={pid})")

    # 按应用名自动选择脚本：名字含"光" -> 国服
    js_mode, js_path = pick_by_app(name)
    print(f"[host] 自动选择: {'国服' if js_mode=='cn' else '国际服'} {js_path.name}")

    session = dev.attach(pid)
    load_js(session, js_path)

    def switch(server):
        """cn/intl 手动切换脚本，并自动重载 active 配置"""
        global js_mode
        p = get_js(server)
        if not p.exists():
            print(f"[host] 找不到脚本 {p}")
            return
        js_mode = server
        load_js(session, p)
        print(f"[host] 已切换 {'国服' if server=='cn' else '国际服'} 脚本 {p.name}")
        active = CONF / "active.txt"
        if active.exists():
            try:
                apply_config(active.read_text(encoding="utf-8").strip())
            except Exception as e:
                print(f"[host] 自动加载失败: {e}")

    active = CONF / "active.txt"
    if active.exists():
        try:
            apply_config(active.read_text(encoding="utf-8").strip())
        except Exception as e:
            print(f"[host] 自动加载失败: {e}")

    print("[host] 命令: l(列配置) | 序号加载 | use <文件> | cn/intl 切换 | status | quit")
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
                        apply_config(files[idx - 1])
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
                    apply_config(files[idx - 1])
                except Exception as e:
                    print(f"[host] 加载失败: {e}")
            else:
                print(f"[host] 序号超出范围 1-{len(files)}")

        elif low in ("cn", "intl"):
            try:
                switch(low)
            except Exception as e:
                print(f"[host] 切换失败: {e}")

        elif low == "list":
            files = list_configs()
            print("\n".join(files) if files else "(空)")

        elif low == "status":
            try:
                print(script.exports_sync.status())
            except Exception as e:
                print(f"[host] status 失败: {e}")

        elif low.startswith("use "):
            try:
                apply_config(c[4:].strip())
            except Exception as e:
                print(f"[host] 切换失败: {e}")

        else:
            print("[host] 未知命令，可用: l | 序号 | use <文件> | cn/intl | status | quit")

    print("[host] 退出")
    return 0


if __name__ == "__main__":
    sys.exit(main())