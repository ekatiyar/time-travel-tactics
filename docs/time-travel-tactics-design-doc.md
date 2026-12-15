# Time Travel Tactics design

Each successful action leaves a body on the board at a particular world turn. Travelling back through time lets you encounter those bodies and steal keys from them.

See [Playing](playing.md) for controls, [Prototype status](prototypes.md) for implemented features and [Open questions](open-questions.md) for undecided rules.

## Prototype sessions

Two to four friends play through a trusted host browser. The host assigns seats and collects actions. Each browser resolves the completed turn and checks its state hash. Guests replay the full history when joining or recovering. Hosting transfers in colour order when the host leaves. Invitations identify live rooms. Resume links contain completed turns and player names. See [Playing](playing.md#start-a-match) for setup and recovery.

## Clocks and playheads

- World time (`t`) records positions on the shared timeline.
- The match turn or meta-turn (`m`) advances once per round, even if a player gets stuck.
- Personal index (`p`) counts bodies a player has added since spawning. It advances on inversion and stays put on a stuck turn.

Each player has a playhead with a world turn and a direction. A move or hold advances it one turn in that direction unless the player gets stuck.

After an inversion, players can have different world turns in the same round.

## Inversion

Inversion flips a playhead's direction without spending a world turn. The previous body remains in history. An inverted player can therefore overlap their own earlier body and may invert again at `t0`.

Forward players can extend the timeline. Inverted players move through known history toward `t0`.

### Horizon

A player may view world turns up to the furthest turn they have reached. A client can hide later turns but cannot keep a modified client from reading exchanged moves. Enforcing this rule requires an authoritative server.

Recorded opponents beyond the horizon do not block move selection. If a blind move reaches an occupied tile, the recorded body holds it.

### Board rules

Walls block movement. These rules apply at each world turn.

1. Different players cannot occupy the same tile.
2. Inversion may add one player's bodies to a tile they already occupy.
3. A move or hold cannot enter a tile that any body already occupies.

Inversion is always legal because it keeps the player on their recorded tile. Repeated inversions are legal. They add bodies without extending the horizon.

At `t0`, an inverted player cannot move or hold into an earlier world turn. They can invert.

### Collisions

Players choose actions simultaneously. A public, seed-derived priority order resolves contested tiles.

- A holder keeps its tile against an arriving mover.
- When movers contest a tile, the highest-priority mover takes it. Other movers hold instead.
- A bounced mover becomes a holder. Resolve again until no mover contests a holder.
- If holders converge on a tile, the highest-priority holder takes it. The others get stuck.
- A player gets stuck if any recorded body occupies their fallback tile, even their own. They create no body. Their playhead and personal index stay put.

## Bootstrap

Bootstrap adds a key and a win condition to the movement rules. Sandbox uses the same board and movement rules with no winner or turn limit.

### Board

Spawns sit one tile in from each corner. Coral starts at (1, 1), Purple at (w-2, h-2), Teal at (w-2, 1), Amber at (1, h-2). Each dimension ranges from 5 to 64 tiles. The center is (floor(w/2), floor(h/2)). Wall generation keeps spawns, their four neighbours, and the center clear.

Wall candidates are shuffled by seed. A wall is added only if every spawn and the center remain connected. Lower densities use a prefix of the same accepted walls, so increasing density never removes walls. Other floor tiles need not all connect.

Density requests range from 0 to 45 percent. The requested wall count is floor(width × height × density / 100). Each board has a maximum whole-percent setting whose requested count fits its accepted walls. Setup clamps to the selected seed's maximum and shows the actual count and density.

### The key

The key starts at the center at `t0`. Each index `i` on the key's timeline identifies either the center at world turn `i` or a holder's body and the side carrying the key.

If a body at personal index `p` grabs the key at index `i`, the grab links key index `i + d` to body `p + d` as its front advances. Several key indices can point to the same body. Each counts as one incarnation.

The key faces the center after a pickup or the victim after a steal. Inversion leaves that side unchanged.

### Grab

Check newly created bodies in priority order after movement. A hold or inversion can trigger a grab. A stuck player creates no body and cannot grab. A player can collect additional incarnations while holding the key.

- Pick up the key from any orthogonal neighbour of the center at world turn `t` if key index `t` still points to the center.
- Steal from a live or recorded opponent by standing one tile away on their key side at the same world turn. If several opponents expose keys, take from the body with the highest personal index. Take all exposed incarnations on that side in ascending key index order.

Only the first grab of each key index in a round counts. Players can grab different indices in the same round. Recorded bodies cannot grab again or accept handoffs from their future selves.

### Fronts

Each grabbed index starts a front. After grabs, active fronts advance two key indices in creation order. Each front transfers the indices it covers to the new holder.

When a front crosses another grab's origin, that grab breaks and its front stops. The displaced holder keeps each incarnation until the advancing front reaches the body carrying it. Until then it can be stolen or used to win. Broken grabs never recover in Bootstrap.

For example, A grabs at `t5` on match turn 5. On match turn 20, B grabs at `t3` while moving backward. B's front covers indices 4 and 5 that turn, breaking A's grab. It reaches two more indices each round. If C grabs at `t9` on match turn 20, B's front reaches index 9 on turn 22 and catches C's live body on turn 24 if C keeps adding a body each round.

### Win

After fronts advance, every player whose live body is at `t0` on a tile orthogonally next to their own spawn tile while holding a key wins. Any action qualifies and the direction does not matter. A stationary or stuck live body is checked too. Players qualifying on the same meta-turn share victory. A front that removes a player's final incarnation that turn disqualifies them.

The match ends at once, even if a front is still travelling. Historical goal visits do not qualify. There is no turn limit.

## Planned combat

The following rules describe a proposed combat mode. Neither Sandbox nor Bootstrap includes combat. Players would choose a weapon and a time mechanic. The first version would pair a gun with inversion in a two-player match.

### Death and fronts

Players can target another player's live body only when both playheads share a world turn.

The timeline is not re-simulated. Death propagates along a player's personal timeline.

Shooting a body at personal index `j` erases it and creates an erasure front at `j`. The front advances two personal indices per meta-turn. It erases later bodies and objects placed by them, including mines and cover.

If an erased shooter would have fired a shot, that shot unfires. The original victim gains a restoration front at the kill index. It advances at the same rate and restores bodies, objects, and shots exactly as recorded.

Fronts always move forward through personal time. An inverted player's front follows their forward path, turns at inversion, then travels backward through world time along their inverted path.

### Death as a moving hole

An erasure front and a restoration front define a hole in a player's personal timeline. While the hole covers their present, they take no turns and cannot be shot. Meta time continues.

The delay before a counter-kill determines the hole's width. A fast counter restores the victim quickly. A slow counter leaves them inactive longer. When restoration reaches the present, the player resumes at the personal index where they stopped.

### Winning

A player loses when an erasure front reaches their present without a restoration front behind it. A live-body shot ends the match immediately.

With fronts advancing by two indices and living players by one, an inbound front reaches a living player after a number of turns equal to the personal-index gap. Show that gap in the UI.

There is no meta-turn cap or win by surviving-body count. Stalled matches can continue indefinitely.

### Cycles

A cycle occurs when each of two shots depends on the other shooter's death. It is possible when each shooter has a higher personal index than the body targeted by the other shot.

Cycles are legal. Alternating erasure and restoration fronts create repeated dead and alive windows. The planned two-index front rate yields six active indices followed by six erased indices. A cycle cannot kill because restoration always follows erasure.

Three tactics can break a cycle.

1. Hitting below its earliest kill point.
2. Covering its live window with a second, offset erasure front.
3. Using a third player who is outside the cycle.

### UI requirements

The combat view needs the following information.

- A timeline strip with each playhead and direction.
- Player identity and personal index on every body.
- The personal-index gap for an inbound front.
- Erasure and restoration fronts, with the hole between them.
- A countdown on bodies inside a cycle.
- Illegal moves and their reason on inspection.

Use one combined board for present and history. The player chooses a focus world turn and how much earlier history to show. Beyond-horizon turns remain visible only as unavailable timeline outlines.

## Future mechanics

- Time charges let players bank actions and spend them to branch history.
- Loop returns players to world turn zero.
- Mines and grenades follow the gun.
- Solo puzzles challenge players to beat a recorded opponent.

Different time mechanics in one match need a separate design.

## Implementation constraints

- Resolve matches deterministically.
- Store the initial configuration and one set of actions per completed match turn. Personal indices identify bodies and can repeat across stuck turns.
- Track fronts by owner, origin and position on the relevant timeline.
- Evaluate cycles from their origin, period, and phase instead of growing stored state.
