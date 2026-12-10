"""Joining a scene's shot clips: the pictures set the length, even when the voice ends early."""
import json, os, shutil, subprocess, sys, tempfile, unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
FF = shutil.which("ffmpeg")


def frames(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v", "-show_entries", "stream=nb_read_frames",
                        "-of", "csv=p=0", path], capture_output=True, text=True)
    return int(r.stdout.strip().strip(","))


def seconds(path, stream):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", stream, "-show_entries", "stream=duration", "-of", "csv=p=0", path],
                       capture_output=True, text=True)
    return float(r.stdout.strip().splitlines()[0])


def channels(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=channels", "-of", "csv=p=0", path],
                       capture_output=True, text=True)
    return int(r.stdout.strip())


def loudness(path):
    r = subprocess.run([FF, "-hide_banner", "-i", path, "-af", "ebur128", "-f", "null", "-"], capture_output=True, text=True)
    return float([l for l in r.stderr.splitlines() if l.strip().startswith("I:")][-1].split()[1])


@unittest.skipUnless(FF and shutil.which("ffprobe"), "needs ffmpeg")
class JoinTest(unittest.TestCase):
    def test_voice_shorter_than_pictures(self):
        from loranze_core import scenes
        d = tempfile.mkdtemp()
        try:
            clips = []
            for k, n in enumerate((30, 18)):
                c = os.path.join(d, f"c{k}.mp4")
                subprocess.run([FF, "-v", "error", "-f", "lavfi", "-i", f"testsrc=size=64x64:rate=24", "-frames:v", str(n),
                                "-pix_fmt", "yuv420p", "-c:v", "libx264", c], check=True)
                clips.append(c)
            voice = os.path.join(d, "line.wav")   # 0.5 s of voice at 0.1 s: ends long before the 2 s of pictures
            subprocess.run([FF, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", voice], check=True)
            with open(os.path.join(d, "assemble.json"), "w") as f:
                json.dump({"lines": [{"file": voice, "start": 0.1}]}, f)
            music = os.path.join(d, "music.mp3")   # 5 s of music for a 2 s scene starting 1 s into the video
            subprocess.run([FF, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=220:duration=5", music], check=True)
            from loranze_core import sound
            for with_music in (False, True):
                out = os.path.join(d, f"scene-{with_music}.mp4")
                with mock.patch.object(scenes, "scene_dir", lambda p, sc: d), mock.patch.object(scenes, "_render_dir", lambda p, sc: d), \
                        mock.patch.object(sound, "music_file", lambda p: music if with_music else None), \
                        mock.patch.object(sound, "mix_of", lambda p: dict(sound.DEFAULT_MIX)), \
                        mock.patch.object(sound, "scene_offset", lambda p, sc: 1.0):
                    scenes._join_scene("p", "s1", clips, out)
                self.assertEqual(frames(out), 48)
                self.assertAlmostEqual(seconds(out, "a"), 2.0, delta=0.1)   # the sound ends with the pictures
                self.assertGreater(loudness(out), -20)                      # set loud, near the style's -14 LUFS
                self.assertEqual(channels(out), 2)                          # stereo, never folded to mono
        finally:
            shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
