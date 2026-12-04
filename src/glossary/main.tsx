import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/styles.css';
import { applyStoredTheme } from '../shared/theme';
import './glossary.css';
import { Glossary } from './Glossary';

applyStoredTheme();

createRoot(document.getElementById('root')!).render(<StrictMode><Glossary /></StrictMode>);
