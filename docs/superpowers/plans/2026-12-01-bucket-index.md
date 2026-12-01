# Bucket Index Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After a bucket is opened, list all of its objects once in the background so that moving between folders in that bucket is served from memory with no `aws` call, and show the bucket as an expandable tree of rows in the file list.

**Architecture:** The main process gets one new repository call, `listAll`. It runs `list-objects-v2` with no delimiter, capped at 100,000 objects, and is exposed over a new IPC channel `s3:list-all`. A pure renderer module turns the flat object list into a map from folder prefix to entries, shaped exactly like what `list` returns today. The zustand browser store keeps one index per bucket and connection. It builds the index in the background on bucket open, serves folders from it once it's ready, and rebuilds it on refresh. Refresh is already the hook every mutation uses.

**Tech Stack:** Electron, TypeScript, React, zustand, zod (IPC schemas), vitest, Playwright e2e with `tests/e2e/fake-aws.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-01-bucket-index-design.md`

## Global Constraints

- Cap: **100,000 objects** (`--max-items 100000`). If a `NextToken` is present, the listing was truncated: the status becomes `too-large` and the bucket stays on per-folder loading.
- Opening a bucket must never be slower than today. The current folder still comes from the existing `list` call until the index is ready.
- A failed index shows **no error banner**. Navigation stays per-folder, and Refresh retries.
- UI copy, exactly: `Indexing…` while loading. Tooltip `Large bucket: folders load one at a time` when the bucket is too large.
- Every `S3Repository` fake in the tests must gain `listAll` (`tests/transferService.test.ts`, `tests/registerIpc.test.ts`).
- Coverage thresholds of 80% (`npm run coverage`) must still pass. `src/renderer/lib/**` is in coverage. `src/renderer/state/**` is not, so it is covered by e2e.
- Precondition: the repo has no commits yet. Before Task 1, ask the user how they want history set up (for example, an initial commit of the existing project and then a feature branch). Each task's commit step assumes that is done.

## Review Focus

1. **Keys with empty path segments** (`a//b.txt`, a key starting with `/`). Expected: folders match S3 delimiter semantics (a folder named `""` with key `a//`), exactly as `list` would show them. Pinned in Task 2.
2. **Switching bucket or refreshing while an index is still loading.** Expected: the stale result is dropped and never replaces the entries of another bucket or a newer index. Pinned in Task 3 (generation guard plus e2e).
3. **The index finishing while the user has a selection or a per-folder request in flight.** Expected: the selection is pruned to the keys that still exist, and the in-flight per-folder response is ignored. Pinned in Task 3.
4. **Same bucket name under a different profile, region or endpoint.** Expected: the old index is not used. Pinned in Task 2 (`connectionKey`) and Task 3.
5. **A folder that exists only as a zero-byte marker (`empty/`).** Expected: it is listed as a folder in its parent, and opening it shows "This folder is empty." Pinned in Task 2.

---

### Task 1: `listAll` in the main process and over IPC

**Files:**
- Modify: `src/shared/types.ts`: add `BucketListing`
- Modify: `src/main/aws/s3Repository.ts`: add to the interface
- Modify: `src/main/aws/cliS3Repository.ts`: implement and export it in the returned object
- Modify: `src/shared/channels.ts`: `s3ListAll: 's3:list-all'`
- Modify: `src/shared/ipc.ts`: `listAllS3Schema`, add the API type under `s3`
- Modify: `src/main/ipc/register.ts`, `src/preload/index.ts`: wire the channel
- Modify: `tests/e2e/fake-aws.mjs`: flat listing when there is no `--delimiter`
- Test: `tests/cliS3Repository.test.ts`, `tests/registerIpc.test.ts`, plus `listAll: vi.fn()` in the fake in `tests/transferService.test.ts`

**Interfaces:**
- Produces:
  - `interface BucketListing { readonly objects: readonly Entry[]; readonly truncated: boolean }` (shared/types)
  - `S3Repository.listAll(connection: AwsConnection, bucket: string): Promise<BucketListing>`
  - `listAllS3Schema = z.object({ connection: connectionSchema, bucket: bucketSchema })`
  - Renderer API: `api().s3.listAll(request: z.input<typeof listAllS3Schema>): Promise<IpcResult<BucketListing>>`
  - `objects` are file entries built with `fileEntry(item, '')`, so `name === key`. Folder markers (keys ending in `/`) are included; Task 2 interprets them.

