# SPDX-License-Identifier: GPL-3.0-or-later
"""A web view inside Blender's own window (macOS): Loranze's studio, drawn by WebKit over one of Blender's areas.

macOS won't let another app's window live inside Loranze, so it goes the other way: Blender's window is the app, and
the studio sits in it. This talks to the Objective-C runtime with ctypes (no extra modules): it makes a WKWebView,
adds it to Blender's window, and keeps it exactly over the area Blender keeps free for it.
"""
import ctypes
import ctypes.util
import platform

_objc = ctypes.cdll.LoadLibrary(ctypes.util.find_library("objc"))
ctypes.cdll.LoadLibrary("/System/Library/Frameworks/AppKit.framework/AppKit")
ctypes.cdll.LoadLibrary("/System/Library/Frameworks/WebKit.framework/WebKit")
_objc.objc_getClass.restype = ctypes.c_void_p
_objc.objc_getClass.argtypes = [ctypes.c_char_p]
_objc.sel_registerName.restype = ctypes.c_void_p
_objc.sel_registerName.argtypes = [ctypes.c_char_p]
_MSG = ctypes.cast(_objc.objc_msgSend, ctypes.c_void_p).value
_ARM = platform.machine() == "arm64"
_STRET = None if _ARM else ctypes.cast(_objc.objc_msgSend_stret, ctypes.c_void_p).value


class Rect(ctypes.Structure):
    """NSRect / CGRect: origin (x, y) and size (w, h), in points; y counts up from the bottom."""
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double), ("w", ctypes.c_double), ("h", ctypes.c_double)]


_fns = {}


def _send(restype, obj, sel, *args, argtypes=()):
    key = (restype, tuple(argtypes))
    fn = _fns.get(key)
    if fn is None:
        addr = _STRET if (restype is Rect and not _ARM) else _MSG
        fn = _fns[key] = ctypes.CFUNCTYPE(restype, ctypes.c_void_p, ctypes.c_void_p, *argtypes)(addr)
    return fn(obj, _objc.sel_registerName(sel.encode()), *args)


def _cls(name):
    return _objc.objc_getClass(name.encode())


def _str(s):
    return _send(ctypes.c_void_p, _cls("NSString"), "stringWithUTF8String:", s.encode(), argtypes=(ctypes.c_char_p,))


def _blender_window():
    """Blender's main window: the biggest visible one."""
    app = _send(ctypes.c_void_p, _cls("NSApplication"), "sharedApplication")
    wins = _send(ctypes.c_void_p, app, "windows")
    best, area = None, 0
    for i in range(_send(ctypes.c_ulong, wins, "count")):
        w = _send(ctypes.c_void_p, wins, "objectAtIndex:", i, argtypes=(ctypes.c_ulong,))
        if not _send(ctypes.c_bool, w, "isVisible"):
            continue
        f = _send(Rect, w, "frame")
        if f.w * f.h > area:
            best, area = w, f.w * f.h
    return best


# NSAutoresizingMask: which margins and sizes stretch when the window does
GROW_LEFT, GROW_WIDTH, GROW_RIGHT, GROW_BOTTOM, GROW_HEIGHT, GROW_TOP = 1, 2, 4, 8, 16, 32


def brand_window(title="Loranze"):
    """Blender's window, Loranze's: its title says Loranze (Blender writes "shot.blend - Blender 4.5" there each time
    a file opens or saves, so this is asked again every layout tick; it does nothing when nothing changed)."""
    win = _blender_window()
    if not win:
        return
    now = _send(ctypes.c_void_p, win, "title")
    text = _send(ctypes.c_char_p, now, "UTF8String") if now else None
    if text != title.encode():
        _send(None, win, "setTitle:", _str(title), argtypes=(ctypes.c_void_p,))
    if _send(ctypes.c_void_p, win, "representedURL"):   # the file's icon beside the title
        _send(None, win, "setRepresentedURL:", None, argtypes=(ctypes.c_void_p,))


class WebPanel:
    def __init__(self, url):
        self.win = _blender_window()
        if not self.win:
            raise RuntimeError("Blender's window isn't open yet")
        self.content = _send(ctypes.c_void_p, self.win, "contentView")
        conf = _send(ctypes.c_void_p, _send(ctypes.c_void_p, _cls("WKWebViewConfiguration"), "alloc"), "init")
        self.view = _send(ctypes.c_void_p, _send(ctypes.c_void_p, _cls("WKWebView"), "alloc"), "initWithFrame:configuration:",
                          Rect(0, 0, 10, 10), conf, argtypes=(Rect, ctypes.c_void_p))
        try:
            _send(None, self.view, "setInspectable:", True, argtypes=(ctypes.c_bool,))   # Safari ▸ Develop, for debugging
        except Exception:
            pass
        _send(None, self.content, "addSubview:", self.view, argtypes=(ctypes.c_void_p,))
        self.frame = None
        self.grow = 0
        self.hidden = False
        self.load(url)

    def load(self, url):
        nsurl = _send(ctypes.c_void_p, _cls("NSURL"), "URLWithString:", _str(url), argtypes=(ctypes.c_void_p,))
        req = _send(ctypes.c_void_p, _cls("NSURLRequest"), "requestWithURL:", nsurl, argtypes=(ctypes.c_void_p,))
        _send(ctypes.c_void_p, self.view, "loadRequest:", req, argtypes=(ctypes.c_void_p,))

    def content_size(self):
        b = _send(Rect, self.content, "bounds")
        return b.w, b.h

    def place(self, x, y, w, h, grow=0):
        """Put the panel here, in the window's content (points, from the bottom-left). `grow`: how AppKit moves it
        while the window is being resized (an NSAutoresizingMask: the GROW_* below), so it keeps up with the window
        between Blender's layout ticks instead of showing Blender underneath."""
        f = (round(x, 1), round(y, 1), round(w, 1), round(h, 1))
        if grow != self.grow:
            self.grow = grow
            _send(None, self.view, "setAutoresizingMask:", grow, argtypes=(ctypes.c_ulong,))
        if f != self.frame:
            self.frame = f
            _send(None, self.view, "setFrame:", Rect(*f), argtypes=(Rect,))

    def show(self, on):
        if self.hidden == (not on):
            return
        self.hidden = not on
        _send(None, self.view, "setHidden:", not on, argtypes=(ctypes.c_bool,))

    def close(self):
        _send(None, self.view, "removeFromSuperview")
