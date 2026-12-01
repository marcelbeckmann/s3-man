# CLAUDE.md — S3 Man

Dual-pane file manager for Amazon S3 and the local disk (macOS and Windows). Built with Electron 45, React 19, TypeScript 7 (strict), electron-vite 6 / Vite 8, zustand, zod 4 and Monaco. All S3 access goes through the **AWS CLI v2** run as a child process. There is no AWS SDK. `README.md` lists the features, where data is stored, and how to package the app.

The global ECC rules (`~/.claude/rules/ecc/{common,typescript,react,web}`) always apply. This file does not repeat them. It covers what is specific to this repo and how those rules apply here.

## Commands

```bash
npm run dev            # app with hot reload
npm test               # unit + integration (vitest)
npm run coverage       # same, enforces 80% lines/functions/branches
npm run typecheck      # tsc --noEmit
npm run format         # prettier --write src tests   (format:check in CI style)
npm run test:e2e       # builds, then drives the real app with Playwright; opens windows
npm run package:mac    # dmg arm64 + x64      (package:win → NSIS x64, untested)
```

E2E tests point the app at `tests/e2e/fake-aws.mjs` (a JSON-backed fake CLI) through `S3MAN_AWS_BIN`. Packaged builds ignore that variable.

## Architecture

```
src/main/        Node/Electron main process — all privileged work
  aws/           awsRunner.ts (execFile wrapper, AwsError, input patterns), s3Repository.ts (interface),
                 cliS3Repository.ts (CLI implementation), profiles.ts, locate.ts
  ipc/           handler.ts (createHandler: validate → run → IpcResult), register.ts (all channels)
  transfers/     queue.ts, transferService.ts
  local/         fs.ts (LocalFsError), names.ts
  aliases/       aliasStore.ts (aliases.json, atomic writes)
  editor/        editorSessions.ts (temp files, size/encoding limits)
  trust.ts       isTrustedRendererUrl;  windows.ts / index.ts are thin Electron entry points
src/preload/     index.ts — the only bridge; exposes S3ManApi as window.s3man
src/shared/      channels.ts (dependency-free), ipc.ts (zod schemas, S3ManApi, IpcResult), types.ts,
                 s3Paths.ts, aliases.ts, language.ts   — imported as @shared or relative
src/renderer/    api.ts (call / ApiError / describeError), state/ (zustand stores), components/,
                 lib/ (pure logic: entries, folderTree, bucketIndex), editor/ (Monaco window)
tests/           <module>.test.ts (flat), e2e/*.e2e.ts + fake-aws.mjs
docs/superpowers/specs|plans/   design docs and implementation plans (YYYY-MM-DD-<topic>.md)
```

### Adding an IPC call

1. Add the channel name to `src/shared/channels.ts`.
2. Add the zod request schema and the method signature on `S3ManApi` in `src/shared/ipc.ts`.
3. Register it in `src/main/ipc/register.ts` with `createHandler(schema, handler, logger)`. Pass dependencies in through `IpcDeps`. Do not import singletons.
4. Add the method to `src/preload/index.ts` using `invoke(IPC_CHANNELS.x, request)`.
5. Call it from the renderer with `call(api().group.method(request))`. Show failures with `describeError`.
6. Add tests in `tests/registerIpc.test.ts`. If the call has logic of its own, also test its module.

## Invariants (do not break)

