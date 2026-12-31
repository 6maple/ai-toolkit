import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/styles/options.css';
import { OptionsApp } from './App';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <OptionsApp />
    </StrictMode>,
  );
}
