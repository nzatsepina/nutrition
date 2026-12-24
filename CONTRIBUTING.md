# Contributing

Pull requests are welcome. For a larger change, open a draft that describes the approach first. Report security problems privately, as [SECURITY.md](SECURITY.md) says.

## Run it locally

```sh
go run ./cmd/dev                      # the preview: made-up data, nothing saved
go run ./cmd/dev -app                 # the app itself, on a folder that is removed at the end
go run ./cmd/dev -app -data /path     # the app itself, on your folder
```

`-port` changes the port from 8080. The sign-in is played for you, as `alex@example.com`; a `Dev-Email` request header picks someone else. Delete a `-data` folder made by an earlier development build: it is not upgraded.

```
cmd/nutrition/       the app
cmd/dev/             the app on your machine, with the sign-in played
cmd/internal/server/ what the two share
internal/access/     checks the Cloudflare Access proof
internal/planner/    the household's rules, the same for the screens and Claude
internal/api/        what the screens call
internal/mcpserver/  what Claude calls
internal/store/      SQLite and the daily backups
internal/web/        serves all of it to whoever is signed in
app/                 the page: plain ES modules, no build step
preview/             the made-up household the preview runs on
deploy/              compose file and settings to copy
```

`node scripts/bundle.mjs` writes the preview as one HTML file, `dist/nutrition.html`. To see it in phone and laptop frames with a picker for every state, serve the repository (`python3 -m http.server 8000`) and open `http://127.0.0.1:8000/preview/viewer.html`.

## Checks

You need Go 1.27.5, and `gitleaks`, `golangci-lint` and `govulncheck` on `PATH`. The page's tests need Node 22.15 or later, so `make check` and the pre-push hook do too; the browser tests also need Chrome.

```sh
make check                        # secret scan, gofmt, go vet, golangci-lint, Go tests and the page's unit tests
node --test test/unit/*.test.mjs  # the page's unit tests alone
make browser                      # every screen of the preview, then the app itself, in headless Chrome
make hooks                        # a pre-push hook that runs make check and the secret scan
```

`make browser` skips without an installed Chrome; set `CHROME` to its path if it is not found. `node test/smoothness/run.mjs` measures how smoothly pages and sheets open, by hand.

CI runs the checks, the unit and browser tests, a vulnerability scan, a review of changed dependencies and a build of the image on a pull request that changes more than documents. CodeQL runs weekly.

## Standards

Never commit real people, addresses, health details or stock: all data in the repository is made up. The secret scan refuses email addresses that are not examples.

New behaviour needs tests, and a bug fix a regression test. Use [Conventional Commits](https://www.conventionalcommits.org/), one logical change to a commit. Comment only a why the code cannot show.
