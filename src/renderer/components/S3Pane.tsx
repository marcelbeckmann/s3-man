import { useCallback, useMemo, useState } from 'react'
import { parentPrefix } from '../../shared/s3Paths'
import type { Entry } from '../../shared/types'
import { deleteSelectedS3, editSelectedFile, startAlias, startDuplicate, transferSelection } from '../actions'
import { s3Breadcrumbs, withAliases } from '../lib/entries'
import { aliasKey } from '../../shared/aliases'
import { useAliases } from '../state/aliases'
import { connectionKey } from '../lib/bucketIndex'
import { useBrowser } from '../state/browser'
import { useConnection } from '../state/connection'
import { Breadcrumbs } from './Breadcrumbs'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { ErrorBanner } from './ErrorBanner'
import { FileTable, type TreeConfig } from './FileTable'

interface MenuState {
  readonly x: number
  readonly y: number
  readonly entry: Entry | null
}

function copyText(text: string): void {
  navigator.clipboard.writeText(text).catch(() => undefined)
}

export function S3Pane() {
  const s3 = useBrowser((state) => state.s3)
  const { openS3, refreshS3, loadMoreS3, setSelection } = useBrowser.getState()
  const aliasByKey = useAliases((state) => state.byKey)
  const entries = useMemo(() => withAliases(s3.entries, s3.bucket, aliasByKey), [s3.entries, s3.bucket, aliasByKey])
  const index = useBrowser((state) => state.s3Index)
  const expanded = useBrowser((state) => (s3.bucket === null ? undefined : state.expanded.get(s3.bucket)))
  const { profile, region, endpointUrl } = useConnection()
  const indexStatus = index && index.bucket === s3.bucket && index.connection === connectionKey({ profile, region, endpointUrl }) ? index : null
  const folders = indexStatus?.status === 'ready' ? indexStatus.folders : undefined
  const tree = useMemo<TreeConfig | undefined>(
    () =>
      folders && s3.bucket !== null
        ? {
            index: folders,
            rootPrefix: s3.prefix,
            expanded: expanded ?? new Set<string>(),
            onToggle: (folderKey) => useBrowser.getState().toggleExpanded(folderKey),
            decorate: (list) => withAliases(list, s3.bucket, aliasByKey),
          }
        : undefined,
    [folders, s3.bucket, s3.prefix, expanded, aliasByKey],
  )
  const [menu, setMenu] = useState<MenuState | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])

  const goUp = (): void => {
    if (s3.bucket === null) return
    if (s3.prefix === '') void openS3(null, '')
    else void openS3(s3.bucket, parentPrefix(s3.prefix))
  }

  const open = (entry: Entry): void => {
    if (entry.kind === 'bucket') void openS3(entry.key, '')
    else if (entry.kind === 'folder') void openS3(s3.bucket, entry.key)
    else void editSelectedFile(entry)
  }

  const menuItems = (entry: Entry | null): readonly MenuItem[] => {
    const refresh: MenuItem = { label: 'Refresh', onSelect: () => void refreshS3() }
    if (!entry) return [refresh]
    if (entry.kind === 'bucket') return [{ label: 'Open', onSelect: () => open(entry) }, refresh]
    const many = s3.selected.size > 1
    const download: MenuItem = { label: 'Download to local folder', onSelect: () => void transferSelection('download') }
    const remove: MenuItem = { label: 'Delete…', danger: true, onSelect: () => void deleteSelectedS3() }
    if (many) return [download, remove]
    if (entry.kind === 'folder') {
      return [
        { label: 'Open', onSelect: () => open(entry) },
        { label: 'Duplicate folder…', onSelect: () => startDuplicate(entry) },
        { label: entry.alias ? 'Edit alias…' : 'Set alias…', onSelect: () => startAlias(entry) },
        ...(entry.alias && s3.bucket !== null
          ? [{ label: 'Remove alias', onSelect: () => void useAliases.getState().remove(s3.bucket!, entry.key) }]
          : []),
        download,
        { label: 'Copy S3 URI', onSelect: () => copyText(`s3://${s3.bucket}/${entry.key}`) },
        remove,
      ]
    }
    return [
      { label: 'Edit in new window', onSelect: () => void editSelectedFile(entry) },
      download,
      { label: 'Copy S3 URI', onSelect: () => copyText(`s3://${s3.bucket}/${entry.key}`) },
      remove,
    ]
  }

  const aliasOfPrefix = (prefix: string): string | undefined =>
    s3.bucket === null ? undefined : aliasByKey.get(aliasKey(s3.bucket, prefix))
  const crumbs = s3Breadcrumbs(s3.bucket, s3.prefix, aliasOfPrefix).map((crumb) => ({
    label: crumb.label,
    onClick: () => void openS3(crumb.bucket, crumb.prefix),
  }))

  return (
    <section className="pane" aria-label="S3" data-index-status={indexStatus?.status ?? 'none'}>
      <header className="pane-header">
        <h2>S3</h2>
        <Breadcrumbs crumbs={crumbs} />
        <button onClick={goUp} disabled={s3.bucket === null} title="Up one level" aria-label="Up one level">
          ↑
        </button>
        {indexStatus?.status === 'loading' && <span className="index-status">Indexing…</span>}
        {indexStatus?.status === 'too-large' && (
          <span className="index-status" title="Large bucket: folders load one at a time">
            ⋯
          </span>
        )}
        <button onClick={() => void refreshS3()} title="Refresh" aria-label="Refresh">
          ⟳
        </button>
      </header>
      {s3.error && <ErrorBanner error={s3.error} onRetry={() => void refreshS3()} />}
      <FileTable
        side="s3"
        entries={entries}
        {...(tree ? { tree } : {})}
        selected={s3.selected}
        anchor={s3.anchor}
        loading={s3.loading}
        showStorageClass={s3.bucket !== null}
        emptyMessage={s3.bucket === null ? 'No buckets found for this profile.' : 'This folder is empty.'}
        onSelect={(keys, anchor) => setSelection('s3', keys, anchor)}
        onOpen={open}
        onUp={goUp}
        onContextMenu={(entry, x, y) => setMenu({ entry, x, y })}
        onDropFromOtherSide={() => void transferSelection('upload')}
      />
      <footer className="pane-footer">
        <span>{s3.selected.size > 0 ? `${s3.selected.size} selected` : `${s3.entries.length} items`}</span>
        {s3.nextToken && (
          <button onClick={() => void loadMoreS3()} disabled={s3.loading}>
            Load more
          </button>
        )}
      </footer>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.entry)} onClose={closeMenu} />}
    </section>
  )
}
