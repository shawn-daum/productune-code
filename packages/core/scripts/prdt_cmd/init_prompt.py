# prdt CLI part `init_prompt` (T-1585): init prompts — gum/fzf select · first version (T-332)
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("init_prompt")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── init ──────────────────────────────────────────────────────────────────────

def select_choice(options, header):
    """Arrow-key select via gum/fzf when installed (T-332). options: [(label, value), ...].
    Returns the matching value, or None if neither tool is present/usable — caller must
    fall back to its own text input() in that case so both paths collect the same value.
    Capture stdout ONLY: both tools print the selection on stdout but DRAW the menu on
    stderr (gum) / the tty — piping stderr too renders an invisible "blind menu" that
    still eats keystrokes (real-terminal bug found post-ship)."""
    labels = [label for label, _ in options]

    def resolve(raw):
        sel = (raw or "").strip()
        return next((v for l, v in options if l == sel), None)

    if shutil.which("gum"):
        try:
            proc = subprocess.run(["gum", "choose", "--header", header, *labels],
                                  stdout=subprocess.PIPE, text=True)
        except OSError:
            return None
        return resolve(proc.stdout) if proc.returncode == 0 else None
    if shutil.which("fzf"):
        try:
            proc = subprocess.run(["fzf", "--prompt", f"{header}> ", "--reverse"],
                                  input="\n".join(labels), stdout=subprocess.PIPE, text=True)
        except OSError:
            return None
        return resolve(proc.stdout) if proc.returncode == 0 else None
    return None


def prompt_version(default):
    """Interactive first-version prompt (v0.1/v1/custom) — arrow-key select via gum/fzf
    when available, text input() fallback otherwise (T-332)."""
    m = load_messages()  # T-1521: every line below comes from prdt-messages.json (ko + en)
    print(msg(m, "init.version.intro.v01"))
    print(msg(m, "init.version.intro.v1"))
    options = [
        (msg(m, "init.version.option.v01"), "v0.1"),
        (msg(m, "init.version.option.v1"), "v1"),
        (msg(m, "init.version.option.other"), "__other__"),
    ]
    chosen = select_choice(options, msg(m, "init.version.header"))
    if chosen is None or chosen == "__other__":
        return input(msg(m, "init.version.prompt", default=default)).strip() or default
    return chosen
