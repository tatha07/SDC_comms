import { Link } from 'react-router-dom';
import PageHeader from '../components/PageHeader';

export default function NotFound() {
  return (
    <div className="page">
      <PageHeader title="Page not found" subtitle={<><Link to="/">Back to dashboard</Link></>} />
    </div>
  );
}
