#!/bin/sh
# Claude Code status line: context window use, session cost, plan limit use, and how long the
# prompt cache stays warm.
# Reads the session JSON on stdin; see https://code.claude.com/docs/en/statusline.
# Prints e.g.
#   ███░░░░░░░ 34% 68k/200k · $1.23 · 5h 23% ↻2h10m 7d 41% ↻3d4h · cache 3m12s left (5m)
# with "cache cold" once its TTL has passed, and ↻ the time until a limit resets. The 5h (session) and 7d (weekly) plan limits only
# show on a Claude subscription, after the first response. The cost is Claude Code's list-price estimate for every API call in
# the session, subagents included, not what a subscription actually bills.

jq -r --argjson now "$(date +%s)" '
  def dur: if . >= 60 then "\(. / 60 | floor)m\(. % 60)s" else "\(.)s" end;
  def until: if . >= 86400 then "\(. / 86400 | floor)d\(. % 86400 / 3600 | floor)h"
             elif . >= 3600 then "\(. / 3600 | floor)h\(. % 3600 / 60 | floor)m"
             else "\(. / 60 | ceil)m" end;
  def limit($name): "\($name) \(.used_percentage | floor)%"
    + (if .resets_at != null and .resets_at > $now then " ↻\(.resets_at - $now | floor | until)" else "" end);
  def tokens: if . >= 1000000 then "\(. / 100000 | floor | . / 10)M"
              elif . >= 1000 then "\(. / 1000 | floor)k" else "\(.)" end;
  def bar($pct; $width): ($pct * $width / 100 | round | if . > $width then $width else . end) as $n
    | ("█" * $n // "") + ("░" * ($width - $n) // "");
  .context_window as $w
  | ($w.used_percentage // 0 | floor) as $ctx
  | "\(bar($ctx; 10)) \($ctx)% \($w.total_input_tokens // 0 | tokens)/\($w.context_window_size // 200000 | tokens)" as $context
  | .prompt_cache as $c
  | (if $c == null or ($c.caching_observed | not) then "cache –"
     elif ($c.warm | not) or $c.expires_at == null or $c.expires_at <= $now then "cache cold"
     else "cache \($c.expires_at - $now | floor | dur) left (\($c.ttl))"
     end) as $cache
  | (.cost.total_cost_usd // 0 | . * 100 | round | tostring
     | if length < 3 then ("00" + .)[-3:] else . end | "$\(.[:-2]).\(.[-2:])") as $cost
  | [ (.rate_limits.five_hour | select(.used_percentage != null) | limit("5h")),
      (.rate_limits.seven_day | select(.used_percentage != null) | limit("7d")) ] as $limits
  | [$context, $cost, ($limits | select(length > 0) | join(" ")), $cache] | join(" · ")
'
