# Instant folder switching: background bucket index

## Context
Switching folders in the S3 pane is slow. Every folder change runs `openS3` (`src/renderer/state/browser.ts`) → `cliS3Repository.list` (`src/main/aws/cliS3Repository.ts:118`), which starts a new `aws s3api list-objects-v2 --delimiter /` process. Process startup plus the round trip to S3 takes roughly 0.5–1.5 s per click. The user wants navigation within a bucket to feel instant. Their largest buckets hold under 50k objects.

## Approaches
- **A. Full listing before showing anything.** Simple, but every bucket open waits on the full listing.
- **B. Show the folder right away and build the full index in the background (chosen).** The first folder appears as fast as it does today. Once the index is ready, every folder is served from memory with no CLI calls.
- **C. Per-folder cache plus subfolder prefetch.** Works with any bucket size, but new branches still start `aws` processes and lag. It doesn't solve the problem.

The user picked B.

## Goals / non-goals
- Goal: after a bucket is indexed, moving between folders, the breadcrumbs, "Up", and aliases inside that bucket cause no CLI call and show no loading state.
- Goal: opening a bucket is never slower than today.
- Goal (added later): once the index is ready, folders can be expanded in place in the file list (tree view), see "Tree view" below.
- Non-goal: search across the whole bucket or totals. The index makes these possible later but they are not part of this change.
- Anti-goal: showing stale contents after the app itself changes the bucket (upload, delete, duplicate, editor save).

## Design
1. **Main process: `listAll`.** Add `listAll(connection, bucket, maxItems)` to `S3Repository` and `cliS3Repository`. It runs `list-objects-v2 --bucket B --max-items <cap>` with no delimiter and no prefix. The CLI fetches every page inside that one process. It returns `{ objects: Entry[] (files, using fileEntry with parent ''), truncated: boolean }`, where `truncated` means `NextToken` was present. Wire it to a new IPC channel `s3:list-all` (`src/shared/channels.ts`, `src/shared/ipc.ts`, `src/main/ipc/register.ts`, preload, `src/renderer/api.ts`), following the pattern of `s3:list`.
2. **Cap: 100,000 objects** (my call: about twice the user's largest bucket, and about 20 MB of JSON, well inside the 64 MB `MAX_BUFFER_BYTES` in `awsRunner.ts`). Above the cap the bucket is marked `too-large` and stays on today's per-folder loading.
3. **Pure index builder:** `src/renderer/lib/bucketIndex.ts`, with `buildIndex(objects) → Map<prefix, Entry[]>`. It must produce exactly what `list` returns for each prefix:
   - folders first, then files
   - folder entries derived from deeper keys
   - zero-byte folder markers (`a/b/`) create the folder `b` but are not listed as a file in their own folder (matching `item.Key !== parent`)
   - every ancestor prefix exists, even if it has no direct objects

   Reuse `asFolderPrefix` from `src/shared/s3Paths.ts`.
4. **Browser state** (`src/renderer/state/browser.ts`). Add `index: { bucket, connectionKey, status: 'loading' | 'ready' | 'too-large' | 'failed', folders?: Map }` and a generation counter alongside the existing `guarded()`.
   - `openS3(bucket, prefix)`: if the index is `ready` for this bucket and connection, set `entries` from the map synchronously (`loading: false`, `nextToken: undefined`). A prefix missing from the map gives an empty list. Otherwise, run today's path. If there is no index (or one in another state) for this bucket, start `listAll` in the background.
   - When the index finishes: if the user is still in that bucket, replace `entries` for the current prefix from the index, clear `nextToken`, and keep only the selected keys that still exist.
   - `refreshS3()` and every mutation that already calls it (`actions.ts`, `transfers.ts`, `DuplicateFolderDialog.tsx`): drop the index for the current bucket, reload the current folder the way it works today, and rebuild the index in the background. (My call: rebuilding is simpler and safer than patching the tree, and costs a few seconds below 50k objects.)
   - Change of connection (profile, region or endpoint) or going back to the bucket list: an index whose `connectionKey` differs is discarded.
   - If `listAll` fails, the index is set to `failed` with no error banner, and navigation stays per-folder. Clicking Refresh tries again.
5. **UI** (`src/renderer/components/S3Pane.tsx`): show a small muted "Indexing…" label next to the refresh button while the status is `loading`. When the status is `too-large`, a tooltip on that spot reads "Large bucket: folders load one at a time". "Load more" disappears on its own once entries come from the index.
6. **Fake CLI** (`tests/e2e/fake-aws.mjs`): only group into `CommonPrefixes` when `--delimiter` is passed. Without it, return a flat `Contents`. This is needed for e2e and is also more accurate.

## Tree view (added after approval of the first design)
Chosen by the user: expandable rows inside the file list (not a sidebar). Available only while the index status is `ready`; otherwise the list behaves as before. The local pane is unchanged.
- ▸/▾ twisty on folders that have children; click, or → / ← with a single folder selected, expands and collapses in place. Double-click and Enter still open the folder as the current folder (breadcrumbs follow). Expanded folders are remembered per bucket while the app runs.
- Sorting applies per level; children stay under their parent. A filter keeps matching rows and the expanded folders leading to them.
- Selection spans all visible rows. Download, delete and duplicate resolve selected keys through the index; an item inside another selected folder is dropped.
- Upload and drag-and-drop still target the current folder (breadcrumbs), not an expanded folder.

## Left to the builder
- How to compute `connectionKey`: a stable string from the `AwsConnection` fields.
- The exact markup and style of the indicator, following the existing styles in `styles.css`.

## Steps
1. Commit this design as `docs/superpowers/specs/2026-12-01-bucket-index-design.md`.
2. Invoke `superpowers:writing-plans` to produce the step-by-step TDD plan from it.

## Verification
- Unit tests:
  - `tests/cliS3Repository.test.ts`: `listAll` arguments (no `--delimiter`, `--max-items 100000`), parsing, `truncated`.
  - New `bucketIndex` tests in `tests/rendererLib.test.ts`: nested folders, folder markers, the root, empty prefixes, and output that matches `list` for the same data.
- `npm test`, `npm run typecheck`, `npm run coverage` (80% thresholds).
- `npm run test:e2e`: open a bucket, wait for indexing to finish, then go into a folder and back up. The entries must be correct. After an upload, the new file appears, which proves the index was rebuilt.
- Manual check with `npm run dev` against a real bucket of about 10–50k objects: after "Indexing…" goes away, folder clicks respond instantly.