- **Sandboxed preload.** `src/preload/index.ts` may import at runtime only from `electron` and `../shared/channels`. `channels.ts` imports nothing. Use `import type` for everything else. `tests/preloadImports.test.ts` enforces this. If the rule is broken, the whole bridge stops working without any error.
- **IPC boundary.** Every handler validates its input with zod. It checks the sender frame URL (`isTrustedUrl` → `isTrustedRendererUrl`) and answers with `{ ok: true, data } | { ok: false, error: { kind, message } }`. Never send stderr, stack traces or paths to the renderer. Log them in the main process (electron-log) instead.
- **AWS CLI.** Run it only through `AwsRunner` (`execFile`, never a shell). Pass user-controlled values as `--flag=value`. Local paths must be absolute. Profile, region and endpoint are validated (`PROFILE_PATTERN`, region pattern). Map failures to an `AwsErrorKind` that carries a friendly message.
- **Repository pattern.** Main-process logic depends on the `S3Repository` interface, never on `cliS3Repository` directly. Tests inject fakes.
- **CSP.** Packaged builds inject a strict CSP (`electron.vite.config.ts`). Nothing loads from a CDN. Monaco and its workers are bundled.
- **Editor.** Remote files are edited in a private temp directory that is deleted when the window closes and cleared at start-up. Files over 5 MB (`DEFAULT_MAX_EDIT_BYTES`) and binary or non-UTF-8 files are refused.
- **aliases.json.** Writes are atomic (temp file + rename). A file that cannot be read is renamed to `.corrupt-<timestamp>` and never overwritten. The app never changes S3 because of aliases.
- **Freshness.** Every mutation (upload, delete, duplicate, editor save) must call `refreshS3()` / `refreshLocal()`, which also rebuilds the bucket index. Showing stale listings is a bug.

## ECC standards as applied here

- **Immutability:** use `readonly` on interface fields, `readonly T[]` and `Readonly<Record<…>>`. zustand updates return new objects. Use spread, `map` and `filter` instead of `push`/`splice` on state.
- **Size:** most files are under 300 lines. Keep new ones under about 400 and split well before 800. Keep functions under 50 lines, return early, and give limits a named constant (`MAX_KEY_LENGTH`, `MAX_BUFFER_BYTES`, …).
- **Validation:** use zod at every boundary (IPC payloads, `aliases.json`). Treat AWS CLI JSON output as untrusted and narrow it before use.
- **Errors:** use typed errors (`AwsError`, `LocalFsError`, `ApiError`) that carry a `kind`. Users see the friendly message, logs get the details. Never swallow an error silently. A deliberate `() => undefined` needs a reason the reader can see.
- **TypeScript:** `strict` with `noUncheckedIndexedAccess`. No `any`, use `unknown` and narrow it. Use `import type` for type-only imports. Use explicit return types on exported functions.
- **React:** function components and hooks only. Shared state goes in `src/renderer/state/*` stores. Non-trivial logic goes in `src/renderer/lib/` as pure functions so unit tests can cover it.
- **Style (Prettier):** no semicolons, single quotes, `printWidth` 140, trailing commas. Run `npm run format` before finishing.

## Testing

- TDD: write a failing test, make it pass, then refactor. Tests follow AAA and have descriptive names, for example `test('rejects invalid input without calling the handler')`.
- Vitest runs in the `node` environment. Unit and integration tests live flat in `tests/`, named after the module under test.
- Coverage of at least 80% (lines, functions, branches) is enforced over `src/main/**`, `src/shared/**` and `src/renderer/lib/**`. `src/main/index.ts` and `windows.ts` are excluded. Components and stores are not in that scope, so put their logic in `lib/` or cover the flow end to end.
- E2E (`tests/e2e/app.e2e.ts`, Playwright `_electron`, serial, 60 s timeouts): add or extend a scenario for every new user flow. If the fake CLI must support a new `aws` subcommand, extend `fake-aws.mjs`.

## Workflow

1. For non-trivial features, write a spec and a plan under `docs/superpowers/` first (see `2026-12-01-bucket-index-*.md`).
2. Implement test-first.
3. Review: `ecc:typescript-reviewer` for `.ts`, `ecc:react-reviewer` for `.tsx`, and `ecc:security-reviewer` for any change to IPC, preload, `awsRunner`, local fs, the editor temp files or the CSP.
4. **Done means** `npm run typecheck && npm run coverage && npm run format:check` passes, plus `npm run test:e2e` when UI flows changed.
5. Git: Conventional Commits (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`). Branch off `main`. Commit or push only when asked.

## Known limitations

Transfer progress is per job, not per byte. Conflicts offer only overwrite or skip. Windows packaging is untested. Code signing and notarization are not configured yet. See `README.md`.
