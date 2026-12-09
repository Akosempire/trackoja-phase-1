// /payments/reconciliation used to be its own page. POS payments to check are
// now the "To check" tab on Customer payments, where each one has Check status.
import { Navigate } from 'react-router-dom';

export default function ReconciliationPage() {
  return <Navigate to="/payments?show=check" replace />;
}
