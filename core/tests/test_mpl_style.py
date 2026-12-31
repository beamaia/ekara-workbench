"""DES-r1-04: a theme-neutral matplotlib style, unless the user configured their own."""

import base64
import io

import pytest
from ekara_core.kernel import KernelSession
from ekara_core.kernel_ext import loader_code
from PIL import Image

pytestmark = pytest.mark.kernel

PLOT = (
    "import matplotlib, matplotlib.pyplot as plt\n"
    "fig, ax = plt.subplots(); ax.bar(['a', 'b'], [1, 2]); plt.show()\n"
    "print(matplotlib.rcParams['figure.facecolor'], matplotlib.rcParams['axes.edgecolor'],"
    " matplotlib.rcParams['axes.spines.top'],"
    " matplotlib.rcParams['axes.prop_cycle'].by_key()['color'][0])"
)


def _run(tmp_path):
    with KernelSession(cwd=tmp_path) as k:
        assert k.execute(loader_code(), silent=True).status == "ok"
        r = k.execute(PLOT)
    assert r.status == "ok", r.error
    text = "".join(o.get("text", "") for o in r.outputs if o["output_type"] == "stream")
    png = next(o["data"]["image/png"] for o in r.outputs if "image/png" in o.get("data", {}))
    return text, Image.open(io.BytesIO(base64.b64decode(png)))


def test_style_is_transparent_and_neutral(tmp_path, monkeypatch):
    monkeypatch.delenv("MATPLOTLIBRC", raising=False)
    monkeypatch.delenv("EKARA_MPL_STYLE", raising=False)
    text, im = _run(tmp_path)
    assert text.split() == ["none", "#787b8a", "False", "#8b7bff"]  # Night-shift accent first
    assert "matplotlib" not in text.lower()  # no font warnings
    assert im.mode == "RGBA" and im.getpixel((2, 2))[3] == 0  # transparent corner


def test_user_configuration_wins_key_by_key(tmp_path, monkeypatch):
    """DES-r3-07: a matplotlibrc of the user's own (here MATPLOTLIBRC, as in the review
    container) keeps every key it sets; Ekara's style fills in the rest, so figures still
    match the app instead of falling back to the v1 look."""
    rc = tmp_path / "rc"
    rc.mkdir()
    (rc / "matplotlibrc").write_text("axes.edgecolor: red\nfigure.dpi: 200\n")
    monkeypatch.setenv("MATPLOTLIBRC", str(rc))
    text, _im = _run(tmp_path)
    assert text.split() == ["none", "red", "False", "#8b7bff"]


SIZES = (
    "import matplotlib\nfrom matplotlib import font_manager\nr = matplotlib.rcParams\n"
    "print(r['axes.titlesize'], r['axes.titleweight'], r['xtick.labelsize'], r['axes.labelsize'],"
    " r['figure.dpi'], font_manager.findfont('Geist', fallback_to_default=False).rsplit('/', 1)[-1])"
)


def test_night_shift_type(tmp_path, monkeypatch):
    """DES-r3-07: a 12 px semi-bold title, 9 px ticks, and the bundled Geist."""
    monkeypatch.delenv("MATPLOTLIBRC", raising=False)
    monkeypatch.delenv("EKARA_MPL_STYLE", raising=False)
    with KernelSession(cwd=tmp_path) as k:
        assert k.execute(loader_code(), silent=True).status == "ok"
        r = k.execute(SIZES)
    assert r.status == "ok", r.error
    text = "".join(o.get("text", "") for o in r.outputs if o["output_type"] == "stream")
    assert text.split() == ["12.0", "600", "9.0", "10.0", "110.0", "Geist-Regular.ttf"]


def test_opt_out(tmp_path, monkeypatch):
    monkeypatch.delenv("MATPLOTLIBRC", raising=False)
    monkeypatch.setenv("EKARA_MPL_STYLE", "off")
    text, im = _run(tmp_path)
    assert text.split()[0] == "white" and im.getpixel((2, 2))[3] == 255


def test_no_font_weight_notes_in_the_output(tmp_path, monkeypatch):
    """A user family list ending in DejaVu Sans (no 600 weight) must not print matplotlib's
    "Failed to find font weight 600" note under every figure (fix-r5, seen in review)."""
    rc = tmp_path / "rc"
    rc.mkdir()
    (rc / "matplotlibrc").write_text("font.family: Geist, sans-serif, DejaVu Sans\n")
    monkeypatch.setenv("MATPLOTLIBRC", str(rc))
    monkeypatch.delenv("EKARA_MPL_STYLE", raising=False)
    with KernelSession(cwd=tmp_path) as k:
        assert k.execute(loader_code(), silent=True).status == "ok"
        r = k.execute("import matplotlib.pyplot as plt\nfig, ax = plt.subplots(); ax.set_title('t'); plt.show()")
    assert r.status == "ok", r.error
    text = "".join(o.get("text", "") for o in r.outputs if o["output_type"] == "stream")
    assert "findfont" not in text
    assert any("image/png" in o.get("data", {}) for o in r.outputs)
