# Terminals

How a client draws a terminal that runs on a computer. The rule for joining the replay with live output is the same on every client: iOS, Android, HarmonyOS and the desktop's own windows for remote computers. In this app it is `TerminalStreamCoordinator` in `yuyu-kit`, with its tests in `TerminalReplayTest.kt`.

## What the host sends

A client asks for a terminal's screen with `terminals.attach`. The answer carries `replay`, the last 1 MiB the terminal printed up to the moment the host answers. What it prints next comes as `terminal.data` events. Answers and events come on one channel, in order, and the answer names no position in the output: **the answer's place on the channel is the position.**

A client also gets `terminal.data` without attaching: the one that created the terminal gets its output from the start. So output can come before the answer to its first attach, and that output is in the replay too.

The computer keeps this order: an answer about a terminal does not pass output of that terminal it queued before ([KettuAI/Kettu#10936](https://github.com/KettuAI/Kettu/issues/10936)). A computer with an older Kettu can let the answer pass while the connection is far behind. Then a few lines are drawn twice, and nothing is lost. A client does nothing about it: the answer has no position field and needs none.

## The rule

For each attach:

1. Output that comes **before** the answer is in the replay. Drop it, and do not acknowledge it: the host starts its count again at the answer.
2. Output that comes **after** the answer is not in the replay. Keep it, draw it after the replay, and acknowledge it.
3. The answer's place is where the answer **starts**. A replay over 64 KiB comes in parts: a `response.stream` message, its bytes, then `stream.end`, with events in between. Output between `response.stream` and `stream.end` is new, so it is kept until the whole replay is here, then drawn after it.
4. Take the place where the channel reads its messages, not where the request returns. A request that waits on another thread or task may go on before the events ahead of the answer were handled, or after the ones behind it. Here the channel counts the events it reads: each `HostEvent` has its `order`, and `HostChannel.requestPlaced` returns the answer with the count at its start. The count stays in the app and is not sent.
5. Never compare texts to find the overlap. A program may print the same line twice.
6. A `terminal.replay` event, sent to a device that fell behind, starts the screen over. Before the answer's place it is older than the attach's replay: drop it. After it, it is newer: it replaces the attach's replay and the output kept so far.
7. A later attach replaces an earlier one that has not returned; the earlier one's answer and place count for nothing.
8. When the attach fails there is no replay, so everything that came is drawn.

## What to test

With output before, during and after the answer, for an answer in one message and one in parts, and with the request returning at every point among the messages:

- each character is drawn once, in order;
- only output after the answer is acknowledged;
- the same line printed before and after the answer is drawn twice.
