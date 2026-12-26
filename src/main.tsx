import React from 'react';
import { createRoot } from 'react-dom/client';
import '@video-analyzer/design-tokens/tokens.css';
import '@video-analyzer/design-tokens/components.css';
import './styles/app.css';
import { ThemeProvider } from './theme/ThemeContext';
import { App } from './App';

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root');

createRoot(container).render(
  <ThemeProvider>
    <App />
  </ThemeProvider>,
);
