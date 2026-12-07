export function SectionPage({ title, milestone }) {
  return (
    <section className="card" aria-labelledby="section-heading">
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
        <h2 id="section-heading" style={{ margin: 0, fontSize: '1.05rem' }}>
          {title}
        </h2>
        <span className="badge badge-warning">Scheduled: {milestone}</span>
      </div>
      <p className="muted" style={{ margin: '0.625rem 0 0', fontSize: '0.9rem' }}>
        No records are shown yet. This workspace section will connect to live API data during{' '}
        <span className="mono">{milestone}</span>.
      </p>
    </section>
  );
}
