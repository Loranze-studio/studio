# SPDX-License-Identifier: GPL-3.0-or-later
"""The studio's API: each route, what it calls in the core, and the media files it may read."""
from . import projects
from .server import route


@route("GET", r"/api/projects")
def _projects(m, b):
    return projects.list_projects()


@route("GET", r"/api/styles")
def _styles(m, b):
    return projects.list_styles()


@route("GET", r"/api/formats")
def _formats(m, b):
    return projects.list_video_types()


# ---- logs, the rough read, links ----
from . import logs, rough  # noqa: E402


@route("GET", r"/api/logs/([a-z]+)")
def _log(m, q):
    try:
        n = int(float(q.get("lines") or 400))
    except ValueError:
        n = 400
    return logs.tail_log(m[0], n or 400)


@route("POST", r"/api/logs/([a-z]+)/reveal")
def _reveal(m, b):
    return logs.reveal_log(m[0])


@route("POST", r"/api/say")
def _say(m, b):
    return rough.say_line(b)


@route("POST", r"/api/say/stop")
def _say_stop(m, b):
    return rough.stop_say()


@route("POST", r"/api/open-url")
def _open_url(m, b):
    """A web link from a page, opened in the person's own browser (Blender's window can't show other sites)."""
    import subprocess
    import sys
    from urllib.parse import urlsplit
    raw = str(b.get("url") or "")
    u = urlsplit(raw)
    if u.scheme not in ("http", "https") or not u.netloc or len(raw) > 4096:
        raise ValueError("only web links open")
    cmd = ["open", raw] if sys.platform == "darwin" else ["rundll32", "url.dll,FileProtocolHandler", raw] if sys.platform == "win32" else ["xdg-open", raw]
    return {"opened": subprocess.run(cmd, capture_output=True).returncode == 0}


# ---- production ----
from . import production  # noqa: E402


def _int(v, d):
    try:
        return int(float(v)) or d
    except (TypeError, ValueError):
        return d


@route("GET", r"/api/projects/([a-z0-9-]+)/activity")
def _activity(m, q):
    return production.read_activity(m[0], before=_int(q.get("before"), 0), limit=_int(q.get("limit"), 200),
                                    stage=q.get("stage") or None, kind=q.get("kind") or None, q=q.get("q") or None)


@route("GET", r"/api/dashboard")
def _dashboard(m, q):
    return production.dashboard()


# ---- projects and the story ----
from . import story, videotypes  # noqa: E402


@route("POST", r"/api/projects")
def _new_video(m, b):
    """A new project; the new-video form's idea, length, rules and sound become the story's brief."""
    import re as _re
    p = projects.create_project(**{k: v for k, v in b.items() if k in ("title", "style", "frame", "fps", "options", "videoType")})
    o = p.get("options")
    if o and o.get("idea"):
        snd = o["sound"]
        sound = [x for x in ["a narrator" if snd.get("voiceover") else None,
                             f"a music track{' (' + snd['musicMood'] + ')' if snd.get('musicMood') else ''}" if snd.get("music") else None,
                             "sound effects" if snd.get("sfx") else None] if x]
        notes = "\n".join(x for x in [f"Rules: {'; '.join(o['rules'])}." if o["rules"] else "", f"Sound: {', '.join(sound) if sound else 'none'}.",
                                      f"Made in {o['dim'].upper()}."] if x)
        # a long idea (notes or a pasted script): its first paragraph is the topic, all of it the research
        long = len(o["idea"]) > 500
        topic = _re.sub(r"\s+", " ", _re.split(r"\n\s*\n", o["idea"])[0]).strip()[:500] if long else o["idea"][:500]
        vt = projects.read_video_type(p.get("videoType"))
        brief = {"topic": topic, "seconds": o["length"] or (vt or {}).get("length") or None, "notes": notes[:1500]}
        if long:
            brief["research"] = o["idea"][:10000]
        story.write_story(p["id"], {"step": "story", "brief": brief})
    return p


