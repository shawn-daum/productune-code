# The once-per-session marker key (T-1815 group 4): `a-<agent_id>` for an Agent-spawned session, else
# `s-<session_id>`, cut to 120 and every byte outside [A-Za-z0-9_.-] folded to `_`. Leftmost occurrence: the
# real top-level keys precede tool_input in the payload; python re-reads every value structurally. An empty
# id (neither key) stays "" — each hook decides what an empty or bare-prefix id means.
sm_id=""
case "$EV" in
  *'"agent_id"'*) sm_id=${EV#*'"agent_id":'}; sm_id=${sm_id#' '}; sm_id=${sm_id#'"'}; sm_id="a-${sm_id%%'"'*}" ;;
  *'"session_id"'*) sm_id=${EV#*'"session_id":'}; sm_id=${sm_id#' '}; sm_id=${sm_id#'"'}; sm_id="s-${sm_id%%'"'*}" ;;
esac
sm_id=${sm_id:0:120}; sm_id=${sm_id//[^A-Za-z0-9_.-]/_}
