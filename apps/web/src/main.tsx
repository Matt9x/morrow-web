import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource/noto-serif-sc/chinese-simplified-500.css';
import '@fontsource/noto-serif-sc/chinese-simplified-600.css';
import App from './App.tsx';
import './styles.css';
import './conversation/workbench.css';
import './editions/editions.css';
import './island3d/world.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
