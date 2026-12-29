"""Keys and texts given to xdotool by native/wheel-hook-linux.py.

Run by scripts/check.mts: python -I scripts/check-linux-keys.py <wheel-hook-linux.py>
The daemon is not imported (it would start reading stdin): the tested code is taken from
its syntax tree. Prints "ok".
"""
import ast
import re
import sys
import threading

FUNCTIONS = {"safe_xdo_key", "send_linux_chord", "linux_typing", "recorded_on_linux", "linux_step_key", "xdo_key_label", "give_keys_to_letters"}
TABLES = {"XDO_KEY_NAMES", "LINUX_KEY_MAP", "LINUX_CODE_TO_NAME", "LETTER_KEYS_LOCK"}


def load(path):
    body = []
    for node in ast.parse(open(path, encoding="utf8").read()).body:
        names = {t.id for t in node.targets if isinstance(t, ast.Name)} if isinstance(node, ast.Assign) else set()
        if names & TABLES or any(n.startswith("KEY_") for n in names) or (isinstance(node, ast.FunctionDef) and node.name in FUNCTIONS):
            body.append(node)
    ns = {"re": re, "threading": threading}
    exec(compile(ast.Module(body=body, type_ignores=[]), "wheel-hook-linux", "exec"), ns)
    return ns


def chord(ns, *keys):
    """What xdotool receives for this shortcut, or None."""
    sent = []
    ns["shutil"] = type("Shutil", (), {"which": staticmethod(lambda name: name == "xdotool")})
    ns["subprocess"] = type("Subprocess", (), {"Popen": staticmethod(lambda args: sent.append(args))})
    ns["note_linux_copy_key"] = lambda *_args: None
    ns["HELD_INPUTS"] = []
    ns["send_linux_chord"](list(keys))
    return sent[0][-1] if sent else None


def letters(ns, text, keyboard):
    """Keys given before this text, on a keyboard {key code: symbols}, which keeps them."""
    given = []

    def run_cmd(args, timeout=1.5):
        if args[1:] == ["-pk"]:
            return "There are 7 KeySyms per KeyCode\n\n" + "\n".join(f"    {code}    \t" + "\t".join(f"0x{s:04x} (name)" for s in symbols) for code, symbols in keyboard.items())
        for rule in args[2::2]:
            code, symbols = rule.removeprefix("keycode ").split(" = ")
            keyboard[int(code)] = [int(s, 16) for s in symbols.split()]
            given.append((int(code), "".join(chr(s) for s in keyboard[int(code)])))
        return ""

    ns["run_cmd"] = run_cmd
    ns["linux_keysyms"] = lambda chars: [ord(c) for c in chars]
    ns["give_keys_to_letters"](text)
    return given


def main():
    ns = load(sys.argv[1])
    # The names are those of the app, the same on every system.
    for keys, expected in {
        ("Space",): "space", ("Ctrl", "Space"): "ctrl+space", ("Ctrl", "Backspace"): "ctrl+BackSpace", ("Delete",): "Delete",
        ("PageUp",): "Prior", ("Ctrl", "PageDown"): "ctrl+Next", ("PrintScreen",): "Print", ("Win", "Shift", "S"): "super+shift+s",
        ("Primary", "\\"): "ctrl+U005C", ("Ctrl", "`"): "ctrl+U0060", ("Primary", "="): "ctrl+U003D", ("Primary", "-"): "ctrl+minus",
        (",",): "U002C", (".",): "U002E", ("/",): "U002F", ("+",): "U002B", ("É",): "U00E9",
        ("ArrowLeft",): "Left", ("Alt", "Tab"): "alt+Tab", ("Enter",): "Return", ("Escape",): "Escape", ("F5",): "F5", ("0",): "0",
        ("VolumeUp",): "XF86AudioRaiseVolume", ("Ctrl", "--file=x"): None, ("a b",): None, ("",): None,
    }.items():
        assert chord(ns, *keys) == expected, f"{keys}: {chord(ns, *keys)}"

    # A recorded key is played by its place on the keyboard, whatever the layout and its name.
    step = lambda key, vk, way="key_down": {"type": way, "key": key, "vk": vk}
    recorded = [step("A", 30), step("A", 30, "key_up"), step("Space", 57), step("Key42", 42), step("Key51", 51), step("Arrowleft", 105), {"type": "text", "text": "a"}]
    assert ns["recorded_on_linux"](recorded)
    assert [ns["linux_step_key"](s, True) for s in recorded[:6]] == ["38", "38", "65", "50", "59", "113"]
    assert [ns["xdo_key_label"](k) for k in ("37", "105", "50", "54", "53", "a", "ctrl", "1")] == ["ctrl", "ctrl", "shift", "C", "X", "a", "ctrl", "1"]
    # Recorded on another system, the codes mean something else: the names are used.
    for other in ([step("A", 65), step("Shift", 160)], [step("A", 0), step("Key56", 56)]):
        assert not ns["recorded_on_linux"](other)
    assert ns["linux_step_key"](step("Shift", 160), False) == "shift"
    assert ns["linux_step_key"]({"type": "key_down", "key": "Ctrl"}, True) == "ctrl"

    # A letter the layout lacks gets a free key, with its capital, before the text and once only.
    keyboard = {38: [0x61, 0x41], 26: [0xE9], 200: [0], 201: [], 202: [], 203: []}
    assert letters(ns, "abc 123", keyboard) == [], "nothing to add"
    assert letters(ns, "été", keyboard) == [], "already on the layout"
    assert letters(ns, "É, à À « été »", keyboard) == [(200, "éÉ"), (201, "àÀ"), (202, "«")], "one key stays free"
    assert letters(ns, "ÉTÉ À", keyboard) == [], "kept"
    assert letters(ns, "É", {}) == [], "keyboard unknown"

    # A text: the tool of the session, and line breaks played as Return by xdotool.
    def typing(text, *tools, **environ):
        ns["os"] = type("Os", (), {"environ": environ})
        ns["shutil"] = type("Shutil", (), {"which": staticmethod(lambda name: name in tools)})
        return ns["linux_typing"](text)

    lines = "a\r\nb\n\nc\td"
    assert typing(lines, "xdotool", "wtype") == (["xdotool", "type", "--clearmodifiers", "--"], "a\rb\r\rc\td")
    assert typing(lines, "xdotool", "wtype", WAYLAND_DISPLAY="wayland-0") == (["wtype", "--"], lines)
    assert typing(lines, "xdotool", WAYLAND_DISPLAY="wayland-0")[0][0] == "xdotool"
    assert typing(lines) == ([], "")
    print("ok")


if __name__ == "__main__":
    main()
