# The Hashi engine: rules contract and API

**This file is binding on everything in `engine/`** except `gen-worker.mjs`:
`board.mjs`, `engine.mjs`, `solver.mjs`, `generator.mjs`, `hint.mjs`,
`ids.mjs` and `rng.mjs`. The tests in `tests/engine/` cite its section
numbers. Where a change finds a better answer than this file, change the file
in the same commit and say why: the numbers here are measured, not argued,
and a change to the solver or generator should measure them again.

The engine began in a Hashi web app and was moved here whole, with its tests.
A few passages still speak of that app: "Slither Link" is its sibling puzzle,
whose conventions this engine follows, and the "debug page", the "pantry" and
`tools/bench.js` are parts of the web app that did not come along. The
measurements quoted were taken in Node; Qt's JavaScript engine, which is what
runs this inside the shell, is roughly ten times slower and gives the same
answers (`tests/transcript.mjs` compares the two line for line).

Two rules the shell adds, enforced by `tests/engine-rules.test.mjs`: no
object spread (Qt's engine cannot parse it) and no weak collections (a
`WeakMap` in the solver crashed Qt 6.12, and a crash here is a crash of the
whole shell).

---

## 1. The puzzle

Hashiwokakero: islands sit on the points of a rows × cols lattice, each
carrying a number 1–8. The solver joins them with bridges so that

1. a bridge runs in a straight line, horizontally or vertically, between two
   islands with no island between them;
2. no two bridges cross;
3. at most two bridges join any pair of islands;
4. the number on an island is the number of bridges that touch it;
5. every island can be reached from every other.

A finished puzzle has exactly one answer.

Size: `rows`, `cols` each 5–20; presets 7, 9, 11, 13, 16 (square). Four
difficulties, defined by which solver tier the puzzle needs (§4); three are
offered, because no generated board has ever needed the fourth (§5.1).

---

## 2. Topology (`engine/board.mjs`)

`makeBoard(spec, islands)` with `spec = {rows, cols}` and
`islands = [{r, c, n}]` returns a deep-frozen **board**:

```js
{
  spec,
  cell,                              // 100: world units per lattice step
  islands: [{r, c, n, x, y}],        // sorted row-major; x, y world units
  spans:   [{a, b, dir, cells}],     // a, b island ids, a is the left / top one;
                                     // dir 'h' | 'v'; cells: [[r, c]…] strictly between
  islandSpans: [[s…]],               // span ids at each island, ascending (0–4)
  islandDirs:  [[n, e, s, w]],       // the span in each direction, or -1
  crossings:   [[s…]],               // spans that geometrically cross span s
  bounds: {w, h},                    // world extent for the viewBox, margin 60 all round
}
```

A **span** is a place a bridge could go: an island and its nearest island
due east or due south with only empty lattice points between. Ids are array
indices; spans are sorted by `(a, b)`. Two spans cross when one is `h`, the
other `v`, and they share a lattice point. `makeBoard` throws on a number
outside 1–8, two islands on one point, an island off the board, or two
islands on orthogonally adjacent points (there must be room to draw a
bridge; the generator never makes them).

Also exported: `CELL`, `MARGIN`, and a re-export of `engine/rng.mjs`.

Each lattice point carries at most one `h` span and one `v` span (a span
stops at the first island), so "share a lattice point" can never mean
"touch at an island": shared endpoints, collinear neighbours, T-junctions and
near misses one step away are not crossings, and `tests/engine/board.test.mjs` pins
each of the four, then checks 300 random layouts against a brute-force
geometry (pairwise spans, interval-arithmetic crossings) that shares no code
with `board.js`. A hand-built board may have an island with no span; it
simply has no solution.

---

## 3. State (`engine/engine.mjs`)

```js
puzzle = { grid: spec, islands: [{r, c, n}], solution: Uint8Array(S) /* 0–2 per span */,
           id, seed, difficulty, gradedAs, attempts, metrics }
state  = { bridges: Uint8Array(S) /* 0, 1, 2 */, blocks: Uint8Array(S) /* 0 | 1 */ }
```

A **block** is the player's "no bridge here" mark, the Slither Link cross.
`blocks[s] === 1` implies `bridges[s] === 0`.

- `newState(board)` → all zero.
- `setBridge(board, state, s, k)` → a **new** state with `bridges[s] = k`
  and the block on `s` cleared. If `k > 0` and a span crossing `s` carries a
  bridge, the move is refused: the **same** state object comes back (the UI
  tests identity). Throws on a bad id or `k` outside 0–2.
