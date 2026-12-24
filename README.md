# nutrition

A household meal planner you run yourself: a week of meals against each person's own targets, dishes, a
shopping list that works itself out, and what is in the kitchen. Each person can also record what they really ate:
only they see it, and their weekly figures come from it. Use it on a phone or a computer, or by talking to Claude.

```
browser -> Cloudflare Access -> cloudflared tunnel -> nginx -> 127.0.0.1:8090 -> nutrition
Claude  -> Cloudflare Access (/mcp) -> the same tunnel, on to nutrition
```

The app stores no password, token or key, and answers only requests that carry a valid Cloudflare Access proof.
Everything else gets an empty 403. A new installation starts empty.

## Try it

```sh
go run ./cmd/dev
```

The preview on http://127.0.0.1:8080: every screen, on a made-up household, saving nothing.

## Run it

You need a server with Docker, and a domain on Cloudflare with a `cloudflared` tunnel to that server.

1. In Cloudflare Zero Trust, make a self-hosted Access application for the site's whole host, such as
   `meals.example.com`, with a policy that allows the household's email addresses. No path needs a Bypass policy.
   If the tunnel's route has **Protect with Access** on, give it both audience tags, this application's and
   [the one for `/mcp`](docs/claude.md), or `/mcp` is refused before it reaches the app.
2. `cp deploy/.env.example deploy/.env` and fill it in. A missing or malformed setting is named in the log and
   the app exits.

   | Setting | Value | If left empty |
   |---|---|---|
   | `NUTRITION_ACCESS_TEAM` | the team's host, such as `example.cloudflareaccess.com` | the app exits |
   | `NUTRITION_AUDIENCE_SITE` | the application's audience tag, 64 characters | the app exits |
   | `NUTRITION_AUDIENCE_MCP` | the audience tag of the [application for `/mcp`](docs/claude.md), different from the site's | the default: the app runs and `/mcp` refuses everyone |

3. `docker compose -f deploy/docker-compose.example.yml up -d`. It runs read-only, as user 65532, with no
   capabilities, keeps its data in the `nutrition_nutrition-data` volume and serves plain HTTP on
   `127.0.0.1:8090`.
4. Point nginx at it, and the tunnel at nginx. Do not clear the `Cf-Access-Jwt-Assertion` header, which carries the
   proof.
   ```nginx
   server {
       listen 127.0.0.1:80;
       server_name meals.example.com;
       location / {
           proxy_pass http://127.0.0.1:8090;
           proxy_set_header Host $host;
       }
   }
   ```
   If nginx runs in a container, join it to the `nutrition_default` network, use `nutrition:8080` and change the
   `listen` line to `listen 80;`. A `cloudflared` container must share a Docker network with nginx, since its own
   `127.0.0.1` is only itself.

The server must reach the team's host over HTTPS, for the keys the proofs are signed with. That is the only call
the app makes, and it honours `HTTPS_PROXY`.

**Sign in first yourself.** Whoever Access admits joins the household at their first sign-in, and the first is the
admin. A member cannot be removed and counts for one portion of every meal, so admit only the people who eat there.

To update, update the checkout first, since a new version may need what its compose file gained: `git pull`, then
`docker compose -f deploy/docker-compose.example.yml pull` and `up -d`.

## Connect Claude

Make a second Access application for `/mcp`, then add `https://meals.example.com/mcp` as a connector in Claude:
[docs/claude.md](docs/claude.md).

## Backups

The app copies its data once a day and keeps 14 copies, on the same disk as the data.
[docs/backups.md](docs/backups.md) says how to take them elsewhere and how to restore one.

## How the shopping list counts

- One line for each food: what the planned meals from today on need for the whole household, less what is in the
  kitchen, plus anything added by hand.
- Cups and spoons of common foods (flour, sugar, rice, milk and the like) become grams or millilitres, erring
  towards enough. The amount to buy is rounded up to a usual pack.
- A food still takes two lines when its amounts cannot honestly be added: 3 onions beside 500 g of onions, grams
  beside millilitres, a handful, a cup of an unusual food. Buying in one of those units does not cover the
  other until you tick its line too or set the kitchen item.
- A tick counts the whole pack the line named. If you bought less of loose food, correct the kitchen.
- An amount you type in the kitchen is what there is.
- When a planned day has passed, what its meals needed leaves the kitchen's counted items, eaten or not. Food kept
  by level, such as Plenty, is not lowered.

## The image

CI publishes `ghcr.io/nzatsepina/nutrition` from `main`, for amd64 and arm64, and signs it. To check that an image
came from here:

```sh
cosign verify ghcr.io/nzatsepina/nutrition:latest \
  --certificate-identity https://github.com/nzatsepina/nutrition/.github/workflows/ci.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Or build it yourself, under the name the compose file runs, then run `up -d` as in step 3.
`docker compose pull` would replace your build with the published image.

```sh
docker build -t ghcr.io/nzatsepina/nutrition:latest .
```

## Work on it

[CONTRIBUTING.md](CONTRIBUTING.md) has the layout, how to run the app locally and the checks.
[SECURITY.md](SECURITY.md) says who can see what and how to report a vulnerability privately.

## Licence

GPL-3.0. Inter and Space Grotesk are under the SIL Open Font License; the texts are in `app/fonts`.
