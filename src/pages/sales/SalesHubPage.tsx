// /sales used to be a summary page in front of the sales list. Sales history is
// now the Sales page (with what needs attention at the top); old links land there.
import { Navigate } from 'react-router-dom';

export default function SalesHubPage() {
  return <Navigate to="/sales/history" replace />;
}