@route("GET", r"/api/projects/([a-z0-9-]+)")
def _project(m, q):
    return {**projects.read_project(m[0]), "stages": story.stage_status(m[0])}


@route("GET", r"/api/projects/([^/]+)/type")
def _type(m, q):
    return videotypes.type_report(m[0])


@route("GET", r"/api/projects/([a-z0-9-]+)/story")
def _story(m, q):
    return story.read_story(m[0])


@route("POST", r"/api/projects/([a-z0-9-]+)/story")
def _story_write(m, b):
    return story.write_story(m[0], b)


@route("GET", r"/api/projects/([a-z0-9-]+)/story/chat")
def _story_chat(m, q):
    return story.read_story_chat(m[0])


@route("POST", r"/api/projects/([a-z0-9-]+)/story/undo")
def _story_undo(m, b):
    return story.story_undo(m[0])


@route("POST", r"/api/projects/([a-z0-9-]+)/story/topic")
def _story_topic(m, b):
    return story.use_topic(m[0], b.get("id"))


@route("POST", r"/api/projects/([a-z0-9-]+)/story/draft")
def _story_draft(m, b):
    return story.draft_story(m[0])


@route("GET", r"/api/projects/([a-z0-9-]+)/story/hooks")
def _story_hooks(m, q):
    return story.hook_versions(m[0])


@route("POST", r"/api/projects/([a-z0-9-]+)/story/hook")
def _story_hook(m, b):
    return story.choose_hook(m[0], b)


@route("POST", r"/api/projects/([a-z0-9-]+)/story/kickoff")
def _story_kickoff(m, b):
    return story.kickoff_story(m[0])


@route("POST", r"/api/projects/([a-z0-9-]+)/story/ai")
def _story_ai(m, b):
    return story.story_ai_start(m[0], b)


@route("POST", r"/api/projects/([a-z0-9-]+)/story/ai/stop")
def _story_ai_stop(m, b):
    return story.story_ai_stop(m[0])


# ---- "Surprise me" ----
from . import ideas, trends  # noqa: E402


@route("GET", r"/api/ideas")
def _ideas(m, q):
    return {"run": ideas.latest_ideas(), "region": trends.default_region()}


@route("POST", r"/api/ideas")
def _ideas_start(m, b):
    return ideas.start_ideas(b)


@route("POST", r"/api/ideas/(i[0-9a-z-]+)/more")
def _ideas_more(m, b):
    return ideas.more_ideas(m[0], b)


@route("POST", r"/api/ideas/(i[0-9a-z-]+)/stop")
def _ideas_stop(m, b):
    return ideas.stop_ideas(m[0])


# ---- the voice ----
from . import voice  # noqa: E402


@route("GET", r"/api/voices")
def _voices(m, q):
    return voice.voices()


@route("GET", r"/api/projects/([a-z0-9-]+)/voice")
def _voice(m, q):
    return voice.read_voice(m[0])


@route("POST", r"/api/projects/([a-z0-9-]+)/voice/cast")
def _voice_cast(m, b):
    return voice.set_voice(m[0], b.get("who"), b.get("voice"))


@route("POST", r"/api/projects/([a-z0-9-]+)/voice/record")
def _voice_record(m, b):
    return voice.record_voice(m[0])


@route("POST", r"/api/projects/([a-z0-9-]+)/voice/stop")
def _voice_stop(m, b):
    return voice.stop_recording(m[0])


# ---- the music: composed to the style's vibe and the story, exactly the video's length ----
from . import sound as sound_  # noqa: E402


@route("GET", r"/api/projects/([a-z0-9-]+)/music")
def _music(m, q):
    return sound_.read_music(m[0])


@route("POST", r"/api/projects/([a-z0-9-]+)/music")
def _music_make(m, b):
    return sound_.make_music(m[0], b.get("seconds"))


# ---- Blender's window: what's open, the stage, light or dark ----
from . import animate, characters, connections, render, sets, shots  # noqa: E402
from .server import files  # noqa: E402

P, S = r"([a-z0-9-]+)", r"([a-z0-9-]+)"


