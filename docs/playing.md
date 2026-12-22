# How to play

[Open the game](https://ekatiyar.github.io/time-travel-tactics/) and choose **Latest**. You need 2–4 players.

| Mode | Goal |
| --- | --- |
| [Bootstrap](#bootstrap) | Bring the key back to a tile beside your spawn at `t0`. |
| [Tag](#tag) | Finish with the fewest bodies marked **It**. |
| Sandbox | Practise moving through time. No winner or turn limit. |

## Start a match

1. One player chooses a mode, player count and board, then selects **Create match**.
2. The host selects **Copy invite link** and shares it with the group.
3. Guests open the link and choose a colour. Everyone presses **Ready**.

Play with people you trust. The host receives your choices, and anyone with the link can claim an empty seat.

## Take a turn

Everyone chooses at once. Select an action, then **Commit**. Use **Change my action** before the last player commits.

| Action | What happens |
| --- | --- |
| Move | Use a board arrow, arrow key or `WASD` to move one tile and one world turn. |
| **Hold** | Stay on your tile. Advance one world turn in your current direction. |
| **Turn around** | Reverse time direction on the same tile at the same world turn. This is called inversion. |

Move from `t2` to `t3`, then turn around. You’re still at `t3`. Your next move takes you back to `t2`, where your earlier self blocks the tile you left. At `t0`, turn around to go forward again.

**Enter** or **Space** commits the displayed action. It defaults to **Hold** when available. Shortcuts pause while a control has focus.

### What blocks a move?

Every successful action leaves a body behind. A body blocks its tile at that world turn, even if it’s yours. Only inversion lets you stack bodies.

A player holding a tile beats an incoming mover. If two players move to the same tile, the dots by **Commit** show who has priority, left to right.

If you lose the tile or hit an unseen body, you stay on your starting tile at the destination turn. If that’s blocked too, you’re **Stuck!** You stay at the original turn and leave no new body.

## Bootstrap

**Bring the key home.** End a round at `t0` holding a key beside your spawn (the dashed outline). Only your current body counts. Players who finish together share the win.

Grabs happen automatically after moving, holding or turning around. Share an edge at the same world turn. Diagonals don’t count.

- **Pick up** an available key beside the center while travelling forward. You can then turn around with it.
- **Steal** from the side marked by the small square. Match that body’s time direction, even if it’s an earlier version of your opponent. If the square is on the right, stand one tile to its right. You take every copy on that side.

If someone takes the key earlier in time, a triangle marks the change spreading through the key’s history. This **front** advances two steps per round. You can win with your copy until the front reaches it.

## Tag

The player in the center starts as **It**. Each gold-ringed body adds one point, including the starting body. A stack’s badge counts its It bodies. Check scores in **World history**. Lowest score wins. Ties share the win.

**Pass it on.** If you’re It, end an action sharing an edge with a safe opponent at the same world turn. The tag happens automatically, even if you’re travelling in opposite directions. They can tag you back next round.

**Tag an earlier body.** You’re safe immediately. The tag follows that player’s path through holds and inversions, advancing two bodies per round. It stops when it reaches their current body, meets an existing tag or hits locked history.

**Locked turns are shaded.** By default, once anyone reaches `t10`, every two new world turns lock one old turn. You can inspect and leave locked turns. Tags and scores there are frozen. The game can block backward travel one turn before the shaded area. If every action is blocked, you sit out automatically.

**Match end.** By default, play ends when anyone reaches `t30` or round 60 finishes. Set both limits under **Advanced**. The match ends early if a round finishes with no current body marked It and no tag in transit.

## The screen

- **`t`** is your world turn. **`p`** counts bodies you’ve added since spawning. **`m`** in the log counts rounds.
- **Filled dots** travel forward, **hollow dots** backward. A half-filled stack contains both. Large dots in **World history** mark current bodies.
- **Hatching** marks turns beyond the furthest turn you’ve reached.

Click or drag across **World history** to inspect a turn. Return to your current turn to see move arrows. Select the heading to expand the chart. Press **Escape** to close it.

Hover over a triangle for details. In the expanded chart, its number estimates the turns until the front reaches the target’s last visible body. When Tag ends, the triangle stays where it stopped and the countdown disappears.

[Full rules and examples](time-travel-tactics-design-doc.md)

## Disconnecting and resuming

**Rejoin a live match.** Open the original invitation and reclaim your colour. Play waits for every seat to be filled. If the host leaves, another player takes over automatically.

**Save before everyone leaves.** Open the connection status and select **Copy resume link**. It saves names and completed turns. The original invitation expires when the last player leaves.

**Continue later.** One player opens the saved link, selects **Resume game** and shares the new invitation. Everyone reclaims their colour.

## Connection problems

Check that the host has the room open and everyone used the same invitation. If joining takes more than 20 seconds, select **Retry**.

If that fails, both host and guest should open **Connection details** and select **Download diagnostics** before closing their tabs. During play, click the connection status to find it. Reports include the replay and connection errors. They omit names and unfinished choices.
