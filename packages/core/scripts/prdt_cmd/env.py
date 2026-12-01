# prdt CLI part `env` (T-1585): `prdt env check` — value-free credential presence probe (T-677 S1).
# Not a standalone module — prdt_cli.py executes this file into its own namespace at the point
# `_cli_part("env")` sits (shared names, imports and import-time order are prdt_cli.py's).
# No module docstring here: it would overwrite prdt_cli's __doc__ (the `prdt --help` description).


# ── env — value-free credential presence probe (T-677 S1) ───────────────────
#
# The incident this answers (T-677, quoted from the user 2026-09-23): a worker
# wanting to know "did the key get in?" printed the raw `.env.local` line, and
# 80 chars of a real token hit the screen and this session's own record.
# contracts §Secrets bars any credential VALUE, in any environment,
# `.env.local` included — the gap was that there was no way to answer "is it
# set" without looking at it. This command is that way: presence and length only,
# on EVERY exit path, including error messages — no code path below ever
# formats a parsed value into a string that reaches stdout or stderr.

_ENV_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def _env_strip_cr(line):
    """Drop exactly one trailing CR — CRLF support without str.splitlines()'s
    wider separator set (T-677 QA S1: bare \\r, \\x0b, \\x0c, \\x1c-\\x1e,
    U+0085, U+2028, U+2029 are each a "line separator" to splitlines() but
    NOT to a dotenv loader — splitting a value on one of those turns its tail
    into an independent KEY= line, leaking value bytes into a key name that
    list mode then prints)."""
    return line[:-1] if line.endswith("\r") else line


def _env_parse_line(raw):
    """One dotenv line → (key, raw_value) or None (not a KEY=VALUE line).
    Quote-stripping is NOT done here when the value opens a quote that this
    line does not close — that case is open-quote continuation, handled by
    the caller across lines. An inline `# comment` after the value is NOT
    stripped (dotenv syntax is ambiguous there), so a trailing comment counts
    toward the reported length — the raw line is truth, not a guess at
    intent."""
    stripped = _env_strip_cr(raw).strip()
    if not stripped or stripped.startswith("#"):
        return None
    if stripped.startswith("export ") or stripped.startswith("export\t"):
        stripped = stripped[len("export"):].lstrip()
    if "=" not in stripped:
        return None
    key, _, value = stripped.partition("=")
    key = key.strip()
    if not _ENV_KEY_RE.match(key):
        return None
    return key, value


def _env_parse_file(p):
    """Path (or an already-open text stream, T-1349) -> {KEY: length} — the value-free view (`prdt env check`)."""
    return {k: len(v) for k, v in _env_parse_values(p).items()}


def _env_parse_values(p):
    """Path -> {KEY: value}. Callers that must never show a value take the
    length view above; only the machine store's `env run` hands these to a
    child process, never to a print. Last occurrence of a repeated key wins (matches
    real dotenv loader behavior). Raises OSError on read failure — the caller
    turns that into exit 3, never a printed exception (an exception's default
    __str__ never carries file content here, only path/errno, but nothing
    below constructs one that could).

    Splits ONLY on `\\n` (a trailing `\\r` is stripped per line for CRLF) —
    never str.splitlines()'s wider separator set (T-677 QA S1). A value that
    opens a quote (`'` or `"`) but does not close it on the same line is a
    dotenv-style multi-line value: subsequent raw lines are consumed and
    joined with `\\n` until one ends with the matching quote, or EOF — those
    consumed lines are never re-parsed as independent KEY= lines, so a value
    byte can never surface as a key name in list mode."""
    # newline="" disables Path.read_text()'s default universal-newline
    # translation, which otherwise turns a BARE \r into \n before this
    # function ever sees it — defeating the \n-only split below (T-677 QA
    # S1: a bare \r must stay embedded, never act as a line separator).
    with (p if hasattr(p, "read") else p.open("r", encoding="utf-8", errors="replace", newline="")) as f:
        text = f.read()
    if text.startswith("﻿"):  # T-677 QA S4: a leading UTF-8 BOM must not
        text = text[1:]  # hide the first key from _ENV_KEY_RE.
    lines = text.split("\n")
    n = len(lines)
    values = {}
    i = 0
    while i < n:
        raw = lines[i]
        i += 1
        parsed = _env_parse_line(raw)
        if parsed is None:
            continue
        key, value = parsed
        if value and value[0] in ("'", '"'):
            quote = value[0]
            # T-715: search for the closing quote ANYWHERE after the opener,
            # not only at the line's last byte — `KEY="v" # note` closes at
            # the quote right after `v`; trailing bytes (whitespace, a `#
            # comment`) sit outside the quoted value and are never counted
            # (a quote that closes is unambiguous, unlike the bare/unquoted
            # trailing-comment case documented on _env_parse_line). Requiring
            # the quote to be the line's last char was the bug: it read a
            # closed `"v" # note` as an open quote and swallowed every
            # following line as continuation, so those keys never got parsed
            # (reported `absent` even though present).
            close_idx = value.find(quote, 1)
            if close_idx != -1:
                value = value[1:close_idx]
            else:
                parts = [value[1:]]
                while i < n:
                    cont = _env_strip_cr(lines[i])
                    i += 1
                    close_idx = cont.find(quote)
                    if close_idx != -1:
                        parts.append(cont[:close_idx])
                        break
                    parts.append(cont)
                value = "\n".join(parts)
        values[key] = value
    return values
