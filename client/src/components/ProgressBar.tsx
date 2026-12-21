export default function ProgressBar({ value, max, done }: { value: number; max: number; done?: boolean }) {
  const pct = max > 0 ? Math.round((value / max) * 100) : 0;
  return (
    <div style={{ width: '100%' }}>
      <div className="progress-track">
        <div className={`progress-fill ${done ? 'done' : ''}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
