"""Copy of the selection by native/wheel-hook-linux.py, with fake windows, keys and clipboard.

Run by scripts/check-selection-probe.mts: python -I scripts/check-linux-copy.py <wheel-hook-linux.py>
The daemon is not imported (it would start reading stdin): the tested functions are taken
from its syntax tree. Prints "ok".
"""
import ast
import sys
import threading

NAMES = {
    "normalize_exe_token", "is_terminal_exe", "linux_clipboard_stamp", "copy_from_linux_target",
    "linux_copied_by_user", "await_linux_late_copy", "note_linux_copy_key", "send_linux_chord", "safe_xdo_key",
    "linux_press", "xdo_key_label",
}
TABLES = {"XDO_KEY_NAMES", "LINUX_KEY_MAP", "LINUX_CODE_TO_NAME"}


def load(path):
    tree = ast.parse(open(path, encoding="utf8").read())
    tables = [n for n in tree.body if isinstance(n, ast.Assign) and any(getattr(t, "id", "") in TABLES or getattr(t, "id", "").startswith("KEY_") for t in n.targets)]
    body = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in NAMES]
    assert {n.name for n in body} == NAMES, "missing functions"
    ns = {}
    exec("import time", ns)
    exec(compile(ast.Module(body=tables + body, type_ignores=[]), "wheel-hook-linux", "exec"), ns)
    return ns


class FakeShutil:
    def __init__(self, tools):
        self.which = lambda name: name if name in tools else None


class FakeOs:
    environ = {"DISPLAY": ":0"}
    getpid = staticmethod(lambda: 1)


def state(**values):
    return {
        "parent_pid": 9, "input_watched": True, "copy_sent_at": 0.0, "user_copy_key_at": 0.0, "user_click_at": 0.0,
        "late_count": 0, "late_watch": 0, "late_baseline": "", "late_answer": "", **values,
    }


def copy(ns, exe, stamps, tools=("xdotool", "xclip"), front=(5, 4), **extra):
    """stamps: what the clipboard answers, before the copy then after it. front: window and process."""
    chords = []
    window = {"exeName": exe, "hwnd": front[0], "pid": front[1]}

    def run_cmd(args, timeout=1.5):
        if args[0] == "xclip":
            return stamps[1 if chords else 0]
        if args[1] == "windowactivate":
            window["hwnd"] = int(args[-1])
        return ""

    ns["STATE"] = state()
    ns["shutil"] = FakeShutil(tools)
    ns["os"] = FakeOs
    ns["run_cmd"] = run_cmd
    ns["inspect_active_window"] = lambda: dict(window)
    ns["send_linux_chord"] = lambda keys, asking_for_copy=False: chords.append(keys)
    res = ns["copy_from_linux_target"]({"hwnd": 5, "waitMs": 90, "terminalApps": ["foot"], "insertCopyApps": ["code"], **extra})
    return res, chords


def late(ns, stamps, **values):
    """stamps: what the clipboard answers, one reading after the other."""
    readings = list(stamps)
    ns["STATE"] = state(late_baseline="1", copy_sent_at=ns["time"].monotonic() - 1, **values)
    ns["linux_clipboard_stamp"] = lambda: readings.pop(0) if len(readings) > 1 else readings[0]
    res = ns["await_linux_late_copy"]({"waitMs": 250})
    assert ns["STATE"]["late_watch"] == 0
    return res, ns["STATE"]["late_answer"]


class FakeSubprocess:
    Popen = staticmethod(lambda args: None)


class FakeRun:
    stop = threading.Event()


def late_after(ns, send):
    """An answer that comes after `send` was played by the app: whose copy is it?"""
    ns["STATE"] = state(late_baseline="1", copy_sent_at=ns["time"].monotonic() - 1, input_sealed=False)
    ns["shutil"] = FakeShutil(("xdotool",))
    ns["subprocess"] = FakeSubprocess
    ns["HELD_LOCK"] = threading.RLock()
    ns["HELD_INPUTS"] = []
    ns["send_linux_input"] = lambda *_args: None
    ns["linux_clipboard_stamp"] = lambda: "2"
    send()
    return ns["await_linux_late_copy"]({"waitMs": 50})["byUser"]


def check_own_copies(ns):
    chord, press = ns["send_linux_chord"], ns["linux_press"]

    def macro(*names):
        return lambda: [press(FakeRun, "key", name) for name in names]

    for keys in (["Primary", "X"], ["Ctrl", "C"], ["Ctrl", "Shift", "c"], ["Ctrl", "Insert"], ["Shift", "Delete"]):
        assert late_after(ns, lambda: chord(keys)) is True, f"{keys} sent by the app: what it copied stays"
    assert late_after(ns, macro("Control_L", "x")) is True, "cut played by a macro"
    assert late_after(ns, macro("37", "54")) is True, "copy of a recorded macro, played by key codes"
    for keys in (["Ctrl", "V"], ["x"], ["Delete"]):
        assert late_after(ns, lambda: chord(keys)) is False, f"{keys} copies nothing"
    assert late_after(ns, macro("x")) is False
    assert late_after(ns, lambda: chord(["Ctrl", "c"], asking_for_copy=True)) is False, "our own copy"


def main():
    ns = load(sys.argv[1])
    check_own_copies(load(sys.argv[1]))
    for exe in ("gnome-terminal-server", "konsole", "kitty", "foot", "/usr/bin/foot"):
        res, chords = copy(ns, exe, ("1", "2"))
        assert res == {"changed": False, "skipped": "terminal"} and chords == [], exe
    assert copy(ns, "gedit", ("1", "2")) == ({"changed": True}, [["Ctrl", "c"]])
    assert copy(ns, "gedit", ("", "2")) == ({"changed": True}, [["Ctrl", "c"]]), "empty clipboard before"
    assert copy(ns, "gedit", ("1", "1")) == ({"changed": False}, [["Ctrl", "c"]]), "nothing selected"
    assert copy(ns, "gedit", ("", "")) == ({"changed": None}, [["Ctrl", "c"]]), "clipboard not watchable"
    assert copy(ns, "code", ("1", "2")) == ({"changed": True}, [["Ctrl", "Insert"]]), "editor with a terminal"
    assert copy(ns, "", ("1", "2")) == ({"changed": True}, [["Ctrl", "Insert"]]), "unknown window"
    assert copy(ns, "gedit", ("1", "2"), front=(6, 4)) == ({"changed": False, "skipped": "other_window"}, []), "another window"
    assert copy(ns, "gedit", ("1", "2"), front=(6, 9)) == ({"changed": True}, [["Ctrl", "c"]]), "window of the app: the target comes back"
    assert copy(ns, "gedit", ("1", "2"), front=(0, 0)) == ({"changed": True}, [["Ctrl", "c"]]), "window in front unknown"
    now = ns["time"].monotonic()
    assert late(ns, ("1", "1", "2")) == ({"changed": True, "byUser": False}, "2"), "late answer"
    assert late(ns, ("1",)) == ({"changed": False, "byUser": False}, ""), "no answer"
    for gesture in ({"user_copy_key_at": now}, {"user_click_at": now}, {"input_watched": False}):
        assert late(ns, ("1", "2"), **gesture) == ({"changed": True, "byUser": True}, ""), gesture
    print("ok")


if __name__ == "__main__":
    main()
