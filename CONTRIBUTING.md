# Contributing

Pull requests are welcome. For a larger change, open a draft that describes the approach first. Report security problems privately, as [SECURITY.md](SECURITY.md) says.

## Checks

You need Go 1.27.5, and `gitleaks`, `golangci-lint` and `govulncheck` on `PATH`. The browser checks need Chrome and Node 22.

```sh
make check      # secret scan, gofmt, go vet, golangci-lint and tests
make browser    # every screen in headless Chrome
make hooks      # install a pre-push hook that runs make check and the secret scan
```

CI runs these on every pull request, along with a vulnerability scan, a review of changed dependencies and a build of the image. CodeQL runs weekly.

## Standards

Never commit real people, addresses, health details or stock: all data in the repository is made up. The secret scan refuses email addresses that are not examples.

New behaviour needs tests, and a bug fix a regression test. Use [Conventional Commits](https://www.conventionalcommits.org/), one logical change to a commit. Comment only a why the code cannot show.
