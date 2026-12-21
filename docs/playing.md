# Playing

[Open the game](https://ekatiyar.github.io/time-travel-tactics/) and choose **Latest**. One player creates the room. Everyone else uses the invitation. Play with people you trust. The host receives each action, and a modified client can read moves beyond the visible timeline.

## Start a match

1. Choose **Bootstrap** to bring the key home, **Tag** to spend the least time as It, or **Sandbox** to practise movement. Sandbox has no winner.
2. Pick a board size and 2–4 players. Choose one of three layouts or **Reroll** for three more.
3. Select **Create match**, then **Copy invite link**. The creator starts as Coral.
4. Guests choose a colour and claim it by editing the name or pressing **Ready**. Opening the link alone leaves all seats available. Names take 1–12 letters, digits, hyphens or underscores.
5. Everyone presses **Ready** to start. Changing your name or colour clears your readiness. The creator can remove guests or reset the lobby before play starts.

If someone claims your colour first, the lobby suggests another and keeps the name you typed. The invitation stays in the address bar throughout play. Each room has its own link, even when two boards use the same seed.

**Advanced** lets you set the seed, dimensions (5–64 tiles per side) and wall density (up to 45%). Every layout keeps the spawns and center connected. Raising density keeps existing walls. If your settings would require too many walls, the game lowers the percentage and tells you. The preview shows the actual count and density after rounding down to whole tiles.

## Disconnecting and resuming

A brief network interruption gets five seconds to recover in the background. When the host detects a departure, the seat opens. Reopen the invitation and claim your colour to recover your name and history. Anyone with the link can claim a vacant seat.

Other players can review history and commit actions while you reconnect. Each turn needs every seat filled and a choice from everyone who can act. If the host leaves, the first connected player in colour order takes over. The remaining browsers resend their unfinished choices.

To save before everyone leaves, open the connection status and choose **Copy resume link**. It saves the board, names and completed turns. A room closes when everyone leaves. The invitation alone cannot bring it back.

To resume, one player opens the saved link, checks the preview and selects **Resume game**. Share the new invitation and reclaim your colours. If the group has conflicting histories, agree on one save to resume together.

**New match** leaves the room and opens setup. During play it asks for confirmation.

## Connection problems

Check that the host still has the room open and everyone used the same invitation. After 20 seconds the game offers **Retry** and keeps looking for the host. Public relays help browsers find one another. Playing requires a direct WebRTC connection to the host.

If joining still fails, collect reports from both the host and the guest before closing either tab. Open **Connection details** in setup or the lobby, or click the connection status during play. Choose **Download diagnostics** for a JSON file or **Copy diagnostics** to paste it into a message.

Reports include the build, browser, operating system, connection events, errors and the latest replay available in the tab. The replay includes the board seed and completed turns. Reports omit player names and unfinished choices. The tab retains up to 512 KiB of events and stores the replay separately. Nothing uploads automatically.

## Take a turn

Choose an arrow on the board or use the arrow keys or `W A S D`. Hover an arrow to see where you would land in time.

- **Hold** advances one world turn in your current direction without moving tiles.
- **Turn around** reverses direction at the same world turn. This is called inversion. At `t0`, a backward player must turn around.

Click **Commit** or press Enter or Space. Check the button first. It defaults to Hold when legal, then Turn around. Shortcuts are inactive while a control has focus. Use **Change my action** before the host receives the final choice.

Dots beside the buttons show priority from left to right. They fade as players commit. Hover to see who is still choosing. Guests see who committed and learn the moves when the turn resolves.

Recorded bodies block moves and holds, including your own. Only inversion can stack bodies. If you move into an unseen body or lose a contested tile, you fall back to your starting tile at the destination world turn. If that tile is also taken, the board flashes **Stuck!**. Your world turn and personal index stay put.

## The screen

The header shows your name, personal index (`p`), world turn (`t`), direction, match turn and connection. Each new body increases your personal index. The match turn (`m` in the log) advances once per round. A warning appears when a front approaches you.

Open the connection status for sharing, the state hash and diagnostics. **Log** shows visible events, the legend and shortcuts.

Filled dots travel forward in time. Hollow dots travel backward. A half-filled stack contains both directions. Stacks show the first and last personal indices. Hover for the full list.

**World history** shows a row per player. Large dots mark current bodies. Click or drag across the rows or use the slider to inspect a world turn. Return to your present to see move arrows. The buttons beside the slider set how many earlier turns appear on the board.

Your horizon is the furthest world turn you have reached. Hatching marks turns beyond it. When a player moves out of sight, the expanded chart dims their last visible index and direction.

Select **World history** to expand the chart. Each row shows up to four legs of a player's path and counts any earlier legs. Arcs mark inversions. Dashed ends at the hatch mean the inversion happened out of sight. A number beside a front estimates how many turns it will take to reach its target's last visible body.

Press Escape, click outside or select **World history** again to close the chart. Holding the slider opens it until you release it.

## Animation

Resolved turns animate for about a second. Bodies move or bounce, keys change hands and fronts advance. Scrubbing one turn at a time slides bodies. Larger jumps snap. Press a key or click to skip the animation. The system's reduced motion setting disables it.

## Bootstrap

The key starts at the center at `t0`. To collect it, finish an action beside the center while travelling forward. Diagonals don’t count. You can turn around with it. A small square marks the side it came from. You can carry several incarnations at once. A number counts duplicates on the same side.

To steal, end an action on the neighbouring tile facing an opponent's key square at the same world turn. Match that body’s direction in time. Two forward bodies or two inverted bodies can transfer the key. You take every incarnation on that side. For a recorded opponent, use the direction shown on that body.

Each pickup or steal starts a front for every key index taken. A front advances two indices per round through the key's previous holders. As it reaches them, they lose that incarnation. A triangle in the grabber's colour marks the front. Hover for details.

If a front undoes a steal and the key returns to the same victim at that moment, the steal takes effect again. A body that missed the key never grabs it later.

To win, bring at least one incarnation to `t0` and finish beside your own spawn, marked with a dashed outline. Only your current body counts. Fronts advance before the win check, so losing your last incarnation that turn prevents a win. Players who qualify together share victory. Bootstrap and Sandbox have no turn limit.

## Tag

The player in the center starts as **It**. A gold ring marks It bodies and appears around your name while you’re It. The badge on a stack counts how many are It. Your score beside your name in **World history** counts all your It bodies, including the starting body. Lowest score wins. Ties share the win.

While It, finish a turn beside a safe opponent at the same world turn to tag them automatically. Share an edge. Either time direction works. They can tag you back next round.

Tag a recorded body and the tag travels two personal indices per round toward that player's present, following them through inversions. It stops at an existing It body or locked history.

Shaded turns are locked. You can inspect them and leave them. Tags and scores there are frozen. The backward limit can be one turn ahead of the shading. If no action is legal, you sit out the round automatically.

By default, after anyone reaches `t10`, each two new world turns lock one old turn. The match ends when anyone reaches `t30` or round 60 finishes, whichever comes first. Change these limits under **Advanced**.
