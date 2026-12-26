# Claude Code prompt — "Possible next runs" (schedule-based turn candidates)

Paste everything below into Claude Code in the app repo (builds on the
next-move predictions feature already merged).

---

Add a fallback forecast to the train detail page. The predictions-based
"After this:" line only exists when MBTA has assigned the vehicle to a future
trip; most of the time it hasn't. When there is NO next-move assignment for
this train's vehicle AND the train's destination is North Station or South
Station, show the plausible turns instead: every outbound CR departure
scheduled from that terminal within 70 minutes after this train's scheduled
arrival, earliest first.

## Data

- Terminal stop ids: North Station `place-north`, South Station `place-sbsta`.
  Trigger only when the train's destination resolves to one of these.
- Scheduled arrival: `GET /schedules?filter[trip]=<trip id>` → this trip's
  arrival time at the terminal. Fall back to the current predicted arrival if
  the schedule lookup fails.
- Candidates:
  `GET /schedules?filter[stop]=<terminal>&filter[direction_id]=0`
  `&filter[date]=<service date>&filter[min_time]=<arr>&filter[max_time]=<arr+70min>`
  `&filter[route]=<route ids from config where side matches the terminal>`
  `&include=trip`
  (north side routes for North Station, south side for South Station — use
  the `side` field on config `routes[]`.)
- MBTA service-day time quirks: min_time/max_time use service-day clock, so
  times after midnight are `24:xx`/`25:xx` on the PREVIOUS service date.
  Convert the arrival to service-day time before building the window, and
  keep the window on one service date (a 23:40 arrival → max_time 24:50 on
  the same service date, not 00:50 the next day).
- Cache per (terminal, window) for 5 minutes; fetch on demand when the detail
  page opens, never in the background. Use the existing mobile key/base URL.

## Reduction & display

- One row per scheduled trip: "Trn 1041 → Rockport · dep 9:30 PM · Newburyport/
  Rockport Line", sorted by departure, earliest first. Dedupe by trip id
  (multi-route trips again — reuse the (trip, stop) dedupe pattern).
- Prune with the shared predictions cache (no extra fetch):
  - A candidate whose trip already has a vehicle assigned to a DIFFERENT
    label: dim it and append "· assigned to Cab 1812" — effectively
    eliminated, but informative.
  - A candidate assigned to THIS label shouldn't occur here (that's the
    next-move case), but if it does, promote it to the "After this:" line.
- If the train is running late, candidates departing before the current
  predicted arrival get the same dimmed treatment ("departs before arrival").
- Section header: "Possible next runs" with a subline "scheduled departures
  from <terminal> within 70 min of arrival" — this is a heuristic candidate
  list, and the UI must read as such, clearly distinct from the confirmed
  "After this:" assignment line.
- Empty window (late-night arrivals): show "No departures within 70 min —
  likely ties up at <terminal>". That absence is itself informative.
- Show only when: no next-move assignment exists for this vehicle AND the
  destination is one of the two terminals. Never show both this section and
  "After this:".

## Tests

- Window math: ordinary evening arrival; arrival at 23:40 (window crosses
  midnight via 24:xx service-day times); arrival at 00:10 (belongs to the
  previous service date).
- Terminal gating: Rockport-bound train shows nothing; North Station-bound
  uses north-side routes only.
- Pruning: candidate assigned to another label dims with its label named;
  candidate assigned to this label promotes to After-this; pre-arrival
  departures dim when the train runs late.
- Dedupe: multi-route trip appears once.
- Empty window renders the ties-up message.
- Fixture: vendor a trimmed real /schedules response for one terminal window.

## Out of scope

No backend/config changes. Web app unchanged. The 70-minute window is a named
constant (one place to tune later).
