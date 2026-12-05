---
name: git-first-push-setup
description: Bootstrap a project that was never under version control — install git, configure identity, init the repo, make the first commit, add a GitHub remote, handle the initial README conflict via rebase, and push. Use when the user asks to commit and push a project for the first time, set up a remote, or install git on Windows. Do not use for routine commits or day-to-day push of an already-configured repo.
---

# Git First-Push Setup (Windows + GitHub)

End-to-end bootstrap for a project that has never been in git. The whole flow is designed so the agent never *claims* success — every step is verified against observable git state.

## When to trigger

- User says "提交代码并 push" or "配远端仓库" on a repo with no `.git` folder
- User asks to install git / "git 命令找不到"
- First-time push to a fresh GitHub repo

Do **not** trigger for:
- Daily `git add . && git commit && git push` on an already-tracked repo
- Branch management, rebase of feature branches, or code review

## Hard rules (lessons from real failures)

1. **Never guess the remote URL.** Ask the user to paste it. Guessing leads to 404 loops.
2. **Never write a PAT into the remote URL.** Use Windows Credential Manager popup. Token in URL leaks via logs.
3. **Never fabricate git user.name / user.email.** If global config is missing, ask explicitly.
4. **Split into atomic steps.** Never chain `add && commit && push` in one tool call — if one fails you lose the recovery path.
5. **Verify with git facts, not exit codes.** After commit, read `.git/refs/heads/<branch>` and `git log --oneline -1`. After push, read `git ls-remote origin main`.
6. **Don't create extra files** like `commit_msg.txt`. Use `git commit -m "..."` or `-F -` via heredoc.

## Atomic procedure

### Step 0 — Detect environment

```powershell
# Is git available?
Get-Command git -ErrorAction SilentlyContinue
Test-Path "C:\Program Files\Git\cmd\git.exe"
Test-Path "$env:LOCALAPPDATA\Programs\Git\cmd\git.exe"
# Is this even a git repo?
Test-Path "<project>\.git"
```

If git is missing, ask before installing:

> "Git isn't installed. Should I run `winget install --id Git.Git -e --source winget`? (system-level install, takes a few minutes)"

User-approved install:

```powershell
winget install --id Git.Git -e --source winget --accept-source-agreements --accept-package-agreements --silent
```

Then add git to the current session PATH (new shells pick it up automatically):

```powershell
$env:Path = "C:\Program Files\Git\cmd;" + $env:Path
git --version
```

### Step 1 — Lock in 4 pieces of info (AskUserQuestion)

Ask in one batch. Do not proceed until all four are answered:

1. **Remote URL** — paste from GitHub page. Must end with `.git`.
2. **Auth method** — default: HTTPS + Credential Manager popup (recommended over SSH for first push).
3. **Identity** — options:
   - GitHub username + `<username>@users.noreply.github.com` (privacy-preserving, recommended)
   - Real email user provides
   - Per-repo only (no `--global`)
4. **Branch name** — default `main` (GitHub modern default). Ask only if the project conventionally uses `master`.

If the user picks "paste URL later", proceed with local steps (init → add → commit) and stop before remote add.

### Step 2 — Configure identity (only if approved path says global)

```powershell
git config --global user.name "<name>"
git config --global user.email "<email>"
# Verify
git config --global user.name
git config --global user.email
```

If user picked per-repo, drop `--global` and run inside the project after `git init`.

### Step 3 — Init + first commit

```powershell
git init -b main
```

Read the existing `.gitignore` — do **not** overwrite it. Only propose additions when you see artifacts leaking through `git status`.

```powershell
git status --short     # preview what would be added — DO NOT add yet
```

Show the count and top entries to the user. Watch for red flags:
- `.env` files
- `*.db` / `*.sqlite`
- `node_modules/`
- local secrets

If anything sensitive appears, stop and propose a `.gitignore` patch instead of adding.

```powershell
git add .
git commit -m "<type>(<scope>): <subject>"
```

### Step 4 — Verify commit actually happened (fact check)

```powershell
git --no-pager log --oneline -1
Get-Content ".git\refs\heads\main"
```

Both must show the same hash. If they don't, commit failed silently — do **not** proceed to remote setup.

### Step 5 — Add remote

```powershell
git remote add origin <https://github.com/<user>/<repo>.git>
git --no-pager remote -v
```

Output must list both fetch and push URLs pointing at the address the user pasted.

### Step 6 — Push (handles the README conflict)

```powershell
git push -u origin main
```

Three possible outcomes:

**A. Clean push** — `* [new branch] main -> main`. Done. Fact-check:

```powershell
git --no-pager ls-remote origin main
# must equal local HEAD hash
git --no-pager branch -vv
# must show [origin/main] tracking
```

**B. Rejected: fetch first** (`Updates were rejected because the remote contains work that you do not have locally`) — remote already has GitHub's auto-generated README. Ask:

> "Remote has `README.md` from GitHub's initial commit. Options:
> 1. `git pull --rebase origin main` — keep your commit on top of README (recommended)
> 2. `git push --force` — overwrite remote, lose GitHub's README
> 3. `git pull --no-rebase` — generate a merge commit"

Default to option 1. After rebase succeeds, re-run `git push -u origin main`.

**C. 401 / Authentication failed** — Windows popup likely got dismissed. Ask the user to generate a PAT with `repo` scope at https://github.com/settings/tokens and re-run push. The credential popup will appear on retry.

### Step 7 — Final report

Include, in plain text:
- Remote URL
- Branch name
- Remote HEAD hash (`0302975...`)
- Local HEAD hash
- Whether remote README was preserved
- Commit author identity

Do not say "已提交" without the hash in the report.

## Anti-patterns to avoid

- Chaining `add && commit && push` in a single shell call
- Writing `<user>@users.noreply.github.com` without asking
- Using `git push --force` when user picked the recommended rebase path
- Pasting the PAT in a tool parameter — it will appear in logs
- Declaring victory from a green exit code without reading `refs/heads/main`
- Creating `commit_msg.txt` or other auxiliary files to workaround heredoc pain

## Quick reference — Windows PowerShell quirks

- Use `npm.cmd` not `npm`
- Use `;` not `&&` (PowerShell 5)
- `$env:GIT_PAGER = "cat"` to prevent pager hangs
- LF→CRLF warnings are normal on Windows — not errors
- Always `--no-pager` on `git log` / `git diff` inside tool calls
