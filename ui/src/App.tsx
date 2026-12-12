import { PageState } from '@coditas-ai/sunset-ui';
import { Route, Routes } from 'react-router';
import { readToken } from './api/token';
import ProjectPage from './pages/ProjectPage';
import ProjectsPage from './pages/ProjectsPage';
import RunPage from './pages/RunPage';
import RunsPage from './pages/RunsPage';
import SettingsPage from './pages/SettingsPage';

export default function App() {
  if (!readToken()) {
    return <PageState state="error" title="No access token" description="Open the URL printed by `factory serve` (npm run factory -- serve). It ends with ?token=..." />;
  }
  return (
    <Routes>
      <Route path="/" element={<ProjectsPage />} />
      <Route path="/projects/:id" element={<ProjectPage />} />
      <Route path="/runs" element={<RunsPage />} />
      <Route path="/runs/:id" element={<RunPage />} />
      <Route path="/settings" element={<SettingsPage />} />
      <Route path="*" element={<PageState state="error" title="Page not found" />} />
    </Routes>
  );
}
