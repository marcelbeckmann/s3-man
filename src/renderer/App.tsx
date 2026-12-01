import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { AliasDialog } from './components/AliasDialog'
import { AliasManager } from './components/AliasManager'
import { ConflictDialog } from './components/ConflictDialog'
import { DuplicateFolderDialog } from './components/DuplicateFolderDialog'
import { LocalPane } from './components/LocalPane'
import { Notifications } from './components/Notifications'
import { S3Pane } from './components/S3Pane'
import { TopBar } from './components/TopBar'
import { TransferButtons } from './components/TransferButtons'
import { TransferPanel } from './components/TransferPanel'
import { useAliases } from './state/aliases'
import { useBrowser } from './state/browser'
import { useTransfers } from './state/transfers'

const MIN_SPLIT_PERCENT = 20
const MAX_SPLIT_PERCENT = 80
const clamp = (value: number): number => Math.min(MAX_SPLIT_PERCENT, Math.max(MIN_SPLIT_PERCENT, value))

export function App() {
  const s3OnLeft = useBrowser((state) => state.s3OnLeft)
  const [leftPercent, setLeftPercent] = useState(50)
  const container = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const browser = useBrowser.getState()
    void browser.openS3(null, '')
    void browser.initLocal()
    void useAliases.getState().load()
    return useTransfers.getState().start()
  }, [])

  const startResize = (event: ReactMouseEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return
    event.preventDefault()
    const move = (moveEvent: MouseEvent): void => {
      const bounds = container.current?.getBoundingClientRect()
      if (bounds) setLeftPercent(clamp(((moveEvent.clientX - bounds.left) / bounds.width) * 100))
    }
    const stop = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', stop)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', stop)
  }

  const first = s3OnLeft ? <S3Pane /> : <LocalPane />
  const second = s3OnLeft ? <LocalPane /> : <S3Pane />

  return (
    <div className="app">
      <TopBar />
      <div className="split" ref={container} style={{ gridTemplateColumns: `${leftPercent}fr 112px ${100 - leftPercent}fr` }}>
        {first}
        <div className="split-center" onMouseDown={startResize} role="separator" aria-orientation="vertical" title="Drag to resize">
          <TransferButtons />
        </div>
        {second}
      </div>
      <TransferPanel />
      <Notifications />
      <ConflictDialog />
      <DuplicateFolderDialog />
      <AliasDialog />
      <AliasManager />
    </div>
  )
}
