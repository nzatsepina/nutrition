# nutrition

A household meal planner: a week of meals against each person's own targets, dishes, shopping lists and
what is in the kitchen.

**It is a design preview so far.** Every screen works, on made-up data, and nothing is saved: a reload starts
over. The sign-in, the image and the checks around it are the real ones.

## Try it

```sh
go run ./cmd/dev
```

The whole app on http://127.0.0.1:8080, with the sign-in played for you. Open a state by its address, such as
`#offline`, `#empty` or `#day/2?state=offline`.

## Deploy

You need a server with Docker, and a domain on Cloudflare with a `cloudflared` tunnel to that server.

```
browser -> Cloudflare Access -> cloudflared tunnel -> nginx -> 127.0.0.1:8090 -> nutrition
```

The app answers only requests that carry a valid Cloudflare Access proof, whatever stands in front of it.
Everything else gets an empty 403.

1. In Cloudflare Zero Trust, make a self-hosted Access application for the site's whole host, with a policy
   that allows the household's email addresses. No path needs a Bypass policy.
2. Fill in the settings. Both are required; a missing or malformed one is named in the log and the app exits.
   ```sh
   cp deploy/.env.example deploy/.env
   ```
   | Setting | Value |
   |---|---|
   | `NUTRITION_ACCESS_TEAM` | the team's host, such as `example.cloudflareaccess.com` |
   | `NUTRITION_AUDIENCE_SITE` | the application's audience tag, 64 characters |
3. Start it:
   ```sh
   docker compose -f deploy/docker-compose.example.yml up -d
   ```
   It runs read-only, as user 65532, with no capabilities, and serves plain HTTP on `127.0.0.1:8090`.
4. Point nginx at it, and the tunnel at nginx. nginx passes the proof on by itself, in the
   `Cf-Access-Jwt-Assertion` header, so do not clear that header:
   ```nginx
   server {
       listen 127.0.0.1:80;
       server_name meals.example.test;
       location / {
           proxy_pass http://127.0.0.1:8090;
       }
   }
   ```
   If nginx or `cloudflared` runs in a container, `127.0.0.1` is that container: put it on a Docker network
   with the app and use `nutrition:8080` instead.

The server must be able to reach the team's host over HTTPS, for the keys the proofs are signed with. That is
the only call the app makes, and it honours `HTTPS_PROXY`.

To update, `docker compose -f deploy/docker-compose.example.yml pull`, then `up -d` again. There is no data to
back up yet.

### The image

CI publishes `ghcr.io/nzatsepina/nutrition` from `main`, for amd64 and arm64, and signs it. To check that an
image came from here:

```sh
cosign verify ghcr.io/nzatsepina/nutrition:latest \
  --certificate-identity https://github.com/nzatsepina/nutrition/.github/workflows/ci.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Or build it yourself: `docker build -t nutrition .`

## Work on it

| | |
|---|---|
| `make check` | secret scan, formatting, vet, lint and tests |
| `make browser` | opens every screen in headless Chrome, phone and computer, light and dark |
| `make hooks` | runs `make check` and the secret scan before each push |

[CONTRIBUTING.md](CONTRIBUTING.md) says what the checks need, and [SECURITY.md](SECURITY.md) how to report a
vulnerability privately.

```
cmd/nutrition/      the app
cmd/dev/            the app on your machine, with the sign-in played
internal/access/    checks the Cloudflare Access proof
internal/config/    the settings
internal/web/       serves the page to whoever is signed in
prototype/          the page: css, js, fonts, and made-up data in js/data.js
deploy/             compose file and settings to copy
```

The page is plain ES modules with no build step. `prototype/viewer.html` shows it in phone and laptop frames
with a picker for every state (`cd prototype && python3 -m http.server 8000`), and `node scripts/bundle.mjs`
writes it as one HTML file.

## Licence

GPL-3.0. Inter and Space Grotesk are under the SIL Open Font License; the texts are in `prototype/fonts`.
