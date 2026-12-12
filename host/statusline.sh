#!/bin/sh
# Claude Code status line: the model, context window use (a green-to-red bar), session cost, plan
# limit use, and how long the prompt cache stays warm. Reads the session JSON on stdin; see
# https://code.claude.com/docs/en/statusline. Prints e.g.
#   Opus 5.5 · ███│░░░░░░░ 34% 68k/200k · $1.23 · 5h 23% (this 4.1%) ↻2h10m | 7d 41% (this 0.9%) ↻3d4h · cache 3m (5m)
#
# - The cost is Claude Code's list-price estimate for every API call in the session, subagents
#   included, not what a subscription actually bills.
# - 5h (session) and 7d (weekly) are the plan limits, on a Claude subscription only, after the
#   first response; ↻ is the time until each resets.
# - "this" estimates how much of each limit this session has used, summed over windows.
#   Claude Code only reports the account-wide percentage, so every session on this machine
#   records its cost in a shared ledger, and each rise in a limit is split between sessions by
#   what each spent since the previous rise. A rise while no session here spent anything
#   (claude.ai, other machines, cave sandboxes) is credited to none of them.

input=$(cat)
now=$(date +%s)
dir=${XDG_STATE_HOME:-$HOME/.local/state}/claude-statusline
state=$dir/state.json
lock=$dir/lock

# Every session reads and writes the ledger about once a second, so hold a lock throughout.
# Claude Code can kill a run mid-way, so a lock older than about a second counts as stale.
mkdir -p "$dir"
tries=0
until mkdir "$lock" 2>/dev/null; do
  tries=$((tries + 1))
  [ "$tries" -lt 20 ] || { rmdir "$lock" 2>/dev/null; tries=0; }
  sleep 0.05
done
trap 'rmdir "$lock" 2>/dev/null' EXIT
trap 'exit 1' HUP INT TERM

old=$(jq -c . "$state" 2>/dev/null || echo '{}')

out=$(printf '%s' "$input" | jq -r --argjson now "$now" --argjson state "$old" '
  def until: if . >= 86400 then "\(. / 86400 | floor)d\(. % 86400 / 3600 | floor)h"
             elif . >= 3600 then "\(. / 3600 | floor)h\(. % 3600 / 60 | floor)m"
             else "\(. / 60 | ceil)m" end;
  def tokens: if . >= 1000000 then "\(. / 100000 | floor | . / 10)M"
              elif . >= 1000 then "\(. / 1000 | floor)k" else "\(.)" end;
  # The 24-bit ANSI colour for $p% used: green at 0, through yellow, to red at 100.
  def colour($p): "\u001b[38;2;\([510 * $p / 100, 255] | min | round);\([510 * (100 - $p) / 100, 255] | min | round);0m";
  # Cache time left, in whole minutes (<1m under a minute), shaded from dark green at 4m or more
  # to brown at under 1m.
  def cache_left: ([[(. - 60) / 180, 0] | max, 1] | min) as $t
    | (if . >= 60 then "\(. / 60 | floor)m" else "<1m" end) as $txt
    | "\u001b[38;2;\(140 + (40 - 140) * $t | round);\(95 + (110 - 95) * $t | round);\(50 + (40 - 50) * $t | round)m\($txt)\u001b[0m";
  # Used cells share one colour, set by the exact percentage used, a plain │ marks the current use,
  # and unused cells are dim grey.
  def bar($pct; $width): ($pct * $width / 100 | round | if . > $width then $width else . end) as $n
    | colour([$pct, 100] | min) + ("█" * $n // "")
      + "\u001b[0m│\u001b[2m" + ("░" * ($width - $n) // "") + "\u001b[0m";
  # Windows are told apart by when they reset, allowing for jitter in resets_at.
  def window_cmp($a; $b): if $a == null or $b == null or (($a - $b) | fabs) < 120 then 0
                          elif $a > $b then 1 else -1 end;
  # What a ledger entry spent since the last rise in limit $k.
  def spent($k): [.cost - (.base[$k] // 0), 0] | max;

  (.session_id // "none") as $sid
  | (.cost.total_cost_usd // 0) as $cost
  | (.rate_limits // {}) as $limits

  # Ledger: {five_hour, seven_day: {pct, resets_at}, sessions: {id: {cost, base, share, seen}}},
  # where base is the cost at the last rise of each limit and share is what was credited.
  | ($state
     | .sessions[$sid] |= ((. // {base: {}, share: {}})
         | .cost = $cost
         | .base |= map_values([., $cost] | min)       # cost went down: a fresh count
         | if (.seen // 0) < $now - 3600 then .seen = $now else . end)
     | reduce ("five_hour", "seven_day") as $k (.;
         $limits[$k] as $r
         | if $r.used_percentage == null then . else
             .[$k] as $s
             | {pct: $r.used_percentage, resets_at: $r.resets_at} as $now_seen
             | if $s == null then                       # first sighting: start counting here
                 .[$k] = $now_seen | .sessions |= map_values(.base[$k] = .cost)
               else window_cmp($r.resets_at; $s.resets_at) as $cmp
                 | if $cmp < 0 then .                   # stale data from an older window
                   else ($r.used_percentage - (if $cmp > 0 then 0 else $s.pct end)) as $rise
                     | if $rise <= 0 then (if $cmp > 0 then .[$k] = $now_seen else . end)
                       else ([.sessions[] | spent($k)] | add // 0) as $total
                         | .sessions |= map_values(
                             (if $total > 0
                              then .share[$k] = ((.share[$k] // 0) + $rise * spent($k) / $total)
                              else . end)
                             | .base[$k] = .cost)
                         | .[$k] = $now_seen
                       end
                   end
               end
           end)
     | .sessions |= with_entries(select(.value.seen > $now - 30 * 86400))
    ) as $ledger

  | def limit($k; $name): $limits[$k] | select(.used_percentage != null)
      | "\($name) \(.used_percentage | floor)%"
        + " (this \($ledger.sessions[$sid].share[$k] // 0 | . * 10 | round | . / 10)%)"
        + (if .resets_at != null and .resets_at > $now
           then " ↻\(.resets_at - $now | floor | until)" else "" end);

  .context_window as $w
  | ($w.used_percentage // 0 | floor) as $ctx
  | "\(bar($w.used_percentage // 0; 10)) \($ctx)% \($w.total_input_tokens // 0 | tokens)/\($w.context_window_size // 200000 | tokens)" as $context
  | ($cost | . * 100 | round | tostring
     | if length < 3 then ("00" + .)[-3:] else . end | "$\(.[:-2]).\(.[-2:])") as $cost_text
  | [limit("five_hour"; "5h"), limit("seven_day"; "7d")] as $parts
  | .prompt_cache as $c
  | (if $c == null or ($c.caching_observed | not) then "cache –"
     elif ($c.warm | not) or $c.expires_at == null or $c.expires_at <= $now then "cache cold"
     else "cache \($c.expires_at - $now | floor | cache_left) (\($c.ttl))"
     end) as $cache
  | ($ledger | tojson),
    ([(.model.display_name // .model.id // empty), $context, $cost_text, ($parts | select(length > 0) | join(" | ")), $cache] | join(" · "))
')

new=$(printf '%s\n' "$out" | sed -n 1p)
printf '%s\n' "$out" | sed -n 2p
if [ -n "$new" ] && [ "$new" != "$old" ]; then
  printf '%s\n' "$new" > "$state.$$" && mv "$state.$$" "$state"
fi
exit 0
