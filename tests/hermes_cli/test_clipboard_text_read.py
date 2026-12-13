"""Tests for native clipboard text read (hermes_cli/clipboard.py).

Mirrors ui-tui readClipboardText / isUsableClipboardText: pbpaste /
PowerShell Get-Clipboard (base64) / wl-paste / xclip.
"""
from __future__ import annotations

import base64
import subprocess
from unittest.mock import patch

import pytest

from hermes_cli import clipboard as clip


def _completed(stdout="", returncode=0):
    return subprocess.CompletedProcess(args=[], returncode=returncode, stdout=stdout, stderr="")


@pytest.mark.platforms("macos")
def test_darwin_uses_pbpaste():
    with patch.object(clip.subprocess, "run", return_value=_completed("hello world\n")) as run:
        assert clip.read_clipboard_text() == "hello world\n"
    assert run.call_args[0][0] == ["pbpaste"]


@pytest.mark.platforms("windows")
def test_windows_uses_powershell_base64():
    payload = "from windows\r\n"
    b64 = base64.b64encode(payload.encode("utf-8")).decode("ascii")
    with patch.object(clip.subprocess, "run", return_value=_completed(b64 + "\n")) as run:
        assert clip.read_clipboard_text() == payload
    argv = run.call_args[0][0]
    assert argv[0] == "powershell"
    assert "-NoProfile" in argv and "-NonInteractive" in argv
    assert "Get-Clipboard -Raw" in argv[-1]


@pytest.mark.platforms("linux")
def test_linux_falls_through_to_xclip():
    calls = []

    def fake_run(argv, **kwargs):
        calls.append(argv[0])
        if argv[0] == "xclip":
            return _completed("from xclip\n")
        return _completed(returncode=1)

    with patch.object(clip, "_is_wsl", return_value=False), \
         patch.object(clip.os.environ, "get", lambda k, d=None: "wayland-1" if k == "WAYLAND_DISPLAY" else None), \
         patch.object(clip.subprocess, "run", side_effect=fake_run):
        assert clip.read_clipboard_text() == "from xclip\n"
    assert calls == ["wl-paste", "xclip"]


@pytest.mark.platforms("linux")
def test_wsl_uses_powershell_exe_base64():
    payload = "你好世界 🎉"
    b64 = base64.b64encode(payload.encode("utf-8")).decode("ascii")

    def fake_run(argv, **kwargs):
        assert argv[0] == "powershell.exe"
        return _completed(b64)

    with patch.object(clip, "_is_wsl", return_value=True), \
         patch.object(clip.subprocess, "run", side_effect=fake_run):
        assert clip.read_clipboard_text() == payload


def test_returns_none_when_every_backend_fails():
    with patch.object(clip, "_read_clipboard_commands", return_value=[
        (["missing-tool"], False),
    ]), patch.object(clip.subprocess, "run", side_effect=FileNotFoundError):
        assert clip.read_clipboard_text() is None


def test_is_usable_clipboard_text_accepts_plain_text():
    assert clip.is_usable_clipboard_text("hello world\n") is True


def test_is_usable_clipboard_text_rejects_empty_or_whitespace():
    assert clip.is_usable_clipboard_text("") is False
    assert clip.is_usable_clipboard_text(None) is False
    assert clip.is_usable_clipboard_text("  \n\t") is False


def test_is_usable_clipboard_text_rejects_binary_looking_payloads():
    assert clip.is_usable_clipboard_text("PNG\x00\x01\x02\x03IHDR") is False
    assert clip.is_usable_clipboard_text("TIFF\ufffd\ufffd\ufffdmetadata") is False
