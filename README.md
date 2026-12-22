# Meals prototype

A clickable design prototype of a household meal planner: a week of meals, dishes, shopping, the kitchen stock and account pages. It runs on mock data only; nothing is saved or sent anywhere.

## Open it

The app is plain ES modules with no build step, so serve the folder and open it:

```sh
cd prototype && python3 -m http.server 8000
# http://localhost:8000/            the app
# http://localhost:8000/viewer.html phone and laptop frames side by side
```

`viewer.html` picks the theme, a state (offline, loading, first run, saves failing, and so on) and a screen for you. The app itself has no such picker; open a state by its address instead: `#offline`, `#day/2`, `#day/2?state=offline`.

## One file

```sh
node scripts/bundle.mjs            # writes dist/nutrition-prototype.html
node scripts/bundle.mjs out.html   # or a path of your choice
```

The file holds the styles, scripts and fonts, needs no server and opens by double-click: `file.html#offline`.

## Layout

```
prototype/index.html   the page
prototype/css/         tokens first, then one file per screen group
prototype/js/          kit (shared pieces), store (state), data (mock data), one file per screen
prototype/fonts/       Inter and Space Grotesk, with their licences
prototype/viewer.html  state and screen picker
scripts/bundle.mjs     single-file build
```

## Fonts

Inter and Space Grotesk are under the SIL Open Font License; the texts are in `prototype/fonts`.