- [ ] **Step 1: Write the failing repository tests** in a new `describe('listAll', …)`:
  - `test('lists the whole bucket without a delimiter, capped at 100000 objects')`: with `fakeRunner({ Contents: [{ Key: 'a/b.txt', Size: 3, ETag: '"e"' }, { Key: 'a/', Size: 0 }] })`, expect `json` called with `['s3api', 'list-objects-v2', '--bucket', 'bkt', '--max-items', '100000']`, and `result` to equal `{ objects: [{ kind: 'file', name: 'a/b.txt', key: 'a/b.txt', size: 3, etag: 'e' }, { kind: 'file', name: 'a/', key: 'a/', size: 0 }], truncated: false }`.
  - `test('reports truncation when the CLI returns a NextToken')`: `{ Contents: [], NextToken: 't' }` gives `truncated: true`.
  - `test('returns an empty listing for an empty bucket')`: `{}` gives `{ objects: [], truncated: false }`.
  - `test('rejects an invalid bucket name')`: `listAll(conn, 'Bad_Bucket')` rejects with `kind: 'invalid-input'`. Copy the assertion style from the existing `list` validation tests.
- [ ] **Step 2: Write the failing IPC test** in `tests/registerIpc.test.ts`: `test('lists a whole bucket through the repository')`. Calling `IPC_CHANNELS.s3ListAll` with `{ connection: { profile: 'dev' }, bucket: 'bkt' }` returns `ok: true`, and `deps.repository.listAll` was called with `({ profile: 'dev' }, 'bkt')`. Add `listAll: vi.fn().mockResolvedValue({ objects: [], truncated: false })` to that file's fake repository.
- [ ] **Step 3: Run** `npx vitest run tests/cliS3Repository.test.ts tests/registerIpc.test.ts`. Expected: the new tests FAIL (`listAll is not a function` / unknown channel).
- [ ] **Step 4: Implement.** Add `const LIST_ALL_MAX_ITEMS = '100000'` next to `LIST_PAGE_SIZE`. `listAll` calls `assertBucket`, then `aws.json` with the arguments above, and maps `raw.Contents ?? []` through `fileEntry(item, '')`. Wire the channel the same way as `s3List`.
- [ ] **Step 5: Update `fake-aws.mjs`.** In the `list-objects-v2` branch, insert `else if (!args.includes('--delimiter'))` before the grouping branch. It writes `JSON.stringify({ Contents: matches })`. Keep the existing `--query` and `--max-items 1` branches first.
- [ ] **Step 6: Run** `npm test && npm run typecheck`. Expected: all PASS, no type errors.
- [ ] **Step 7: Commit:** `git commit -m "feat: list a whole bucket in one call (listAll, s3:list-all)"`

### Task 2: Pure bucket index builder

**Files:**
- Create: `src/renderer/lib/bucketIndex.ts`
- Test: `tests/bucketIndex.test.ts`

**Interfaces:**
- Consumes: `BucketListing.objects` (Task 1), `Entry`, `asFolderPrefix` from `src/shared/s3Paths.ts`, `Connection` type from `src/shared/ipc.ts`
- Produces:
  - `type BucketIndex = ReadonlyMap<string, readonly Entry[]>`. The key is a folder prefix (`''` = root, otherwise it ends in `/`).
  - `buildIndex(objects: readonly Entry[]): BucketIndex`
  - `entriesAt(index: BucketIndex, prefix: string): readonly Entry[]`. It normalizes with `asFolderPrefix` and returns `[]` for an unknown prefix.
  - `connectionKey(connection: Connection): string`. Equal for equal `profile`/`region`/`endpointUrl`; a missing field and `''` are treated the same.

