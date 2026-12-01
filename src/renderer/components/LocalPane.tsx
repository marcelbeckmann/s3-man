import { useCallback, useEffect, useState } from 'react'
import type { Entry } from '../../shared/types'
import { api, call } from '../api'
import { transferSelection } from '../actions'
import { localBreadcrumbs } from '../lib/entries'
import { useBrowser } from '../state/browser'
import { Breadcrumbs } from './Breadcrumbs'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { ErrorBanner } from './ErrorBanner'
import { FileTable } from './FileTable'

interface MenuState {
  readonly x: number
  readonly y: number
  readonly entry: Entry | null
}

export function LocalPane() {
  const local = useBrowser((state) => state.local)
  const { openLocal, refreshLocal, localUp, setSelection } = useBrowser.getState()
  const [roots, setRoots] = useState<readonly Entry[]>([])
  const [menu, setMenu] = useState<MenuState | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])

  useEffect(() => {
    call(api().local.roots()).then(setRoots, () => setRoots([]))
  }, [])

  const open = (entry: Entry): void => {
    if (entry.kind === 'folder') void openLocal(entry.key)
  }

  const menuItems = (entry: Entry | null): readonly MenuItem[] => {
    const refresh: MenuItem = { label: 'Refresh', onSelect: () => void refreshLocal() }
    if (!entry) return [refresh]
    const upload: MenuItem = { label: 'Upload to S3 folder', onSelect: () => void transferSelection('upload') }
    return entry.kind === 'folder' && local.selected.size === 1
      ? [{ label: 'Open', onSelect: () => open(entry) }, upload, refresh]
      : [upload, refresh]
  }

  const crumbs = localBreadcrumbs(local.path).map((crumb) => ({ label: crumb.label, onClick: () => void openLocal(crumb.path) }))

  return (
    <section className="pane" aria-label="Local files">
      <header className="pane-header">
        <h2>Local</h2>
        <select
          value=""
          onChange={(event) => {
            if (event.target.value) void openLocal(event.target.value)
          }}
          aria-label="Places"
        >
          <option value="">Places…</option>
          {roots.map((root) => (
            <option key={root.key} value={root.key}>
              {root.key}
            </option>
          ))}
        </select>
        <Breadcrumbs crumbs={crumbs} />
        <button onClick={() => void localUp()} disabled={local.path === ''} title="Up one level" aria-label="Up one level">
          ↑
        </button>
        <button onClick={() => void refreshLocal()} title="Refresh" aria-label="Refresh">
          ⟳
        </button>
      </header>
      {local.error && <ErrorBanner error={local.error} onRetry={() => void refreshLocal()} />}
      <FileTable
        side="local"
        entries={local.entries}
        selected={local.selected}
        anchor={local.anchor}
        loading={local.loading}
        showStorageClass={false}
        emptyMessage="This folder is empty."
        onSelect={(keys, anchor) => setSelection('local', keys, anchor)}
        onOpen={open}
        onUp={() => void localUp()}
        onContextMenu={(entry, x, y) => setMenu({ entry, x, y })}
        onDropFromOtherSide={() => void transferSelection('download')}
      />
      <footer className="pane-footer">
        <span>{local.selected.size > 0 ? `${local.selected.size} selected` : `${local.entries.length} items`}</span>
      </footer>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.entry)} onClose={closeMenu} />}
    </section>
  )
}
