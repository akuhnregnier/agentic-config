#!/bin/sh
# Claude Code status line: context window use, session cost, plan limit use, and how long the
# prompt cache stays warm. Reads the session JSON on stdin; see
# https://code.claude.com/docs/en/statusline. Prints e.g.
#   ███░░░░░░░ 34% 68k/200k · $1.23 · 5h 23% (this 4.1%) ↻2h10m 7d 41% (this 0.9%) ↻3d4h · cache 3m12s left (5m)
#
# - The cost is Claude Code's list-price estimate for every API call in the session, subagents
#   included, not what a subscription actually bills.
# - 5h (session) and 7d (weekly) are the plan limits, on a Claude subscription only, after the
#   first response; ↻ is the time until each resets.
# - "this" estimates how much of each limit this session has used, summed over windows.
#   Claude Code only reports the account-wide percentage, as of the session's latest response,
#   so each session is credited with how far that went up since any session on this machine
#   last saw it. Use from claude.ai or other machines in between gets credited too, and so
#   does all use in a new window before the session's first response in it.

input=$(cat)
now=$(date +%s)
dir=${XDG_STATE_HOME:-$HOME/.local/state}/claude-statusline
sid=$(printf '%s' "$input" | jq -r '.session_id // empty' 2>/dev/null)
mine=$dir/sessions/${sid:-none}.json # this session's credited share of each limit
seen=$dir/limits.json                # the latest percentage any session saw, per limit
read_json() { jq -c . "$1" 2>/dev/null || echo '{}'; }
old_mine=$(read_json "$mine")
old_seen=$(read_json "$seen")

out=$(printf '%s' "$input" | jq -r --argjson now "$now" \
  --argjson mine "$old_mine" --argjson seen "$old_seen" '
  def dur: if . >= 60 then "\(. / 60 | floor)m\(. % 60)s" else "\(.)s" end;
  def until: if . >= 86400 then "\(. / 86400 | floor)d\(. % 86400 / 3600 | floor)h"
             elif . >= 3600 then "\(. / 3600 | floor)h\(. % 3600 / 60 | floor)m"
             else "\(. / 60 | ceil)m" end;
  def tokens: if . >= 1000000 then "\(. / 100000 | floor | . / 10)M"
              elif . >= 1000 then "\(. / 1000 | floor)k" else "\(.)" end;
  def bar($pct; $width): ($pct * $width / 100 | round | if . > $width then $width else . end) as $n
    | ("█" * $n // "") + ("░" * ($width - $n) // "");
  # Windows are told apart by when they reset, allowing for jitter in resets_at.
  def window_cmp($a; $b): if $a == null or $b == null or (($a - $b) | fabs) < 120 then 0
                          elif $a > $b then 1 else -1 end;

  # Credit this session with the rise in each limit since any session last saw it, and record
  # the new high. Data from a window older than the recorded one is stale and ignored.
  (.rate_limits // {}) as $limits
  | (reduce ("five_hour", "seven_day") as $k ({mine: $mine, seen: $seen};
      $limits[$k] as $r
      | if $r.used_percentage == null then . else
          .seen[$k] as $s
          | if $s == null then .seen[$k] = {pct: $r.used_percentage, resets_at: $r.resets_at}
            else window_cmp($r.resets_at; $s.resets_at) as $cmp
              | if $cmp < 0 then . else
                  (if $cmp > 0 then 0 else $s.pct end) as $base
                  | .mine[$k] = ((.mine[$k] // 0) + ([$r.used_percentage - $base, 0] | max))
                  | .seen[$k] = {pct: ([$r.used_percentage, $base] | max), resets_at: $r.resets_at}
                end
            end
        end)) as $state

  | def limit($k; $name): $limits[$k] | select(.used_percentage != null)
      | "\($name) \(.used_percentage | floor)%"
        + " (this \($state.mine[$k] // 0 | . * 10 | round | . / 10)%)"
        + (if .resets_at != null and .resets_at > $now
           then " ↻\(.resets_at - $now | floor | until)" else "" end);

  .context_window as $w
  | ($w.used_percentage // 0 | floor) as $ctx
  | "\(bar($ctx; 10)) \($ctx)% \($w.total_input_tokens // 0 | tokens)/\($w.context_window_size // 200000 | tokens)" as $context
  | (.cost.total_cost_usd // 0 | . * 100 | round | tostring
     | if length < 3 then ("00" + .)[-3:] else . end | "$\(.[:-2]).\(.[-2:])") as $cost
  | [limit("five_hour"; "5h"), limit("seven_day"; "7d")] as $parts
  | .prompt_cache as $c
  | (if $c == null or ($c.caching_observed | not) then "cache –"
     elif ($c.warm | not) or $c.expires_at == null or $c.expires_at <= $now then "cache cold"
     else "cache \($c.expires_at - $now | floor | dur) left (\($c.ttl))"
     end) as $cache
  | ($state.mine | tojson), ($state.seen | tojson),
    ([$context, $cost, ($parts | select(length > 0) | join(" ")), $cache] | join(" · "))
')

new_mine=$(printf '%s\n' "$out" | sed -n 1p)
new_seen=$(printf '%s\n' "$out" | sed -n 2p)
printf '%s\n' "$out" | sed -n 3p

# Save state only when it changed, atomically, since every session shares limits.json.
save() { # save <file> <old> <new>
  [ -n "$3" ] && [ "$2" != "$3" ] || return 0
  mkdir -p "$(dirname "$1")" && printf '%s\n' "$3" > "$1.$$" && mv "$1.$$" "$1"
}
[ -n "$sid" ] && save "$mine" "$old_mine" "$new_mine"
save "$seen" "$old_seen" "$new_seen"
# Forget sessions untouched for a month.
find "$dir/sessions" -name '*.json' -mtime +30 -delete 2>/dev/null
exit 0