- `setBlock(board, state, s, on)` → new state; turning a block on clears the
  bridges on `s`.
- `cycleBridge(board, state, s)` → 0 → 1 → 2 → 0 (refused like `setBridge`).
  `toggleBlock(board, state, s)`.
- `canPlace(board, state, s)` → false when a crossing span has a bridge.
- `islandSum(board, state, i)` → bridges touching island `i`.
- `isSolved(board, state)`: every island's sum equals its number, no two
  bridged spans cross, and the islands are one connected group. **The win is
  the rules, never "equals `puzzle.solution`"**; blocks are ignored.
- `errors(board, state)` → `{ over: [i…], starved: [i…], sealed: [[i…]…] }`
  for live marking: an island with more bridges than its number; an island
  that can no longer reach its number (sum + what its unblocked, uncrossed
  spans could still take, each capped at 2 and at the far island's
  remaining need, is less than `n`); and a group of islands joined to each
  other, every one of them full, that is not the whole board.
- `progress(board, state)` → `{ islandsMet, islandsTotal }`.
- Engine functions never mutate their inputs. Every move that is not
  refused returns a new object, even when nothing changed; only a refused
  move returns the same one.

### 3.1 A branch is a snapshot — decided 2026-11-16

Slither Link's "what if" (its SPEC §3.3), ported: suppose a bridge, follow
it in a second ink, then keep the result or throw it away. **One snapshot,
no second kind of mark.**

- `current.branch` is `null` or an engine state, the board as it was when
  the branch was opened. Marks are made exactly as usual. A span is a
  *branch span* when its bridge count or its block differs from the
  snapshot's. Derived on every redraw, never stored per span.
- `branchMarks(board, branch, state)` → `{ spans: Uint8Array(S) }`, a flag
  per span, pure, in `engine.js`. Null branch → all zero. Compared by value
  (an equal copy of the snapshot flags nothing), and a span that changed
  and came back to the snapshot's value is not flagged.
- A span can be half and half: with `b0` bridges in the snapshot and `b1`
  now, `min(b0, b1)` bridges are ordinary and `b1 − b0` (when positive) are
  branch bridges. A bridge rubbed out inside the branch (`b1 < b0`) draws
  nothing in its place — the absence is the mark — but the span is flagged.
- `branchFirst(board, branch, state, history)` → `{ spans: number[] }`,
  pure, in `hint.js`: the branch spans tied at the oldest date, dated from
  the undo stack as §7.1 dates a mistake, **ascending by id**; `{ spans: [] }`
  with no branch or nothing in it yet. The board bands them. A hint's stage 3
  that laid several spans is one move, so all of them. Every flagged span is
  a candidate, **including one whose bridge was rubbed out inside the
  branch** (settled 2026-11-16): unlike Slither Link, which skips an erased
  edge because there is nothing to anchor on, a span always has a place to
  band, and "suppose no bridge here" is a real hypothesis. Putting the first
  span back as the snapshot had it, or changing it again (which re-dates
  it), passes the title to the next-oldest.
- **Keep** sets `branch = null`. **Abandon** sets `state = branch` and
  `branch = null`. Both are one undo step. The snapshot is part of the
  undoable state: every undo/redo entry carries `{ state, branch }`, so Undo
  after Abandon brings the branch back open and Undo past the opening closes
  it. Saved beside `state` (`logic/session.mjs`).
- One level. `isSolved` ignores the branch: a board solved inside a branch
  is the answer, and the win keeps it (`branch = null`) before the
  animation. *Start over* is hidden while a branch is open. A branch never
  outlives *New puzzle*.

---

## 4. Solver (`engine/solver.mjs`)

Works on **bounds**: every span has `lo[s] ≤ answer ≤ hi[s]`, starting at
`lo = 0`, `hi = min(2, n_a, n_b)`. A player's board enters as
`lo = bridges[s]`, and `hi = 0` on a block (`boundsOf(board, state)`).

`solve(board, opts)` → `{ status: 'solved'|'unsolved'|'contradiction', lo,
hi, tier, steps, seals, cuts, trials, nodes }`, plus `solutions` and `capped`
when tier 4 ran (then `lo = hi =` the first solution found, and `solved`
means *at least one* — read `solutions`). `opts.lo` / `opts.hi` start from
partial bounds (never mutated), `opts.maxTier` caps the tier,
`opts.maxSolutions` / `opts.maxNodes` bound the search. Tiers, each
including the ones before:

