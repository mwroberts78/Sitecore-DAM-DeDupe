# Sitecore DAM duplicate image finder

Lists every M.Asset in the DAM, hashes the image thumbnails, groups visually
similar images, and builds a review page. Written in TypeScript; Node 24+
runs the `.ts` files directly, with no build step.

## Setup

1. `pnpm install`
2. Copy `.env.example` to `.env` and fill in the credentials.

## Run

| Command                             | What it does                                                            |
| ----------------------------------- | ----------------------------------------------------------------------- |
| `pnpm scan`                         | Scan (or resume) and build the report                                   |
| `pnpm report`                       | Rebuild the report from saved data, no DAM calls                        |
| `pnpm refresh-metadata`             | Update names, sizes and dimensions on scanned assets, no downloads      |
| `pnpm inspect-links <assetId> ...`  | Read-only: print an asset's file properties, relations and public links |
| `pnpm sample-links [count]`         | Read-only: list a sample of public links and whether their asset is in  |
|                                     | a duplicate group                                                       |
| `node find-dupes.ts --threshold 6`  | Stricter matching (fewer, closer matches)                               |
| `node find-dupes.ts --retry-failed` | Retry every failed download, ignoring the 3-attempt limit               |
| `node find-dupes.ts --fresh`        | Move `data/` to a backup folder and rescan everything                   |
| `pnpm typecheck`                    | Type-check the project (`tsc`)                                          |
| `pnpm lint`                         | Lint and format check (Biome)                                           |

Open `report/index.html` in a browser to review. Your Duplicate / Not a dupe
choices are saved in that browser; use **Export decisions** to get a CSV.

## Crashes and interruptions

Progress is saved after every image. Ctrl+C, a crash, or a network outage
loses nothing: run the same command again to continue.