The algorithm, because the tests alone do not fix it: walk each key from `parent = ''`. While there is a `/` after `parent.length`, its position `i` gives the folder `key.slice(0, i + 1)`. Add `{ kind: 'folder', name: folder.slice(parent.length, -1), key: folder }` to `parent`'s folders once (dedupe with a Set per parent), make sure the map has an entry for `folder`, and set `parent = folder`. When no slash remains: if `key.slice(parent.length)` is not empty, push the file entry with `name` set to that remainder. If it is empty (a folder marker), skip it. Each prefix's value is its folders (in first-seen order) followed by its files. The root `''` is always present.

- [ ] **Step 1: Write the failing tests:**
  - `test('builds the root and nested folders like a delimiter listing')`: objects `reports/2026/a.txt`, `reports/2026/sub/b.json`, `top.txt`. Then `entriesAt(index, '')` gives `[folder reports/ named 'reports', file top.txt]`. `entriesAt(index, 'reports/')` gives `[folder 'reports/2026/' named '2026']`. `entriesAt(index, 'reports/2026')` (no trailing slash) gives `[folder 'sub', file 'a.txt' with key 'reports/2026/a.txt']`.
  - `test('keeps file metadata and uses the name relative to the folder')`: size, modified, storageClass and etag are carried over unchanged, and `name` is the last segment.
  - `test('a folder marker creates the folder but is not listed as a file')`: objects `empty/` and `x/`, `x/y.txt`. Root gives the folders `empty` and `x` and no files. `entriesAt(index, 'empty/')` gives `[]`. `index.has('empty/')` is `true`.
  - `test('empty path segments follow S3 delimiter semantics')`: object `a//b.txt`. Then `entriesAt(index, 'a/')` gives `[{ kind: 'folder', name: '', key: 'a//' }]`, and `entriesAt(index, 'a//')` gives a file named `b.txt`.
  - `test('an unknown prefix has no entries')`: `entriesAt(buildIndex([]), 'nope/')` gives `[]`, and `entriesAt(buildIndex([]), '')` gives `[]`.
  - `test('connectionKey distinguishes profile, region and endpoint')`: `connectionKey({})` equals `connectionKey({ profile: '' })`, and `{ profile: 'a' }`, `{ profile: 'a', region: 'eu-central-1' }` and `{ endpointUrl: 'http://x' }` all give different keys.
