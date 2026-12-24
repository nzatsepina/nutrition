# Backups and restoring

The app copies its database to `/data/backups/nutrition-YYYY-MM-DD.db` once a day and keeps the newest 14. Dates
are in UTC. A new day's copy is made within an hour after midnight UTC, so it does not hold what you do later that
day.

The copies sit beside the data, so losing the disk loses both. To copy them off:

```sh
docker compose -f deploy/docker-compose.example.yml cp nutrition:/data/backups/. ./nutrition-backups
```

Before an update changes how the data is stored, the app also keeps a copy of it as
`/data/backups/before-upgrade-from-N-YYYY-MM-DD.db`. It is never cleaned up by itself. To go back, set the compose
file's `image:` to a version from before the update, such as `ghcr.io/nzatsepina/nutrition:2026.01.31`,
[restore](#restore-a-copy) that copy, and start with `up -d` in place of `start`.

The copies hold everyone's email addresses, body details and what each person ate, unencrypted.

## After the disk is lost

Put the copies you took off into a new volume, then [restore one](#restore-a-copy):

```sh
docker compose -f deploy/docker-compose.example.yml up --no-start
docker run --rm -v nutrition_nutrition-data:/data -v "$PWD/nutrition-backups:/from:ro" alpine sh -c '
  mkdir -p /data/backups && cp /from/*.db /data/backups/ && chown -R 65532:65532 /data'
```

## Restore a copy

The app's image has no shell, so a small `alpine` container does the work on the data volume. It runs as the app's
user, 65532, so the restored file belongs to the app.

1. Stop the app, and list the copies:
   ```sh
   docker compose -f deploy/docker-compose.example.yml stop
   docker run --rm --user 65532:65532 -v nutrition_nutrition-data:/data alpine ls /data/backups
   ```
2. Put one back, with its date in the first line (for a copy from before an update, its whole name in the `cp` line):
   ```sh
   docker run --rm --user 65532:65532 -v nutrition_nutrition-data:/data -e DAY=2026-01-31 alpine sh -c '
     cd /data &&
     cp "backups/nutrition-$DAY.db" restore.tmp &&
     old="before-restore-$(date +%s)" && mkdir "$old" &&
     for f in nutrition.db*; do [ ! -e "$f" ] || mv "$f" "$old/" || exit 1; done &&
     mv restore.tmp nutrition.db'
   ```
   The database and any `-journal`, `-wal` or `-shm` file beside it move together into `before-restore-…`. Leaving
   one of those next to the restored file can corrupt it.
3. Start the app, and reload any open screen:
   ```sh
   docker compose -f deploy/docker-compose.example.yml start
   ```

The app treats the days since the copy as passed: what their planned meals needed is taken out of the kitchen.
Delete the `before-restore-…` folder once you are content.
