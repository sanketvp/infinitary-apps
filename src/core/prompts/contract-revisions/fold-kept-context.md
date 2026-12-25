# No second complete context after a fold that kept the first

Issue #984: a Claude first mate's fold can keep the last complete context word for word beside its summary, and the app then sent another complete one.
On a large fleet the two passed the summary point together, so the conversation folded again at once, until the client gave up with "Autocompact is thrashing".

What the first mate is now told:

- After a fold that kept its last complete context and every input it read since, the next context is a `changes` one, with `recovery` in the words of `FOLD_RECOVERY_KEPT`: the kept contexts still stand, and this one carries only what changed since the last of them.
- After any other fold nothing changes: the next context is complete, with `FOLD_RECOVERY` as before.

Both recovery lines ask for the same `open_work` read.
The served prompt and tool descriptions are unchanged, so the fixed context does not grow, and no served sentence is altered or removed.
