import { create } from 'zustand'

export type ConflictChoice = 'overwrite' | 'skip' | 'cancel'
export type NoticeKind = 'error' | 'info'

export interface Notice {
  readonly id: number
  readonly kind: NoticeKind
  readonly message: string
  readonly errorKind?: string
}

export interface ConflictPrompt {
  readonly names: readonly string[]
  readonly resolve: (choice: ConflictChoice) => void
}

export interface DuplicateTarget {
  readonly bucket: string
  readonly prefix: string
  readonly name: string
}

export interface AliasTarget {
  readonly bucket: string
  readonly prefix: string
  readonly name: string
}

const NOTICE_LIFETIME_MS = 8000
let nextNoticeId = 1

interface UiState {
  readonly notices: readonly Notice[]
  readonly conflict: ConflictPrompt | null
  readonly duplicateTarget: DuplicateTarget | null
  readonly aliasTarget: AliasTarget | null
  readonly aliasManagerOpen: boolean
  readonly notify: (kind: NoticeKind, message: string, errorKind?: string) => void
  readonly dismiss: (id: number) => void
  readonly askConflict: (names: readonly string[]) => Promise<ConflictChoice>
  readonly closeConflict: () => void
  readonly openDuplicate: (target: DuplicateTarget) => void
  readonly closeDuplicate: () => void
  readonly openAlias: (target: AliasTarget) => void
  readonly closeAlias: () => void
  readonly setAliasManagerOpen: (open: boolean) => void
}

export const useUi = create<UiState>((set, get) => ({
  notices: [],
  conflict: null,
  duplicateTarget: null,
  aliasTarget: null,
  aliasManagerOpen: false,
  notify: (kind, message, errorKind) => {
    const id = nextNoticeId++
    const notice: Notice = { id, kind, message, ...(errorKind ? { errorKind } : {}) }
    set((state) => ({ notices: [...state.notices, notice] }))
    setTimeout(() => get().dismiss(id), NOTICE_LIFETIME_MS)
  },
  dismiss: (id) => set((state) => ({ notices: state.notices.filter((notice) => notice.id !== id) })),
  askConflict: (names) =>
    new Promise((resolve) => {
      get().conflict?.resolve('cancel')
      set({ conflict: { names, resolve } })
    }),
  closeConflict: () => set({ conflict: null }),
  openDuplicate: (target) => set({ duplicateTarget: target }),
  closeDuplicate: () => set({ duplicateTarget: null }),
  openAlias: (target) => set({ aliasTarget: target }),
  closeAlias: () => set({ aliasTarget: null }),
  setAliasManagerOpen: (open) => set({ aliasManagerOpen: open }),
}))
