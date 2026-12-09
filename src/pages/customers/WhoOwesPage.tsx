// /customers/owing used to be its own page. "Who owes you" is now the
// "Owes you" tab on Customers; old links and bookmarks land there.
import { Navigate } from 'react-router-dom';

export default function WhoOwesPage() {
  return <Navigate to="/customers?show=owing" replace />;
}