| tier | name | what it does |
|---|---|---|
| 1 | `counting` | To a fixed point, per island: `lo[s] ≥ n − Σ hi(other spans)`; `hi[s] ≤ n − Σ lo(other spans)`; and `lo[s] > 0` sets `hi = 0` on every span crossing `s`. `lo > hi` anywhere is a contradiction; so is a board squeezed to one assignment that is not connected. |
| 2 | `isolation` | Tier 1 plus the connectivity rules a solver sees at a glance. **Seal:** if giving span `s` the value `v = hi[s]` would complete a group of islands (joined through spans with `lo > 0`, every island's number exactly used up) that is not the whole board, `v` is excluded (`hi[s] ≤ v − 1`). The folklore cases are 1–1 and 2=2. A group already complete and short of the whole board is a contradiction. **Cut:** if without span `s` (taking `hi[s] = 0`) the islands no longer hang together through spans with `hi > 0` — `s` is a bridge of that graph, found by Tarjan's lowlink — then `lo[s] ≥ 1`; and if that graph is already in pieces, a contradiction. Tier 1 again after each, to a fixed point. |
| 3 | `trial` | For each undecided span and each end of its range: assume it, propagate at tier 2; a contradiction (including a sealed group or a disconnected `hi` graph) excludes that value. Repeat to a fixed point. |
| 4 | `search` | Backtracking over spans with tier-2 propagation at each node, counting solutions up to `opts.maxSolutions` (default 2). Branches on the undecided span at the island with the least slack (Σhi − n), then the narrowest range, then the lowest id. |

`grade(board)` → the lowest tier that reaches `solved`, or `null` when tier
4 finds ≠ 1 solutions or runs out of nodes (it never claims uniqueness it
did not prove). `gradeDetailed` adds `{steps, seals, cuts, trials, nodes,
solutions, capped}` — `seals`, `cuts` and `trials` count the deductions each
rule made on the main line of the solve (never inside a trial), so they say
what a puzzle *needed*. `countSolutions(board, limit)` is the uniqueness
oracle: `searchSolutions` from the tier-2 fixpoint, **no node ceiling** and
no tier-3 code, so its answer is never a guess. Also exported: `TIERS`,
`DEFAULT_MAX_NODES` (200 000, tier 4's ceiling in `solve`/`grade`),
`searchSolutions(board, {maxSolutions, maxNodes, prepare: 2|3, collect, lo,
hi})`, and `isolationFirings(board, lo, hi)` → `{ok, seals: [{s, v}], cuts:
[s]}`, tier 2's detection without its action, which is what `hint.js` asks
so that the hint and the solver are one piece of code. Labels: **Easy 1,
Medium 2, Hard 3, Expert 4.**

Tiers are monotone and sound: tiers 1–3 only tighten bounds that hold in
every solution. The solver takes no randomness; iteration is by id.

**Soundness is tested, not argued** (`tests/engine/solver.test.mjs`): 560 random
boards with a planted answer (4–23 islands, up to 36 spans, most of them
with *several* solutions) and 320 with one number nudged (mostly no
solution), each enumerated by a brute force in `tests/engine/helpers.mjs` that shares
no code with `engine/` — not even the span geometry. At every tier the bounds
contain every enumerated solution; `contradiction` means none; `solved` at
tiers 1–3 means exactly one, equal to it; the same from 1 680 random partial
player boards, right and wrong; `countSolutions` equals the brute-force count
on all 880. Measured 2026-11-16: the enumeration costs 2 ms at 36 spans, so
the corpus is cheap. Planting a bug proves the tests have teeth: an
over-eager seal, a cut on articulation points, an off-by-one in counting, an
inverted trial, a missing crossing rule and a search that stops one
solution early each fail 7–80 tests across the solver, hint and generator
suites; in `hint.js`, ignoring wrong blocks, an off-by-one in counting, an
unverified trial and dating the newest mistake instead of the oldest each
fail 1–11. (Dropping the seal's "not the whole board" guard fails none, and
cannot: at a tier-1 fixpoint a merge that would fill the whole board has
already been decided by counting. It stays as a guard.)

**Tier 3 is complete in practice — Expert is unreachable.** Measured
2026-11-16: of ~3 100 grown boards (§5) on which tier 3 stalled, *every one*
had two or more solutions; the same for 55 000 stalls among 88 800 random
boards of the test helpers' different construction (random spanning tree
plus extra spans, 8–27 islands); and in ~283 000 graded attempts over 270
grower profiles at 5×5…20×20, tier 4 graded **zero** boards. A unique board
that one-level trial with full isolation cannot finish is, at these sizes,
too rare to generate. So Expert is hidden at every size (§5.1, §6), and
`generate` asked for Expert ships the Hard it finds, labelled `hard`. Do not
weaken tier 3 to manufacture the band: a tier-4 board is different in kind,
and a weaker tier 3 would also mislabel today's Hard puzzles. If Expert is
wanted, it needs a new definition measured from the solve (e.g. a Hard that
needs ≥ k trials, or whose refutation is long) — a decision for this file,
not for the generator.

---

## 5. Generator (`engine/generator.mjs`)

`generate({grid: spec, difficulty, seed})` → a `puzzle` (§3), deterministic
in its arguments. Attempt *n* draws from
`mulberry32(subSeed(seed, 'attempt:<difficulty>', n))`, so every difficulty
has its own stream (Expert grows Hard's way, §5.1, and without its own
stream `h9x9-expert-5` would be the very puzzle `h9x9-hard-5` is).

1. **Grow.** Place one island at a seeded random point. Repeatedly pick an
   existing island and a direction, walk a random distance (≥ 2 lattice
   steps, at most `reach` × the board's side) over empty points that no
   bridge occupies, and either place a new island there or, if the walk
   meets an island in line first, bridge to it with probability `join`; lay
   1 bridge, or 2 with probability `doubles`. Never put an island
   orthogonally next to another, never cross a bridge, never place an island
   on a bridge's path. Stop at `density` × the lattice points, or when 30
   tries per wanted island have gone by — growth usually stalls first, at
   15–32 % (bridges fence it in; measured below). Then every pair of islands
   facing each other across open water, in a seeded order, gets a bridge
   with probability `cycles` if its path crosses none. The grown layout
   satisfies §1's rules 1–5 by construction.
2. **Number.** Each island's number is its bridge count. The grown layout is
   the candidate answer.
3. **Prove and grade.** `gradeDetailed()` it (tier-4 ceiling 50 000 nodes).
   Not proved unique → discard. Graded below or above the request → the next
   sub-seed, up to `MAX_ATTEMPTS` = 1000; then return the closest, a tie
   going to the harder, with `gradedAs` set honestly. Then the shipped board
   is counted again by `searchSolutions` — no tier 3, no node ceiling — and
   `generate` throws unless that finds exactly one solution, the grown one.
   It costs at most 25 nodes (measured, 2 800 puzzles), and it means no
   puzzle ships on the strength of tier 3's soundness alone. `generate`
   throws rather than return a puzzle nobody graded.
4. Return `{grid, islands, solution, id, seed, difficulty, gradedAs,
   attempts, metrics}`. `metrics` is measured from the solve: `tier`,
   `steps`, `seals`, `cuts`, `trials` (the deductions each rule made — what
   the puzzle needed), `nodes` (tier 4), `proofNodes` (step 3's count),
   `islands`, `spans`, `density`, `histogram` (index 0–8 by island number,
   [0] always 0), `bridges`, `bridgedSpans`, `doubleShare` (spans with 2 /
   spans with ≥ 1), `cycles` (bridged spans − islands + 1), `attempts`.

Unlike Slither Link there are no clues to thin, so difficulty is steered
only by what is grown and by retrying. The profiles, chosen by measurement
(270 profiles × 150 seeds × 7 sizes, then the finalists at 1000 seeds):

| difficulty | `density` | `doubles` | `join` | `cycles` | `reach` |
|---|---|---|---|---|---|
| easy | 0.30 | 0.6 | 0.1 | 0.15 | 0.8 |
| medium | 0.35 | 0.1 | 0 | 0 | 0.5 |
| hard, expert | 0.30 | 0.15 | 0 | 0.1 | 0.4 |

Doubles are counting's raw material — a 3 in a corner, a 6 on an edge — so
many doubles make Easy and few make the solver reach for isolation. Cycles
make answers ambiguous (an even cycle can be re-weighted +1 −1 +1 −1 without
changing a number), so the harder profiles grow near-trees, which come out
provably unique about twice as often (joining every island a walk meets made
85 % of spans bridges and left a 9×9 unique on 23–42 % of attempts;
near-trees, 63–85 %) and get their difficulty from the long unbridged spans
a tree leaves.
`growOnce(grid, seed, profile, difficulty, attempt)` exposes one attempt's
grown board, ungraded, for `tools/bench.js --raw` and the tests; it is never
shipped.

`tools/bench.js` prints time and the graded-tier distribution per size ×
difficulty, re-checks every puzzle with the exhaustive count, and with
`--raw` the per-attempt rates below. Run it before any solver or generator
change.

### 5.1 The bands, measured 2026-11-16

What one attempt of each profile grades as (`--raw 3000`), and what a player
asking for each difficulty gets (`bench --seeds 100`, `MAX_ATTEMPTS` 1000):

| size | islands (mean) | Easy / attempt | Medium / attempt | Hard / attempt | Expert / attempt | asked → got (100 seeds each) |
|---|---|---|---|---|---|---|
| 5×5 | 6–8 | 78.6 % | 45.0 % | 1.0 % | 0 | E 100, M 100, H 100; Expert → 100 Hard |
| 7×7 | 11–13 | 72.7 % | 57.9 % | 1.3 % | 0 | E 100, M 100, H 100; Expert → 100 Hard |
| 9×9 | 17–21 | 65.6 % | 65.2 % | 4.4 % | 0 | E 100, M 100, H 100; Expert → 100 Hard |
| 11×11 | 23–32 | 61.0 % | 66.7 % | 6.3 % | 0 | E 100, M 100, H 100; Expert → 100 Hard |
| 13×13 | 30–41 | 54.1 % | 66.1 % | 9.2 % | 0 | E 100, M 100, H 100; Expert → 100 Hard |
| 16×16 | 41–58 | 46.9 % | 58.4 % | 12.3 % | 0 | E 100, M 100, H 100; Expert → 100 Hard |
| 20×20 | 59–81 | 36.1 % | 47.7 % | 13.3 % | 0 | E 100, M 100, H 100; Expert → 100 Hard |

The rest of each attempt is "not provably unique" (17–62 %, rising with
size) or another tier. **Hard is the thin band on small boards** — 1 % of
attempts on a 5×5 — and is bought with attempts, which are cheap (0.04 ms on
a 5×5): with 1000, a 5×5 Hard misses for ~4 seeds in 100 000 (with 400 it
was 2 %), and comes back Medium, labelled so. **Expert is never reached**
(§4: tier 3 is complete in practice), so **the UI hides Expert at every
size** — `offeredDifficulties(grid)` in `ids.js` is that rule and nothing
else — and the header always shows `gradedAs`, never the request. A typed
expert id still works: it ships the closest tier it can prove, Hard.

Checked by `tests/engine/generator.test.mjs`: same args → identical puzzle; each
difficulty its own puzzle for one seed; the stored solution passes
`isSolved` and `errors` is empty; `countSolutions` is 1 and `solve` finds
the stored answer; no adjacent islands; `gradedAs` equals `grade()`; every
metric agrees with the islands and solution; an Easy needed no seal, cut or
trial, a Medium no trial, a Hard at least one; on the 7 and 9 presets every
offered difficulty is reached for ≥ 8 of 10 seeds (measured: 100 of 100).

Targets (Node, single thread): 9×9 any tier < 300 ms, 13×13 < 2 s, 16×16
< 8 s, 20×20 < 30 s. Measured 2026-11-16, 100 seeds per cell: the offered
bands take a median of 0.1–3.7 ms and at worst 22 ms (20×20 Hard); Expert,
which always spends all 1000 attempts, a median of 114 ms on 9×9, 243 ms on
13×13, 374 ms on 16×16 and 575 ms on 20×20 (worst 636 ms). All far inside
the targets, which were set expecting Slither Link's costs: grading a Hashi
attempt is cheap because tier 2 finishes most boards and tier 3's trials
are short. The app's worker keeps a pantry anyway, as in Slither Link.

---

## 6. Ids and seeds (`engine/ids.mjs`)

`h9x9-hard-12`: `h<rows>x<cols>-<difficulty>-<seed>`. `parseId`, `formatId`,
`tryParseId`, `isId`, `DIFFICULTIES`, `TIER_OF`, `tierOf`,
`difficultyOfTier`, `PLAYABLE`, `checkPlayable(spec)` exactly as Slither
Link's `ids.js` (forgiving of capitals, spaces and an en-dash; parses 3–99
so the debug page can use tiny boards; `checkPlayable` is the 5–20 gate and
returns a sentence). `PLAYABLE` is `{min: 5, max: 20}` — one board shape,
so no kinds. Added: `offeredDifficulties(grid)` → `['easy', 'medium',
'hard']` at every size, a fresh array: the New Puzzle sheet's list, and the
whole of §5.1's "hide Expert" rule. New Puzzle seeds come from a
per-settings counter starting at 1, so "no. 6" is the same puzzle on every
install.

---

## 7. Hints (`engine/hint.mjs`)

Pure; imports `engine.js` and `solver.js` only (it needs nothing of `board.js`
but the board object it is handed).

```js
hint(board, puzzle, state, history, opts) → Hint | null      // null when solved
mistake(board, puzzle, state, history, opts) → Hint | null   // the mistake half alone, for Check
hintText(h, board) → string
branchFirst(board, branch, state, history) → { spans }       // §3.1
```

`history` is the undo stack's states, oldest first; may be empty. `opts`
may be left out or null; `opts.branch` is the branch snapshot (§7.2a).

```js
{ kind: 'mistake' | 'rule' | 'trial' | 'reveal',
  rule,                  // 'rule' only: see 7.2; else null
  tier,                  // 0 mistake, 1–2 rule, 3 trial, 4 reveal
  scope,                 // 'board', or 'branch' on the one hint that condemns a branch (7.2a)
  abandon,               // true only on that hint
  anchor: { island: i } | { span: s },
  marks: [{ s, bridges, block }],   // what stage 3 places: the span's new bridge count
                                    // and block flag (on a mistake: never placed)
  movesAgo,              // 'mistake' only, else null
  text }
```

Every field is always present. `marks` always has at least one entry, except
on the branch mistake (§7.2a), where it is empty. A
puzzle without a `solution` throws: a hint that quietly skipped §7.1 would
offer deductions from a board nobody had checked. Deterministic; mutates
nothing; recomputed on every press. Measured 2026-11-16: ≤ 1.1 ms a press up
to 20×20 (Node).

### 7.1 Mistakes come first

A span is wrong when `bridges[s] > solution[s]`, or it is blocked and
`solution[s] > 0`. (Fewer bridges than the answer is not a mistake, only
unfinished.) If any span is wrong the hint is the **oldest** wrong mark,
dated from `history` exactly as Slither Link's SPEC §7.2 dates one, and no
deduction is offered. **Hint never fixes a mistake**; the UI stops at stage
2 and offers *Go back to before it* (`movesAgo + 1` undos) when
`movesAgo > 0`. A span's "mark" for dating is the pair (bridges, block);
ties — marks already down when the history began — go to the lower span id.
The anchor is `{span}`; `marks` holds the answer's value for that span
(`bridges: solution[s]`, `block: solution[s] === 0`), never placed. The
sentence does not name what is wrong with the mark ("this bridge", "this
block"): `hintText` sees only the hint, which carries the right value, not
the wrong one, and the halo already shows the span.

### 7.2 Deductions, cheapest first

From the board's bounds (§4): one rule firing that has something to
**place** — a span whose `lo` rises above its bridge count, or whose `hi`
falls to 0 while it is unblocked. A hint is one rule firing, not one span:
an 8 gives all four doubles at once. `marks[i].bridges` is the span's new
**total**, not the increment.

"The board as drawn" is `boundsOf(state)` plus what the player can see
without being told: `hi = 0` on every span a drawn bridge crosses, and
`hi = bridges` on every span of an island that already has its number. Among candidates of one stage: **a firing that places
a bridge beats one that only blocks; then the nearest to the last move**
(centroid of the spans that differ between `history`'s top and `state`; the
board centre with no history), measured from the island or the span's
midpoint; **then the lowest id**; then the rule's order in the table below.

1. **Tier 1, one island** (`tier: 1`, anchor `{island}`). Each island's
   counting rule — the solver's tier 1 exactly — on the board as drawn.
   Rule names, classified in this order: `only-way` (one span still open and the island has others:
   it takes the rest), `all` (Σhi = n: fill everything), `at-least`
   (anything else that raises a `lo`). An island with a single span is `all`,
   not `only-way`. `crossed` — a span a drawn bridge crosses — and
   `full` — an island that already has its number — are **not rule
   values**: blocks on an island's crossed spans, and on its spans to full
   neighbours, travel with any real firing at that island, and a firing
   with nothing *but* those is no firing. (`full` was a hint until v5,
   2026-11-18: play-testing found "this island has its bridges, so nothing more
   can join it" never helped, since it only places X's the eye already
   supplies.) Bounds that cannot be drawn (`hi = 1`) are carried silently:
   if nothing fires on the board as drawn, the tier-1 fixpoint runs (islands
   in id order, then as their spans change) and the first firing along it
   with something drawable is the hint, worded from the island where it
   lands. Every silent step only lowers a `hi` from 2 to 1.
2. **Tier 2** (`tier: 2`, anchor `{span}`), on the tier-1 fixpoint, asking
   the solver's own `isolationFirings`: `seal` — when the excluded value is
   1, block the span; when it is 2 (the span cannot be blocked: it may, or
   must, keep one bridge), place what counting then forces on the spans of
   its two end islands, and skip the seal if that is nothing. `cut` — one
   bridge on the span. At this point the groups a seal talks about are
   exactly the bridges on the board, since stage 1 found nothing drawable.
3. **Trial** (`tier: 3`, anchor `{span}`, one mark). Run tier 3 from the
   board as drawn; every drawable thing it settled is a candidate, nearest
   the last move first, then lowest span id. Each is verified by a **single
   tier-2 trial from the current board** — assume the opposite (fewer than
   the bridges it places, or a bridge where it blocks) and propagate — and
   the first that contradicts is the hint. Tier 3 settles its later spans
   from a board already carrying its earlier deductions, so "tier 3 settled
   it" is not the claim the sentence makes; the verification is.
4. **Reveal** (`tier: 4`, anchor `{span}`). One span with fewer bridges than
   the answer, nearest the last move, then lowest id; the mark is the
   answer's count. One always exists: with no mistakes and every bridged
   span complete, the board would be solved. Never reached on a generated
   puzzle (they are all tier ≤ 3, §5.1); kept for typed ids and for safety.

The sentences (`hintText(h, board)` — a function of the hint and the board
alone, so the UI can redraw one without recomputing; `n` is the anchor
island's number, *dir* is "above", "to the right", "below" or "to the left",
and a list reads "to the right and below", "to the left, above and below"):

| kind / rule | sentence |
|---|---|
| `all` | This *n* has room for exactly *n* bridges, so they all go in. — for a 1: This 1 has room for exactly one bridge, so it goes in. |
| `at-least`, one span | Even with every other way full, this *n* still needs a bridge / two bridges *dir*. |
| `at-least`, several | Even with every other way full, this *n* still needs a bridge / two bridges *dir, dir and dir*. — "at least one bridge" when the counts differ |
| `only-way` | This *n* has only one way left, so the span *dir* takes one bridge / two bridges. |
| `seal`, block | A bridge here would close these islands off from the rest, so there is none. |
| `seal`, value 2 | Two bridges here would close these islands off from the rest, so the bridges they still need go elsewhere. |
| `cut` | Without a bridge here the islands fall into two groups, so one goes in. |
| trial | No single rule settles this. Suppose this span has no bridge / this span has at most one bridge / a bridge goes here and follow it: it runs into a contradiction. (The supposition is the one the hint **refutes**: it places one bridge, two bridges, or a block.) |
| reveal | No short rule reaches this. In the answer this span has one bridge / two bridges. |
| mistake | The mark on this span is the oldest one that is not in the answer. It went down *k* move(s) ago. — for *k* = 0: It was your last move. |
| mistake, branch (§7.2a) | This branch cannot be the answer. Its first mark went down *k* move(s) ago. — for *k* = 0: It was your last move. (*k* is the first mark's age, not the wrong mark's.) |

Counts in `at-least` and `only-way` are totals on the span, which is why
`only-way` says "takes two bridges" rather than "its last two bridges": with
one already drawn, only the total is true from the hint alone.

How often each fires, measured 2026-11-18 (after `full` stopped being a
hint) by pressing Hint from blank to solved on 10 seeds each of 7, 9, 13,
16 and 20 square × Easy / Medium / Hard: Easy uses only `all`, `at-least`
and `only-way`; Medium adds `seal` (11–17 % of presses) and a rare `cut`,
never a trial; Hard adds trials, 1.3–3.5 a puzzle on average, more on
bigger boards. Zero wrong marks, every puzzle solved, no reveal.

### 7.2a Hints inside a branch — decided 2026-11-16

`hint` and `mistake` take a fifth argument, `opts`, with `opts.branch` the
snapshot (§3.1) or null. Every hint gains two fields, always present:
`scope` (`'board'`, or `'branch'`) and `abandon` (`false`, or `true`).

- The mistake check runs first, as always. If the **oldest** wrong mark is
  on a branch span whose wrongness the branch caused (it is not wrong in the
  snapshot), the unit at fault is the branch: `kind: 'mistake'`,
  `scope: 'branch'`, `abandon: true`, anchored on the branch's **first**
  span (the oldest of `branchFirst`), `marks: []`, `movesAgo` that first
  mark's date, text "This branch cannot be the answer. Its first mark went
  down *k* moves ago." (or "It was your last move."). Like every mistake it
  stops at stage 2; abandoning is the player's to do.
- If the oldest wrong mark is also wrong in the snapshot it is an ordinary
  §7.1 mistake; abandoning would not cure it.
- A clean board gets deductions exactly as §7.2, and what stage 3 places
  are branch marks like any other.
- Without a branch nothing changes, and `scope` / `abandon` read `'board'`
  / `false`.

Settled by the building, 2026-11-16:

- "Wrong in the snapshot" is §7.1's test (`bridges > solution`, or a block
  where the solution has a bridge) applied to the snapshot's span. This is
  deliberately **not** Slither Link's "is it a branch mark": a Hashi span can
  be a branch span and wrong on both sides — a wrong double before the
  branch turned into a wrong block inside it — and abandoning would bring the
  double back, so that is the board's mistake. Which span is the oldest
  wrong mark is decided first, exactly as §7.1, and only then which unit is
  at fault.
- The anchor is the **lowest id** among `branchFirst`'s spans; `movesAgo`
  is their date. The first span may be a rubbed-out bridge (§3.1).
- `mistake` returns exactly what `hint` does here, branch mistake included.
- `tests/engine/hint.test.mjs` plants a wrong mark inside a branch on eight generated
  9×9 boards part-way through a hint-driven solve and checks the anchor and
  date against a restated dating; and solves 18 generated 7×7 / 9×9 puzzles
  by hints with a branch open from the first press and from half-way,
  asserting at every press the same hint as with no branch. Eleven planted
  bugs (Slither's "flagged" rule, ignoring the branch, skipping rubbed-out
  spans, anchoring on the wrong mark, newest instead of oldest, highest-id
  tie, keeping the per-span fix, the wrong mark's date, a snapshot block not
  counted as wrong, and `branchMarks` ignoring blocks or only seeing
  additions) each fail 1–10 tests.

### 7.3 Invariants

`hint` on a solved board is null; on a blank board never `mistake`; with one
wrong mark returns it, oldest first among several; every mark a non-mistake
hint places agrees with `puzzle.solution` (bridges ≤ solution, block only
where solution is 0); applying hints repeatedly from blank solves every
generated puzzle; `mistake` equals `hint` whenever `hint` is a mistake and
is null otherwise. Also tested: every hint's shape on every press of every
hint-driven solve; each rule's claim against the board as drawn (an island
rule always places a bridge; `cut`: without the span the open spans split the
islands; `seal`: the group would be complete and not the whole board);
every trial's refutation re-run as a tier-2 solve; a wrong mark planted on
a random part-way board is the hint. Branches (§3.1, §7.2a): `branchMarks`
with a null branch is all zero; a span equal to the snapshot is never
flagged; a differing count or block is, a rubbed-out bridge included;
`branchFirst` is the oldest branch spans and passes on when the first is put
back; a branch whose first mark is off the answer gives `scope: 'branch'`,
`abandon: true`, anchored on that first span, `marks: []`; a wrong mark older
than the branch gives the §7.1 result; a clean board in a branch gets the
same hint as without one; `mistake` agrees with `hint`; without `opts`
nothing changes; a hint-driven solve inside an open correct branch solves.

---

## 8. Other invariants the tests hold

- `isSolved` is true for `puzzle.solution` and false with any one bridge
  removed or added.
- `setBridge` refuses a crossing and returns the identical state.
- `errors` on the solution is empty; an over-full island and a sealed 1–1
  pair are reported.
- Solver tiers are monotone: anything tier *n* solves, tier *n+1* solves,
  and every tier's bounds contain the solution.
- `parseId(formatId(x))` round-trips.
- Every tier's bounds contain *every* solution of boards with several, and
  `countSolutions` equals a brute-force count (§4). The brute force and the
  random boards live in `tests/engine/helpers.mjs` and share no code with `engine/`.
- Board geometry agrees with a brute-force geometry on 300 random layouts,
  and the four classic segment cases are pinned (§2).
- Every generated puzzle is re-counted by exhaustive search before it is
  returned (§5).
