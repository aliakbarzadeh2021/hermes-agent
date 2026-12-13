"""Windows update ACL repair contracts (the Windows ACL effect: ``tests/test_hermes_dir_acl_windows.py``)."""

import os
import subprocess
import time
from pathlib import Path

import pytest

import hermes_dir_acl
from hermes_cli import update_windows_acl as maint


def _dir_link(link: Path, target: Path) -> None:
    """Directory symlink, or an NTFS junction when the host lacks symlink privilege (WinError 1314)."""
    try:
        link.symlink_to(target, target_is_directory=True)
    except OSError as exc:
        if getattr(exc, "winerror", None) != 1314:
            raise
        target.mkdir(parents=True, exist_ok=True)
        subprocess.check_call(["cmd", "/c", "mklink", "/J", str(link), str(target)],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def _fake_elevated(monkeypatch, tmp_path, elevated=True):
    granted, runs = [], []
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "home"))
    sid_row = '"host\\\\user","S-1-5-21-1-2-3-1001"\n'  # whoami /user /fo csv /nh

    def run(argv, **kw):
        runs.append(argv)
        return subprocess.CompletedProcess(argv, 0, sid_row if argv[0] == "whoami" else "", "")

    monkeypatch.setattr(subprocess, "run", run)
    # The fixture stands in for the non-propagating pywin32 writer, so the walk it drives is the
    # streaming one — its availability probe has to be faked with it.
    monkeypatch.setattr(hermes_dir_acl, "_native_writer_importable", lambda: True)
    monkeypatch.setattr(hermes_dir_acl, "process_is_elevated", lambda: elevated)
    monkeypatch.setattr(hermes_dir_acl, "_grant_with_pywin32",
                        lambda path, *_a, **_k: granted.append(os.path.realpath(path)))
    return granted, runs


def test_repair_runs_only_from_an_elevated_update(monkeypatch, tmp_path):
    """A non-elevated update created nothing Administrators-only and could not rewrite it anyway;
    the recursive grant over the whole home is skipped there."""
    (tmp_path / "home").mkdir()
    granted, runs = _fake_elevated(monkeypatch, tmp_path, elevated=False)
    maint.repair_windows_home_acl()  # the production call: probed, unelevated
    maint.repair_windows_home_acl(elevated=False)
    assert granted == [] and runs == []
    maint.repair_windows_home_acl(elevated=True)
    assert granted == [str(tmp_path / "home")]


def test_repair_never_recurses_through_a_link_inside_the_home(monkeypatch, tmp_path):
    """P2-5: ``icacls HOME /grant ... /T`` follows junctions inside the home, so an elevated update
    granted the user full control of whatever a same-user junction pointed at."""
    home = tmp_path / "home"
    (home / "cache").mkdir(parents=True)
    outside = tmp_path / "Program Files" / "X"
    (outside / "bin").mkdir(parents=True)
    _dir_link(home / "cache" / "images", outside)
    granted, runs = _fake_elevated(monkeypatch, tmp_path)
    maint.repair_windows_home_acl()
    assert not any(argv and argv[0] == "icacls" and "/T" in argv for argv in runs), runs
    # cache/ is pruned: the directory itself is granted, its children (incl. the junction) are not
    # walked — so the junction never becomes a grant target either.
    assert granted == [str(home), str(home / "cache")]


def test_repair_stays_owed_when_nothing_could_be_granted(monkeypatch, tmp_path):
    (tmp_path / "home").mkdir()
    _fake_elevated(monkeypatch, tmp_path)

    def denied(path, *_a, **_k):
        raise OSError("access denied")

    monkeypatch.setattr(hermes_dir_acl, "_grant_with_pywin32", denied)
    with pytest.raises(RuntimeError, match="could not restore user access"):
        maint.repair_windows_home_acl()


def test_repair_walks_below_an_operator_linked_home(monkeypatch, tmp_path):
    """Review-9 (d): with HERMES_HOME itself a link the tree repair returned (0, [home], []) and the
    update step reported success having repaired nothing. The home is pinned to its real dir; a link
    beneath it is still refused."""
    real = tmp_path / "real-home"
    (real / "state").mkdir(parents=True)
    (real / "state" / "s.json").write_text("{}")
    outside = tmp_path / "outside"
    outside.mkdir()
    _dir_link(real / "jn", outside)
    granted, _runs = _fake_elevated(monkeypatch, tmp_path)
    _dir_link(tmp_path / "home", real)
    maint.repair_windows_home_acl()
    assert sorted(granted) == sorted([str(real), str(real / "state"), str(real / "state" / "s.json")])


