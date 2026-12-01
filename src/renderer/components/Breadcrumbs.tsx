interface Crumb {
  readonly label: string
  readonly onClick: () => void
}

export function Breadcrumbs({ crumbs }: { readonly crumbs: readonly Crumb[] }) {
  return (
    <nav className="breadcrumbs" aria-label="Location">
      {crumbs.map((crumb, index) => (
        <span key={`${index}-${crumb.label}`} className="crumb">
          {index > 0 && (
            <span className="crumb-sep" aria-hidden="true">
              ›
            </span>
          )}
          <button onClick={crumb.onClick} disabled={index === crumbs.length - 1}>
            {crumb.label}
          </button>
        </span>
      ))}
    </nav>
  )
}
