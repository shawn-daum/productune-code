# prdt CLI part `po_launch` (T-1585): PO launch helpers — legacy layout kind · terminal input reset · run claude then restore · session-end update line
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("po_launch")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


def legacy_kind(d):
    d = Path(d)
    if (d / ".productune" / "po-state.json").is_file():
        return "full"
    if (d / ".productune-lite" / "po-state.json").is_file():
        return "lite"
    return None


def reset_terminal_input_modes(after_session=False):
    """T-799: some program run before us (a killed/interrupted arrow-key
    picker is the reproduced case — see below) can leave mouse tracking or
    focus reporting turned ON and never send the matching disable sequence.
    Left on, every mouse move or focus change lands as raw escape bytes
    (`^[[O^[[I…`, `^[[<35;8;1M…`) in Claude Code's own input once we hand it
    the tty. Write the disable sequences ourselves right before that handoff,
    rather than trust every past or future subprocess to have cleaned up
    after itself.

    Reproduced (2026-09-29): `select_choice`'s `fzf` branch (arrow-key first-
    version prompt, `prompt_version` above) enables mouse tracking as
    `\\x1b[?1000h\\x1b[?1002h\\x1b[?1006h` on start; killed abruptly (SIGKILL,
    standing in for an interrupted/crashed run) it exits without ever writing
    the matching `l` disable — confirmed via a pty capture. `gum choose` did
    NOT reproduce the same way (no mouse modes in its own byte stream in that
    capture). Focus reporting (1004) was not reproduced from either tool here;
    it is reset anyway since a stray enable from anywhere upstream is exactly
    what this guards against.

    Mouse tracking: 1000 (X10) / 1002 (button-event) / 1003 (any-motion) /
    1006 (SGR encoding) / 1015 (urxvt encoding). Focus reporting: 1004.
    Only on a real tty — writing these to a pipe/file would corrupt it.

    T-843: turning a mode off only stops FUTURE events. Event bytes the
    terminal already sent — while the previous Claude Code was exiting and
    while this process started — sit in the tty input queue and the new
    Claude Code reads them as typed input (pty experiment 2026-09-30: with
    the reset alone, focus/mouse bytes injected before and 5 ms after it all
    reached the exec'd program; with the flush below, none did). So after
    the disable, discard pending input, wait briefly for events still in
    flight from before the terminal processed the disable, and discard
    again. Cost: ~80 ms per launch; anything typed ahead during prdt's own
    startup is dropped with it.

    T-957: `after_session=True` is the same reset run AFTER Claude Code exits
    (`run_claude_then_restore`), additionally turning off bracketed paste
    (2004), popping the kitty keyboard-protocol stack (`CSI < 99 u` — the
    leftover that makes ctrl+c arrive as `^[[99;5u`) and resetting
    modifyOtherKeys (`CSI > 4 ; 0 m`)."""
    if not sys.stdout.isatty():
        return
    # T-957: with `stty -tostop` a background `prdt &` may still write to the
    # tty and would spray these bytes into the foreground job's screen.
    try:
        if os.tcgetpgrp(sys.stdout.fileno()) != os.getpgrp():
            return
    except (OSError, ValueError):
        return
    reset = "".join(f"\x1b[?{mode}l" for mode in (1000, 1002, 1003, 1006, 1015, 1004))
    if after_session:
        reset += "\x1b[?2004l\x1b[<99u\x1b[>4;0m"
    try:
        sys.stdout.write(reset)
        sys.stdout.flush()
    except OSError:
        pass
    discard_pending_tty_input()


def discard_pending_tty_input(settle=0.08):
    """T-843: drop bytes queued in stdin's tty input (see
    `reset_terminal_input_modes`). No-op unless stdin is a real tty."""
    try:
        fd = sys.stdin.fileno()
        if not os.isatty(fd):
            return
        # A background process group may not touch the tty's queues: tcflush
        # would stop us with SIGTTOU (`prdt &` under job control) before we
        # reach exec. Skip flush + drain unless we are the foreground group;
        # any error asking counts as "not foreground".
        try:
            if os.tcgetpgrp(fd) != os.getpgrp():
                return
        except OSError:
            return
        import termios, time
        termios.tcflush(fd, termios.TCIFLUSH)
        time.sleep(settle)
        termios.tcflush(fd, termios.TCIFLUSH)
    except (OSError, ValueError, AttributeError):
        pass


