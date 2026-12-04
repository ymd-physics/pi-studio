#!/usr/bin/env python3
"""Offline native zsh display checks; isolated HOME, no real shell configuration."""
import importlib.util
import re
import tempfile
import time
from pathlib import Path

spec = importlib.util.spec_from_file_location('terminal_probe', Path(__file__).with_name('terminal-zsh-probe.py'))
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def drain(shell):
    for _ in range(3):
        shell.poll(.04)
    data, shell.terminal = shell.terminal, b''
    return data


def submit(shell, command):
    drain(shell)
    shell.run(command)
    return drain(shell)


def plain(data):
    return re.sub(rb'\x1b\[[0-?]*[ -/]*[@-~]', b'', data).decode()


with tempfile.TemporaryDirectory(prefix='terminal-display-') as tmp:
    home = Path(tmp)
    (home / '.zshrc').write_text('''
PROMPT='ORIGINAL> '
HISTFILE=$HOME/history
SAVEHIST=0
autoload -Uz add-zsh-hook
_before_prompt() { return 0; }
add-zsh-hook precmd _before_prompt
source "''' + str(probe.ROOT / 'resources/terminal/zsh-integration.zsh') + '''"
''')
    shell = probe.Shell(home)
    try:
        data = submit(shell, 'printf hello')
        text = plain(data)
        assert 'printf hello' in text and 'hello' in text, text
        assert text.count('Completed ·') == 1 and '───' in text, text
        assert text.rindex('ORIGINAL> ') > text.index('Completed ·'), text
        data = submit(shell, 'false')
        assert 'Exit 1 ·' in plain(data) and 'Completed ·' not in plain(data), data
        data = submit(shell, 'export DISPLAY_PROBE=1')
        assert plain(data).count('Completed ·') == 1, data
        data = submit(shell, "printf '%s\\n' '你好'; printf '%s\\n' 'second line'")
        assert '你好' in plain(data) and plain(data).count('Completed ·') == 1, data
        for seconds, expected in [(61, '1 m 01 s'), (3661, '1 h 01 m 01 s'), (90061, '1 d 01 h 01 m 01 s')]:
            data = submit(shell, f'_terminal_proof_started=$(( EPOCHREALTIME - {seconds} ))')
            assert 'Completed · ' + expected in plain(data), data
        data = submit(shell, '_terminal_proof_started=$(( EPOCHREALTIME - 3661 )); false')
        assert 'Exit 1 · 1 h 01 m 01 s' in plain(data), data
        data = submit(shell, "printf '\\033[?1049hFULLSCREEN\\033[?1049l'")
        assert data.index(b'\x1b[?1049l') < data.index(b'Completed'), data
        drain(shell)
        shell.send_tty(b'touch MUST_NOT_EXIST')
        shell.until_output(b'touch MUST_NOT_EXIST')
        shell.send_tty(b'\x03')
        shell.wait_init('start')
        assert 'Completed ·' not in plain(drain(shell))
        assert not (home / 'MUST_NOT_EXIST').exists()
        shell.send_tty(b"/bin/sh -c 'printf PROGRAM_READY; exec sleep 5'\r")
        shell.until(f'0;running;{shell.generation}'.encode())
        deadline = time.monotonic() + 4
        while shell.terminal.count(b'PROGRAM_READY') < 2:
            assert time.monotonic() < deadline, shell.terminal
            shell.poll(.02)
        shell.send_tty(b'\x03')
        shell.wait_init('start')
        data = drain(shell)
        assert 'Exit 130 ·' in plain(data) and 'Completed ·' not in plain(data), data
        print('PASS native echo, prompt, completion footer, Unicode, alternate screen and Ctrl+C')
    finally:
        shell.close()
