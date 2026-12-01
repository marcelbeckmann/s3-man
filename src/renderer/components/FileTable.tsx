import { useEffect, useMemo, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react'
import type { Entry } from '../../shared/types'
import {
  displayName,
  filterEntries,
  formatBytes,
  formatDate,
  pruneSelection,
  selectRange,
  sortEntries,
  type SortDirection,
  type SortKey,
} from '../lib/entries'
import type { BucketIndex } from '../lib/bucketIndex'
import { flattenTree, type TreeRow } from '../lib/folderTree'
import type { Side } from '../state/browser'

export const DRAG_MIME = 'application/x-s3man-side'
const ICONS: Record<Entry['kind'], string> = { bucket: '🪣', folder: '📁', file: '📄' }

/** Turns the list into an expandable tree of the folder below `rootPrefix`. */
export interface TreeConfig {
  readonly index: BucketIndex
  readonly rootPrefix: string
  readonly expanded: ReadonlySet<string>
  readonly onToggle: (folderKey: string) => void
  readonly decorate: (entries: readonly Entry[]) => readonly Entry[]
}

interface FileTableProps {
  readonly side: Side
  readonly entries: readonly Entry[]
  readonly selected: ReadonlySet<string>
  readonly anchor: string | undefined
  readonly loading: boolean
  readonly showStorageClass: boolean
  readonly emptyMessage: string
  readonly onSelect: (keys: ReadonlySet<string>, anchor: string | undefined) => void
  readonly onOpen: (entry: Entry) => void
  readonly onUp: () => void
  readonly onContextMenu: (entry: Entry | null, x: number, y: number) => void
  readonly onDropFromOtherSide: () => void
  readonly tree?: TreeConfig
}

export function FileTable(props: FileTableProps) {
  const {
    side,
    entries,
    selected,
    anchor,
    loading,
    showStorageClass,
    emptyMessage,
    onSelect,
    onOpen,
    onUp,
    onContextMenu,
    onDropFromOtherSide,
    tree,
  } = props
  const [sortKey, setSortKey] = useState<SortKey>('name')
  const [direction, setDirection] = useState<SortDirection>('asc')
  const [filter, setFilter] = useState('')
  const [dropActive, setDropActive] = useState(false)

  const rows = useMemo<readonly TreeRow[]>(
    () =>
      tree
        ? flattenTree({ ...tree, sortKey, direction, filter })
        : sortEntries(filterEntries(entries, filter), sortKey, direction).map((entry) => ({ entry, depth: 0 })),
    [entries, tree, filter, sortKey, direction],
  )
  const visible = useMemo(() => rows.map((row) => row.entry), [rows])
  const order = useMemo(() => visible.map((entry) => entry.key), [visible])

  // A filter must never leave hidden rows selected: delete and transfer act on the selection.
  useEffect(() => {
    const next = pruneSelection(selected, order, anchor)
    if (next.keys !== selected) onSelect(next.keys, next.anchor)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order])

  const toggleSort = (key: SortKey): void => {
    if (key === sortKey) setDirection(direction === 'asc' ? 'desc' : 'asc')
    else {
      setSortKey(key)
      setDirection('asc')
    }
  }

  const handleClick = (entry: Entry, event: MouseEvent): void => {
    if (event.shiftKey) onSelect(new Set(selectRange(order, anchor, entry.key)), anchor ?? entry.key)
    else if (event.metaKey || event.ctrlKey) {
      const next = new Set(selected)
      if (next.has(entry.key)) next.delete(entry.key)
      else next.add(entry.key)
      onSelect(next, entry.key)
    } else onSelect(new Set([entry.key]), entry.key)
  }

  const moveSelection = (offset: number, extend: boolean): void => {
    if (order.length === 0) return
    const current = anchor !== undefined ? order.indexOf(anchor) : -1
    const next = order[Math.min(order.length - 1, Math.max(0, current + offset))]
    if (next === undefined) return
    onSelect(extend ? new Set(selectRange(order, anchor, next)) : new Set([next]), extend ? anchor : next)
  }

  const handleKey = (event: KeyboardEvent): void => {
    if (event.target instanceof HTMLInputElement) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveSelection(1, event.shiftKey)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveSelection(-1, event.shiftKey)
    } else if (tree && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      const entry = selected.size === 1 ? visible.find((candidate) => selected.has(candidate.key)) : undefined
      if (entry?.kind !== 'folder' || !hasChildren(entry)) return
      event.preventDefault()
      if (tree.expanded.has(entry.key) === (event.key === 'ArrowLeft')) tree.onToggle(entry.key)
    } else if (event.key === 'Backspace') {
      event.preventDefault()
      onUp()
    } else if (event.key === 'Enter' && selected.size === 1) {
      const entry = visible.find((candidate) => selected.has(candidate.key))
      if (entry) onOpen(entry)
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      onSelect(new Set(order), order[0])
    }
  }

  const hasChildren = (entry: Entry): boolean => (tree?.index.get(entry.key)?.length ?? 0) > 0

  const handleDragStart = (entry: Entry, event: DragEvent): void => {
    if (!selected.has(entry.key)) onSelect(new Set([entry.key]), entry.key)
    event.dataTransfer.setData(DRAG_MIME, side)
    event.dataTransfer.effectAllowed = 'copy'
  }

  const acceptsDrop = (event: DragEvent): boolean => event.dataTransfer.types.includes(DRAG_MIME)

  const handleDrop = (event: DragEvent): void => {
    setDropActive(false)
    if (!acceptsDrop(event)) return
    event.preventDefault()
    if (event.dataTransfer.getData(DRAG_MIME) !== side) onDropFromOtherSide()
  }

  const sortMark = (key: SortKey): string => (key === sortKey ? (direction === 'asc' ? ' ▲' : ' ▼') : '')

  return (
    <div
      className={`file-table${dropActive ? ' drop-active' : ''}`}
      tabIndex={0}
      onKeyDown={handleKey}
      onDragOver={(event) => {
        if (acceptsDrop(event)) {
          event.preventDefault()
          setDropActive(true)
        }
      }}
      onDragLeave={() => setDropActive(false)}
      onDrop={handleDrop}
      onContextMenu={(event) => {
        event.preventDefault()
        onContextMenu(null, event.clientX, event.clientY)
      }}
    >
      <input
        className="filter"
        type="search"
        placeholder="Filter…"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        aria-label="Filter entries"
      />
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th className="col-name">
                <button onClick={() => toggleSort('name')}>Name{sortMark('name')}</button>
              </th>
              <th className="col-size">
                <button onClick={() => toggleSort('size')}>Size{sortMark('size')}</button>
              </th>
              <th className="col-date">
                <button onClick={() => toggleSort('modified')}>Modified{sortMark('modified')}</button>
              </th>
              {showStorageClass && <th className="col-class">Class</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ entry, depth }) => (
              <tr
                key={entry.key}
                className={selected.has(entry.key) ? 'selected' : undefined}
                draggable={entry.kind !== 'bucket'}
                onClick={(event) => handleClick(entry, event)}
                onDoubleClick={() => onOpen(entry)}
                onDragStart={(event) => handleDragStart(entry, event)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  if (!selected.has(entry.key)) onSelect(new Set([entry.key]), entry.key)
                  onContextMenu(entry, event.clientX, event.clientY)
                }}
              >
                <td className="col-name" title={entry.alias ? `${entry.alias} → ${entry.name}` : entry.name}>
                  {tree && (
                    <span className="tree-indent" style={{ paddingLeft: depth * 16 }}>
                      {entry.kind === 'folder' && hasChildren(entry) ? (
                        <button
                          className="twisty"
                          aria-label={tree.expanded.has(entry.key) ? 'Collapse folder' : 'Expand folder'}
                          aria-expanded={tree.expanded.has(entry.key)}
                          onClick={(event) => {
                            event.stopPropagation()
                            tree.onToggle(entry.key)
                          }}
                          onDoubleClick={(event) => event.stopPropagation()}
                        >
                          {tree.expanded.has(entry.key) ? '▾' : '▸'}
                        </button>
                      ) : (
                        <span className="twisty-spacer" />
                      )}
                    </span>
                  )}
                  <span aria-hidden="true">{ICONS[entry.kind]}</span> <span className="entry-name">{displayName(entry)}</span>
                  {entry.alias && <span className="entry-real">{entry.name}</span>}
                </td>
                <td className="col-size">{entry.kind === 'file' ? formatBytes(entry.size) : ''}</td>
                <td className="col-date">{formatDate(entry.modified)}</td>
                {showStorageClass && <td className="col-class">{entry.storageClass ?? ''}</td>}
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && visible.length === 0 && <p className="empty">{filter ? 'No entries match the filter.' : emptyMessage}</p>}
        {loading && <p className="empty">Loading…</p>}
      </div>
    </div>
  )
}
