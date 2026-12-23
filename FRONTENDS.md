# Frontends — see the decision record

The plan for views in boxes is
[`decisions/2026-11-23-frontends-are-views-in-boxes.md`](decisions/2026-11-23-frontends-are-views-in-boxes.md).
That dated record is the same plan with the owner's later rulings in it; this
page used to carry a second copy and is kept only as the name the source and
tests cite (`FRONTENDS §3`, `FRONTENDS step 9`).

One ruling lived only here and is kept, because it answered #314:

> **Why the split tree is kept.** #314 asked whether the general tree is worth
> its size against three fixed layouts. It is: the Emacs-like window model —
> many windows onto one buffer, each with its own point, scroll and mode — is
> the stated user want (#138), and split, move and swap are that model rather
> than extra generality bolted onto three arrangements. The three fixed layouts
> are the derived default and named layouts of §3, built from the same tree.
