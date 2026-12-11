export function LoadingCards({ count = 3 }: { count?: number }) {
  return (
    <div className="m-skeletons" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div className="m-card m-skeleton-card" key={i}>
          <div className="m-skeleton-bar m-skeleton-title" />
          <div className="m-skeleton-bar m-skeleton-meta" />
        </div>
      ))}
    </div>
  )
}
