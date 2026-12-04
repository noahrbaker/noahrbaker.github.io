import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/styles.css';
import { applyStoredTheme } from '../shared/theme';
import './hub.css';
import { Hub } from './Hub';

applyStoredTheme();

createRoot(document.getElementById('root')!).render(<StrictMode><Hub /></StrictMode>);
