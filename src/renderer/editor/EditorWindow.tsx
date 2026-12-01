import Editor, { type OnMount } from '@monaco-editor/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { EditorDocument } from '../../shared/ipc'
import { detectLanguage, type LanguageInfo } from '../../shared/language'
import { api, call, describeError } from '../api'
import { monaco } from './monacoSetup'

type Status =
  | { readonly kind: 'idle' }
  | { readonly kind: 'saving' }
  | { readonly kind: 'saved' }
  | { readonly kind: 'error'; readonly message: string }

function monacoLanguages(): readonly LanguageInfo[] {
  return monaco.languages.getLanguages().map((language) => ({
    id: language.id,
    ...(language.extensions ? { extensions: language.extensions } : {}),
    ...(language.filenames ? { filenames: language.filenames } : {}),
    ...(language.firstLine ? { firstLine: language.firstLine } : {}),
  }))
}

const prefersDark = (): boolean => window.matchMedia('(prefers-color-scheme: dark)').matches

export function EditorWindow({ sessionId }: { readonly sessionId: string }) {
  const [document, setDocument] = useState<EditorDocument | null>(null)
  const [baseline, setBaseline] = useState('')
  const [text, setText] = useState('')
  const [language, setLanguage] = useState('plaintext')
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [conflict, setConflict] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const languages = useMemo(monacoLanguages, [])
  const dirty = document !== null && text !== baseline

  useEffect(() => {
    call(api().editor.load({ sessionId })).then(
      (loaded) => {
        setDocument(loaded)
        setBaseline(loaded.content)
        setText(loaded.content)
        setLanguage(detectLanguage(loaded.key, loaded.content.split('\n', 1)[0] ?? '', languages))
      },
      (error: unknown) => setLoadError(describeError(error).message),
    )
  }, [sessionId, languages])

  useEffect(() => {
    api().editor.setDirty({ sessionId, dirty })
    if (document) window.document.title = `${dirty ? '● ' : ''}${document.key} — ${document.bucket}`
  }, [dirty, document, sessionId])

  const save = useCallback(
    async (force: boolean): Promise<void> => {
      if (!document) return
      const content = editorRef.current?.getValue() ?? text
      setStatus({ kind: 'saving' })
      try {
        const result = await call(api().editor.save({ sessionId, content, force }))
        if (result.status === 'conflict') {
          setConflict(true)
          setStatus({ kind: 'idle' })
          return
        }
        setConflict(false)
        setBaseline(content)
        setDocument({ ...document, etag: result.etag })
        setStatus({ kind: 'saved' })
      } catch (error) {
        setStatus({ kind: 'error', message: describeError(error).message })
      }
    },
    [document, sessionId, text],
  )

  const reloadRemote = async (): Promise<void> => {
    try {
      const fresh = await call(api().editor.reload({ sessionId }))
      editorRef.current?.setValue(fresh.content)
      setDocument(fresh)
      setBaseline(fresh.content)
      setText(fresh.content)
      setConflict(false)
      setStatus({ kind: 'idle' })
    } catch (error) {
      setStatus({ kind: 'error', message: describeError(error).message })
    }
  }

  const saveRef = useRef(save)
  saveRef.current = save
  const handleMount: OnMount = (editor, monacoApi) => {
    editorRef.current = editor
    editor.addCommand(monacoApi.KeyMod.CtrlCmd | monacoApi.KeyCode.KeyS, () => {
      void saveRef.current(false)
    })
  }

  if (loadError)
    return (
      <div className="editor-error" role="alert">
        {loadError}
      </div>
    )
  if (!document) return <div className="editor-loading">Opening file…</div>

  return (
    <div className="editor-window">
      <header className="editor-bar">
        <span className="editor-path" title={`s3://${document.bucket}/${document.key}`}>
          {dirty ? '● ' : ''}s3://{document.bucket}/{document.key}
        </span>
        <label>
          Language
          <select value={language} onChange={(event) => setLanguage(event.target.value)}>
            {[...languages]
              .sort((a, b) => a.id.localeCompare(b.id))
              .map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.id}
                </option>
              ))}
          </select>
        </label>
        <span className="status" aria-live="polite">
          {status.kind === 'saving' && 'Saving…'}
          {status.kind === 'saved' && !dirty && 'Saved to S3'}
          {status.kind === 'error' && status.message}
        </span>
        <button className="primary" onClick={() => void save(false)} disabled={!dirty || status.kind === 'saving'}>
          Save
        </button>
      </header>
      {conflict && (
        <div className="banner error" role="alert">
          <span>This file was changed on S3 since you opened it.</span>
          <span className="banner-actions">
            <button onClick={() => void save(true)}>Overwrite S3 version</button>
            <button onClick={() => void reloadRemote()}>Discard mine and reload</button>
            <button onClick={() => setConflict(false)}>Keep editing</button>
          </span>
        </div>
      )}
      <div className="editor-body">
        <Editor
          height="100%"
          language={language}
          theme={prefersDark() ? 'vs-dark' : 'vs'}
          defaultValue={document.content}
          onChange={(value) => setText(value ?? '')}
          onMount={handleMount}
          options={{
            minimap: { enabled: true },
            automaticLayout: true,
            scrollBeyondLastLine: false,
            fontSize: 13,
            tabSize: 2,
            renderWhitespace: 'selection',
          }}
        />
      </div>
    </div>
  )
}
