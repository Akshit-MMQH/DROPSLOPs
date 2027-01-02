# Decisions

Why some things are the way they are. Newest topic first. To change a decision, add a new one and mark the old one as replaced.
Older decisions, such as how builds are isolated, are explained in [README.md](../README.md) and [SECURITY.md](../SECURITY.md).

## No development workspaces

**Status: accepted on 2 January 2027.**

For two days, a repository could also be opened in a container of its own, with terminals in the browser. That was removed again,
because it was of no use. DROPSLOP only builds and serves sites.

The migration that created the table `workspaces` stays, because existing databases have already run it. The next one drops the
table. The builder's image has a number, so that every installation builds it again after a change.
