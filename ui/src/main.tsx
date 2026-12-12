import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import '@coditas-ai/sunset-ui/styles.css';
import '@coditas-ai/sunset-ui/base.css';
import './index.css';
import App from './App';
import { AppProviders } from './AppProviders';

createRoot(document.getElementById('root')!).render(
  <StrictMode><BrowserRouter><AppProviders><App /></AppProviders></BrowserRouter></StrictMode>,
);
