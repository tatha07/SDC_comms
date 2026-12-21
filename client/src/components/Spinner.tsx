export default function Spinner({ size = 22 }: { size?: number }) {
  return <div className="spinner" style={{ width: size, height: size }} />;
}

export function LoadingBlock({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="page-center" style={{ height: 200 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', color: 'var(--muted)' }}>
        <Spinner /> {label}
      </div>
    </div>
  );
}
