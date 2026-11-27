---
name: deploy
description: Deploy the wedding site to Cloudflare: apply remote D1 migrations, build and deploy the Worker, then commit and push. Use whenever the user asks to deploy, publish or "pôr online" this project.
---

# Deploy

When the user asks to deploy, run these steps **in this order**, from the project root. Stop at the first step that
fails, show its output, and do not run the later steps (a failed deploy must not be committed as if it shipped).

1. **Look first.** Run `git status --short` and `git branch --show-current` so you know what will be committed and
   where. Never stage `.dev.vars` or other secrets (they are gitignored; keep it that way).

2. **Remote migrations.**
   ```bash
   npm run db:migrate:remote
   ```
   Applies any new file in `migrations/` to the production D1 database. "No migrations to apply" is fine.

3. **Build and deploy.**
   ```bash
   npm run deploy
   ```
   (`astro build && wrangler deploy`). Note the deployed URL and version ID from the output.

4. **Commit.** If there are changes, stage them (`git add -A`, after checking step 1 showed nothing that shouldn't go
   in) and commit in the repository's style: a short title in Portuguese (European), a blank line, a short body
   saying what changed for the couple or the guests, then the attribution line(s) the session asks for. If there is
   nothing to commit, say so and skip to step 5.

5. **Push.**
   ```bash
   git push
   ```
   If the branch has no upstream yet, use `git push -u origin <branch>`. Never force-push.

6. **Report** in a few lines: migrations applied (or none), the deployed URL and version, the commit (hash and
   title) and the branch pushed.

The user's request to deploy is the approval for all of these steps, including the remote migration, commit and
push, for that one deploy only.