def test_repair_that_repaired_nothing_stays_owed(monkeypatch, tmp_path):
    _fake_elevated(monkeypatch, tmp_path)
    gone = tmp_path / "gone"
    gone.mkdir()
    _dir_link(tmp_path / "home", gone)
    # Drop the target so pin_root's realpath / the walk has nothing usable to grant.
    gone.rmdir()
    with pytest.raises(RuntimeError, match="nothing was repaired"):
        maint.repair_windows_home_acl()


def test_repair_scopes_out_regenerable_bulk_trees(monkeypatch, tmp_path):
    """#143124: cache / node_modules / __pycache__ dominate large homes; grant the dir once and
    do not descend — existing children keep their ACLs, new children inherit."""
    home = tmp_path / "home"
    (home / "cache" / "scratch").mkdir(parents=True)
    (home / "cache" / "scratch" / "blob").write_bytes(b"x")
    (home / "hermes-agent" / "node_modules" / "pkg").mkdir(parents=True)
    (home / "hermes-agent" / "node_modules" / "pkg" / "index.js").write_text("x")
    (home / "hermes-agent" / "src").mkdir(parents=True)
    (home / "hermes-agent" / "src" / "main.py").write_text("x")
    (home / "installs" / "py" / "__pycache__").mkdir(parents=True)
    (home / "installs" / "py" / "__pycache__" / "x.pyc").write_bytes(b"x")
    (home / "installs" / "py" / "sitecustomize.py").write_text("x")
    granted, _runs = _fake_elevated(monkeypatch, tmp_path)

    maint.repair_windows_home_acl(budget_s=0)

    rel = {os.path.relpath(p, home).replace("\\", "/") for p in granted}
    assert "cache" in rel and "cache/scratch" not in rel and "cache/scratch/blob" not in rel
    assert "hermes-agent/node_modules" in rel
    assert "hermes-agent/node_modules/pkg" not in rel
    assert "hermes-agent/node_modules/pkg/index.js" not in rel
    assert "installs/py/__pycache__" in rel
    assert "installs/py/__pycache__/x.pyc" not in rel
    assert "hermes-agent/src/main.py" in rel
    assert "installs/py/sitecustomize.py" in rel


def test_repair_honours_operator_skip_env(monkeypatch, tmp_path, capsys):
    """#143124: HERMES_SKIP_WINDOWS_ACL_REPAIR clears a wedged elevated host without waiting out
    the walk; the step succeeds so the completion tail can finish and the gateway can start."""
    (tmp_path / "home").mkdir()
    granted, _runs = _fake_elevated(monkeypatch, tmp_path)
    monkeypatch.setenv("HERMES_SKIP_WINDOWS_ACL_REPAIR", "1")

    maint.repair_windows_home_acl(elevated=True)

    assert granted == []
    assert "HERMES_SKIP_WINDOWS_ACL_REPAIR" in capsys.readouterr().err


def test_repair_defers_at_its_budget_instead_of_holding_the_next_launch(monkeypatch, tmp_path, capsys):
    """#143124: the step sits in front of every later launch while it is owed, so a repair that
    cannot finish in its window ends the step and hands over the command that finishes it."""
    home = tmp_path / "home"
    home.mkdir()
    for i in range(4):
        (home / f"f{i}.bin").write_bytes(b"x")
    _fake_elevated(monkeypatch, tmp_path)

    def slow(*_args, **_kwargs):
        time.sleep(0.02)

    monkeypatch.setattr(hermes_dir_acl, "_grant_with_pywin32", slow)

    maint.repair_windows_home_acl(budget_s=0.01)  # returns: deferred, never raises

    err = capsys.readouterr().err
    assert "stopped at its" in err and "entries" in err
    assert "/grant" in err and "/T /C /Q" in err


def test_repair_without_a_budget_walks_the_whole_home(monkeypatch, tmp_path):
    (tmp_path / "home").mkdir()
    granted, _runs = _fake_elevated(monkeypatch, tmp_path)

    maint.repair_windows_home_acl(budget_s=0)  # 0 = unbounded

    assert granted == [str(tmp_path / "home")]
