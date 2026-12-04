# Read-only shell metadata; source only after the user's startup files.
[[ -o interactive && -n $PI_DESKTOP_TERMINAL_SOCKET && ${#PI_DESKTOP_TERMINAL_TOKEN} -ge 32 && ${#PI_DESKTOP_TERMINAL_TOKEN} -le 64 && $PI_DESKTOP_TERMINAL_TOKEN != *[^0-9a-fA-F]* ]] || { print -u2 -- 'Terminal integration: invalid socket or token.'; return 1; }
zmodload zsh/net/socket zsh/datetime || return 1
zsocket "$PI_DESKTOP_TERMINAL_SOCKET" || return 1
typeset -gi _terminal_proof_fd_number=$REPLY
print -r -u $_terminal_proof_fd_number -- "0;hello;1;$PI_DESKTOP_TERMINAL_TOKEN;$$" || return 1
unset PI_DESKTOP_TERMINAL_TOKEN
autoload -Uz add-zsh-hook add-zle-hook-widget
typeset -gi _terminal_proof_generation=0
typeset -gF _terminal_proof_started=0
typeset -g _terminal_proof_conda_name='' _terminal_proof_venv_name='' _terminal_proof_conda_hex='' _terminal_proof_venv_hex=''
# Never replace the user's prompt, line editor, key bindings, or completion setup.
_terminal_proof_emit() { print -r -u $_terminal_proof_fd_number -- "$1" || _terminal_proof_disconnect }
_terminal_proof_hex() { REPLY=$(print -rn -- "$1" | od -v -An -tx1 | tr -d ' \n'); }
_terminal_proof_duration() {
  local -F elapsed=$1
  (( elapsed < 0 )) && elapsed=0
  if (( elapsed < 60 )); then
    printf -v REPLY '%.2f s' $elapsed
    return
  fi
  local -i seconds=$(( elapsed ))
  if (( seconds >= 86400 )); then
    printf -v REPLY '%d d %02d h %02d m %02d s' $(( seconds / 86400 )) $(( seconds % 86400 / 3600 )) $(( seconds % 3600 / 60 )) $(( seconds % 60 ))
  elif (( seconds >= 3600 )); then
    printf -v REPLY '%d h %02d m %02d s' $(( seconds / 3600 )) $(( seconds % 3600 / 60 )) $(( seconds % 60 ))
  else
    printf -v REPLY '%d m %02d s' $(( seconds / 60 )) $(( seconds % 60 ))
  fi
}
_terminal_proof_precmd() {
  local -i command_status=$?
  local -F elapsed
  local duration rule label
  local -i width
  if (( _terminal_proof_started > 0 )); then
    elapsed=$(( EPOCHREALTIME - _terminal_proof_started ))
    _terminal_proof_started=0
    _terminal_proof_duration "$elapsed"
    duration=$REPLY
    if (( command_status == 0 )); then label="Completed · $duration"; else label="Exit $command_status · $duration"; fi
    width=$(( COLUMNS - ${#label} - 4 ))
    (( width < 3 )) && width=3
    (( width > 24 )) && width=24
    printf -v rule '%*s' $width ''
    rule=${rule// /─}
    printf '\n\e[0;2m%s  %s\e[0m\n\n' "$label" "$rule"
  fi
  return 0
}
_terminal_proof_running() {
  if (( _terminal_proof_fd_number >= 0 )); then
    _terminal_proof_started=$EPOCHREALTIME
    _terminal_proof_emit "0;running;$_terminal_proof_generation"
  fi
  return 0
}
_terminal_proof_init() {
  (( _terminal_proof_fd_number >= 0 )) || return
  if (( _terminal_proof_generation >= 1000000000 )); then _terminal_proof_disconnect; return; fi
  (( ++_terminal_proof_generation ))
  # Only report known display names, not the shell's full environment.
  local cwd_hex conda_name='' venv_name=''
  if [[ -n $CONDA_PREFIX ]]; then
    conda_name=${CONDA_DEFAULT_ENV:-${CONDA_PREFIX:t}}
    [[ $conda_name == */* ]] && conda_name=${conda_name:t}
  fi
  [[ -n $VIRTUAL_ENV ]] && venv_name=${VIRTUAL_ENV_PROMPT:-${VIRTUAL_ENV:t}}
  conda_name=${conda_name[1,128]} venv_name=${venv_name[1,128]}
  # Cache label encoding so unchanged environments do not spawn extra helpers.
  if [[ $conda_name != $_terminal_proof_conda_name ]]; then
    _terminal_proof_hex "$conda_name"; _terminal_proof_conda_hex=$REPLY _terminal_proof_conda_name=$conda_name
  fi
  if [[ $venv_name != $_terminal_proof_venv_name ]]; then
    _terminal_proof_hex "$venv_name"; _terminal_proof_venv_hex=$REPLY _terminal_proof_venv_name=$venv_name
  fi
  _terminal_proof_hex "$PWD"; cwd_hex=$REPLY
  _terminal_proof_emit "0;init;$CONTEXT;$_terminal_proof_generation;$cwd_hex;$_terminal_proof_conda_hex;$_terminal_proof_venv_hex"
}
_terminal_proof_finish() { (( _terminal_proof_fd_number >= 0 )) && _terminal_proof_emit "0;finish;$CONTEXT;$_terminal_proof_generation" }
_terminal_proof_disconnect() {
  (( _terminal_proof_fd_number >= 0 )) || return
  exec {_terminal_proof_fd_number}>&-
  _terminal_proof_fd_number=-1
}
add-zsh-hook precmd _terminal_proof_precmd
add-zsh-hook preexec _terminal_proof_running
add-zle-hook-widget line-init _terminal_proof_init
add-zle-hook-widget line-finish _terminal_proof_finish