- [ ] **Step 2: Run** `npx vitest run tests/bucketIndex.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `src/renderer/lib/bucketIndex.ts` following the algorithm above. `connectionKey` is `JSON.stringify([profile ?? '', region ?? '', endpointUrl ?? ''])`.
- [ ] **Step 4: Run** `npx vitest run tests/bucketIndex.test.ts`. Expected: PASS. Then `npm run coverage`. Expected: thresholds met.
- [ ] **Step 5: Commit:** `git commit -m "feat: build an in-memory folder index from a bucket listing"`

### Task 3: Use the index in the S3 pane (tree view added)

Tree view additions (decided with the user after the first version of this plan; see the spec's "Tree view" section):
- `src/renderer/lib/folderTree.ts`: `flattenTree(options): readonly TreeRow[]` (per-level sort, filter keeps the path to matches in expanded folders, `decorate` for aliases) and `withoutNestedItems(items)`. Tested in `tests/bucketIndex.test.ts`.
- `bucketIndex.ts`: `findEntry(index, key)` to resolve nested selected keys.
- Store: `expanded: ReadonlyMap<bucket, ReadonlySet<folderKey>>`, `toggleExpanded(folderKey)`.
- `FileTable.tsx`: optional `tree?: TreeConfig` prop renders indented rows, a ▸/▾ twisty button, and → / ← keys.
- `actions.ts`: download, delete (and duplicate via the context menu) resolve the selection through `selectedS3Items()`.
- E2E: expand/collapse by click and keyboard, filter keeps the path, no additional per-folder `--delimiter` calls. The fake CLI records listing calls in `<state>.listings`.

Index behaviour decided while building: the index is reused only when navigating inside the already-open bucket; opening a bucket from the bucket list always lists it afresh.


**Files:**
- Modify: `src/renderer/state/browser.ts`
- Modify: `src/renderer/components/S3Pane.tsx`: status label next to the Refresh button
- Modify: `src/renderer/styles.css`: muted style for `.index-status`
- Test: `tests/e2e/app.e2e.ts`

**Interfaces:**
- Consumes: `api().s3.listAll` (Task 1), `buildIndex`, `entriesAt`, `connectionKey` (Task 2), and `pruneSelection` from `src/renderer/lib/entries.ts`
- Produces (store):
  - `type IndexStatus = 'loading' | 'ready' | 'too-large' | 'failed'`
  - `interface S3IndexState { readonly bucket: string; readonly connection: string; readonly status: IndexStatus; readonly folders?: BucketIndex }`
  - `BrowserState.s3Index: S3IndexState | null`
  - DOM: the S3 `<section>` gets `data-index-status={status ?? 'none'}` for the current bucket (used by e2e)

Behaviour (from the spec, with the decisions pinned):
- **`startIndex(bucket)`** (internal): increments its own `indexGeneration` counter, sets `s3Index` to `{ bucket, connection: connectionKey(currentConnection()), status: 'loading' }`, and calls `listAll`. When it finishes, if the generation is unchanged, it stores `ready` + `buildIndex(objects)`, or `too-large` (no folders) if `truncated`, or `failed` on an error. On `ready`, if `s3.bucket === bucket` and the connection key still matches, it calls `guarded('s3')` (cancelling any in-flight per-folder response) and sets `entries = entriesAt(folders, s3.prefix)`, `nextToken: undefined`, `loading: false`, `error: null`, with the selection pruned by `pruneSelection`.
- **`openS3(bucket, prefix)`:** with a non-null bucket and a `ready` index for the same bucket and connection, it calls `guarded('s3')` and sets the entries synchronously (no `loading: true` in between, selection cleared as today). Otherwise it does what it does today, and also calls `startIndex(bucket)` unless `s3Index` already matches this bucket and connection with status `loading`, `too-large` or `failed`. `openS3(null, '')` leaves `s3Index` alone.
- **`refreshS3()`:** when `s3.bucket !== null`, it sets `s3Index = null` and increments `indexGeneration` (dropping any in-flight index) before calling `openS3`, which reloads the folder and re-indexes.

- [ ] **Step 1: Write the failing e2e test** after `'navigates into a bucket and folders'`: `test('serves folders from the bucket index without calling S3 again')`. Navigate to the `alpha-bucket` root through its breadcrumb. Wait for `section[aria-label="S3"][data-index-status="ready"]`. Record `before = (await readState()).log.filter((l) => l.includes('--delimiter')).length`. Double-click `reports`, wait for `2026`, double-click `2026`, wait for `a.txt`, and press the Up button. Then assert `reports`/`2026` rows are present and that the `--delimiter` count is still `before`. Also assert that the log contains exactly one `list-objects-v2 --bucket alpha-bucket --max-items 100000` entry since the bucket was opened.
- [ ] **Step 2: Run** `npm run test:e2e`. Expected: the new test FAILS (no `data-index-status`).
- [ ] **Step 3: Implement the store changes** in `browser.ts` as described above.
- [ ] **Step 4: Implement the UI.** In `S3Pane.tsx`, read `s3Index` from the store and compute `status` only when `s3Index?.bucket === s3.bucket`. Put `data-index-status` on the section. Before the Refresh button, show `<span className="index-status">Indexing…</span>` when the status is `loading`, or `<span className="index-status" title="Large bucket: folders load one at a time">⋯</span>` when it is `too-large`. Add `.index-status` to `styles.css` using the existing muted text color variable.
- [ ] **Step 5: Run** `npm run test:e2e`. Expected: every e2e test passes, including the existing duplicate, upload and editor tests. Those prove that a refresh after a change still shows the new objects.
- [ ] **Step 6: Run** `npm test && npm run typecheck && npm run coverage`. Expected: all PASS.
- [ ] **Step 7: Manual check.** Run `npm run dev` against a real bucket of about 10–50k objects. "Indexing…" appears and then disappears, after which folder clicks respond instantly. Switching profile and reopening a bucket with the same name re-indexes.
- [ ] **Step 8: Commit:** `git commit -m "feat: serve S3 folders from a background bucket index"`
