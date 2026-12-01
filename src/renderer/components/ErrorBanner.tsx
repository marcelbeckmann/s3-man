import { ssoLogin } from '../actions'
import { useConnection } from '../state/connection'

interface ErrorBannerProps {
  readonly error: { readonly kind: string; readonly message: string }
  readonly onRetry: () => void
}

export function ErrorBanner({ error, onRetry }: ErrorBannerProps) {
  const profile = useConnection((state) => state.profile)
  return (
    <div className="banner error" role="alert">
      <span>{error.message}</span>
      {error.kind === 'cli-missing' && <span> Download it from aws.amazon.com/cli, install it, then restart this app.</span>}
      <span className="banner-actions">
        {error.kind === 'auth-expired' && profile && <button onClick={() => void ssoLogin(profile)}>Log in (SSO)</button>}
        <button onClick={onRetry}>Retry</button>
      </span>
    </div>
  )
}