def open_and_show(b):
    """Open a project (or a shot of it); with no shot, Blender's window shows what the project's stage works on."""
    v = shots.open_view(project=b.get("project"), shot=b.get("shot"), overview=b["overview"] if isinstance(b.get("overview"), bool) else None)
    if v.get("project") and not b.get("shot"):
        st = projects.read_project(v["project"])["stage"]
        if st == "characters":
            characters.show_selected(v["project"])
        if st == "world":
            sets.show_selected_set(v["project"])
    return v


@route("GET", r"/api/view")
def _view(m, q):
    return shots.current_view()


@route("POST", r"/api/view")
def _view_open(m, b):
    return open_and_show(b)


@route("POST", r"/api/overview")
def _overview(m, b):
    return shots.show_overview(bool(b.get("open")))


@route("GET", r"/api/theme")
def _theme(m, q):
    return {"mode": shots.theme()}


@route("POST", r"/api/theme")
def _theme_set(m, b):
    return shots.set_theme(b.get("mode"))


@route("POST", r"/api/blender-window")
def _blender_window(m, b):
    return {"geometry": None, "running": True}   # Blender's window is Loranze's own: nowhere else to put it


@route("GET", r"/api/connections")
def _connections(m, q):
    from . import front
    return connections.connections(front().port)


@route("POST", rf"/api/projects/{P}/stage")
def _stage(m, b):
    r = story.set_stage(m[0], b.get("stage"))
    if b.get("stage") == "characters":
        characters.show_selected(m[0])
    if b.get("stage") == "world":
        try:
            sets.show_selected_set(m[0])
        except Exception:
            pass
    return r


@route("GET", rf"/api/projects/{P}/production")
def _production(m, q):
    return production.read_production(m[0])


# ---- shots ----

@route("POST", rf"/api/projects/{P}/shots")
def _import_shot(m, b):
    return {"shot": projects.import_shot(m[0], b.get("from"), b.get("id"), b.get("what") or "")}


@route("GET", rf"/api/projects/{P}/shots/{S}")
def _shot(m, q):
    return shots.status(*m)


@route("GET", rf"/api/projects/{P}/shots/{S}/manifest")
def _manifest(m, q):
    return shots.manifest(*m)


@route("POST", rf"/api/projects/{P}/shots/{S}/preview")
def _preview(m, b):
    return shots.preview(*m, frame=b.get("frame"), size=b.get("size") or 960, quick=bool(b.get("quick")))


@route("POST", rf"/api/projects/{P}/shots/{S}/set")
def _set(m, b):
    return shots.set_object(*m, b.get("id"), b.get("props") or {})


@route("POST", rf"/api/projects/{P}/shots/{S}/undo")
def _undo(m, b):
    return shots.undo(*m)


@route("POST", rf"/api/projects/{P}/shots/{S}/window")
def _window(m, b):
    return shots.window_ui(*m, simple=b.get("simple"), camera=b.get("camera"))


@route("POST", rf"/api/projects/{P}/shots/{S}/select")
def _select(m, b):
    return shots.select(*m, ids=b.get("ids") or [], active=b.get("active"), focus=bool(b.get("focus")))


@route("POST", rf"/api/projects/{P}/shots/{S}/play")
def _play(m, b):
    # starting to play: the shot's sound first (lines recorded since it was made, the music), so it plays as it renders
    sound = None if b.get("on") is False else animate.shot_sound(*m)
    if sound:
        try:
            shots.set_sound(*m, sound)
        except Exception as e:
            print(f"sound for {m[0]}/{m[1]}: {e}", flush=True)
    return shots.play(*m, b.get("on"))


@route("POST", rf"/api/projects/{P}/shots/{S}/edit")
def _edit(m, b):
    return shots.edit(*m, b.get("op"), b.get("params"))


@route("POST", rf"/api/projects/{P}/shots/{S}/frame")
def _frame(m, b):
    return shots.go_to_frame(*m, b.get("frame"))


@route("POST", rf"/api/projects/{P}/shots/{S}/ai")
def _ai(m, b):
    return shots.ai_start(*m, b.get("message"), scope=b.get("scope"), label=b.get("label"))


