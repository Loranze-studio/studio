"""Joining a scene's shot clips: the pictures set the length, even when the voice ends early."""
import json, os, shutil, subprocess, sys, tempfile, unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
FF = shutil.which("ffmpeg")


def frames(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v", "-show_entries", "stream=nb_read_frames",
                        "-of", "csv=p=0", path], capture_output=True, text=True)
    return int(r.stdout.strip().strip(","))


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
            out = os.path.join(d, "scene.mp4")
            with mock.patch.object(scenes, "scene_dir", lambda p, sc: d), mock.patch.object(scenes, "_render_dir", lambda p, sc: d):
                scenes._join_scene("p", "s1", clips, out)
            self.assertEqual(frames(out), 48)
        finally:
            shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