def run_claude_then_restore(cmd, env=None):
    """T-957: run Claude Code as a child (not `execvp`) so prdt outlives it and
    can put the terminal back. Claude Code turns on SGR any-motion mouse
    (1003/1006), focus reporting (1004) and the kitty keyboard protocol for
    its own UI; when it exits through /exit or ctrl+c some of those are still
    on, and the shell prompt that follows prints every mouse move / focus
    change / ctrl+c as `^[[<35;4;4M` `^[[O` `^[[I` `^[[99;5u`. After the
    child ends: disable the modes, flush queued event bytes
    (`reset_terminal_input_modes(after_session=True)`).

    Handoff parity with exec: the child shares our process group, so tty
    signals (ctrl+c, ctrl+z, SIGWINCH) reach it directly — SIGINT is ignored
    here so ctrl+c only ends the child, and SIGTERM/SIGHUP/SIGQUIT sent to
    prdt alone are forwarded. Exit status: the child's code; if it died by a
    signal, restore, then die by that same signal. Raises FileNotFoundError
    when `claude` is missing."""
    import signal
    # close_fds=False: exec parity — fds above 2 inherited from the caller
    # (`prdt 3>file`) reach claude.
    proc = subprocess.Popen(cmd, close_fds=False, env=env)
    old = {signal.SIGINT: signal.signal(signal.SIGINT, signal.SIG_IGN)}
    for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGQUIT):
        old[sig] = signal.signal(sig, lambda n, _f: proc.send_signal(n))
    resumed = []

    def on_cont(_n, _f):
        # Shell job control SIGCONTs the whole process group, child included.
        # Do NOT forward it: this handler runs late and a forwarded CONT would
        # undo the child's NEXT self-stop.
        resumed.append(1)
    old[signal.SIGCONT] = signal.signal(signal.SIGCONT, on_cont)
    try:
        while True:
            _pid, st = os.waitpid(proc.pid, os.WUNTRACED)
            if os.WIFSTOPPED(st):
                # Group stop (ctrl+z): we were stopped too and a SIGCONT already
                # ran `on_cont`. Child stopped ALONE (kill(getpid(), SIGTSTP)):
                # stop with it so the shell gets its prompt back; the shell's
                # SIGCONT (sent to the whole group) resumes us and the child.
                if resumed:
                    del resumed[:]
                else:
                    os.kill(os.getpid(), signal.SIGSTOP)
                    # Woke: wait for on_cont (Python-level handlers run late) and
                    # clear its flag, or the NEXT self-stop would be mistaken
                    # for a group stop.
                    import time
                    deadline = time.time() + 1
                    while not resumed and time.time() < deadline:
                        time.sleep(0.005)
                    del resumed[:]
                continue
            rc = -os.WTERMSIG(st) if os.WIFSIGNALED(st) else os.WEXITSTATUS(st)
            proc.returncode = rc
            break
    finally:
        for sig, handler in old.items():
            signal.signal(sig, handler)
        try:
            reset_terminal_input_modes(after_session=True)
        except Exception:
            pass
    print_session_end_update_line()        # T-1616: never changes rc
    if rc < 0:
        try:
            signal.signal(-rc, signal.SIG_DFL)  # SIGKILL/SIGSTOP are uncatchable
        except (OSError, ValueError):
            pass
        os.kill(os.getpid(), -rc)
        sys.exit(128 - rc)
    sys.exit(rc)


def session_end_update_line():
    """T-1616 (design P3, update-nudge-c.html): the one line the terminal shows after
    the Claude Code session started by bare `prdt` ends, from the T-1614 cache via
    `update_notice` — or None (up to date, nothing to say)."""
    repo = prdt_repo_dir()
    code_root = git_toplevel(repo) if repo else None
    installed = releases_local(code_root)[0] if code_root else None
    notice = update_notice(_read_update_state(), installed=installed)
    if not notice:
        return None
    m = load_messages()
    if notice["kind"] == "new":
        return msg(m, "update.session-end.new", new=notice["new"], installed=installed or "?")
    if notice["kind"] == "norepo":
        return msg(m, "update.session-end.norepo")
    if notice.get("last_ok"):
        return msg(m, "update.session-end.failed", day=notice["last_ok"][5:])   # MM-DD
    return msg(m, "update.session-end.failed-never")


def print_session_end_update_line():
    """Print `session_end_update_line` on a tty stdout only; any failure prints nothing."""
    try:
        if not sys.stdout.isatty():
            return
        line = session_end_update_line()
        if line:
            print(line, flush=True)
    except Exception:
        pass