@route("POST", rf"/api/projects/{P}/shots/{S}/ai/stop")
def _ai_stop(m, b):
    return shots.ai_stop(*m)


@route("POST", rf"/api/projects/{P}/shots/{S}/camera-to-view")
def _camera_to_view(m, b):
    return shots.camera_to_view(*m)


# ---- render ----

@route("GET", rf"/api/projects/{P}/render")
def _render(m, q):
    return render.read_render(m[0])


@route("POST", rf"/api/projects/{P}/render")
def _render_all(m, b):
    return render.render_all(m[0], b)


@route("POST", rf"/api/projects/{P}/render/stop")
def _render_stop(m, b):
    return render.stop_render(m[0])


# ---- animate ----

@route("GET", rf"/api/projects/{P}/animate")
def _animate(m, q):
    return animate.read_animate(m[0])


@route("POST", rf"/api/projects/{P}/animate/make")
def _animate_make(m, b):
    return animate.make_shots(m[0])


@route("POST", rf"/api/projects/{P}/animate/all")
def _animate_all(m, b):
    return animate.animate_all(m[0])


@route("POST", rf"/api/projects/{P}/animate/all/stop")
def _animate_all_stop(m, b):
    return animate.stop_animate_all(m[0])


@route("POST", rf"/api/projects/{P}/animate/{S}/make")
def _animate_shot_make(m, b):
    return animate.make_shot(*m, again=bool(b.get("again")))


@route("POST", rf"/api/projects/{P}/animate/{S}/open")
def _animate_open(m, b):
    return animate.open_shot(*m)


@route("POST", rf"/api/projects/{P}/animate/{S}/ai")
def _animate_ai(m, b):
    return animate.animate_shot(*m, ask=str(b.get("ask") or "")[:4000])


# ---- the World: sets ----

@route("GET", rf"/api/projects/{P}/sets")
def _sets(m, q):
    return sets.read_sets(m[0])


@route("POST", rf"/api/projects/{P}/sets/{S}/select")
def _set_select(m, b):
    return sets.select_set(*m)


@route("POST", rf"/api/projects/{P}/sets/build-all")
def _sets_build_all(m, b):
    return sets.build_all_sets(m[0])


@route("POST", rf"/api/projects/{P}/sets/{S}/build")
def _set_build(m, b):
    return sets.build_set(*m, ask=str(b.get("ask") or "")[:4000])


@route("POST", rf"/api/projects/{P}/sets/{S}/keep")
def _set_keep(m, b):
    return sets.keep_set_here(*m)


@route("POST", rf"/api/projects/{P}/sets/{S}/use")
def _set_use(m, b):
    return sets.use_set(*m, b.get("id"))


# ---- the Characters ----

@route("GET", rf"/api/projects/{P}/cast")
def _cast(m, q):
    return characters.read_cast(m[0])


@route("POST", rf"/api/projects/{P}/cast/{S}/look")
def _cast_look(m, b):
    return characters.change_look(*m, b.get("look"), b.get("scope"))


@route("POST", rf"/api/projects/{P}/cast/{S}/answer")
def _cast_answer(m, b):
    return characters.answer_pending(*m, b.get("scope"))


@route("POST", rf"/api/projects/{P}/cast/{S}/use")
def _cast_use(m, b):
    return characters.use_from_library(*m, b.get("id"))


@route("POST", rf"/api/projects/{P}/cast/{S}/accept")
def _cast_accept(m, b):
    return characters.accept_newer(*m)


@route("POST", rf"/api/projects/{P}/cast/{S}/select")
def _cast_select(m, b):
    return characters.select_character(*m)


@route("POST", rf"/api/projects/{P}/cast/ai")
def _cast_ai(m, b):
    return characters.cast_ai_start(m[0], b)


@route("POST", rf"/api/projects/{P}/cast/ai/stop")
def _cast_ai_stop(m, b):
    return characters.cast_ai_stop(m[0])


# ---- media: a line's voice, thumbnails, previews, the final video ----
import os  # noqa: E402


