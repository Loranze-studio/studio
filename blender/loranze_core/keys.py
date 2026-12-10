# SPDX-License-Identifier: GPL-3.0-or-later
"""Keys for outside services. Never in a project or the repo: from the environment, or ~/Loranze/.env (KEY=value
lines, readable only by the user). Read each time, so adding one needs no restart."""
import os
import re

from .projects import home, read_text


def key(name):
    if os.environ.get(name):
        return os.environ[name]
    f = os.path.join(home(), ".env")
    if not os.path.exists(f):
        return ""
    for line in read_text(f).split("\n"):
        m = re.match(r"^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$", line)
        if m and m.group(1) == name:
            return re.sub(r"^([\"'])(.*)\1$", r"\2", m.group(2))
    return ""
