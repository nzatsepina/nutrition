# Security

Do **not** report security problems in a public issue or pull request. Report them through GitHub's [private vulnerability reporting](https://github.com/nzatsepina/nutrition/security/advisories/new), or contact the repository's owner privately through GitHub. Say what the problem is, how to reproduce it, and which image (`sha-<commit>`) you ran.

Only the latest image, `ghcr.io/nzatsepina/nutrition:latest`, is supported.

In scope: the Cloudflare Access check (`internal/access/`), what is served, saved and shown to whom (`internal/web/`, `internal/api/`, `internal/mcpserver/`, `internal/planner/`), and secrets or addresses in logs.

Out of scope: a server set up without Cloudflare Access in front, and Cloudflare itself.

## Who can reach it

The app accepts the `Cf-Access-Jwt-Assertion` header only after checking its signature, team, audience and expiry. The site and `/mcp` have separate Access applications: a proof made for one is refused by the other.

The Access policies are the member list. Whoever either one admits joins the household at their first sign-in, on the screens or by connecting Claude, the first as admin, and can read and change everything the household shares. There is no way to remove a member in the app. Removing someone from the policies does not end a browser's Access session: [revoke it too](docs/claude.md#take-access-away).

## What members see of each other

Dishes, meals, shopping and the kitchen are shared. Of another person, a member sees name, picture, role, daily targets, and which supplements they take. Supplements, and who takes them, are shared: any member can change them on the page. A new member's name is taken from the start of their email address until they change it. Body details and email address are shown to their owner alone, on the screens and to Claude.

Tastes are personal: the screens show your own marks, and Claude is told only that someone marked a dish Never. In a household of two, a Never that is not yours is plainly the other person's. A suggested protein target follows from weight by a public formula, so it gives the weight away to within about 2 kg.

## What is kept and logged

The database and its backups are unencrypted files, readable only by the app's user, and hold email addresses and body details.

The log has one line for each request (method, route, status, time taken, without the query or who made it), one for each tool Claude calls (its name and outcome), why a proof was refused, and the text of internal errors.
