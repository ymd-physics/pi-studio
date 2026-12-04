#!/usr/bin/env python3
"""Offline real environment activation; isolated HOME, never the operator's config.

Optional real Conda check: PI_STUDIO_TEST_CONDA=/path/to/etc/profile.d/conda.sh
No packages are installed: temporary empty Conda prefixes are enough to activate.
"""
import importlib.util
import os
import shlex
import tempfile
from pathlib import Path

spec = importlib.util.spec_from_file_location('terminal_probe', Path(__file__).with_name('terminal-zsh-probe.py'))
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def submit(shell, command):
    shell.run(command)


conda = os.environ.get('PI_STUDIO_TEST_CONDA')
if not conda:
    print('SKIP real Conda activation: set PI_STUDIO_TEST_CONDA to conda.sh')
else:
    conda = Path(conda).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix='terminal-conda-') as tmp:
        home = Path(tmp)
        for name in ('research', 'second env'):
            (home / name / 'conda-meta').mkdir(parents=True)
            (home / name / 'conda-meta/history').touch()
        # No activation scripts, network, real environments, or user configuration.
        (home / '.zshrc').write_text(f'''
PROMPT='native> '
HISTFILE=$HOME/history
SAVEHIST=0
export CONDARC=$HOME/condarc CONDA_NO_PLUGINS=true
source {shlex.quote(str(conda))}
source {shlex.quote(str(probe.ROOT / 'resources/terminal/zsh-integration.zsh'))}
''')
        shell = probe.Shell(home)
        try:
            for name in ('research', 'second env', 'research'):
                submit(shell, f'conda activate {shlex.quote(str(home / name))}')
                assert shell.environment == {'conda': name}, shell.environment
                submit(shell, 'print -r -- "$PS1" > prompt; print -r -- "$CONDA_PROMPT_MODIFIER" > modifier')
                # Prefix-activated environments may use an absolute path in PS1.
                modifier = (home / 'modifier').read_text().rstrip('\n')
                assert modifier and (home / 'prompt').read_text() == modifier + 'native> \n', repr((home / 'prompt').read_text())
            # A subshell-only activation must never leak into the parent UI state.
            submit(shell, f'(conda activate {shlex.quote(str(home / "second env"))})')
            assert shell.environment == {'conda': 'research'}, shell.environment
            # Conda retains previous activation levels even without --stack.
            for previous in ('second env', 'research', None):
                submit(shell, 'conda deactivate')
                expected = {'conda': previous} if previous else {}
                assert shell.environment == expected, shell.environment
            submit(shell, 'print -r -- "$PS1" > prompt')
            assert (home / 'prompt').read_text() == 'native> \n'
            submit(shell, f'conda activate {shlex.quote(str(home / "second env"))}')
            assert shell.environment == {'conda': 'second env'}, shell.environment
            submit(shell, 'conda deactivate')
            assert shell.environment == {}, shell.environment
            print('PASS real Conda activate/switch/deactivate, native prompts, spaces, subshell isolation and direct input')
        finally:
            shell.close()
