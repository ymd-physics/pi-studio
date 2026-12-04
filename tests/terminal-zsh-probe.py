#!/usr/bin/env python3
"""Offline native ZLE + read-only metadata proof; isolated HOME and zshrc."""
import os
import pty
import select
import signal
import socket
import secrets
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class Shell:
    def __init__(self, home):
        self.home = home
        path = home / 'socket'
        token = secrets.token_hex(32)
        server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        server.bind(str(path))
        os.chmod(path, 0o600)
        server.listen(1)
        server.settimeout(8)
        self.pid, self.pty_fd = pty.fork()
        if self.pid == 0:
            os.chdir(home)
            os.execve('/bin/zsh', ['/bin/zsh', '-i'], {
                'HOME': str(home), 'ZDOTDIR': str(home), 'PATH': '/usr/bin:/bin:/usr/sbin:/sbin',
                'TERM': 'xterm-256color', 'LANG': 'en_US.UTF-8', 'LC_ALL': 'en_US.UTF-8',
                'PI_DESKTOP_TERMINAL_SOCKET': str(path), 'PI_DESKTOP_TERMINAL_TOKEN': token,
            })
        self.sock, _ = server.accept()
        server.close()
        self.sock.setblocking(False)
        self.events = b''
        self.terminal = b''
        self.generation = 0
        self.input_ready = self.waited_ready = 0
        self.ready_tail = b''
        self.until(f'0;hello;1;{token};{self.pid}'.encode())
        assert token.encode() not in self.terminal
        self.wait_init('start')

    def poll(self, timeout=.1):
        readable, _, _ = select.select([self.sock, self.pty_fd], [], [], timeout)
        for fd in readable:
            try:
                data = fd.recv(65536) if fd is self.sock else os.read(fd, 65536)
            except BlockingIOError:
                continue
            if fd is self.sock:
                self.events += data
            else:
                self.terminal += data
                marker = b'\x1b[?2004h'
                combined = self.ready_tail + data
                self.input_ready += combined.count(marker)
                self.ready_tail = combined[-(len(marker) - 1):]

    def until(self, event, timeout=8):
        needle = event + b'\n'
        deadline = time.monotonic() + timeout
        while needle not in self.events:
            assert time.monotonic() < deadline, (event, self.events, self.terminal)
            self.poll()
        end = self.events.index(needle) + len(needle)
        out, self.events = self.events[:end], self.events[end:]
        return out

    def wait_init(self, context, timeout=8):
        prefix = f'0;init;{context};'.encode()
        deadline = time.monotonic() + timeout
        while True:
            for line in self.events.splitlines(keepends=True):
                if line.startswith(prefix) and line.endswith(b'\n'):
                    self.until(line.rstrip(b'\n'))
                    fields = line.rstrip(b'\n').split(b';')
                    self.generation = int(fields[3])
                    self.cwd = bytes.fromhex(fields[4].decode()).decode()
                    self.environment = {key: bytes.fromhex(value.decode()).decode()
                                        for key, value in zip(('conda', 'venv'), fields[5:]) if value}
                    # Metadata is emitted inside line-init, before ZLE starts
                    # accepting keys. Wait for its native readiness marker so
                    # an immediate synthetic Ctrl+C cannot interrupt that hook.
                    while self.input_ready <= self.waited_ready:
                        assert time.monotonic() < deadline, self.terminal
                        self.poll(.01)
                    self.waited_ready += 1
                    return
            assert time.monotonic() < deadline, (prefix, self.events, self.terminal)
            self.poll()

    def until_output(self, needle, timeout=8):
        deadline = time.monotonic() + timeout
        while needle not in self.terminal:
            assert time.monotonic() < deadline, self.terminal
            self.poll(.01)

    def send_tty(self, data):
        os.write(self.pty_fd, data)

    def run(self, command):
        self.send_tty(command.encode() + b'\r')
        self.wait_init('start')

    def close(self):
        self.sock.close()
        os.close(self.pty_fd)
        try:
            os.kill(self.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        os.waitpid(self.pid, 0)


def main():
    with tempfile.TemporaryDirectory(prefix='zsh-native-proof-') as tmp:
        home = Path(tmp)
        (home / '.zshrc').write_text('''
PROMPT='ORIGINAL> '
PS2='CONTINUATION> '
HISTFILE=$HOME/history
HISTSIZE=100
SAVEHIST=0
autoload -Uz compinit
compinit -i -D
_proofargs() { compadd alpha alpine beta; }
proofcmd() { print -r -- "$*" > completed; }
compdef _proofargs proofcmd
source "''' + str(ROOT / 'resources/terminal/zsh-integration.zsh') + '''"
''')
        shell = Shell(home)
        try:
            shell.run('proofcmd bet\t')
            assert (home / 'completed').read_text() == 'beta\n'
            shell.run('print first > history-proof')
            shell.run('\x1b[A')
            assert (home / 'history-proof').read_text() == 'first\n'
            shell.send_tty(b'touch MUST_NOT_EXIST')
            shell.until_output(b'touch MUST_NOT_EXIST')
            shell.send_tty(b'\x03')
            shell.wait_init('start')
            assert not (home / 'MUST_NOT_EXIST').exists()
            shell.run("print -r -- \"$PS1\" > prompt")
            assert (home / 'prompt').read_text() == 'ORIGINAL> \n'
            shell.send_tty(b'if true; then\r')
            shell.wait_init('cont')
            shell.send_tty(b'\x03')
            shell.wait_init('start')
            shell.send_tty(b"read -rs 'answer?Secret: '; print -r -- \"$answer\" > secret\r")
            shell.until(f'0;running;{shell.generation}'.encode())
            deadline = time.monotonic() + 5
            # The typed command also contains the label. Wait for the second
            # occurrence, emitted by read after it has disabled password echo.
            while shell.terminal.count(b'Secret: ') < 2:
                assert time.monotonic() < deadline
                shell.poll(.02)
            shell.send_tty(b'private-fixture-input\r')
            shell.wait_init('start')
            assert (home / 'secret').read_text() == 'private-fixture-input\n'
            assert b'private-fixture-input' not in shell.terminal
            print('PASS native completion, history, prompt preservation, Ctrl+C, continuation and password input')
        finally:
            shell.close()


if __name__ == '__main__':
    main()
