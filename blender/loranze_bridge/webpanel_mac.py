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
        _no_background(self.view)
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


def _no_background(view):
    """A web view draws nothing of its own until its page paints (WebKit's default is a white sheet: a flash)."""
    no = _send(ctypes.c_void_p, _cls("NSNumber"), "numberWithBool:", False, argtypes=(ctypes.c_bool,))
    _send(None, view, "setValue:forKey:", no, _str("drawsBackground"), argtypes=(ctypes.c_void_p, ctypes.c_void_p))


def _cg_color(hexcol):
    cg = ctypes.cdll.LoadLibrary("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
    make = cg.CGColorCreateSRGB
    make.restype, make.argtypes = ctypes.c_void_p, [ctypes.c_double] * 4
    h = hexcol.lstrip("#")
    return make(*(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)), 1.0)


class Cover:
    """Loranze's start screen over the whole window, from Blender's first frame until the studio has painted: one
    colour (a layer, so it shows at once) and the turning-flower tile (a page with no background)."""

    def __init__(self, bg, html):
        self.win = _blender_window()
        if not self.win:
            raise RuntimeError("Blender's window isn't open yet")
        self.content = _send(ctypes.c_void_p, self.win, "contentView")
        b = _send(Rect, self.content, "bounds")
        self.view = _send(ctypes.c_void_p, _send(ctypes.c_void_p, _cls("NSView"), "alloc"), "initWithFrame:", b, argtypes=(Rect,))
        _send(None, self.view, "setWantsLayer:", True, argtypes=(ctypes.c_bool,))
        _send(None, _send(ctypes.c_void_p, self.view, "layer"), "setBackgroundColor:", _cg_color(bg), argtypes=(ctypes.c_void_p,))
        _send(None, self.view, "setAutoresizingMask:", GROW_WIDTH | GROW_HEIGHT, argtypes=(ctypes.c_ulong,))
        conf = _send(ctypes.c_void_p, _send(ctypes.c_void_p, _cls("WKWebViewConfiguration"), "alloc"), "init")
        web = _send(ctypes.c_void_p, _send(ctypes.c_void_p, _cls("WKWebView"), "alloc"), "initWithFrame:configuration:",
                    Rect(0, 0, b.w, b.h), conf, argtypes=(Rect, ctypes.c_void_p))
        _no_background(web)
        _send(None, web, "setAutoresizingMask:", GROW_WIDTH | GROW_HEIGHT, argtypes=(ctypes.c_ulong,))
        _send(ctypes.c_void_p, web, "loadHTMLString:baseURL:", _str(html), None, argtypes=(ctypes.c_void_p, ctypes.c_void_p))
        _send(None, self.view, "addSubview:", web, argtypes=(ctypes.c_void_p,))
        self.front()

    def front(self):
        """On top of everything else in the window (panels made later go above it otherwise)."""
        _send(None, self.content, "addSubview:positioned:relativeTo:", self.view, 1, None,
              argtypes=(ctypes.c_void_p, ctypes.c_long, ctypes.c_void_p))

    def close(self):
        _send(None, self.view, "removeFromSuperview")


def loading(view):
    """The page is still on its way (navigation not finished)."""
    return bool(_send(ctypes.c_bool, view, "isLoading"))


_owned = {}


def own_title(title="Loranze"):
    """Blender's window keeps Loranze's title for good: Blender sets "shot.blend - Blender 4.5" (and the file's icon)
    on every open and save, which showed for a moment before brand_window put it back. Its window class (Blender's own
    NSWindow subclass, never NSWindow itself) gets a setTitle: that always writes `title`, and no file icon."""
    if _owned:
        return True
    win = _blender_window()
    if not win:
        return False
    o = _objc
    o.object_getClass.restype, o.object_getClass.argtypes = ctypes.c_void_p, [ctypes.c_void_p]
    o.class_getName.restype, o.class_getName.argtypes = ctypes.c_char_p, [ctypes.c_void_p]
    o.class_getInstanceMethod.restype, o.class_getInstanceMethod.argtypes = ctypes.c_void_p, [ctypes.c_void_p, ctypes.c_void_p]
    o.method_getImplementation.restype, o.method_getImplementation.argtypes = ctypes.c_void_p, [ctypes.c_void_p]
    o.class_replaceMethod.restype = ctypes.c_void_p
    o.class_replaceMethod.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_char_p]
    cls = o.object_getClass(win)
    if o.class_getName(cls) in (b"NSWindow", b"NSPanel"):
        return False   # a shared class: every window would change
    SETTER = ctypes.CFUNCTYPE(None, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p)
    fixed = _send(ctypes.c_void_p, _str(title), "retain")
    sel_title = o.sel_registerName(b"setTitle:")
    orig = SETTER(o.method_getImplementation(o.class_getInstanceMethod(cls, sel_title)))

    def set_title(this, cmd, _text):
        orig(this, cmd, fixed)

    def set_file(this, cmd, _path):
        pass

    keep = [orig, SETTER(set_title), SETTER(set_file)]
    o.class_replaceMethod(cls, sel_title, ctypes.cast(keep[1], ctypes.c_void_p), b"v@:@")
    for name in (b"setRepresentedFilename:", b"setRepresentedURL:"):
        o.class_replaceMethod(cls, o.sel_registerName(name), ctypes.cast(keep[2], ctypes.c_void_p), b"v@:@")
    _owned["keep"] = keep
    _send(None, win, "setTitle:", None, argtypes=(ctypes.c_void_p,))
    return True
