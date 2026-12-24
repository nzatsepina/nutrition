# Connect Claude

Claude reaches the app at `/mcp` and signs in through Cloudflare Access, as the person using it. The app gets the
same kind of proof as from a browser, so it needs no key for Claude.

**Not tried against a real Cloudflare Access team.** The steps below follow Cloudflare's and Claude's
documentation; the app's own side is covered by its tests. It has been
[reported](https://github.com/anthropics/claude-ai-mcp/issues/410) that the Claude website and apps may fail to sign
in through Managed OAuth while Claude Code works, so try the connection early.

## In Cloudflare, once

1. In Zero Trust, under Access controls, Applications, make a second self-hosted application for the same host with
   the path `mcp` (`meals.example.com/mcp`). The more specific path
   [takes precedence](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/) over the
   site's application.
2. Give it a policy that allows the same people as the site, and no others: connecting Claude joins the
   household just as a first sign-in on the site does, before any tool is used.
3. Edit it, and under Advanced settings switch on
   [Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/).
   Add `https://claude.ai/api/mcp/auth_callback` to its allowed redirect URIs; that is the
   [address Claude comes back to](https://claude.com/docs/connectors/building/authentication).
   For Claude Code, which signs in through a `localhost` address instead, also switch on **Allow localhost clients**.
4. Copy the application's
   [audience tag](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)
   into `NUTRITION_AUDIENCE_MCP` in `deploy/.env`, then
   `docker compose -f deploy/docker-compose.example.yml up -d`. If the tunnel's route has **Protect with Access**
   on, add this tag there beside the site's, or `/mcp` is refused before it reaches the app.

Claude calls from Anthropic's servers, not from your device, so the address must be reachable from the internet. If
a firewall or bot rule sits in front, let [Anthropic's addresses](https://platform.claude.com/docs/en/api/ip-addresses)
through.

## In Claude, each person

On a Free, Pro, Max or Ultra plan: open [Connectors](https://claude.ai/customize/connectors), choose Add, then Add custom
connector, enter `https://meals.example.com/mcp`, keep the detected sign-in, add it, and Connect. A Free plan takes
one custom connector. On Team and Enterprise an owner adds it for the organisation first. The current screens are
in [Claude's guide](https://claude.com/docs/connectors/custom/add-unlisted).

In Claude Code, run `claude mcp add --scope user --transport http meals https://meals.example.com/mcp`, then `/mcp` to sign in.

## What Claude can do

- Read last week, this week and next week, a day's totals, dishes, the shopping list, the kitchen, everyone's daily
  targets, and your own details (name, email, body details, targets, settings).
- Add, edit and remove dishes; plan, replace and remove meals and fill empty days; add, tick, untick, move and
  remove shopping items; change the kitchen; set your own taste for a dish.
- Read and record what you ate, today and up to 14 days back: say "I skipped lunch" or "I had soup instead", add
  something beside the meals, or ask what you averaged. Only you see these records, and they change neither the
  plan, the kitchen nor the shopping list.

It cannot change body details, targets, supplements, profile, settings or roles, and cannot read another person's
body details or what they ate. It is told that someone marked a dish Never, not who.

Claude is told to ask before it deletes or replaces anything. That is an instruction, not a lock in the app. What
it reads goes to your Claude account.

## Take access away

1. Remove the person from both Access policies. A token Claude already holds works until it expires, 15 minutes by
   default.
2. A browser they are signed in on keeps working until its Access session ends, 24 hours by default. To end it now,
   in Zero Trust under Team & Resources, Users, select them and choose Action, then
   [Revoke](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/).

They stay a member of the household.
