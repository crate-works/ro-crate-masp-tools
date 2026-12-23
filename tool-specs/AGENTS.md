This project uses spec-driven development. 

This repository has a number of tools for working with MASP profile crates and schema crates. The behavior of these tools is defined in tool-specs/$tool-name/SPEC.md, which is the authoritative source for what the software must do.

SPEC.md defines what the software must do, including acceptance criteria and non-goals; it is authoritative on intent, and where it is silent you may make reasonable implementation choices.

Never edit SPEC.md directly, instead propose changes and wait for my approval. Before writing code, outline a brief plan and any open questions, then wait for confirmation. 

Every acceptance criterion in SPEC.md must be backed by at least one automated test. 

If you hit a significant design trade-off, or if the code and spec disagree, stop and flag it rather than quietly adapting either one.

## Git Workflow

For any development work, follow this strategy:

1. **Open an issue first** (`gh issue create`) describing the feature/bug/etc., before writing code.
2. **Branch off `main`** for the work. Branch naming: `<type>/<short-kebab-description>`, matching existing branches in this repo — e.g. `feature/x`, `fix/x`, `chore/x`, `update/x`.
3. **Commit & push** as you go. Commit messages: a short imperative summary line (e.g. "Cancel an in-flight build when a new folder is chosen"). No `feat:`/`fix:` type prefixes — this repo doesn't use Conventional Commits. Add a body only to explain non-obvious *why*, not to restate the diff.
4. **Open a PR against `main`** with `gh pr create`, with a body that includes a closing keyword referencing the issue (e.g. `Closes #123`) so merging the PR auto-closes it.

Never commit directly to `main`. Leave merging to review — don't merge a PR unless explicitly asked to.