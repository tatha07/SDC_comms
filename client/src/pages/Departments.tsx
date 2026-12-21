import { Link } from 'react-router-dom';
import PageHeader from '../components/PageHeader';
import Button from '../components/Button';
import EmptyState from '../components/EmptyState';
import { LoadingBlock } from '../components/Spinner';
import { Icons } from '../components/icons';
import { useData } from '../hooks';
import { Department } from '../types';
import '../styles/pages-core.css';

export default function Departments() {
  const { data, error, loading, refresh } = useData<{ departments: Department[] }>('/api/departments');

  if (loading && !data) {
    return (
      <div className="page">
        <LoadingBlock label="Loading departments…" />
      </div>
    );
  }

  const departments = data?.departments ?? [];

  return (
    <div className="page">
      <PageHeader title="Departments" subtitle="All SDC departments and their activity" />
      {error && (
        <div className="error-banner" role="alert">
          <Icons.alert />
          <span className="error-text">Couldn't load departments. {error}</span>
          <Button size="sm" variant="secondary" onClick={refresh}>Retry</Button>
        </div>
      )}
      {departments.length === 0 && !error ? (
        <EmptyState
          icon={<Icons.grid />}
          title="No departments yet"
          hint="Departments will appear here once they are created."
        />
      ) : (
        <div className="grid cols-3">
          {departments.map((d) => (
            <Link key={d.id} to={`/departments/${d.slug}`} className="card clickable dept-card">
              <div className="dept-name">{d.name}</div>
              <div className="dept-desc">{d.description ?? 'No description yet.'}</div>
              <div className="dept-stats">
                <span className="stat"><Icons.folder /> {d._count?.tasks ?? 0} tasks</span>
                <span className="stat"><Icons.users /> {d._count?.users ?? 0} members</span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
