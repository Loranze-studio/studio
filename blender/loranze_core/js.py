# SPDX-License-Identifier: GPL-3.0-or-later
"""JavaScript's rules, where the moved code checks outside JSON the way Loranze always has (it began in JavaScript) (so a story the AI
sends is cleaned exactly as before): Number(), String(), Math.round, and numbers written without a needless ".0"."""
import math

MISSING = object()   # undefined: a key that isn't there (JSON null is None)


def number(v):
    """Number(v): NaN when it isn't one."""
    if v is MISSING:
        return math.nan
    if v is None:
        return 0.0
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        s = v.strip()
        if not s:
            return 0.0
        if "_" in s:
            return math.nan
        try:
            if s.lower().startswith(("0x", "0o", "0b")):
                return float(int(s, 0))
            if s.lower().lstrip("+-") in ("inf", "infinity", "nan"):
                return math.inf * (-1 if s.startswith("-") else 1) if s.lstrip("+-") == "Infinity" else math.nan
            return float(s)
        except ValueError:
            return math.nan
    if isinstance(v, list):
        return 0.0 if not v else number(v[0]) if len(v) == 1 else math.nan
    return math.nan


def finite(n):
    return isinstance(n, (int, float)) and math.isfinite(n)


def rnd(x):
    """Math.round: halves go up."""
    return math.floor(x + 0.5)


def clean_num(n):
    """3.0 → 3 (as JSON.stringify writes it)."""
    if isinstance(n, float) and n.is_integer():
        return int(n)
    return n


def string(v):
    """String(v)."""
    if v is None or v is MISSING:
        return "null" if v is None else "undefined"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float):
        return str(int(v)) if v.is_integer() else repr(v)
    if isinstance(v, list):
        return ",".join("" if x is None else string(x) for x in v)
    if isinstance(v, dict):
        return "[object Object]"
    return str(v)


def num_str(n):
    """A number in a template string, as JavaScript writes it."""
    return string(clean_num(n)) if isinstance(n, (int, float)) and not isinstance(n, bool) else string(n)


def truthy(v):
    """JavaScript's truth: {} and [] are true; 0, "", NaN, null and undefined are not."""
    if v is None or v is MISSING or v is False:
        return False
    if isinstance(v, (int, float)):
        return v == v and v != 0
    if isinstance(v, str):
        return v != ""
    return True
