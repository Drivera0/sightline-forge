import React from 'react';
import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import App from './App.jsx';
import './styles.css';

// Follow Jira's light or dark theme before the first paint. If theming is unavailable the page
// still renders with its own light palette.
view.theme
  .enable()
  .catch(() => {})
  .finally(() => {
    createRoot(document.getElementById('root')).render(<App />);
  });
