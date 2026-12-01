import { transferSelection } from '../actions'
import { useBrowser } from '../state/browser'

export function TransferButtons() {
  const s3OnLeft = useBrowser((state) => state.s3OnLeft)
  return (
    <div className="transfer-buttons">
      <button onClick={() => void transferSelection('download')} title="Download the selection on the S3 side into the local folder">
        Download {s3OnLeft ? '→' : '←'}
      </button>
      <button onClick={() => void transferSelection('upload')} title="Upload the selection on the local side into the open S3 folder">
        Upload {s3OnLeft ? '←' : '→'}
      </button>
    </div>
  )
}
