# Security

Do **not** report security problems in a public issue or pull request. Report them through GitHub's [private vulnerability reporting](https://github.com/nzatsepina/nutrition/security/advisories/new), or contact the repository's owner privately through GitHub. Say what the problem is, how to reproduce it, and which image (`sha-<commit>`) you ran.

Only the latest image, `ghcr.io/nzatsepina/nutrition:latest`, is supported.

In scope: the Cloudflare Access check (`internal/access/`), what is served and to whom (`internal/web/`), and secrets or addresses in logs.

Out of scope: a server set up without Cloudflare Access in front, and Cloudflare itself.

The app accepts the `Cf-Access-Jwt-Assertion` header only after checking its signature, team, audience and expiry. Who may sign in is decided by the Access policy: the app keeps no list of people of its own yet.
