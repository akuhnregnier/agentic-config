#!/bin/sh
# Claude Code status line: context window use, and how long the prompt cache stays warm.
# Reads the session JSON on stdin; see https://code.claude.com/docs/en/statusline.
# Prints e.g. "ctx 34% · cache 3m12s left (5m)", or "cache cold" once its TTL has passed.

jq -r --argjson now "$(date +%s)" '
  def dur: if . >= 60 then "\(. / 60 | floor)m\(. % 60)s" else "\(.)s" end;
  (.context_window.used_percentage // 0 | floor) as $ctx
  | .prompt_cache as $c
  | (if $c == null or ($c.caching_observed | not) then "cache –"
     elif ($c.warm | not) or $c.expires_at == null or $c.expires_at <= $now then "cache cold"
     else "cache \($c.expires_at - $now | floor | dur) left (\($c.ttl))"
     end) as $cache
  | "ctx \($ctx)% · \($cache)"
'
