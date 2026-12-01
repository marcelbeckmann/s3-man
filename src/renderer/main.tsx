import { StrictMode, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

const EditorWindow = lazy(() => import('./editor/EditorWindow').then((module) => ({ default: module.EditorWindow })))
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const params = new URLSearchParams(window.location.search)
const sessionId = params.get('session')
const container = document.getElementById('root')
if (!container) throw new Error('Missing #root element')

const view =
  params.get('view') === 'editor' && sessionId !== null && UUID.test(sessionId) ? (
    <Suspense fallback={<div className="editor-loading">Loading editor…</div>}>
      <EditorWindow sessionId={sessionId} />
    </Suspense>
  ) : (
    <App />
  )

createRoot(container).render(<StrictMode>{view}</StrictMode>)