def _up(f, n):
    for _ in range(n):
        f = os.path.dirname(f)
    return f


@files(rf"/audio/{P}/{S}\.mp3")
def _audio(m):
    return voice.line_file(*m), projects.project_path(m[0])


@files(rf"/music/{P}\.mp3")
def _music_file(m):
    f = sound_.music_file(m[0])
    return (f, projects.project_path(m[0])) if f else None


@files(rf"/thumbs/{P}/{S}\.png")
def _thumb(m):
    f = characters.thumb_file(*m)
    return (f, _up(f, 3)) if f else None


@files(rf"/set-thumbs/{P}/{S}\.png")
def _set_thumb(m):
    f = sets.set_thumb(*m)
    return (f, os.path.dirname(f)) if f else None


@files(rf"/library/sets/{P}/thumb\.png")
def _lib_set_thumb(m):
    f = sets.library_set_thumb(m[0])
    return (f, os.path.dirname(f)) if f else None


@files(rf"/library/characters/{P}/thumb\.png")
def _lib_thumb(m):
    f = characters.library_thumb(m[0])
    return (f, _up(f, 2)) if f else None


@files(rf"/files/{P}/{S}/previews/([\w.-]+)")
def _previews(m):
    d = shots.slot_dir(m[0], m[1])
    return os.path.join(d, "previews", m[2]), d


@files(rf"/files/{P}/renders/scenes/([a-z0-9-]+)\.mp4")
def _scene_video(m):
    d = os.path.join(projects.project_path(m[0]), "renders", "scenes")
    return os.path.join(d, f"{m[1]}.mp4"), d


@files(rf"/files/{P}/renders/final\.mp4")
def _final(m):
    d = os.path.join(projects.project_path(m[0]), "renders")
    return os.path.join(d, "final.mp4"), d


# ---- scenes as one file (plans.md "One Blender file per scene": prototype, not in the studio yet) ----
from . import scenes  # noqa: E402


@route("GET", rf"/api/projects/{P}/scenes/{S}")
def _scene(m, q):
    return scenes.read_scene(*m)


@route("POST", rf"/api/projects/{P}/scenes/{S}/assemble")
def _scene_assemble(m, b):
    return scenes.assemble(*m)


@route("POST", rf"/api/projects/{P}/scenes/{S}/act")
def _scene_act(m, b):
    if b.get("shot"):
        return scenes.act_shot(m[0], m[1], b["shot"], b.get("ask", ""))
    return scenes.act_scene(m[0], m[1], b.get("ask", ""), b.get("from"), bool(b.get("staleOnly")))


@route("POST", rf"/api/projects/{P}/scenes/{S}/smooth")
def _scene_smooth(m, b):
    return scenes.smooth_joins(*m)


@route("POST", rf"/api/projects/{P}/scenes/{S}/render")
def _scene_render(m, b):
    return scenes.render_scene(m[0], m[1], b.get("engine", "eevee"), b.get("quality", "draft"), bool(b.get("fresh")))


@route("POST", rf"/api/projects/{P}/scenes-stop")
def _scene_stop(m, b):
    return scenes.stop_scene(m[0])


# ---- Loranze Agent's tools (plans.md "Loranze Agent"; relayed to Claude Code by blender/loranze_mcp.py) ----
from . import agent_tools  # noqa: E402


@route("GET", r"/api/agent/tools")
def _agent_tools(m, q):
    return {"tools": agent_tools.schema()}


@route("POST", rf"/api/projects/{P}/agent/tools/([a-z_]+)")
def _agent_tool(m, b):
    return {"text": agent_tools.call(m[0], m[1], b or {})}


@route("POST", rf"/api/projects/{P}/agent/plan")
def _agent_plan(m, b):
    from . import director
    return director.make_plan(m[0])


@route("GET", rf"/api/projects/{P}/agent/plan")
def _agent_plan_read(m, q):
    from . import director
    f = director.plan_file(m[0])
    return {"plan": projects.read_text(f) if os.path.exists(f) else None}
