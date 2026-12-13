"""Classic CLI Ctrl+V: paste plain clipboard text before image attach.

Regression for #169004 — binding c-v previously only tried clipboard image
attach, so Windows consoles that deliver raw 0x16 never inserted text.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import patch

from prompt_toolkit.buffer import Buffer

import hermes_cli.cli_tui_mixin as mixin_mod


class _Cli(mixin_mod.CLITuiMixin):
    def __init__(self):
        self.config = {
            "paste_collapse_threshold": 0,
            "paste_collapse_char_threshold": 0,
        }
        self._tui_paste_counter = 0
        self._attached_images = []
        self.image_calls = 0

    def _try_attach_clipboard_image(self) -> bool:
        self.image_calls += 1
        return True

    def _recover_terminal_input_modes(self, reason=""):
        return None


def _event(buffer: Buffer):
    app = SimpleNamespace(current_buffer=buffer, invalidate=lambda: None)
    return SimpleNamespace(app=app, current_buffer=buffer)


def test_ctrl_v_inserts_clipboard_text_and_skips_image_attach():
    cli = _Cli()
    buffer = Buffer()
    buffer.text = "prefix "
    buffer.cursor_position = len(buffer.text)

    with patch("hermes_cli.clipboard.read_clipboard_text", return_value="CTRLV-TEST-123"), \
         patch("hermes_cli.clipboard.is_usable_clipboard_text", return_value=True):
        cli._tui_handle_ctrl_v(_event(buffer))

    assert buffer.text == "prefix CTRLV-TEST-123"
    assert cli.image_calls == 0


def test_ctrl_v_falls_back_to_image_when_clipboard_has_no_usable_text():
    cli = _Cli()
    buffer = Buffer()
    invalidated = []

    event = _event(buffer)
    event.app = SimpleNamespace(
        current_buffer=buffer,
        invalidate=lambda: invalidated.append(True),
    )

    with patch("hermes_cli.clipboard.read_clipboard_text", return_value=None), \
         patch("hermes_cli.clipboard.is_usable_clipboard_text", return_value=False):
        cli._tui_handle_ctrl_v(event)

    assert buffer.text == ""
    assert cli.image_calls == 1
    assert invalidated == [True]


def test_ctrl_v_whitespace_only_clipboard_still_tries_image():
    cli = _Cli()
    buffer = Buffer()

    with patch("hermes_cli.clipboard.read_clipboard_text", return_value="  \n"):
        cli._tui_handle_ctrl_v(_event(buffer))

    assert buffer.text == ""
    assert cli.image_calls == 1
